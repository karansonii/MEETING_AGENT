// audio-processor.js — AudioWorkletProcessor
// Runs in its own thread, receives raw PCM, posts to main thread

class PCMProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = [];
    this._sampleCount = 0;
    // Send chunks every ~250ms at 48000Hz = 12000 samples
    this._chunkSize = 12000;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    // Mix stereo to mono
    let mono;
    if (input.length >= 2) {
      mono = new Float32Array(input[0].length);
      for (let i = 0; i < input[0].length; i++) {
        mono[i] = (input[0][i] + input[1][i]) * 0.5;
      }
    } else {
      mono = input[0];
    }

    // Accumulate samples
    for (let i = 0; i < mono.length; i++) {
      this._buffer.push(mono[i]);
    }
    this._sampleCount += mono.length;

    // When we have enough, send to main thread
    if (this._sampleCount >= this._chunkSize) {
      const chunk = new Float32Array(this._buffer.splice(0, this._chunkSize));
      this._sampleCount -= this._chunkSize;
      this.port.postMessage({ type: "pcm", data: chunk }, [chunk.buffer]);
    }

    return true; // keep processor alive
  }
}

registerProcessor("pcm-processor", PCMProcessor);