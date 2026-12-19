// Microphone capture and playback through Web Audio.
//
// Audio is captured as raw samples by an AudioWorklet rather than with
// MediaRecorder, so there are no codec differences between phones, no
// encoding delay, and playback can start the instant recording stops.

import { AudioStartError, MicSilentError, concatFloat32, withTimeout } from './lib';
import { RECORDER_PROCESSOR, type RecorderCommand, type RecorderEvent } from './recorder-protocol';
import workletUrl from './recorder-worklet.ts?worker&url';

/** How long to wait for the audio thread's last samples before giving up on them. */
const STOP_TIMEOUT_MS = 1000;
/** How long to wait for audio to start before telling the person it couldn't. */
const RESUME_TIMEOUT_MS = 3000;
/** How long a newly opened microphone gets to start sending sound. */
const MIC_START_TIMEOUT_MS = 3000;

export const ECHO = { delaySec: 0.28, feedback: 0.45, wet: 0.6 } as const;

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private workletLoaded: Promise<void> | null = null;
  private stream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private recorder: AudioWorkletNode | null = null;
  private chunks: Float32Array[] = [];
  private onStopped: (() => void) | null = null;
  private onStarted: (() => void) | null = null;
  private player: AudioBufferSourceNode | null = null;
  private echoNodes: AudioNode[] = [];
  private micEverOpened = false;

  /** True once the person has allowed the microphone in this session. */
  get hasOpenedMic(): boolean {
    return this.micEverOpened;
  }

  get micOpen(): boolean {
    return this.recorder !== null && this.stream?.getAudioTracks().some((t) => t.readyState === 'live') === true;
  }

  /**
   * Creates or resumes the audio context. Call from inside a tap: browsers
   * only allow audio to start from one, and phones suspend it in the background.
   */
  async prepare(): Promise<AudioContext> {
    this.ctx ??= new AudioContext({ latencyHint: 'interactive' });
    const ctx = this.ctx;
    if (ctx.state !== 'running') {
      // resume() can hang rather than fail (no sound device, a call in progress).
      await withTimeout(ctx.resume(), RESUME_TIMEOUT_MS).catch(() => undefined);
      // Read through a function: TypeScript can't see the state change across the await.
      if (!isRunning(ctx)) throw new AudioStartError();
    }
    this.workletLoaded ??= ctx.audioWorklet.addModule(workletUrl);
    try {
      await this.workletLoaded;
    } catch (err) {
      this.workletLoaded = null; // let the next tap retry
      throw err;
    }
    return ctx;
  }

  /** Opens the microphone, asking permission the first time. Kept open until releaseMic. */
  async openMic(): Promise<void> {
    if (this.micOpen) return;
    this.releaseMic();
    const ctx = await this.prepare();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        // Off: they distort the voice, and echo cancellation makes Android
        // route playback to the quiet "phone call" speaker.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: true,
      },
    });
    this.stream = stream;
    this.micEverOpened = true;
    // If another app takes the microphone, drop ours; the next press reopens it.
    for (const track of stream.getAudioTracks()) {
      track.addEventListener('ended', () => {
        if (this.stream === stream && !this.onStopped) this.releaseMic();
      });
    }
    this.micSource = ctx.createMediaStreamSource(stream);
    this.recorder = new AudioWorkletNode(ctx, RECORDER_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    this.recorder.port.onmessage = (e: MessageEvent<RecorderEvent>) => {
      this.onRecorderEvent(e.data);
    };
    this.micSource.connect(this.recorder);
    // Some browsers only run nodes that lead to the speakers. The recorder
    // outputs silence, so this is inaudible.
    this.recorder.connect(ctx.destination);
  }

  /** Closes the microphone, so the phone's "mic in use" indicator goes away. */
  releaseMic(): void {
    this.micSource?.disconnect();
    if (this.recorder) {
      this.recorder.port.onmessage = null;
      this.recorder.disconnect();
    }
    this.stream?.getTracks().forEach((t) => {
      t.stop();
    });
    this.stream = null;
    this.micSource = null;
    this.recorder = null;
    this.finishStop();
  }

  /**
   * Starts recording, and resolves once sound is actually arriving: a newly
   * opened microphone can take a moment, and nothing should look like it's
   * recording before then. Rejects with MicSilentError if no sound comes.
   */
  async startRecording(): Promise<void> {
    if (!this.recorder) throw new Error('Microphone is not open');
    this.chunks = [];
    const started = new Promise<void>((resolve) => {
      this.onStarted = resolve;
    });
    this.command('start');
    try {
      await withTimeout(started, MIC_START_TIMEOUT_MS);
    } catch {
      this.discardRecording();
      this.releaseMic(); // reopen it fresh on the next press
      throw new MicSilentError();
    } finally {
      this.onStarted = null;
    }
  }

  /**
   * Stops recording and resolves with the samples. If the audio thread never
   * answers (the phone suspended audio), resolves with what arrived.
   */
  stopRecording(): Promise<Float32Array<ArrayBuffer>> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.finishStop();
      }, STOP_TIMEOUT_MS);
      this.onStopped = () => {
        clearTimeout(timer);
        const samples = concatFloat32(this.chunks);
        this.chunks = [];
        resolve(samples);
      };
      this.command('stop');
    });
  }

  /** Stops recording and throws the samples away. */
  discardRecording(): void {
    this.chunks = [];
    this.finishStop(); // a stopRecording still waiting resolves with nothing
    this.command('stop');
  }

  createBuffer(samples: Float32Array<ArrayBuffer>, sampleRate?: number): AudioBuffer {
    if (!this.ctx) throw new Error('Audio is not prepared');
    const buf = this.ctx.createBuffer(1, Math.max(1, samples.length), sampleRate ?? this.ctx.sampleRate);
    buf.copyToChannel(samples, 0);
    return buf;
  }

  /** Plays a clip, replacing anything already playing. */
  play(buf: AudioBuffer, options: { echo: boolean; onEnded: () => void }): void {
    if (!this.ctx) throw new Error('Audio is not prepared');
    const ctx = this.ctx;
    this.stopPlayback();
    const src = ctx.createBufferSource();
    src.buffer = buf;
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
      this.echoNodes = [delay, feedback, wet];
    }
    src.onended = () => {
      if (this.player !== src) return;
      this.player = null;
      options.onEnded();
    };
    this.player = src;
    src.start();
  }

  stopPlayback(): void {
    // Cut any echo still ringing, so the next recording doesn't pick it up.
    for (const node of this.echoNodes) node.disconnect();
    this.echoNodes = [];
    const player = this.player;
    if (!player) return;
    this.player = null;
    player.onended = null;
    player.stop();
  }

  private command(cmd: RecorderCommand): void {
    this.recorder?.port.postMessage(cmd);
  }

  private onRecorderEvent(event: RecorderEvent): void {
    if (event.type === 'started') {
      this.onStarted?.();
    } else if (event.type === 'samples') {
      this.chunks.push(event.samples);
    } else {
      this.finishStop();
    }
  }

  private finishStop(): void {
    const cb = this.onStopped;
    this.onStopped = null;
    cb?.();
  }
}

function isRunning(ctx: BaseAudioContext): boolean {
  return ctx.state === 'running';
}
