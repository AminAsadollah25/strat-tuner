/* Audio-thread tap: batches microphone samples and hands them to the page. */
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    // Exactly one analyser hop, including the input decimation at 88/96 kHz.
    this.size = 768 * Math.max(1, Math.round(sampleRate / 48000));
    this.buf = new Float32Array(this.size);
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) {
        this.port.postMessage(this.buf, [this.buf.buffer]);
        this.buf = new Float32Array(this.size); this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
