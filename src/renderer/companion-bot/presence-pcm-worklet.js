/* global AudioWorkletProcessor, registerProcessor */
// The AudioContext resamples to 16 kHz and the node downmixes the speaker
// channels to mono. Never route the system loopback back to the speakers.
class PresencePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(2560);
    this.offset = 0;
  }
  process(inputs) {
    const mono = inputs[0]?.[0];
    if (mono) for (const value of mono) {
      this.samples[this.offset++] = Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767));
      if (this.offset === this.samples.length) {
        this.port.postMessage(this.samples.buffer, [this.samples.buffer]);
        this.samples = new Int16Array(2560);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('presence-speaker-pcm', PresencePcmProcessor);
