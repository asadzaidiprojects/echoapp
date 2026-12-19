// Pure helpers with no browser dependencies, unit tested in Node.

/** A press shorter than this is a tap, not a recording. */
export const MIN_HOLD_MS = 300;

/** 75.4 -> "1:15" */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m)}:${String(s).padStart(2, '0')}`;
}

/** Joins the sample batches sent by the recorder worklet. */
export function concatFloat32(chunks: readonly Float32Array[]): Float32Array<ArrayBuffer> {
  const length = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(length);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Float samples (-1..1) to 16-bit PCM: half the size, for storage. */
export function floatToInt16(samples: Float32Array): Int16Array<ArrayBuffer> {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] ?? 0));
    out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
  }
  return out;
}

/** 16-bit PCM back to float samples. */
export function int16ToFloat(pcm: Int16Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] ?? 0;
    out[i] = v < 0 ? v / 0x8000 : v / 0x7fff;
  }
  return out;
}

/** The name a saved recording gets, e.g. "19 Dec, 21:50". */
export function recordingName(date: Date, locale?: string): string {
  return date.toLocaleString(locale, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * What letting go of the button should do.
 * - keep: it was held long enough, so keep the new recording and play it
 * - stop: a tap while something was playing, so just stop
 * - replay: a tap, so replay the last recording
 * - hint: a tap with nothing to replay, so explain how to record
 */
export type ReleaseAction = 'keep' | 'stop' | 'replay' | 'hint';

export function releaseAction(press: { heldMs: number; wasPlaying: boolean; hasClip: boolean }): ReleaseAction {
  if (press.heldMs >= MIN_HOLD_MS) return 'keep';
  if (press.wasPlaying) return 'stop';
  return press.hasClip ? 'replay' : 'hint';
}

/** Audio output couldn't start, for example during a phone call. */
export class AudioStartError extends Error {
  override readonly name = 'AudioStartError';
  constructor() {
    super('The audio context did not start');
  }
}

/** Resolves like `promise`, or rejects if it takes longer than `ms`. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out after ${String(ms)} ms`));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/** A message for the person when the microphone can't be opened. */
export function micErrorMessage(err: unknown, isSecureContext: boolean): string {
  if (!isSecureContext) {
    return 'Echo has to be opened over https:// to use the microphone.';
  }
  const name = err instanceof Error || err instanceof DOMException ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return "Echo needs the microphone. Allow it in your browser's site settings, then tap again.";
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone found.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The microphone is busy in another app. Close it, then tap again.';
    case 'AudioStartError':
      return "Sound couldn't start. If you're on a call, end it, then tap again.";
    default:
      return "Couldn't start the microphone. Tap to try again.";
  }
}
