// Results celebrations:
//   2 stars  -> a short jingle
//   3 stars  -> a fanfare and a cheering crowd, and a few fireworks videos
//   100%     -> the 100% sound and a whole sky of fireworks videos
// The teacher's own sounds and fireworks clips (songs/celebrations.json) are used once loaded;
// if a sound can't load, the built-in one below plays instead (no fireworks without the clips).

import { unzipFirst } from './audio-engine.js';

const NOTE = n => 440 * Math.pow(2, (n - 69) / 12); // MIDI note -> Hz

function out(ctx, gain = 0.6) {
  const g = ctx.createGain(); g.gain.value = gain;
  const comp = ctx.createDynamicsCompressor();
  g.connect(comp).connect(ctx.destination);
  return g;
}

// A bell-like note: sine + soft triangle an octave up, quick attack, ringing decay.
function bell(ctx, dest, freq, t, dur = 0.5, vol = 0.35) {
  for (const [type, mult, v] of [['sine', 1, 1], ['triangle', 2, 0.25], ['sine', 3, 0.08]]) {
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq * mult;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol * v, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest); o.start(t); o.stop(t + dur + 0.05);
  }
}

function noiseBuffer(ctx, seconds) {
  const b = ctx.createBuffer(1, Math.round(ctx.sampleRate * seconds), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

// 2 stars: a bright rising arpeggio that lands on a chord.
export function jingle(ctx, at = ctx.currentTime + 0.05) {
  const dest = out(ctx);
  [72, 76, 79, 84].forEach((n, i) => bell(ctx, dest, NOTE(n), at + i * 0.11, 0.45));
  [72, 76, 79, 84].forEach(n => bell(ctx, dest, NOTE(n), at + 0.5, 1.4, 0.22));
  return at + 1.9;
}

// 3 stars: a fanfare, then a crowd cheering (noise shaped into voices, claps and whistles).
export function cheer(ctx, at = ctx.currentTime + 0.05) {
  const dest = out(ctx, 0.7);
  // Fanfare: da-da-da-daaa
  [[67, 0, 0.18], [67, 0.14, 0.18], [67, 0.28, 0.18], [72, 0.42, 0.9]].forEach(([n, dt, d]) => {
    bell(ctx, dest, NOTE(n), at + dt, d + 0.3, 0.3);
    bell(ctx, dest, NOTE(n + 4), at + dt, d + 0.3, 0.16);
  });
  const t0 = at + 0.55, len = 3.6;
  const noise = noiseBuffer(ctx, len + 0.5);
  // Crowd "aah": several band-passed noise voices, each swelling at its own pace.
  for (let v = 0; v < 7; v++) {
    const src = ctx.createBufferSource(); src.buffer = noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
    bp.frequency.value = 500 + Math.random() * 1400; bp.Q.value = 2 + Math.random() * 3;
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t0);
    let t = t0;
    while (t < t0 + len) {
      const step = 0.12 + Math.random() * 0.25;
      const swell = Math.min(1, (t - t0) / 0.5) * Math.max(0, 1 - Math.max(0, t - t0 - len + 1.2) / 1.2);
      g.gain.linearRampToValueAtTime((0.25 + Math.random() * 0.35) * swell, t + step);
      t += step;
    }
    g.gain.linearRampToValueAtTime(0, t0 + len + 0.1);
    src.connect(bp).connect(g).connect(dest);
    src.start(t0, Math.random() * 0.4); src.stop(t0 + len + 0.2);
  }
  // Claps: short bright noise bursts at random times.
  for (let i = 0; i < 70; i++) {
    const t = t0 + Math.random() * (len - 0.8);
    const src = ctx.createBufferSource(); src.buffer = noise;
    const hp = ctx.createBiquadFilter(); hp.type = 'bandpass'; hp.frequency.value = 1500 + Math.random() * 1500; hp.Q.value = 1;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5 + Math.random() * 0.4, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    src.connect(hp).connect(g).connect(dest); src.start(t, Math.random() * len); src.stop(t + 0.06);
  }
  // A few whistles.
  for (let i = 0; i < 3; i++) {
    const t = t0 + 0.3 + i * 0.9 + Math.random() * 0.4;
    const o = ctx.createOscillator(); o.type = 'sine';
    const f = 2000 + Math.random() * 600;
    o.frequency.setValueAtTime(f, t); o.frequency.linearRampToValueAtTime(f * 1.25, t + 0.25);
    o.frequency.linearRampToValueAtTime(f * 0.9, t + 0.55);
    const g = ctx.createGain(); g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.08, t + 0.05); g.gain.linearRampToValueAtTime(0, t + 0.55);
    o.connect(g).connect(dest); o.start(t); o.stop(t + 0.6);
  }
  return t0 + len;
}

