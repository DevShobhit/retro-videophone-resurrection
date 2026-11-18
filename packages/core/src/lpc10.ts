/**
 * LPC-10 vocoder: 180-sample frames at 8 kHz (22.5 ms), 54 bits per frame
 * (2400 bps). Frames are packed MSB first into 7 bytes; the last 2 bits of
 * the final byte are zero padding.
 *
 * Bit layout: pitch 7, gain 5, k1..k4 5 each, k5..k8 4 each, k9 3, k10 2,
 * sync 1 (always 1, used with the padding bits and length to detect corruption).
 */
export const SAMPLE_RATE = 8000;
export const FRAME_SAMPLES = 180;
export const FRAME_BITS = 54;
export const FRAME_MS = 22.5;
export const FRAME_BYTES = 7;
export const ORDER = 10;

export type LpcFrame = Uint8Array;
export type LpcInput = LpcFrame | 'LOST';

export interface LpcParams {
  /** Pitch lag in samples, or 0 when unvoiced. */
  pitch: number;
  /** Linear RMS gain of the frame. */
  gain: number;
  /** Reflection coefficients, each in (-1, 1). */
  k: number[];
}

export const SILENCE_PARAMS: LpcParams = { pitch: 0, gain: 0, k: new Array<number>(ORDER).fill(0) };

const PITCH_MIN = 20;
const PITCH_MAX = 146; // codes 1..127
const KBITS = [5, 5, 5, 5, 4, 4, 4, 4, 3, 2];
const GAIN_BITS = 5;
const PITCH_BITS = 7;
const GAIN_MIN = 1e-3;
const GAIN_MAX = 1;
const VOICING_THRESHOLD = 0.3;

/** Resample to 8 kHz: box average when downsampling, linear interpolation otherwise. */
export function resampleTo8k(samples: Float32Array, inRate: number): Float32Array {
  if (!Number.isFinite(inRate) || inRate <= 0) throw new RangeError('inRate must be positive');
  if (inRate === SAMPLE_RATE) return Float32Array.from(samples);
  const n = samples.length;
  const outLen = Math.round((n * SAMPLE_RATE) / inRate);
  const out = new Float32Array(outLen);
  const ratio = inRate / SAMPLE_RATE;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    if (ratio > 1) {
      const a = Math.floor(pos);
      const b = Math.min(n, Math.max(a + 1, Math.ceil(pos + ratio)));
      let sum = 0;
      for (let j = a; j < b; j++) sum += samples[j] ?? 0;
      out[i] = sum / (b - a);
    } else {
      const a = Math.min(Math.floor(pos), n - 1);
      const b = Math.min(a + 1, n - 1);
      const f = pos - a;
      out[i] = (samples[a] ?? 0) * (1 - f) + (samples[b] ?? 0) * f;
    }
  }
  return out;
}

function quantizeK(k: number, bits: number): number {
  const levels = (1 << bits) - 1;
  const x = Math.asin(Math.max(-1, Math.min(1, k))) / Math.PI + 0.5; // 0..1
  return Math.max(0, Math.min(levels, Math.round(x * levels)));
}

function dequantizeK(q: number, bits: number): number {
  const levels = (1 << bits) - 1;
  const k = Math.sin((q / levels - 0.5) * Math.PI);
  return Math.max(-0.98, Math.min(0.98, k));
}

function quantizeGain(g: number): number {
  const levels = (1 << GAIN_BITS) - 1;
  if (g < GAIN_MIN) return 0;
  const x = Math.log(g / GAIN_MIN) / Math.log(GAIN_MAX / GAIN_MIN);
  return Math.max(1, Math.min(levels, Math.round(x * (levels - 1)) + 1));
}

function dequantizeGain(q: number): number {
  if (q === 0) return 0;
  const levels = (1 << GAIN_BITS) - 1;
  return GAIN_MIN * Math.pow(GAIN_MAX / GAIN_MIN, (q - 1) / (levels - 1));
}

/** Analyze one 180-sample chunk into LPC parameters (unquantized). */
function analyze(chunk: Float32Array): LpcParams {
  const n = FRAME_SAMPLES;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += (chunk[i] ?? 0) ** 2;
  const gain = Math.sqrt(energy / n);
  if (gain < GAIN_MIN) return { ...SILENCE_PARAMS, k: [...SILENCE_PARAMS.k] };

  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    w[i] = (chunk[i] ?? 0) * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
  }
  const r = new Float64Array(ORDER + 1);
  for (let lag = 0; lag <= ORDER; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += (w[i] as number) * (w[i - lag] as number);
    r[lag] = s;
  }
  r[0] = (r[0] as number) * 1.0001 + 1e-9;

  // Levinson-Durbin producing reflection coefficients.
  const k = new Array<number>(ORDER).fill(0);
  let a = new Float64Array(ORDER + 1);
  a[0] = 1;
  let err = r[0] as number;
  for (let m = 1; m <= ORDER; m++) {
    let acc = r[m] as number;
    for (let j = 1; j < m; j++) acc += (a[j] as number) * (r[m - j] as number);
    const km = Math.max(-0.999, Math.min(0.999, -acc / err));
    k[m - 1] = km;
    const next = new Float64Array(ORDER + 1);
    next[0] = 1;
    for (let j = 1; j < m; j++) next[j] = (a[j] as number) + km * (a[m - j] as number);
    next[m] = km;
    a = next;
    err *= 1 - km * km;
    if (err <= 0) break;
  }

  return { pitch: detectPitch(chunk), gain, k };
}

