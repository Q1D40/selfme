const dictationRate = 16_000;
const frameSamples = dictationRate / 10;

class VoiceCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.resetPacket();
    this.weight = 0;
    this.sum = 0;
    this.finished = false;
    this.port.onmessage = ({ data }) => {
      if (data !== "finish" || this.finished) return;
      this.finished = true;
      this.sendPacket();
      this.port.postMessage({ type: "end" });
    };
  }

  resetPacket() {
    this.pcm = new DataView(new ArrayBuffer(frameSamples * 2));
    this.used = 0;
    this.power = 0;
  }

  sendPacket() {
    if (!this.used) return;
    const pcm = new Uint8Array(this.pcm.buffer, 0, this.used * 2);
    this.port.postMessage(
      {
        type: "audio",
        pcm,
        level: Math.min(1, Math.sqrt(this.power / this.used) * 5),
      },
      [pcm.buffer],
    );
    this.resetPacket();
  }

  process(inputs) {
    if (this.finished) return false;
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let mixed = 0;
      for (const channel of channels) mixed += channel[i];
      const sample = mixed / channels.length;
      let remaining = dictationRate;
      while (remaining > 0) {
        // Average the part of this input sample that falls inside each 16 kHz sample.
        const weight = Math.min(remaining, sampleRate - this.weight);
        this.weight += weight;
        this.sum += sample * weight;
        remaining -= weight;
        if (this.weight !== sampleRate) continue;
        const value = Math.max(-1, Math.min(1, this.sum / sampleRate));
        this.pcm.setInt16(
          this.used * 2,
          value * (value < 0 ? 0x8000 : 0x7fff),
          true,
        );
        this.used++;
        this.power += value * value;
        this.weight = 0;
        this.sum = 0;
        if (this.used === frameSamples) this.sendPacket();
      }
    }
    return true;
  }
}

registerProcessor("selfme-voice-capture", VoiceCaptureProcessor);