// ---------- the teacher's own files ----------
const assets = { sounds: {}, clips: {}, threeStars: [], hundred: [] };
let loading = null;

// Load the celebration files once. getBytes(kajabiPath, localPath) -> Promise<ArrayBuffer>.
export function loadCelebrations(ctx, getBytes) {
  if (loading) return loading;
  loading = (async () => {
    const cfg = await (await fetch('songs/celebrations.json')).json();
    assets.threeStars = cfg.three_stars || []; assets.hundred = cfg.hundred || [];
    const jobs = [];
    for (const [k, path] of Object.entries(cfg.sounds || {})) {
      jobs.push(getBytes(path, `media/celebrate-${k}.m4a`)
        .then(b => ctx.decodeAudioData(unzipFirst(b)))
        .then(buf => { assets.sounds[k] = buf; }));
    }
    for (const [n, path] of Object.entries(cfg.fireworks || {})) {
      jobs.push(getBytes(path, `media/fireworks-${n}.mp4`)
        .then(b => { assets.clips[n] = URL.createObjectURL(new Blob([unzipFirst(b)], { type: 'video/mp4' })); }));
    }
    await Promise.allSettled(jobs);   // whatever loaded is used; the rest falls back to built-in
  })().catch(() => {});
  return loading;
}

function playSound(ctx, buf, at = ctx.currentTime + 0.05) {
  const s = ctx.createBufferSource(); s.buffer = buf;
  s.connect(ctx.destination); s.start(at);
}

// Fireworks clips (fireworks on black) laid over the page with a "screen" blend, so only the
// bursts show. Each video sits straight on the page (not inside a container, which would blend
// only with itself and show the black); a separate layer below dims the page like a night sky.
const SPEED = 1.75;  // fireworks play faster than filmed, so they burst quickly

// When each clip's fireworks are on screen (clip seconds, measured from the files) and how busy it is.
const CLIP_POPS = { 1: [0.7, 5.6, 3], 2: [0.4, 4.9, 4], 3: [0.5, 6.8, 9], 4: [0.3, 4.9, 7],
                    5: [0.4, 4.9, 4], 6: [0.4, 4.9, 4], 7: [0.2, 4.9, 8] };

// One firework pop: a sharp bang with a low thump, then a sprinkle of crackles.
export function pop(ctx, at, pan, vol) {
  const out = ctx.createStereoPanner(); out.pan.value = pan; out.connect(ctx.destination);
  const len = Math.floor(ctx.sampleRate * 0.5), buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const bang = ctx.createBufferSource(); bang.buffer = buf;
  const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(2500 + Math.random() * 2500, at);
  lp.frequency.exponentialRampToValueAtTime(300, at + 0.35);
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, at); g.gain.exponentialRampToValueAtTime(0.001, at + 0.4);
  bang.connect(lp).connect(g).connect(out); bang.start(at); bang.stop(at + 0.45);
  const th = ctx.createOscillator(); th.frequency.setValueAtTime(110, at); th.frequency.exponentialRampToValueAtTime(40, at + 0.2);
  const tg = ctx.createGain(); tg.gain.setValueAtTime(vol * 0.9, at); tg.gain.exponentialRampToValueAtTime(0.001, at + 0.25);
  th.connect(tg).connect(out); th.start(at); th.stop(at + 0.3);
  const n = 4 + Math.floor(Math.random() * 8);
  for (let i = 0; i < n; i++) {
    const t = at + 0.25 + Math.random() * 0.9;
    const c = ctx.createBufferSource(); c.buffer = buf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3000 + Math.random() * 4000;
    const cg = ctx.createGain(); cg.gain.setValueAtTime(vol * (0.15 + Math.random() * 0.2), t); cg.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
    c.connect(hp).connect(cg).connect(out); c.start(t, Math.random() * 0.4, 0.04);
  }
}

