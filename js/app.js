import { AudioEngine } from './audio-engine.js';
import { DEFAULT_DETECTOR, sensitivityToThreshold } from './onset-detector.js';
import { celebrate, loadCelebrations } from './celebrate.js';
import { DEFAULT_WINDOWS, buildNotes, minNoteGap, scoreRun, LiveJudge, stars, cheerText, timingTip } from './scoring.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const SIM = params.has('sim');
// Which songs this page may show, e.g. ?songs=overdrive,mirror (one Kajabi lesson = one list).
// Without it, every song is listed.
const ALLOWED = params.get('songs') ? params.get('songs').split(',').map(s => s.trim().toLowerCase()).filter(Boolean) : null;
// Or ?lesson=3: the songs of that lesson (from songs/index.json).
const LESSON = params.get('lesson') ? Number(params.get('lesson')) : null;
// ?upto=N: every song from Lesson 1 to Lesson N, with the lesson picker first (e.g. a later lesson's review page).
const UPTO = params.get('upto') ? Number(params.get('upto')) : null;

// Levels. A and B show the video, the dots and live feedback; C and D only the video
// (a plain picture), with the score at the end.
const LEVELS = {
  A: { name: 'Drums only', desc: 'Drums only, with the video and dots', cues: true },
  B: { name: 'Full song', desc: 'Full song, with the video and dots', cues: true },
  C: { name: 'Full song, no help', desc: 'Full song, no dots or live score', cues: false },
  D: { name: 'No drums', desc: 'Song without drums - you are the drummer', cues: false },
};
// Exercises (kind "exercise", e.g. Lesson 7 Fill 1): the teacher plays once, then the student plays once.
// Their levels are speeds. The dots and the scoring are only for the student's turns, never the teacher's.
const isExercise = meta => meta.kind === 'exercise';
const SPEED_NAMES = { 80: 'Get Started', 100: 'Warming Up', 120: 'Turbo Mode', 140: 'Blazing Fast', 160: 'Final Boss Mode' };
const levelInfo = (meta, k) => isExercise(meta)
  ? { short: SPEED_NAMES[k] || `${k} BPM`, name: SPEED_NAMES[k] || `${k} BPM`, badge: Object.keys(meta.levels).indexOf(k) + 1, desc: `${k} BPM: listen first, then play it back when the dots come`, cues: true }
  : { ...LEVELS[k], short: `Level ${k}`, badge: k, desc: `Level ${k}: ${LEVELS[k].desc}` };
const LANE_HINT = $('lane-hint').textContent;
const engine = new AudioEngine();
// Embedded in a Kajabi page: song videos are files in the Kajabi Media Library, which only
// abcdrum.com pages may load, so the host page fetches them and hands them over (see embed code).
const EMBEDDED = window.parent !== window;
const HOST_ORIGINS = ['https://www.abcdrum.com', 'https://abcdrum.com'];
const pending = new Map();
let reqId = 0;
window.addEventListener('message', e => {
  if (e.source !== window.parent || !HOST_ORIGINS.includes(e.origin) || e.data?.type !== 'abc-rhythm-file') return;
  const p = pending.get(e.data.id); if (!p) return;
  pending.delete(e.data.id);
  e.data.ok ? p.resolve(e.data.bytes) : p.reject(new Error(e.data.error || 'Could not load the song'));
});
const fetchFromHost = path => new Promise((resolve, reject) => {
  const id = ++reqId;
  pending.set(id, { resolve, reject });
  window.parent.postMessage({ type: 'abc-rhythm-fetch', id, path }, '*');
  setTimeout(() => { if (pending.delete(id)) reject(new Error('The page did not send the song')); }, 60000);
});
// Levels this device can play: on a Kajabi page, the ones uploaded to Kajabi; elsewhere, local files.
const levelsOf = meta => Object.keys(meta.levels || {}).filter(k => EMBEDDED ? meta.files?.[k] : true);
window.rc = { engine, celebrate: (pct, st) => celebrate(engine.ctx, pct, st) }; // handy for debugging in the console

// ---------- settings ----------
const STORE = 'abcdrum.rhythm.v1';
const defaults = () => ({ sensitivity: DEFAULT_DETECTOR.sensitivity, sensScale2: true, latencyMs: null, deviceId: null, phonesOk: null, drumOk: null, windows: { ...DEFAULT_WINDOWS }, best: {} });
const stored = JSON.parse(localStorage.getItem(SIM ? STORE + '.sim' : STORE) || '{}');
let settings = { ...defaults(), ...stored };
const save = () => localStorage.setItem(SIM ? STORE + '.sim' : STORE, JSON.stringify(settings));
// Devices that saved the first defaults (40/80/150 ms) move to the current ones; custom values stay.
if (settings.windows && settings.windows.perfect === 40 && settings.windows.good === 80 && settings.windows.ok === 150) {
  settings.windows = { ...DEFAULT_WINDOWS }; save();
}
// Saved sensitivity from before the slider scale changed (Dec 2026: bottom end now -12 dBFS, was -20).
// Convert it so it stays just as sensitive. Very old devices still on the first default (50) get the old default (30) first.
if (stored.sensitivity != null && !stored.sensScale2) {
  const old = stored.sensitivity === 50 && !stored.sensMigrated ? 30 : stored.sensitivity;
  settings.sensitivity = Math.round((8 + 0.4 * old) / 0.48);
  settings.sensScale2 = true; save();
}

const COLOURS = { blue: '#1f7ae0', red: '#e0352b', green: '#2fa84f', orange: '#f28a00' };
const GRADE_COLOURS = { perfect: '#2fa84f', good: '#1f7ae0', ok: '#f28a00', miss: '#e0352b', extra: '#7a7f8c' };

