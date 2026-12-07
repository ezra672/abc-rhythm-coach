// AudioWorklet: runs the onset detector on the microphone in the audio thread.
// Posts {type:'hit', time, peak} (time = AudioContext time the hit reached the input),
// {type:'level', level} about 30x a second, and raw audio chunks while recording.
import { OnsetDetector } from './onset-detector.js';

class MicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.det = new OnsetDetector(sampleRate);
    this.levelEvery = Math.round(sampleRate / 30);
    this.levelCount = 0; this.levelPeak = 0;
    this.recording = false; this.chunk = new Float32Array(16384); this.chunkPos = 0;
    this.port.onmessage = e => {
      const m = e.data;
      if (m.type === 'params') this.det.setParams(m.params);
      if (m.type === 'reset') this.det.reset();
      if (m.type === 'record') {
        if (!m.on && this.chunkPos) this.flush();
        this.recording = m.on;
      }
    };
  }

  flush() {
    this.port.postMessage({ type: 'audio', data: this.chunk.slice(0, this.chunkPos), startTime: this.chunkStart });
    this.chunkPos = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    this.det.process(ch, currentFrame, (frame, peak) =>
      this.port.postMessage({ type: 'hit', time: frame / sampleRate, peak }));

    for (let i = 0; i < ch.length; i++) { const a = Math.abs(ch[i]); if (a > this.levelPeak) this.levelPeak = a; }
    this.levelCount += ch.length;
    if (this.levelCount >= this.levelEvery) {
      this.port.postMessage({ type: 'level', level: this.levelPeak });
      this.levelCount = 0; this.levelPeak = 0;
    }

    if (this.recording) {
      if (this.chunkPos === 0) this.chunkStart = currentFrame / sampleRate;
      this.chunk.set(ch, this.chunkPos); this.chunkPos += ch.length;
      if (this.chunkPos + ch.length > this.chunk.length) this.flush();
    }
    return true;
  }
}

registerProcessor('mic-processor', MicProcessor);
