// Audio engine: one AudioContext is the master clock for everything.
// - The song's audio is decoded and played through the AudioContext (the video is muted
//   and follows this clock), so song time is exact.
// - The microphone goes into an AudioWorklet that timestamps each hit in the same clock.
// - Calibration clicks are played through the same output path as the song, so the
//   measured delay (speakers/headphones + microphone) applies to the song too.
//
// Test mode (sim): instead of the microphone, the song/clicks are fed (delayed) into the
// detector, imitating a perfect player. Lets the whole chain be checked without drums.

export class AudioEngine {
  constructor() {
    this.ctx = null; this.node = null; this.stream = null;
    this.hitListeners = new Set(); this.levelListeners = new Set();
    this.recChunks = []; this.source = null;
  }

  get ready() { return !!this.node; }

  async init({ sim = false, simDelayMs = 60, deviceId = null, detector = {} } = {}) {
    if (!this.ctx) this.ctx = new AudioContext({ latencyHint: 'interactive' });
    if (this.ctx.state !== 'running') await this.ctx.resume();
    if (!this.node) {
      await this.ctx.audioWorklet.addModule(new URL('./mic-worklet.js', import.meta.url));
      this.node = new AudioWorkletNode(this.ctx, 'mic-processor', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      const mute = this.ctx.createGain(); mute.gain.value = 0;
      this.node.connect(mute).connect(this.ctx.destination); // keeps the worklet running
      this.node.port.onmessage = e => this.onMessage(e.data);
      this.clickHi = this.makeClick(1800); this.clickLo = this.makeClick(1100);
    }
    this.sim = sim;
    if (sim) {
      if (!this.simDelay) {
        this.simDelay = this.ctx.createDelay(1); this.simDelay.delayTime.value = simDelayMs / 1000;
        this.simDelay.connect(this.node);
      }
    } else {
      await this.openMic(deviceId);
    }
    this.setDetector(detector);
  }

  async openMic(deviceId) {
    if (this.stream) { this.stream.getTracks().forEach(t => t.stop()); this.micSource?.disconnect(); }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        channelCount: 1,
      },
    });
    this.micSource = this.ctx.createMediaStreamSource(this.stream);
    this.micSource.connect(this.node);
    this.deviceLabel = this.stream.getAudioTracks()[0]?.label || 'Microphone';
  }

  async listInputs() {
    const devs = await navigator.mediaDevices.enumerateDevices();
    return devs.filter(d => d.kind === 'audioinput');
  }

  setDetector(params) { this.node?.port.postMessage({ type: 'params', params }); }

  onMessage(m) {
    if (m.type === 'hit') this.hitListeners.forEach(f => f(m));
    else if (m.type === 'level') this.levelListeners.forEach(f => f(m.level));
    else if (m.type === 'audio') this.recChunks.push(m);
  }
  onHit(f) { this.hitListeners.add(f); return () => this.hitListeners.delete(f); }
  onLevel(f) { this.levelListeners.add(f); return () => this.levelListeners.delete(f); }

  now() { return this.ctx.currentTime; }

  // Context time of the sound reaching the listener's ears right now.
  audibleTime() {
    const ts = this.ctx.getOutputTimestamp?.();
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) {
      return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    }
    return this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
  }

  makeClick(freq) {
    const sr = this.ctx.sampleRate, n = Math.round(sr * 0.05);
    const b = this.ctx.createBuffer(1, n, sr), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      d[i] = 0.9 * Math.exp(-t * 90) * (Math.sin(2 * Math.PI * freq * t) + 0.3 * (Math.random() * 2 - 1));
    }
    return b;
  }

  // Schedule clicks at context times. accent(i) -> true for the high click.
  playClicks(times, accent = () => false, gain = 0.8) {
    const g = this.ctx.createGain(); g.gain.value = gain;
    g.connect(this.ctx.destination);
    if (this.sim) g.connect(this.simDelay);
    for (let i = 0; i < times.length; i++) {
      const s = this.ctx.createBufferSource();
      s.buffer = accent(i) ? this.clickHi : this.clickLo;
      s.connect(g); s.start(times[i]);
    }
  }

  async loadAudio(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not load ${url}`);
    return await this.ctx.decodeAudioData(await res.arrayBuffer());
  }

  // Load a video file once: its decoded audio (played by the engine, the clock) and a
  // local URL for the <video> element (which stays muted and follows the clock).
  async loadMedia(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Could not load ${url}`);
    return this.decodeMedia(await res.arrayBuffer());
  }
  async decodeMedia(bytes) {
    bytes = unzipFirst(bytes);
    const videoUrl = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
    const buffer = await this.ctx.decodeAudioData(bytes.slice(0));
    return { buffer, videoUrl };
  }

  // Play buffer from `from` to `to` seconds, starting at context time `at`.
  // Returns songStart: the context time that corresponds to song time 0.
  // In test mode, `simBuffer` (e.g. the drums-only track) is what the "perfect player" hears,
  // so levels without drums in the audio can still be tested.
  playSong(buffer, from, to, at, volume = 1, simBuffer = null) {
    this.stopSong();
    const s = this.ctx.createBufferSource(); s.buffer = buffer;
    const g = this.ctx.createGain(); g.gain.value = volume;
    s.connect(g).connect(this.ctx.destination);
    if (this.sim && !simBuffer) s.connect(this.simDelay);
    s.start(at, from, Math.max(0, to - from));
    this.source = s;
    if (this.sim && simBuffer) {
      const d = this.ctx.createBufferSource(); d.buffer = simBuffer;
      d.connect(this.simDelay); d.start(at, from, Math.max(0, to - from));
      this.simSource = d;
    }
    return at - from;
  }

  stopSong() {
    for (const k of ['source', 'simSource']) {
      const s = this[k];
      if (s) { try { s.stop(); } catch {} s.disconnect(); this[k] = null; }
    }
  }

  startRecording() { this.recChunks = []; this.node?.port.postMessage({ type: 'record', on: true }); }
  stopRecording() { this.node?.port.postMessage({ type: 'record', on: false }); }

  // Recorded microphone audio as a WAV Blob (16-bit mono), plus its start time.
  recordingWav() {
    const chunks = this.recChunks;
    if (!chunks.length) return null;
    const total = chunks.reduce((a, c) => a + c.data.length, 0);
    const sr = this.ctx.sampleRate;
    const buf = new ArrayBuffer(44 + total * 2), v = new DataView(buf);
    const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + total * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    w(36, 'data'); v.setUint32(40, total * 2, true);
    let o = 44;
    for (const c of chunks) for (let i = 0; i < c.data.length; i++, o += 2) {
      v.setInt16(o, Math.max(-1, Math.min(1, c.data[i])) * 32767, true);
    }
    return { blob: new Blob([buf], { type: 'audio/wav' }), startTime: chunks[0].startTime };
  }
}

// Kajabi only accepts some file types in its Media Library, so song videos may be uploaded
// inside an uncompressed ZIP (made with `zip -0`). Returns the first file's bytes, or the input
// unchanged if it is not a ZIP.
export function unzipFirst(buf) {
  const v = new DataView(buf);
  if (buf.byteLength < 30 || v.getUint32(0, true) !== 0x04034b50) return buf;
  if (v.getUint16(8, true) !== 0) throw new Error('Song ZIP must be uncompressed (zip -0)');
  let size = v.getUint32(18, true);
  const start = 30 + v.getUint16(26, true) + v.getUint16(28, true);
  if (!size) size = buf.byteLength - start; // size kept in a trailing descriptor: take the rest
  return buf.slice(start, start + size);
}
