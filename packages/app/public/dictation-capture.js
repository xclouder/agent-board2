class DictationCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(3200);
    this.offset = 0;
    this.finished = false;
    this.port.onmessage = () => {
      this.finished = true;
      this.flush();
      this.port.postMessage({ done: true });
    };
  }

  flush() {
    if (!this.offset) return;
    const audio = this.samples.slice(0, this.offset);
    this.offset = 0;
    const levels = [];
    for (let offset = 0; offset < audio.length; offset += 800) {
      const end = Math.min(offset + 800, audio.length);
      let energy = 0;
      let peak = 0;
      for (let i = offset; i < end; i++) {
        const amplitude = Math.abs(audio[i] / 32768);
        energy += amplitude ** 2;
        peak = Math.max(peak, amplitude);
      }
      levels.push({ rms: Math.sqrt(energy / (end - offset)), peak });
    }
    this.port.postMessage({ pcm: audio.buffer, levels }, [audio.buffer]);
  }

  process(inputs) {
    if (this.finished) return false;
    for (const sample of inputs[0]?.[0] ?? []) {
      this.samples[this.offset++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.offset === this.samples.length) this.flush();
    }
    return true;
  }
}

registerProcessor("agentboard-dictation", DictationCapture);
