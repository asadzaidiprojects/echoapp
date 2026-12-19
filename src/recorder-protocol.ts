// Messages between the page and the recorder worklet on the audio thread.

export const RECORDER_PROCESSOR = 'echo-recorder';

/** Page -> worklet. */
export type RecorderCommand = 'start' | 'stop';

/**
 * Worklet -> page. `started` means sound is arriving from the microphone, so
 * recording has really begun.
 */
export type RecorderEvent = { type: 'started' } | { type: 'samples'; samples: Float32Array } | { type: 'stopped' };