function detectPitch(x: Float32Array): number {
  const n = FRAME_SAMPLES;
  let r0 = 0;
  for (let i = 0; i < n; i++) r0 += (x[i] ?? 0) ** 2;
  if (r0 <= 0) return 0;
  let best = 0;
  let bestLag = 0;
  for (let lag = PITCH_MIN; lag <= PITCH_MAX; lag++) {
    let s = 0;
    let e = 0;
    for (let i = lag; i < n; i++) {
      s += (x[i] ?? 0) * (x[i - lag] ?? 0);
      e += (x[i - lag] ?? 0) ** 2;
    }
    const norm = s / Math.sqrt(r0 * e + 1e-12);
    if (norm > best) {
      best = norm;
      bestLag = lag;
    }
  }
  return best >= VOICING_THRESHOLD ? bestLag : 0;
}

class BitWriter {
  readonly bytes = new Uint8Array(FRAME_BYTES);
  private pos = 0;
  write(value: number, bits: number): void {
    for (let b = bits - 1; b >= 0; b--) {
      if ((value >> b) & 1) this.bytes[this.pos >> 3]! |= 0x80 >> (this.pos & 7);
      this.pos++;
    }
  }
}

class BitReader {
  private pos = 0;
  constructor(private readonly bytes: Uint8Array) {}
  read(bits: number): number {
    let v = 0;
    for (let i = 0; i < bits; i++) {
      v = (v << 1) | (((this.bytes[this.pos >> 3] as number) >> (7 - (this.pos & 7))) & 1);
      this.pos++;
    }
    return v;
  }
}

/** Quantize and pack parameters into a 54-bit frame. */
export function packFrame(p: LpcParams): LpcFrame {
  const bw = new BitWriter();
  const pitchCode = p.pitch === 0 ? 0 : Math.max(PITCH_MIN, Math.min(PITCH_MAX, p.pitch)) - PITCH_MIN + 1;
  bw.write(pitchCode, PITCH_BITS);
  bw.write(quantizeGain(p.gain), GAIN_BITS);
  KBITS.forEach((bits, i) => bw.write(quantizeK(p.k[i] ?? 0, bits), bits));
  bw.write(1, 1);
  return bw.bytes;
}

export function isCorrupt(frame: LpcFrame): boolean {
  if (!(frame instanceof Uint8Array) || frame.length !== FRAME_BYTES) return true;
  // 54 bits: the sync bit is bit 53 (set) and bits 54..55 are zero padding.
  return ((frame[6] as number) & 0x07) !== 0x04;
}

/** Unpack a good frame into dequantized parameters. */
export function unpackFrame(frame: LpcFrame): LpcParams {
  const br = new BitReader(frame);
  const pc = br.read(PITCH_BITS);
  const gain = dequantizeGain(br.read(GAIN_BITS));
  const k = KBITS.map((bits) => dequantizeK(br.read(bits), bits));
  return { pitch: pc === 0 ? 0 : pc - 1 + PITCH_MIN, gain, k };
}

export function encode(samples: Float32Array, inRate: number): LpcFrame[] {
  const s = resampleTo8k(samples, inRate);
  const count = Math.ceil(s.length / FRAME_SAMPLES);
  const frames: LpcFrame[] = [];
  for (let f = 0; f < count; f++) {
    const chunk = new Float32Array(FRAME_SAMPLES);
    chunk.set(s.subarray(f * FRAME_SAMPLES, (f + 1) * FRAME_SAMPLES));
    frames.push(packFrame(analyze(chunk)));
  }
  return frames;
}

interface SynthState {
  lattice: Float64Array;
  /** Samples until the next voiced impulse. */
  phase: number;
  rng: number;
}

function synthesize(p: LpcParams, st: SynthState, out: Float32Array, offset: number): void {
  const n = FRAME_SAMPLES;
  const exc = new Float64Array(n);
  if (p.pitch > 0) {
    for (let i = 0; i < n; i++) {
      if (st.phase <= 0) {
        exc[i] = 1;
        st.phase += p.pitch;
      }
      st.phase -= 1;
    }
  } else {
    for (let i = 0; i < n; i++) {
      st.rng = (Math.imul(st.rng, 1664525) + 1013904223) >>> 0;
      exc[i] = st.rng / 2147483648 - 1;
    }
  }
  // All-pole lattice synthesis filter.
  const y = new Float64Array(n);
  const b = st.lattice;
  let energy = 0;
  for (let i = 0; i < n; i++) {
    let f = exc[i] as number;
    for (let m = ORDER - 1; m >= 0; m--) {
      f -= (p.k[m] as number) * (b[m] as number);
      if (m < ORDER - 1) b[m + 1] = (b[m] as number) + (p.k[m] as number) * f;
    }
    b[0] = f;
    y[i] = f;
    energy += f * f;
  }
  const rms = Math.sqrt(energy / n);
  const scale = rms > 0 ? p.gain / rms : 0;
  for (let i = 0; i < n; i++) {
    out[offset + i] = Math.max(-1, Math.min(1, (y[i] as number) * scale));
  }
}

/** Decode frames; lost or corrupt frames repeat the previous good parameters. */
export function decode(frames: LpcInput[]): Float32Array {
  const out = new Float32Array(frames.length * FRAME_SAMPLES);
  const st: SynthState = { lattice: new Float64Array(ORDER), phase: 0, rng: 12345 };
  let last = SILENCE_PARAMS;
  frames.forEach((fr, i) => {
    let params = last;
    if (fr !== 'LOST' && !isCorrupt(fr)) {
      params = unpackFrame(fr);
      last = params;
    }
    synthesize(params, st, out, i * FRAME_SAMPLES);
  });
  return out;
}
