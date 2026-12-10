// Results celebrations:
//   2 stars  -> a short jingle
//   3 stars  -> a fanfare and a cheering crowd, and a few fireworks videos
//   100%     -> the 100% sound and a whole sky of fireworks videos
// The teacher's own sounds and fireworks clips (songs/celebrations.json) are used once loaded;
// until then, or if they can't load, the built-in sounds and drawn fireworks below are used.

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

// 100%: fireworks drawn over the page, with a whoosh before each burst and a bang.
export function fireworks(ctx, { bursts = 9, sound = true } = {}) {
  const cv = document.createElement('canvas');
  cv.className = 'fireworks';
  document.body.appendChild(cv);
  const dpr = window.devicePixelRatio || 1;
  const W = cv.width = innerWidth * dpr, H = cv.height = innerHeight * dpr;
  const g = cv.getContext('2d');
  const colours = ['#1f7ae0', '#e0352b', '#2fa84f', '#f28a00', '#f2b400', '#b44be0'];
  const parts = [];
  const start = performance.now();
  const plan = Array.from({ length: bursts }, (_, i) => ({
    at: 200 + i * 380 + Math.random() * 200,
    x: W * (0.15 + Math.random() * 0.7), y: H * (0.15 + Math.random() * 0.35),
    c: colours[i % colours.length], done: false,
  }));
  const dest = sound && ctx ? out(ctx, 0.5) : null;
  const noise = dest ? noiseBuffer(ctx, 1.2) : null;
  if (dest) for (const b of plan) {
    const tb = ctx.currentTime + b.at / 1000;
    // whoosh up
    const w = ctx.createBufferSource(); w.buffer = noise;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 4;
    bp.frequency.setValueAtTime(600, tb - 0.35); bp.frequency.exponentialRampToValueAtTime(3000, tb);
    const wg = ctx.createGain(); wg.gain.setValueAtTime(0, tb - 0.35); wg.gain.linearRampToValueAtTime(0.12, tb - 0.05); wg.gain.linearRampToValueAtTime(0, tb);
    w.connect(bp).connect(wg).connect(dest); w.start(Math.max(ctx.currentTime, tb - 0.35)); w.stop(tb + 0.05);
    // bang + crackle
    const bang = ctx.createBufferSource(); bang.buffer = noise;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
    const bg = ctx.createGain(); bg.gain.setValueAtTime(0.9, tb); bg.gain.exponentialRampToValueAtTime(0.001, tb + 0.6);
    bang.connect(lp).connect(bg).connect(dest); bang.start(tb); bang.stop(tb + 0.7);
    for (let k = 0; k < 8; k++) {
      const tc = tb + 0.15 + Math.random() * 0.6;
      const c = ctx.createBufferSource(); c.buffer = noise;
      const cg = ctx.createGain(); cg.gain.setValueAtTime(0.25, tc); cg.gain.exponentialRampToValueAtTime(0.001, tc + 0.03);
      c.connect(cg).connect(dest); c.start(tc, Math.random()); c.stop(tc + 0.04);
    }
  }
  const frame = now => {
    const t = now - start;
    for (const b of plan) if (!b.done && t >= b.at) {
      b.done = true;
      for (let i = 0; i < 110; i++) {
        const a = Math.random() * Math.PI * 2, s = (2 + Math.random() * 5) * dpr;
        parts.push({ x: b.x, y: b.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, r: (3 + Math.random() * 2.5) * dpr, c: Math.random() < 0.8 ? b.c : '#f2b400' });
      }
    }
    g.clearRect(0, 0, W, H);
    for (const p of parts) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.06 * dpr; p.vx *= 0.985; p.vy *= 0.985; p.life -= 0.01;
      if (p.life <= 0) continue;
      g.globalAlpha = Math.max(0, p.life); g.fillStyle = p.c;
      g.beginPath(); g.arc(p.x, p.y, p.r * (0.5 + 0.5 * p.life), 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    const lastBurst = plan[plan.length - 1].at;
    if (t < lastBurst + 2200) requestAnimationFrame(frame); else cv.remove();
  };
  requestAnimationFrame(frame);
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
function videoFireworks(urls, { dim = 0.5, spacing = 0.6, delay = 0.3, spread = 0.28 } = {}) {
  if (!urls.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  const sky = document.createElement('div');
  sky.className = 'fw-sky';
  document.body.appendChild(sky);
  requestAnimationFrame(() => { sky.style.opacity = dim; });
  const W = innerWidth, H = innerHeight;
  let end = 0;
  urls.forEach((url, i) => {
    const v = document.createElement('video');
    v.className = 'fw-clip'; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
    const scale = 0.75 + Math.random() * 0.5;
    const w = Math.max(W, H * 16 / 9) * scale, h = w * 9 / 16;
    const cx = W / 2 + (Math.random() * 2 - 1) * spread * W, cy = H / 2 + (Math.random() * 2 - 1) * spread * 0.6 * H;
    Object.assign(v.style, { width: w + 'px', height: h + 'px', left: (cx - w / 2) + 'px', top: (cy - h / 2) + 'px',
      transform: Math.random() < 0.5 ? 'scaleX(-1)' : 'none' });
    document.body.appendChild(v);
    const start = (delay + i * spacing) * 1000;
    setTimeout(() => v.play().catch(() => v.remove()), start);
    v.addEventListener('ended', () => v.remove());
    v.addEventListener('error', () => v.remove());
    end = Math.max(end, start + 9000);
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
const clipsFor = list => list.map(n => assets.clips[n]).filter(Boolean);

// Pick the celebration for a result.
export function celebrate(ctx, percent, starCount) {
  if (!ctx) return;
  if (ctx.state !== 'running') ctx.resume();
  const S = assets.sounds;
  if (Math.round(percent) >= 100) {
    S['100'] ? playSound(ctx, S['100']) : cheer(ctx);
    if (!videoFireworks(shuffle(clipsFor(assets.hundred)), { dim: 0.78, spacing: 0.45, delay: 0.1 })) fireworks(ctx, { sound: !S['100'] });
  } else if (starCount >= 3) {
    S['3'] ? playSound(ctx, S['3']) : cheer(ctx);
    videoFireworks(clipsFor(assets.threeStars), { dim: 0.7, spacing: 0.9, delay: 0.5, spread: 0.22 });
  } else if (starCount === 2) {
    S['2'] ? playSound(ctx, S['2']) : jingle(ctx);
  }
}