// ---------- navigation ----------
function show(id) {
  document.querySelectorAll('.screen').forEach(s => (s.hidden = s.id !== id));
  if (id !== 'play') stopRun(false);
  if (id !== 'results') stopReview();
  if (id !== 'setup') setupNotice('');
  if (id === 'home') renderHome();
  if (id === 'setup') renderSetup();
  window.scrollTo(0, 0);
}
document.addEventListener('click', e => {
  const go = e.target.closest('[data-go]');
  if (!go) return;
  // On a one-song page, "home" (logo, setup Done) means back to that song.
  if (go.dataset.go === 'home' && document.documentElement.classList.contains('single-song')) return openSong(songIndex[0]);
  show(go.dataset.go);
});

function renderChip() {
  const chip = $('setup-chip');
  if (settings.latencyMs != null) {
    chip.textContent = `Mic set up · delay ${Math.round(settings.latencyMs)} ms`;
    chip.className = 'chip ok';
  } else {
    chip.textContent = 'Set up microphone';
    chip.className = 'chip warn';
  }
}

// ---------- engine ----------
async function ensureEngine() {
  if (!engine.ctx) engine.ctx = new AudioContext({ latencyHint: 'interactive' });
  if (!engine.ready || (!SIM && !engine.stream)) {
    await engine.init({ sim: SIM, deviceId: settings.deviceId, detector: { sensitivity: settings.sensitivity } });
  } else if (engine.ctx.state !== 'running') {
    await engine.ctx.resume();
  }
}
const setRefractory = ms => engine.setDetector({ sensitivity: settings.sensitivity, refractoryMs: ms });

// ---------- home ----------
let songIndex = [];
let homeLesson = null; // the lesson picked on the home screen (when the app shows every lesson)
$('btn-lessons').onclick = () => { homeLesson = null; renderHome(); window.scrollTo(0, 0); };
const lessonsOf = list => [...new Set(list.map(s => s.lesson))].sort((a, b) => a - b);

// With songs from several lessons, students pick a lesson first, then one of its songs.
function renderLessons(list) {
  $('home-title').textContent = 'Pick your lesson';
  $('btn-lessons').hidden = true;
  list.innerHTML = '';
  for (const n of lessonsOf(songIndex)) {
    const songs = songIndex.filter(s => s.lesson === n);
    const b = document.createElement('button');
    b.className = 'song';
    b.innerHTML = `
      <div class="song-art lesson-art"><b>${n}</b></div>
      <div class="song-info"><h3>Lesson ${n}</h3><p>${songs.map(s => s.title).join(' · ')}</p>
        <div class="song-meta"><span class="tag">${songs.length} song${songs.length > 1 ? 's' : ''}</span></div></div>`;
    b.onclick = () => { homeLesson = n; renderHome(); window.scrollTo(0, 0); };
    list.appendChild(b);
  }
}

async function renderHome() {
  renderChip();
  if (!songIndex.length) {
    songIndex = await (await fetch('songs/index.json')).json();
    songIndex = songIndex.filter(s => levelsOf(s).length);
    if (ALLOWED) songIndex = songIndex.filter(s => ALLOWED.includes(s.id) && s.available);
    if (LESSON != null) songIndex = songIndex.filter(s => s.lesson === LESSON && s.available);
    if (UPTO != null) songIndex = songIndex.filter(s => s.lesson <= UPTO && s.available);
  }
  const list = $('song-list');
  const pickLesson = LESSON == null && !ALLOWED && lessonsOf(songIndex).length > 1;
  if (pickLesson && homeLesson == null) return renderLessons(list);
  const shown = pickLesson ? songIndex.filter(s => s.lesson === homeLesson) : songIndex;
  const lessonNo = LESSON ?? (pickLesson ? homeLesson : null);
  $('home-title').textContent = lessonNo != null ? `Lesson ${lessonNo} songs` : 'Pick a song';
  $('btn-lessons').hidden = !pickLesson;
  list.innerHTML = shown.length ? '' : '<p class="hint">No songs here yet.</p>';
  for (const s of shown) {
    const b = document.createElement('button');
    b.className = 'song'; b.disabled = !s.available;
    const lv = levelsOf(s);
    const tags = lv.map(k => {
      const best = settings.best[`${s.id}:${k}`];
      return `<span class="tag${best != null ? ' best' : ''}">${levelInfo(s, k).short}${best != null ? ` · ${Math.round(best)}%` : ''}</span>`;
    }).join('');
    b.innerHTML = `
      <div class="song-art"><i class="c-blue"></i><i class="c-red"></i><i class="c-green"></i><i class="c-orange"></i></div>
      <div class="song-info"><h3>${s.title}</h3><p>${s.subtitle}</p>
        <div class="song-meta">${s.available ? tags : '<span class="tag">Coming soon</span>'}</div></div>`;
    b.onclick = () => openSong(s);
    list.appendChild(b);
  }
}

// ---------- microphone problems ----------
// Plain-language reason the microphone could not be opened. Some in-app browsers
// (e.g. the Kajabi phone app) don't give embedded pages the microphone at all.
const OPEN_IN_BROWSER = 'If you are using the Kajabi app, open this lesson in Safari or Chrome instead (log in there with the same account).';
function micProblem(err) {
  const name = err && err.name;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
    return 'Beat Buddy can\u2019t use the microphone here. ' + OPEN_IN_BROWSER;
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'The microphone was blocked. Allow the microphone for this page and try again. ' + OPEN_IN_BROWSER;
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return 'No microphone was found. Check that your device has a microphone turned on, then try again.';
  if (name === 'NotReadableError' || name === 'AbortError')
    return 'Another app is using the microphone. Close it and try again.';
  return 'Could not open the microphone (' + ((err && (err.message || name)) || 'unknown error') + '). ' + OPEN_IN_BROWSER;
}
function setupNotice(text, bad) {
  const n = $('setup-notice');
  n.hidden = !text; n.textContent = text || ''; n.classList.toggle('bad', !!bad);
}
// Opens the microphone; on failure shows why (in the step's result line and at the top of setup).
async function openMicOr(resultId) {
  try { await ensureEngine(); setupNotice(''); return true; }
  catch (err) {
    console.warn('microphone', err);
    const msg = micProblem(err);
    if (resultId) setResult(resultId, false, msg);
    show('setup'); setupNotice(msg, true);
    $('setup-notice').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return false;
  }
}

