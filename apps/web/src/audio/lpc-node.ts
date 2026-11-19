import type { LpcFrame } from '@rvr/core/lpc10';
import workletUrl from './lpc-worklet?worker&url';
import {
  LPC_PROCESSOR_NAME,
  type FromWorkletMessage,
  type ToWorkletMessage,
} from './lpc-worklet-core';


export interface LpcNodeHandlers {
  onFrame(frame: LpcFrame): void;
  onLevel(input: number, output: number): void;
}

/** Main-thread wrapper around the LPC-10 AudioWorkletNode. */
export class LpcNode {
  private constructor(
    readonly node: AudioWorkletNode,
    handlers: LpcNodeHandlers,
  ) {
    node.port.onmessage = (e: MessageEvent<FromWorkletMessage>) => {
      if (e.data.type === 'frame') handlers.onFrame(e.data.frame);
      else handlers.onLevel(e.data.input, e.data.output);
    };
  }

  /** Registers the processor on `ctx` and creates a mono-in, mono-out node. */
  static async create(ctx: BaseAudioContext, handlers: LpcNodeHandlers): Promise<LpcNode> {
    await ctx.audioWorklet.addModule(workletUrl);
    const node = new AudioWorkletNode(ctx, LPC_PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    return new LpcNode(node, handlers);
  }

  private send(msg: ToWorkletMessage): void {
    this.node.port.postMessage(msg);
  }
  /** Delivers a received frame, or 'LOST', to the decoder. */
  pushFrame(frame: LpcFrame | 'LOST'): void {
    this.send({ type: 'frame', frame });
  }
  setMuted(muted: boolean): void {
    this.send({ type: 'mute', muted });
  }
  setVolume(gain: number): void {
    this.send({ type: 'volume', gain });
  }
  close(): void {
    this.node.port.onmessage = null;
    this.node.disconnect();
  }
}
