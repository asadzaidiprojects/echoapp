import { describe, expect, it, vi } from 'vitest';
import {
  AudioStartError,
  MIN_HOLD_MS,
  concatFloat32,
  echoTailSeconds,
  encodeWav,
  floatToInt16,
  formatDuration,
  LEVEL,
  levelGain,
  peakOf,
  int16ToFloat,
  micErrorMessage,
  recordingName,
  releaseAction,
  wavFileName,
  withTimeout,
} from '../../src/lib';

describe('formatDuration', () => {
  it.each([
    [0, '0:00'],
    [0.9, '0:00'],
    [5, '0:05'],
    [59.99, '0:59'],
    [60, '1:00'],
    [75.4, '1:15'],
    [600, '10:00'],
  ])('%s seconds is %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });

  it('treats negative and non-finite input as zero', () => {
    expect(formatDuration(-3)).toBe('0:00');
    expect(formatDuration(Number.NaN)).toBe('0:00');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0:00');
  });
});

describe('concatFloat32', () => {
  it('joins chunks in order', () => {
    const out = concatFloat32([new Float32Array([1, 2]), new Float32Array([]), new Float32Array([3])]);
    expect(Array.from(out)).toEqual([1, 2, 3]);
  });

  it('returns an empty array for no chunks', () => {
    expect(concatFloat32([])).toHaveLength(0);
  });
});

describe('16-bit conversion', () => {
  it('maps the full range to the 16-bit limits', () => {
    expect(Array.from(floatToInt16(new Float32Array([-1, 0, 1])))).toEqual([-32768, 0, 32767]);
  });

  it('clips samples outside -1..1', () => {
    expect(Array.from(floatToInt16(new Float32Array([-2, 2])))).toEqual([-32768, 32767]);
  });

  it('treats NaN as silence', () => {
    expect(Array.from(floatToInt16(new Float32Array([Number.NaN])))).toEqual([0]);
  });

  it('round-trips within one 16-bit step', () => {
    const input = new Float32Array(1000).map((_, i) => Math.sin(i / 10) * 0.9);
    const output = int16ToFloat(floatToInt16(input));
    expect(output).toHaveLength(input.length);
    input.forEach((v, i) => {
      expect(Math.abs((output[i] ?? Number.NaN) - v)).toBeLessThanOrEqual(1 / 0x7fff);
    });
  });

  it('maps the 16-bit limits back to -1 and 1', () => {
    expect(Array.from(int16ToFloat(new Int16Array([-32768, 0, 32767])))).toEqual([-1, 0, 1]);
  });
});

describe('recordingName', () => {
  it('shows day, month and time', () => {
    expect(recordingName(new Date(2026, 11, 19, 21, 5), 'en-GB')).toBe('19 Dec, 21:05');
  });
});

describe('releaseAction', () => {
  it('keeps a recording held for at least the minimum', () => {
    expect(releaseAction({ heldMs: MIN_HOLD_MS, wasPlaying: false, hasClip: false })).toBe('keep');
    expect(releaseAction({ heldMs: 5000, wasPlaying: true, hasClip: true })).toBe('keep');
  });

  it('stops playback on a tap while playing', () => {
    expect(releaseAction({ heldMs: 50, wasPlaying: true, hasClip: true })).toBe('stop');
  });

  it('replays on a tap when there is a recording', () => {
    expect(releaseAction({ heldMs: MIN_HOLD_MS - 1, wasPlaying: false, hasClip: true })).toBe('replay');
  });

  it('explains how to record on a tap with nothing recorded', () => {
    expect(releaseAction({ heldMs: 0, wasPlaying: false, hasClip: false })).toBe('hint');
  });
});

describe('micErrorMessage', () => {
  const error = (name: string) => new DOMException('test', name);

  it('asks for https first when the page is not secure', () => {
    expect(micErrorMessage(error('NotAllowedError'), false)).toMatch(/https/);
  });

  it.each([
    ['NotAllowedError', /Allow it/],
    ['SecurityError', /Allow it/],
    ['NotFoundError', /No microphone/],
    ['OverconstrainedError', /No microphone/],
    ['NotReadableError', /busy/],
    ['AbortError', /busy/],
    ['AudioStartError', /Sound couldn't start/],
  ])('explains %s', (name, expected) => {
    expect(micErrorMessage(error(name), true)).toMatch(expected);
  });

  it('explains audio that will not start', () => {
    expect(micErrorMessage(new AudioStartError(), true)).toMatch(/Sound couldn't start/);
  });

  it('has a fallback for anything else', () => {
    expect(micErrorMessage(new Error('boom'), true)).toMatch(/try again/);
    expect(micErrorMessage('not an error', true)).toMatch(/try again/);
  });
});

describe('withTimeout', () => {
  it('passes through a value that arrives in time', async () => {
    await expect(withTimeout(Promise.resolve(7), 100)).resolves.toBe(7);
  });

  it('passes through a rejection', async () => {
    await expect(withTimeout(Promise.reject(new Error('nope')), 100)).rejects.toThrow('nope');
  });

  it('rejects when the promise takes too long', async () => {
    vi.useFakeTimers();
    try {
      const never = new Promise<never>(() => undefined);
      const result = withTimeout(never, 3000);
      vi.advanceTimersByTime(3000);
      await expect(result).rejects.toThrow('Timed out after 3000 ms');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('encodeWav', () => {
  const text = (view: DataView, offset: number, length: number) =>
    String.fromCharCode(...new Uint8Array(view.buffer, offset, length));

  it('writes a valid 16-bit mono PCM WAV header', () => {
    const view = new DataView(encodeWav(new Int16Array([1, -1, 32767]), 48000));
    expect(text(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 6);
    expect(text(view, 8, 4)).toBe('WAVE');
    expect(text(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(96000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(6);
  });

  it('stores the samples little-endian after the header', () => {
    const buffer = encodeWav(new Int16Array([1, -1, 32767]), 8000);
    expect(buffer.byteLength).toBe(44 + 6);
    const view = new DataView(buffer);
    expect([view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)]).toEqual([1, -1, 32767]);
  });

  it('handles an empty recording', () => {
    expect(encodeWav(new Int16Array(0), 8000).byteLength).toBe(44);
  });
});

describe('wavFileName', () => {
  it('is dated and sortable', () => {
    expect(wavFileName(new Date(2026, 0, 2, 3, 4, 5))).toBe('Echo 2026-01-02 03-04-05.wav');
  });
});

describe('echoTailSeconds', () => {
  it('lasts until the repeats fall below -60 dB', () => {
    // 0.6 * 0.45^(n-1) < 0.001 first at n = 10, so ten repeats of 0.28 s.
    expect(echoTailSeconds({ delaySec: 0.28, feedback: 0.45, wet: 0.6 })).toBeCloseTo(2.8);
  });

  it('is longer with more feedback', () => {
    const short = echoTailSeconds({ delaySec: 0.3, feedback: 0.3, wet: 0.5 });
    const long = echoTailSeconds({ delaySec: 0.3, feedback: 0.7, wet: 0.5 });
    expect(long).toBeGreaterThan(short);
  });

  it('is one repeat with no feedback, and nothing with no echo', () => {
    expect(echoTailSeconds({ delaySec: 0.25, feedback: 0, wet: 0.5 })).toBe(0.25);
    expect(echoTailSeconds({ delaySec: 0.25, feedback: 0.5, wet: 0 })).toBe(0);
  });

  it('respects a custom floor', () => {
    const echo = { delaySec: 0.2, feedback: 0.5, wet: 1 };
    expect(echoTailSeconds(echo, -20)).toBeLessThan(echoTailSeconds(echo, -60));
  });
});

describe('peakOf', () => {
  it('finds the loudest sample either side of zero', () => {
    expect(peakOf(new Float32Array([0.1, -0.7, 0.5]))).toBeCloseTo(0.7);
  });

  it('is zero for silence or nothing', () => {
    expect(peakOf(new Float32Array([0, 0]))).toBe(0);
    expect(peakOf(new Float32Array(0))).toBe(0);
  });
});

describe('levelGain', () => {
  const target = 10 ** (LEVEL.targetPeakDb / 20); // about 0.891
  const maxBoost = 10 ** (LEVEL.maxBoostDb / 20); // about 7.94

  it('brings a loud recording down to 1 dB below the maximum', () => {
    expect(levelGain(1) * 1).toBeCloseTo(target);
    expect(levelGain(1.5) * 1.5).toBeCloseTo(target); // clipped input
  });

  it('raises a quiet recording to the same level', () => {
    expect(levelGain(0.25) * 0.25).toBeCloseTo(target);
  });

  it('raises by at most 18 dB, so near-silence and hiss stay quiet', () => {
    expect(levelGain(0.001)).toBeCloseTo(maxBoost);
  });

  it('leaves silence and nonsense alone', () => {
    expect(levelGain(0)).toBe(1);
    expect(levelGain(Number.NaN)).toBe(1);
    expect(levelGain(Number.POSITIVE_INFINITY)).toBe(1);
  });
});