// ---------- setup ----------
let unLevel = null, unFlash = null;
function renderSetup() {
  $('sens').value = settings.sensitivity; $('sens-val').textContent = settings.sensitivity;
  $('latency').value = settings.latencyMs != null ? Math.round(settings.latencyMs) : '';
  $('w-perfect').value = settings.windows.perfect; $('w-good').value = settings.windows.good; $('w-ok').value = settings.windows.ok;
  $('step-mic').classList.toggle('done', engine.ready);
  $('step-phones').classList.toggle('done', settings.phonesOk === true);
  $('step-cal').classList.toggle('done', settings.latencyMs != null);
  $('step-drum').classList.toggle('done', settings.drumOk === true);
  if (settings.phonesOk != null) setResult('phones-result', settings.phonesOk, settings.phonesOk ? 'Passed - the microphone can’t hear your headphones.' : 'The microphone heard the clicks. Use headphones and try again.');
  if (settings.latencyMs != null && !$('cal-result').textContent) setResult('cal-result', true, `Saved device delay: ${Math.round(settings.latencyMs)} ms.`);
  if (engine.ready) showMicControls();
  if (SIM) { $('btn-mic').textContent = 'Start test mode'; }
  if (settings.drumOk != null) setResult('drum-result', settings.drumOk, settings.drumOk ? 'Passed - all 8 hits counted.' : 'Not passed yet - try the drum check again.');
}
function setResult(id, ok, text) { const el = $(id); el.textContent = text; el.className = 'result ' + (ok ? 'good' : 'bad'); }

$('btn-mic').onclick = async () => {
  if (!(await openMicOr(null))) return;
  showMicControls();
  $('step-mic').classList.add('done');
};

async function showMicControls() {
  $('btn-mic').hidden = true; $('mic-controls').hidden = false;
  const sel = $('mic-select');
  if (SIM) { sel.innerHTML = '<option>Test mode (song audio)</option>'; sel.disabled = true; }
  else {
    const inputs = await engine.listInputs();
    sel.innerHTML = inputs.map(d => `<option value="${d.deviceId}">${d.label || 'Microphone'}</option>`).join('');
    const cur = engine.stream?.getAudioTracks()[0]?.getSettings().deviceId;
    if (cur) sel.value = cur;
  }
  updateThresholdMarker();
  if (!unLevel) unLevel = engine.onLevel(l => {
    const db = 20 * Math.log10(l + 1e-9);
    $('meter-fill').style.width = Math.max(0, Math.min(100, (db + 60) / 60 * 100)) + '%';
  });
  if (!unFlash) {
    let n = 0;
    unFlash = engine.onHit(() => {
      const f = $('hit-flash'); f.textContent = ++n; f.classList.add('on');
      setTimeout(() => f.classList.remove('on'), 90);
    });
  }
}
function updateThresholdMarker() {
  const db = 20 * Math.log10(sensitivityToThreshold(settings.sensitivity));
  $('meter-thresh').style.left = ((db + 60) / 60 * 100) + '%';
}

$('mic-select').onchange = async e => {
  settings.deviceId = e.target.value; settings.latencyMs = null; save();
  await engine.openMic(settings.deviceId);
  $('cal-result').textContent = 'Microphone changed - please redo the mic setup.';
  renderChip();
};
$('sens').oninput = e => {
  settings.sensitivity = Number(e.target.value); $('sens-val').textContent = settings.sensitivity; save();
  engine.setDetector({ sensitivity: settings.sensitivity }); updateThresholdMarker();
};
$('latency').onchange = e => { settings.latencyMs = e.target.value === '' ? null : Number(e.target.value); save(); renderChip(); };
for (const k of ['perfect', 'good', 'ok']) {
  $('w-' + k).onchange = e => { settings.windows[k] = Number(e.target.value); save(); };
}
$('btn-reset').onclick = () => {
  settings.windows = { ...DEFAULT_WINDOWS }; settings.sensitivity = DEFAULT_DETECTOR.sensitivity; save();
  engine.setDetector({ sensitivity: settings.sensitivity }); renderSetup(); updateThresholdMarker();
};

// Collect hits between now and `until` (context time).
function collectHits(untilCtx) {
  return new Promise(resolve => {
    const hits = [];
    const off = engine.onHit(h => hits.push(h));
    const wait = () => engine.now() >= untilCtx ? (off(), resolve(hits)) : setTimeout(wait, 50);
    wait();
  });
}

// Drum check: the student hits 8 times; we count what the microphone heard.
$('btn-drum').onclick = async () => {
  if (!(await openMicOr('drum-result'))) return;
  const btn = $('btn-drum'), box = $('drum-count'), WANT = 8;
  btn.disabled = true; btn.textContent = 'Hit your drum 8 times...';
  $('drum-result').textContent = '';
  setRefractory(100);
  let n = 0, lastAt = 0;
  box.textContent = '0';
  const off = engine.onHit(() => {
    n++; lastAt = engine.now(); box.textContent = n; box.classList.add('on');
    setTimeout(() => box.classList.remove('on'), 90);
  });
  const start = engine.now();
  // Stop 1.5 s after the 8th hit (to catch double counts), or after 15 s.
  await new Promise(res => {
    const tick = () => {
      const t = engine.now();
      if ((n >= WANT && t - lastAt > 1.5) || t - start > 15) return res();
      setTimeout(tick, 100);
    };
    tick();
  });
  off();
  settings.drumOk = n === WANT; save();
  setResult('drum-result', settings.drumOk, n === WANT ? 'Counted all 8 hits - you\u2019re ready to play!'
    : n < WANT ? `Only heard ${n} of 8 hits. Turn the sensitivity up (step 2) and try again.`
    : `Counted ${n} hits for 8 - some hits counted twice. Turn the sensitivity down (step 2) and try again.`);
  $('step-drum').classList.toggle('done', settings.drumOk);
  btn.disabled = false; btn.textContent = 'Redo drum check';
};

