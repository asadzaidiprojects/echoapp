// Messages between the page and the recorder worklet on the audio thread.

export const RECORDER_PROCESSOR = 'echo-recorder';

/** Page -> worklet. */
export type RecorderCommand = 'start' | 'stop';

/** Worklet -> page. */
export type RecorderEvent = { type: 'samples'; samples: Float32Array } | { type: 'stopped' };
