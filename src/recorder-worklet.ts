// Runs on the audio thread. While recording, collects mono samples from the
// microphone and posts them to the page in batches.

import { RECORDER_PROCESSOR, type RecorderCommand, type RecorderEvent } from './recorder-protocol';

/** Samples per message: about 85 ms at 48 kHz. */
const BATCH_SIZE = 4096;

class RecorderProcessor extends AudioWorkletProcessor {
  private recording = false;
  private announced = false;
  private batch: Float32Array[] = [];
  private batchLength = 0;

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<RecorderCommand>) => {
      if (e.data === 'start') {
        this.batch = [];
        this.batchLength = 0;
        this.recording = true;
        this.announced = false;
      } else {
        this.recording = false;
        this.flush();
        this.send({ type: 'stopped' });
      }
    };
  }

  private send(event: RecorderEvent, transfer: Transferable[] = []): void {
    this.port.postMessage(event, transfer);
  }

  private flush(): void {
    if (this.batchLength === 0) return;
    const samples = new Float32Array(this.batchLength);
    let offset = 0;
    for (const chunk of this.batch) {
      samples.set(chunk, offset);
      offset += chunk.length;
    }
    this.batch = [];
    this.batchLength = 0;
    this.send({ type: 'samples', samples }, [samples.buffer]);
  }

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0];
    if (this.recording && channel) {
      if (!this.announced) {
        this.announced = true;
        this.send({ type: 'started' });
      }
      // The engine reuses the input buffer, so keep a copy.
      this.batch.push(channel.slice());
      this.batchLength += channel.length;
      if (this.batchLength >= BATCH_SIZE) this.flush();
    }
    return true; // keep the processor alive between recordings
  }
}

registerProcessor(RECORDER_PROCESSOR, RecorderProcessor);