$('btn-phones').onclick = async () => {
  if (!(await openMicOr('phones-result'))) return;
  if (SIM) { settings.phonesOk = true; save(); setResult('phones-result', true, 'Skipped in test mode.'); return; }
  const btn = $('btn-phones'); btn.disabled = true; btn.textContent = 'Listening - stay still...';
  setRefractory(150);
  const t0 = engine.now() + 0.4, clicks = Array.from({ length: 6 }, (_, i) => t0 + i * 0.5);
  engine.playClicks(clicks, () => true, 1.0);
  const hits = await collectHits(t0 + 3.4);
  const heard = clicks.filter(c => hits.some(h => h.time >= c && h.time <= c + 0.35)).length;
  settings.phonesOk = heard < 3; save();
  setResult('phones-result', settings.phonesOk, settings.phonesOk
    ? 'Passed - the microphone can’t hear your headphones.'
    : `The microphone heard ${heard} of 6 clicks, so it can probably hear the song too. Use headphones (or turn them down a little) and run the check again.`);
  $('step-phones').classList.toggle('done', settings.phonesOk);
  btn.disabled = false; btn.textContent = 'Run check again';
};

$('btn-cal').onclick = async () => {
  if (!(await openMicOr('cal-result'))) return;
  const btn = $('btn-cal'); btn.disabled = true; btn.textContent = 'Listening... stay quiet';
  setRefractory(150);
  const COUNT = 0, PLAY = 12, gap = 0.75; // the microphone hears the clicks from the speakers
  const beats = $('cal-beats');
  beats.innerHTML = Array.from({ length: COUNT + PLAY }, (_, i) => `<span class="${i < COUNT ? 'count' : ''}"></span>`).join('');
  const t0 = engine.now() + 0.8;
  const clicks = Array.from({ length: COUNT + PLAY }, (_, i) => t0 + i * gap);
  engine.playClicks(clicks, i => i < COUNT);
  const dots = [...beats.children];
  const anim = () => {
    const a = engine.audibleTime();
    dots.forEach((d, i) => d.classList.toggle('now', a >= clicks[i] && a < clicks[i] + 0.2));
    if (a < clicks[clicks.length - 1] + 0.5) requestAnimationFrame(anim);
  };
  requestAnimationFrame(anim);
  const hits = await collectHits(clicks[clicks.length - 1] + 0.6);

  const offsets = [];
  clicks.slice(COUNT).forEach((c, i) => {
    const cand = hits.filter(h => h.time >= c - 0.2 && h.time <= c + 0.45);
    if (!cand.length) return;
    const best = cand.reduce((a, b) => (Math.abs(b.time - c - 0.05) < Math.abs(a.time - c - 0.05) ? b : a));
    offsets.push((best.time - c) * 1000);
    dots[COUNT + i].classList.add('hit');
  });
  btn.disabled = false; btn.textContent = 'Redo mic setup';
  if (offsets.length < 8) {
    setResult('cal-result', false, `Only heard ${offsets.length} of 12 clicks. Unplug your headphones, turn your speakers up and try again.`);
    return;
  }
  const sorted = [...offsets].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const mad = [...offsets.map(o => Math.abs(o - median))].sort((a, b) => a - b)[Math.floor(offsets.length / 2)];
  settings.latencyMs = median; save(); renderChip();
  $('latency').value = Math.round(median);
  $('step-cal').classList.add('done');
  setResult('cal-result', mad <= 30,
    `Device delay: ${Math.round(median)} ms (heard ${offsets.length}/12 clicks).` +
    (mad > 30 ? ' The clicks sounded uneven - is the room noisy? Try again somewhere quieter.' : ' Saved. Now plug your headphones back in.'));
  if (engine.ready) showMicControls();
};

// ---------- play ----------
let cur = null; // { meta, song, level, buffer, simBuffer }
const media = new Map(); // url -> Promise<{buffer, videoUrl}>, so switching levels back is instant
const loadLevel = (meta, k) => {
  const key = meta.id + ':' + k;
  if (!media.has(key)) {
    const p = EMBEDDED ? fetchFromHost(meta.files[k]).then(b => engine.decodeMedia(b)) : engine.loadMedia(meta.levels[k]);
    media.set(key, p.catch(e => { media.delete(key); throw e; }));
  }
  return media.get(key);
};

async function openSong(meta) {
  show('play');
  $('play-title').textContent = meta.title;
  if (!engine.ctx) engine.ctx = new AudioContext({ latencyHint: 'interactive' });
  // Celebration sounds and fireworks: fetched quietly in the background, ready by the results.
  loadCelebrations(engine.ctx, (path, local) => EMBEDDED
    ? (path ? fetchFromHost(path) : Promise.reject(new Error('not uploaded yet')))
    : fetch(local).then(r => { if (!r.ok) throw new Error(local); return r.arrayBuffer(); }));
  const song = await (await fetch(meta.timing)).json();
  const lv = levelsOf(meta);
  const last = settings.lastLevel?.[meta.id];
  const first = lv.includes(last) ? last : lv[0];
  // An exercise has its own hit list for each speed.
  cur = { meta, data: song, song: song.levels ? song.levels[first] : song };
  const fmt = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  const multi = !isExercise(meta) && song.sections.length > 1;
  $('part-select').innerHTML = `<option value="all">Whole song (scored)</option>` +
    (multi ? song.sections : []).map(s => `<option value="${s.section}">Section ${s.section} (${fmt(s.first_hit)}–${fmt(s.last_hit)})</option>`).join('');
  $('part-select').hidden = !multi; $('loop-label').hidden = !multi;
  if (!multi) $('loop').checked = false;
  $('level-picker').classList.toggle('speeds', isExercise(meta));
  $('level-picker').hidden = lv.length < 2;
  $('level-picker').innerHTML = lv.map(k => `<button class="level" data-level="${k}"><b>${levelInfo(meta, k).badge}</b><span>${levelInfo(meta, k).name}</span></button>`).join('');
  $('hud-section-label').textContent = isExercise(meta) ? 'Now' : 'Section';
  $('lane-hint').textContent = isExercise(meta)
    ? 'Listen first. Then it is your turn: play when a dot reaches the line. Only your turns are scored.'
    : LANE_HINT;
  await selectLevel(first);
}

