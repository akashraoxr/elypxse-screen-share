class PCMRingBufferProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    // 0.5s stereo ring buffer at 48kHz
    this.capacity = 48000;
    this.left = new Float32Array(this.capacity);
    this.right = new Float32Array(this.capacity);
    this.writeIndex = 0;
    this.readIndex = 0;
    this.available = 0;
    this.primed = false;
    this.primeThreshold = 2048; // ~42ms jitter buffer before playback starts

    this.port.onmessage = (event) => {
      const int16 = event.data;
      const frames = Math.floor(int16.length / 2);
      for (let i = 0; i < frames; i++) {
        if (this.available >= this.capacity) {
          // Drop oldest sample if buffer overflows to keep latency bounded
          this.readIndex = (this.readIndex + 1) % this.capacity;
          this.available--;
        }
        this.left[this.writeIndex] = int16[i * 2] / 32768;
        this.right[this.writeIndex] = int16[i * 2 + 1] / 32768;
        this.writeIndex = (this.writeIndex + 1) % this.capacity;
        this.available++;
      }

      if (!this.primed && this.available >= this.primeThreshold) {
        this.primed = true;
      }
    };
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || output.length < 2) return true;

    const outL = output[0];
    const outR = output[1];
    const count = outL.length;

    if (!this.primed || this.available < count) {
      outL.fill(0);
      outR.fill(0);
      if (this.available === 0) {
        this.primed = false;
      }
      return true;
    }

    for (let i = 0; i < count; i++) {
      outL[i] = this.left[this.readIndex];
      outR[i] = this.right[this.readIndex];
      this.readIndex = (this.readIndex + 1) % this.capacity;
      this.available--;
    }

    return true;
  }
}

registerProcessor('pcm-ring-buffer', PCMRingBufferProcessor);
