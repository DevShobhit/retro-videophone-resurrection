/// <reference lib="webworker" />
// AudioWorklet shell. Keep it thin: all logic lives in lpc-worklet-core.ts.
import { LPC_PROCESSOR_NAME, LpcWorkletCore, type ToWorkletMessage } from './lpc-worklet-core';


declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor();
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;
declare const sampleRate: number;

export class LpcWorkletProcessor extends AudioWorkletProcessor {
  private readonly core = new LpcWorkletCore(sampleRate);

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<ToWorkletMessage>) => this.core.handleMessage(e.data);
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0]?.[0] ?? new Float32Array(128);
    const output = outputs[0]?.[0];
    if (!output) return true;
    for (const msg of this.core.process(input, output)) {
      if (msg.type === 'frame') this.port.postMessage(msg, [msg.frame.buffer]);
      else this.port.postMessage(msg);
    }
    for (let ch = 1; ch < (outputs[0]?.length ?? 0); ch++) outputs[0]?.[ch]?.set(output);
    return true;
  }
}

registerProcessor(LPC_PROCESSOR_NAME, LpcWorkletProcessor);