async function selectLevel(level) {
  if (run) stopRun(false);
  const { meta } = cur;
  cur.level = level;
  if (cur.data.levels) cur.song = cur.data.levels[level];
  settings.lastLevel = { ...settings.lastLevel, [meta.id]: level }; save();
  document.querySelectorAll('#level-picker .level').forEach(b => b.classList.toggle('on', b.dataset.level === level));
  $('level-desc').textContent = levelsOf(meta).length > 1 ? levelInfo(meta, level).desc : '';
  $('play').classList.toggle('no-cues', !levelInfo(meta, level).cues);
  $('loading').textContent = 'Loading song...'; $('loading').hidden = false; $('btn-start').disabled = true;
  try {
    const m = await loadLevel(meta, level);
    // Test mode: the "perfect player" plays the drums-only track, whatever the level.
    const sim = SIM && isExercise(meta) ? perfectPlayer(cur.song) : SIM && level !== 'A' && levelsOf(meta).includes('A') ? (await loadLevel(meta, 'A')).buffer : null;
    if (cur.meta !== meta || cur.level !== level) return; // switched again while loading
    cur.buffer = m.buffer; cur.simBuffer = sim;
    const video = $('video');
    if (video.src !== m.videoUrl) { video.src = m.videoUrl; video.currentTime = 0; }
  } catch (err) {
    $('loading').textContent = EMBEDDED ? 'Could not load this level. Check your connection and try again.'
      : 'Songs play on the ABC Drum lesson pages.';
    return;
  }
  $('loading').hidden = true; $('btn-start').disabled = false;
  resetHud();
  drawLane(0, null, []);
}
$('level-picker').addEventListener('click', e => {
  const b = e.target.closest('[data-level]');
  if (b && cur && b.dataset.level !== cur.level) selectLevel(b.dataset.level);
});

// Test mode for an exercise: a short click on every hit of the student's turns.
function perfectPlayer(song) {
  const sr = engine.ctx.sampleRate, buffer = engine.ctx.createBuffer(1, Math.ceil(song.end * sr), sr), d = buffer.getChannelData(0);
  for (const h of song.hits) {
    const i0 = Math.round(h.t * sr);
    for (let i = 0; i < 0.05 * sr; i++) d[i0 + i] = 0.8 * Math.exp(-i / sr * 90) * Math.sin(2 * Math.PI * 400 * i / sr);
  }
  return buffer;
}

function partRange(song, part) {
  const secs = song.sections;
  // An exercise runs to the end of its video, so the teacher's closing words are heard before the score.
  if (song.end) return { sectionIds: null, from: 0, to: Math.min(cur.buffer.duration, song.end) };
  if (part === 'all') {
    return { sectionIds: null, from: 0, to: Math.min(cur.buffer.duration, secs[secs.length - 1].last_hit + 2.5) };
  }
  const k = secs.findIndex(s => s.section === Number(part));
  const s = secs[k], prev = secs[k - 1];
  const from = Math.max(0, prev ? prev.last_hit + 0.6 : 0, s.first_hit - 4);
  return { sectionIds: [s.section], from, to: s.last_hit + 1.2 };
}