// Pops for one clip, spread over the moments its fireworks are showing.
function clipPops(ctx, clipNo, pan, vol) {
  const [on, off, count] = CLIP_POPS[clipNo] || [0.4, 4.9, 4];
  const now = ctx.currentTime;
  for (let i = 0; i < count; i++) {
    const t = on + (off - on) * ((i + Math.random()) / count);   // even-ish, with a little randomness
    pop(ctx, now + t / SPEED, pan, vol * (0.6 + Math.random() * 0.4));
  }
}

// Each clip starts at a random moment between `delay` and `delay + window` seconds (the first one
// right at `delay`), so the bursts don't all go off together.
function videoFireworks(ctx, clips, { dim = 0.5, delay = 0.3, window = 1.5, spread = 0.28, popVol = 0.35 } = {}) {
  if (!clips.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  const sky = document.createElement('div');
  sky.className = 'fw-sky';
  document.body.appendChild(sky);
  requestAnimationFrame(() => { sky.style.opacity = dim; });
  const W = innerWidth, H = innerHeight;
  let end = 0;
  clips.forEach(({ n, url }, i) => {
    const v = document.createElement('video');
    v.className = 'fw-clip'; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    const scale = 0.75 + Math.random() * 0.5;
    const w = Math.max(W, H * 16 / 9) * scale, h = w * 9 / 16;
    const cx = W / 2 + (Math.random() * 2 - 1) * spread * W, cy = H / 2 + (Math.random() * 2 - 1) * spread * 0.6 * H;
    Object.assign(v.style, { width: w + 'px', height: h + 'px', left: (cx - w / 2) + 'px', top: (cy - h / 2) + 'px',
      transform: Math.random() < 0.5 ? 'scaleX(-1)' : 'none' });
    document.body.appendChild(v);
    const pan = Math.max(-0.8, Math.min(0.8, (cx / W) * 2 - 1));
    v.addEventListener('playing', () => clipPops(ctx, n, pan, popVol), { once: true });
    const start = (delay + (i === 0 ? 0 : Math.random() * window)) * 1000;
    v.defaultPlaybackRate = v.playbackRate = SPEED;
    setTimeout(() => { v.playbackRate = SPEED; v.play().catch(() => v.remove()); }, start);
    v.addEventListener('ended', () => v.remove());
    v.addEventListener('error', () => v.remove());
    end = Math.max(end, start + 6000);
  });
  // Clear the sky once the last clip is done (or after a safety limit).
  const t0 = performance.now();
  const check = setInterval(() => {
    if (!document.querySelector('video.fw-clip') || performance.now() > t0 + end) {
      clearInterval(check); document.querySelectorAll('video.fw-clip').forEach(v => v.remove());
      sky.style.opacity = 0; setTimeout(() => sky.remove(), 700);
    }
  }, 250);
  return true;
}

const shuffle = a => a.map(x => [Math.random(), x]).sort((p, q) => p[0] - q[0]).map(p => p[1]);
const clipsFor = list => list.filter(n => assets.clips[n]).map(n => ({ n, url: assets.clips[n] }));

// Pick the celebration for a result.
export function celebrate(ctx, percent, starCount) {
  if (!ctx) return;
  if (ctx.state !== 'running') ctx.resume();
  const S = assets.sounds;
  if (Math.round(percent) >= 100) {
    S['100'] ? playSound(ctx, S['100']) : cheer(ctx);
    videoFireworks(ctx, shuffle(clipsFor(assets.hundred)), { dim: 0.78, delay: 0.1, window: 2.2, popVol: 0.22 });
  } else if (starCount >= 3) {
    S['3'] ? playSound(ctx, S['3']) : cheer(ctx);
    videoFireworks(ctx, shuffle(clipsFor(assets.threeStars)), { dim: 0.7, delay: 0.4, window: 1.0, spread: 0.22, popVol: 0.35 });
  } else if (starCount === 2) {
    S['2'] ? playSound(ctx, S['2']) : jingle(ctx);
  }
}
