// Runs on the audio thread. While recording, collects mono samples from the
// microphone and posts them to the page in batches.
class RecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.batch = [];
    this.batchLength = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'start') {
        this.batch = [];
        this.batchLength = 0;
        this.recording = true;
      } else if (e.data === 'stop') {
        this.recording = false;
        this.flush();
        this.port.postMessage({ done: true });
      }
    };
  }

  flush() {
    if (this.batchLength === 0) return;
    const out = new Float32Array(this.batchLength);
    let offset = 0;
    for (const chunk of this.batch) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    this.batch = [];
    this.batchLength = 0;
    this.port.postMessage({ samples: out }, [out.buffer]);
  }

  process(inputs) {
    const input = inputs[0];
    if (this.recording && input && input[0]) {
      // The input buffer is reused by the engine, so copy it.
      this.batch.push(new Float32Array(input[0]));
      this.batchLength += input[0].length;
      if (this.batchLength >= 4096) this.flush();
    }
    return true; // keep the processor alive
  }
}

registerProcessor('recorder', RecorderProcessor);