let run = null;
$('btn-start').onclick = async () => {
  if (run) { stopRun(true); return; }
  if (settings.latencyMs == null) {
    show('setup');
    setupNotice('First do the quick setup below - it takes about a minute and makes your score fair. Then come back and press Start.');
    $('setup-notice').scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  // Bring the video, score and moving timeline into view (also scrolls the lesson page around the app).
  document.querySelector('.stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (!(await openMicOr(null))) return;
  startRun();
};

function resetHud() {
  $('hud-pct').textContent = '--'; $('hud-grade').textContent = ''; $('hud-streak').textContent = '0';
  $('hud-best').textContent = '0'; $('hud-section').textContent = '-'; $('pass-list').innerHTML = '';
}

async function startRun(isLoopPass = false) {
  const { song, buffer } = cur;
  const part = $('part-select').value;
  const range = partRange(song, part);
  const notes = buildNotes(song, range.sectionIds);
  const video = $('video');
  if (!isLoopPass) resetHud();

  setRefractory(Math.max(60, Math.min(150, minNoteGap(notes) * 1000 * 0.4)));
  video.pause(); video.playbackRate = 1;
  video.currentTime = range.from;
  await new Promise(r => (video.readyState >= 2 && !video.seeking) ? r() : video.addEventListener('seeked', r, { once: true }));

  // The click-in is part of each song's audio, so the song starts right away.
  const at = engine.now() + 0.35;
  const songStart = engine.playSong(buffer, range.from, range.to, at, 1, cur.simBuffer);
  const latency = settings.latencyMs / 1000;
  const judge = new LiveJudge(song, notes, settings.windows, range.sectionIds);
  const hits = [];
  run = { range, notes, judge, hits, songStart, latency, part, level: cur.level, cues: levelInfo(cur.meta, cur.level).cues,
    loop: $('loop').checked && part !== 'all', pass: (run?.pass || 0) + 1 };
  if (!isLoopPass) engine.startRecording();
  run.recStart = engine.now();

  run.off = engine.onHit(h => {
    const t = h.time - songStart - latency;
    // While the teacher plays, nothing is scored or shown.
    if (isExercise(cur.meta) && !judge.inTurn(t)) return;
    hits.push({ t, time: h.time, peak: h.peak });
    const n = judge.hit(t);
    if (run?.cues) showGrade(n ? n : { grade: judge.events.at(-1)?.t === t ? 'extra' : null });
  });

  $('btn-start').textContent = 'Stop';
  $('part-select').disabled = true;
  document.querySelectorAll('#level-picker .level').forEach(b => (b.disabled = true));
  const frame = () => {
    if (!run) return;
    const songNow = engine.audibleTime() - songStart;
    syncVideo(video, songNow, range.from);
    judge.tick(engine.now() - songStart - latency - 0.08);
    if (run.cues) { updateHud(judge, songNow); drawLane(songNow, run, hits); }
    if (engine.now() - songStart > range.to + 0.2) return finishPass();
    run.raf = requestAnimationFrame(frame);
  };
  run.raf = requestAnimationFrame(frame);
}

function syncVideo(video, songNow, from) {
  if (songNow < from) { if (!video.paused) video.pause(); return; }
  if (video.paused) video.play().catch(() => {});
  const drift = video.currentTime - songNow;
  if (Math.abs(drift) > 0.3) { video.currentTime = songNow; video.playbackRate = 1; }
  else video.playbackRate = Math.max(0.9, Math.min(1.1, 1 - drift * 1.5));
}

function showGrade(n) {
  if (!n || !n.grade) return;
  const el = $('hud-grade');
  const late = n.offsetMs > 0;
  const text = { perfect: 'Perfect!', good: late ? 'Good - a bit late' : 'Good - a bit early', ok: late ? 'Late' : 'Early', miss: 'Miss', extra: 'Extra hit' }[n.grade];
  el.textContent = text; el.style.color = GRADE_COLOURS[n.grade];
  el.style.fontSize = text.length > 10 ? '18px' : '26px';
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
}

let lastMissShown = 0;
function updateHud(judge, songNow) {
  $('hud-pct').textContent = judge.judged ? Math.round(judge.percent()) + '%' : '--';
  $('hud-streak').textContent = judge.streak; $('hud-best').textContent = judge.bestStreak;
  if (isExercise(cur.meta)) $('hud-section').textContent = judge.inTurn(songNow) ? 'Your turn!' : 'Listen';
  else {
    const sec = cur.song.sections.find(s => songNow >= s.first_hit - 2 && songNow <= s.last_hit + 0.5);
    $('hud-section').textContent = sec ? sec.section : 'break';
  }
  const lastMiss = judge.events.filter(e => e.grade === 'miss').length;
  if (lastMiss > lastMissShown) showGrade({ grade: 'miss' });
  lastMissShown = lastMiss;
}

function stopRun(showResults) {
  if (!run) return;
  cancelAnimationFrame(run.raf); run.off?.();
  engine.stopSong(); engine.stopRecording();
  $('video').pause();
  const r = run; run = null; lastMissShown = 0;
  $('btn-start').textContent = 'Start'; $('part-select').disabled = false;
  document.querySelectorAll('#level-picker .level').forEach(b => (b.disabled = false));
  if (showResults && r.judge.judged > 4) showResultsFor(r);
}

function finishPass() {
  const r = run;
  if (r.loop) {
    const res = scoreRun(cur.song, r.notes, r.hits, settings.windows, r.range.sectionIds);
    const li = document.createElement('div');
    li.textContent = `Pass ${r.pass}: ${Math.round(res.overall.percent)}%`;
    $('pass-list').prepend(li);
    cancelAnimationFrame(r.raf); r.off?.();
    lastMissShown = 0;
    startRun(true);
    return;
  }
  stopRun(true);
}

// ---------- lane ----------
// replay: listening back - dots fade and the student's hits appear as the song reaches them.
function drawLane(songNow, r, hits, cv = $('lane'), replay = false) {
  const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const hitX = Math.min(160, W * 0.18), px = 240, y = H / 2;
  const xOf = t => hitX + (t - songNow) * px;

  g.strokeStyle = '#e3e5ea'; g.lineWidth = 4; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
  g.strokeStyle = '#1b1d24'; g.lineWidth = 4; g.beginPath(); g.moveTo(hitX, 14); g.lineTo(hitX, H - 14); g.stroke();

  const notes = r ? r.judge.notes : (cur ? buildNotes(cur.song) : []);
  const tMin = songNow - hitX / px - 0.2, tMax = songNow + (W - hitX) / px + 0.2;
  for (const n of notes) {
    if (n.t < tMin || n.t > tMax) continue;
    const x = xOf(n.t), past = replay ? n.t <= songNow : n.grade != null;
    g.globalAlpha = past ? 0.35 : 1;
    // Two different drums on one beat (e.g. 1 + 2 together): the dot is split between their colours.
    const cols = [...new Set((n.drums || [n]).map(d => d.icon_colour))];
    cols.forEach((c, i) => {
      // First colour on the left half, like the drum map (1 left, 2 right).
      const a0 = Math.PI / 2 + i * 2 * Math.PI / cols.length, a1 = a0 + 2 * Math.PI / cols.length;
      g.fillStyle = COLOURS[c] || '#555';
      g.beginPath(); g.moveTo(x, y); g.arc(x, y, 17, a0, a1); g.closePath(); g.fill();
    });
    g.globalAlpha = 1;
    if (past) {
      g.strokeStyle = GRADE_COLOURS[n.grade]; g.lineWidth = 4;
      g.beginPath(); g.arc(x, y, 22, 0, Math.PI * 2); g.stroke();
    }
    g.fillStyle = '#fff'; g.font = '700 14px "BB Rounded", ui-rounded, system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(n.count, x, y + 1);
  }
  g.fillStyle = '#1b1d24';
  for (const h of hits) {
    if (h.t < tMin || h.t > tMax || (replay && h.t > songNow)) continue;
    g.fillRect(xOf(h.t) - 2, y - 34, 4, 22);
  }
  // Break message
  if (r && cur) {
    const next = notes.find(n => n.t > songNow);
    const prev = [...notes].reverse().find(n => n.t <= songNow);
    if (next && next.t - songNow > 1.5 && (!prev || songNow - prev.t > 0.8)) {
      g.fillStyle = '#646a78'; g.font = '700 16px "BB Rounded", ui-rounded, system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText(`Break – get ready (${Math.ceil(next.t - songNow)})`, (hitX + W) / 2, 22);
    }
  }
}

// ---------- results ----------
let lastSession = null;
function showResultsFor(r) {
  const res = scoreRun(cur.song, r.notes, r.hits, settings.windows, r.range.sectionIds);
  const o = res.overall;
  lastSession = { r, res };
  $('review').hidden = true;
  $('btn-review').hidden = !engine.recChunks.length;
  const key = `${cur.meta.id}:${r.level}`, prevBest = settings.best[key];
  const newBest = r.part === 'all' && (prevBest == null || o.percent > prevBest);
  if (newBest) { settings.best[key] = o.percent; save(); }
  show('results');
  const st = stars(o.percent);
  $('res-stars').innerHTML = [0, 1, 2].map(i => `<span class="${i < st ? '' : 'off'}">★</span>`).join('');
  celebrate(engine.ctx, o.percent, st);
  $('res-pct').textContent = Math.round(o.percent) + '%';
  const multiLevel = levelsOf(cur.meta).length > 1;
  $('res-title').textContent = [cur.meta.title, multiLevel ? levelInfo(cur.meta, r.level).short : null,
    !isExercise(cur.meta) && cur.song.sections.length > 1 ? (r.part === 'all' ? 'whole song' : 'section ' + r.part) : null,
    newBest && prevBest != null ? 'new best!' : null].filter(Boolean).join(' · ');
  $('res-by-section').hidden = cur.song.sections.length < 2;
  const partName = isExercise(cur.meta) ? 'Round' : 'Section';
  $('res-by-title').textContent = `By ${partName.toLowerCase()}`;
  // Each speed of an exercise is its own little game: play it again, or pick another one.
  const games = isExercise(cur.meta);
  $('res-games').hidden = !games;
  $('btn-again').hidden = games;
  if (games) {
    const others = levelsOf(cur.meta).filter(k => k !== r.level);
    $('res-other-speeds').hidden = !others.length;
    $('res-speeds').innerHTML = others.map(k => {
      const best = settings.best[`${cur.meta.id}:${k}`], info = levelInfo(cur.meta, k);
      return `<button class="level" data-level="${k}"><b>${info.badge}</b><span>${info.name}<small>${best != null ? `Best ${Math.round(best)}%` : 'Not played yet'}</small></span></button>`;
    }).join('');
  }
  const c = o.counts;
  $('res-counts').innerHTML = [['perfect', 'Perfect', c.perfect], ['good', 'Good', c.good], ['ok', 'Early / late', c.ok], ['miss', 'Missed', c.miss], ['extra', 'Extra hits', o.extras]]
    .map(([k, l, v]) => `<div class="count ${k}">${v}<small>${l}</small></div>`).join('');
  $('res-feel').textContent = cheerText(o.percent);
  const tip = Math.round(o.percent) < 100 ? timingTip(o.meanOffsetMs, o.notes - o.counts.miss) : null; // no tip for a ROCKSTAR
  $('res-tip').textContent = tip || '';
  $('res-tip').hidden = !tip;
  $('res-sections').innerHTML = `<tr><th>${partName}</th><th>Score</th><th>Perfect</th><th>Missed</th><th>Average</th></tr>` +
    res.sections.map(s => `<tr><td>${s.section}</td><td><b>${Math.round(s.percent)}%</b></td><td>${s.counts.perfect}/${s.notes}</td><td>${s.counts.miss}</td>
      <td>${Math.abs(s.meanOffsetMs) < 10 ? 'on time' : Math.round(Math.abs(s.meanOffsetMs)) + ' ms ' + (s.meanOffsetMs < 0 ? 'early' : 'late')}</td></tr>`).join('');
  requestAnimationFrame(() => drawChart(res, r));
}

function drawChart(res, r) {
  const cv = $('res-chart'), dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = settings.windows, max = w.ok, padL = 92, padR = 10, padT = 12, padB = 22;
  const notes = res.notes, t0 = notes[0].t, t1 = notes[notes.length - 1].t;
  const xOf = t => padL + (t - t0) / Math.max(1e-6, t1 - t0) * (W - padL - padR);
  const yOf = ms => padT + (1 - (ms + max) / (2 * max)) * (H - padT - padB);
  g.fillStyle = 'rgba(31,122,224,0.08)'; g.fillRect(padL, yOf(w.good), W - padL - padR, yOf(-w.good) - yOf(w.good));
  g.fillStyle = 'rgba(47,168,79,0.14)'; g.fillRect(padL, yOf(w.perfect), W - padL - padR, yOf(-w.perfect) - yOf(w.perfect));
  g.strokeStyle = '#1b1d24'; g.lineWidth = 1; g.beginPath(); g.moveTo(padL, yOf(0)); g.lineTo(W - padR, yOf(0)); g.stroke();
  g.fillStyle = '#646a78'; g.font = '600 12px "BB Rounded", system-ui, sans-serif'; g.textAlign = 'right'; g.textBaseline = 'middle';
  [[max, `${max} ms late`], [0, 'on time'], [-max, `${max} ms early`]].forEach(([v, l]) => g.fillText(l, padL - 6, yOf(v)));
  // Section dividers
  g.strokeStyle = '#e3e5ea';
  res.sections.slice(1).forEach(s => { const first = notes.find(n => n.section === s.section); if (first) { const x = xOf(first.t) - 4; g.beginPath(); g.moveTo(x, padT); g.lineTo(x, H - padB); g.stroke(); } });
  for (const n of notes) {
    const x = xOf(n.t);
    if (n.grade === 'miss') {
      g.strokeStyle = GRADE_COLOURS.miss; g.lineWidth = 2;
      const yy = H - padB + 10; g.beginPath(); g.moveTo(x - 3, yy - 3); g.lineTo(x + 3, yy + 3); g.moveTo(x + 3, yy - 3); g.lineTo(x - 3, yy + 3); g.stroke();
      continue;
    }
    g.fillStyle = GRADE_COLOURS[n.grade];
    g.beginPath(); g.arc(x, yOf(Math.max(-max, Math.min(max, n.offsetMs))), 3.5, 0, Math.PI * 2); g.fill();
  }
}

$('btn-again').onclick = $('btn-replay').onclick = () => { show('play'); startRun(); };
// Another speed opens ready to play; the student presses Start.
$('res-speeds').onclick = e => {
  const b = e.target.closest('[data-level]');
  if (b) { show('play'); selectLevel(b.dataset.level); }
};

// ---------- listen back ----------
// The microphone was recorded during the run. It is played with the music, lined up using the
// measured delay, so the student hears their own drumming in time with the song.
let review = null;
function recordingBuffer() {
  const chunks = engine.recChunks;
  if (!chunks.length) return null;
  const total = chunks.reduce((a, c) => a + c.data.length, 0);
  const buffer = engine.ctx.createBuffer(1, total, engine.ctx.sampleRate), d = buffer.getChannelData(0);
  let o = 0, peak = 0;
  for (const c of chunks) { d.set(c.data, o); o += c.data.length; }
  for (let i = 0; i < total; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; }
  return { buffer, startTime: chunks[0].startTime, boost: Math.min(30, 0.9 / Math.max(peak, 1e-4)) };
}

function setMix() {
  if (!review) return;
  const v = Number($('review-mix').value) / 100;
  review.musicGain.gain.value = Math.min(1, (1 - v) * 2) * 0.8;
  review.drumGain.gain.value = Math.min(1, v * 2) * review.rec.boost;
}
$('review-mix').oninput = setMix;

function stopReview() {
  if (!review) return;
  cancelAnimationFrame(review.raf);
  for (const s of [review.music, review.mic]) { try { s.stop(); } catch {} s.disconnect(); }
  review = null;
  $('btn-review-play').textContent = 'Play';
}

async function startReview() {
  stopReview();
  if (!lastSession) return;
  const { r, res } = lastSession;
  const rec = lastSession.rec ??= recordingBuffer();
  if (!rec) return;
  const ctx = engine.ctx;
  if (ctx.state !== 'running') await ctx.resume();
  // Music only: the drumless track when the song has one, so the student's drums stand out.
  let backing = cur.buffer;
  if (r.level !== 'd' && levelsOf(cur.meta).includes('d')) {
    $('btn-review-play').textContent = 'Loading...';
    try { backing = (await loadLevel(cur.meta, 'd')).buffer; } catch {}
  }
  const { from, to } = r.range;
  const at = ctx.currentTime + 0.15;
  const music = ctx.createBufferSource(); music.buffer = backing;
  const musicGain = ctx.createGain(); music.connect(musicGain).connect(ctx.destination);
  music.start(at, from, to - from);
  // Song time of the first recorded sample (the same sum the scoring uses for each hit).
  const recSong = rec.startTime - r.songStart - r.latency;
  const mic = ctx.createBufferSource(); mic.buffer = rec.buffer;
  const drumGain = ctx.createGain(); mic.connect(drumGain).connect(ctx.destination);
  const lead = recSong - from;
  if (lead >= 0) mic.start(at + lead); else mic.start(at, -lead);
  mic.stop(at + (to - from));
  review = { music, mic, musicGain, drumGain, rec };
  setMix();
  $('btn-review-play').textContent = 'Stop';
  const lane = { judge: { notes: res.notes } };
  const frame = () => {
    if (!review) return;
    const songNow = engine.audibleTime() - at + from;
    drawLane(songNow, lane, r.hits, $('review-lane'), true);
    if (songNow > to + 0.3) { stopReview(); return; }
    review.raf = requestAnimationFrame(frame);
  };
  review.raf = requestAnimationFrame(frame);
}

$('btn-review').onclick = () => {
  $('review').hidden = false;
  $('review').scrollIntoView({ behavior: 'smooth', block: 'start' });
  startReview();
};
$('btn-review-play').onclick = () => (review ? stopReview() : startReview());

function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$('btn-dl-wav').onclick = () => {
  const rec = engine.recordingWav();
  if (!rec) return alert('No recording available.');
  download(rec.blob, `${cur.meta.id}-mic-${Date.now()}.wav`);
};
$('btn-dl-json').onclick = () => {
  if (!lastSession) return;
  const { r, res } = lastSession, rec = engine.recordingWav();
  const data = {
    song: cur.meta.id, level: r.level, part: r.part, range: r.range, sim: SIM,
    latencyMs: settings.latencyMs, sensitivity: settings.sensitivity, windows: settings.windows,
    songStart: r.songStart, recordingStartTime: rec?.startTime ?? null, sampleRate: engine.ctx.sampleRate,
    outputLatency: engine.ctx.outputLatency, baseLatency: engine.ctx.baseLatency, userAgent: navigator.userAgent,
    hits: r.hits, overall: res.overall, sections: res.sections,
    notes: res.notes.map(n => ({ t: n.t, count: n.count, section: n.section, grade: n.grade, offsetMs: n.offsetMs })),
  };
  download(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), `${cur.meta.id}-session-${Date.now()}.json`);
};

// ---------- start ----------
if (SIM) $('sim-banner').hidden = false;
// The tuning downloads are for the teacher only: shown with ?tuning=1 (the Kajabi test page) or in test mode.
$('tuning').hidden = !(SIM || params.has('tuning'));
show('home');
// A lesson with a single song opens it straight away.
if (ALLOWED || LESSON != null) {
  renderHome().then(() => {
    if (songIndex.length !== 1) return;
    // One song on this page (e.g. a Beat Buddy song lesson): no song list to go back to.
    document.documentElement.classList.add('single-song');
    openSong(songIndex[0]);
  });
}

// When embedded (e.g. in Kajabi), tell the host page how tall the app is so the iframe can fit it.
if (EMBEDDED) {
  document.documentElement.classList.add('embedded');
  let last = 0;
  const send = () => {
    const h = Math.ceil(document.querySelector('main').getBoundingClientRect().bottom + window.scrollY);
    if (h !== last) { last = h; window.parent.postMessage({ type: 'abc-rhythm-height', height: h }, '*'); }
  };
  new ResizeObserver(send).observe(document.querySelector('main'));
  window.addEventListener('load', send);
}
