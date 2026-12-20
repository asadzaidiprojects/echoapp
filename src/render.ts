// Turns a recording into what you hear. Playback, saving and sharing all go
// through render(), so they can never drift apart.

import { echoTailSeconds } from './lib';

export const ECHO = { delaySec: 0.28, feedback: 0.45, wet: 0.6 } as const;

export interface RenderOptions {
  echo: boolean;
}

/** Renders the effects into a new buffer, faster than real time, without playing it. */
export async function render(dry: AudioBuffer, options: RenderOptions): Promise<AudioBuffer> {
  const tail = options.echo ? echoTailSeconds(ECHO) : 0;
  const ctx = new OfflineAudioContext({
    numberOfChannels: 1,
    length: dry.length + Math.ceil(tail * dry.sampleRate),
    sampleRate: dry.sampleRate,
  });
  const src = ctx.createBufferSource();
  src.buffer = dry;
  src.connect(ctx.destination);
  if (options.echo) {
    // A delay that feeds back into itself, so each repeat is a little quieter.
    const delay = ctx.createDelay(1);
    delay.delayTime.value = ECHO.delaySec;
    const feedback = ctx.createGain();
    feedback.gain.value = ECHO.feedback;
    const wet = ctx.createGain();
    wet.gain.value = ECHO.wet;
    src.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wet);
    wet.connect(ctx.destination);
  }
  src.start();
  return ctx.startRendering();
}
