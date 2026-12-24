// Matching detected hits to the expected hits, and scoring.

export const DEFAULT_WINDOWS = { perfect: 60, good: 100, ok: 150 }; // ms, either side
export const POINTS = { perfect: 100, good: 75, ok: 40, miss: 0 };
export const EXTRA_PENALTY = 20; // points taken off for each extra hit inside a section

export function grade(offsetMs, w = DEFAULT_WINDOWS) {
  const a = Math.abs(offsetMs);
  if (a <= w.perfect) return 'perfect';
  if (a <= w.good) return 'good';
  if (a <= w.ok) return 'ok';
  return 'miss';
}

// Expected notes for the chosen sections (null = all). Drums hit together (same count,
// within 30 ms) become one note, since the microphone hears them as one hit.
export function buildNotes(song, sectionIds = null) {
  const notes = [];
  song.hits
    .filter(h => !sectionIds || sectionIds.includes(h.section))
    .forEach((h, i) => {
      const last = notes[notes.length - 1];
      if (last && h.t - last.t < 0.03) { last.drums.push(h); return; }
      notes.push({ ...h, idx: notes.length, drums: [h] });
    });
  return notes;
}

// Shortest time between two notes (s), used to set the detector's re-trigger guard.
export function minNoteGap(notes) {
  let g = Infinity;
  for (let i = 1; i < notes.length; i++) g = Math.min(g, notes[i].t - notes[i - 1].t);
  return g;
}

// Time spans in which hits are scored (with a little padding). Outside them = breaks.
export function sectionSpans(song, sectionIds = null) {
  // Call-and-response rounds are tight at fast speeds: leave room for a full "OK" hit on either side.
  const pad = song.rounds ? Math.max(song.eighth_note_s / 2, DEFAULT_WINDOWS.ok / 1000) : song.eighth_note_s / 2;
  return song.sections
    .filter(s => !sectionIds || sectionIds.includes(s.section))
    .map(s => ({ section: s.section, from: s.first_hit - pad, to: s.last_hit + pad }));
}

// Pairs notes and hits in time order: as many pairs as possible, then the smallest total distance.
// Returns, for each note, the index of its hit (-1 = missed).
export function matchInOrder(notes, hits, windows = DEFAULT_WINDOWS) {
  const okS = windows.ok / 1000, N = notes.length, H = hits.length;
  // cost[i][j]: best for notes i.. and hits j.. ; each miss costs far more than any distance.
  const MISS = 1000, cost = Array.from({ length: N + 1 }, () => new Float64Array(H + 1));
  for (let i = N - 1; i >= 0; i--) {
    cost[i][H] = (N - i) * MISS;
    for (let j = H - 1; j >= 0; j--) {
      const d = Math.abs(hits[j].t - notes[i].t);
      cost[i][j] = Math.min(cost[i + 1][j] + MISS, cost[i][j + 1], d <= okS ? cost[i + 1][j + 1] + d : Infinity);
    }
  }
  const out = new Array(N).fill(-1);
  for (let i = 0, j = 0; i < N && j < H;) {
    const d = Math.abs(hits[j].t - notes[i].t);
    if (d <= okS && cost[i][j] === cost[i + 1][j + 1] + d) { out[i] = j; i++; j++; }
    else if (cost[i][j] === cost[i][j + 1]) j++;
    else i++;
  }
  return out;
}

// Final, authoritative scoring.
// notes: from buildNotes; hits: [{t}] in song time (latency already removed).
export function scoreRun(song, notes, hits, windows = DEFAULT_WINDOWS, sectionIds = null) {
  const okS = windows.ok / 1000;
  const spans = sectionSpans(song, sectionIds);
  const inSpan = t => spans.find(s => t >= s.from && t <= s.to);
  const scored = hits.filter(h => inSpan(h.t)).sort((a, b) => a.t - b.t);

  // Each note takes the closest hit inside its window. When notes are >= 0.3 s apart the
  // windows (+-0.15 s) never overlap and a greedy pass is exact. The call-and-response
  // fills are faster, so they are matched in order: an early hit can't be taken by its neighbour.
  const used = new Set();
  const inOrder = song.rounds ? matchInOrder(notes, scored, windows) : null;
  const results = notes.map((n, k) => {
    if (inOrder) {
      const i = inOrder[k];
      if (i < 0) return { ...n, offsetMs: null, grade: 'miss' };
      used.add(i);
      const offsetMs = (scored[i].t - n.t) * 1000;
      return { ...n, offsetMs, grade: grade(offsetMs, windows) };
    }
    let best = -1, bestD = Infinity;
    for (let i = 0; i < scored.length; i++) {
      const d = scored[i].t - n.t;
      if (d < -okS) continue;
      if (d > okS) break;
      if (!used.has(i) && Math.abs(d) < Math.abs(bestD)) { best = i; bestD = d; }
    }
    if (best < 0) return { ...n, offsetMs: null, grade: 'miss' };
    used.add(best);
    const offsetMs = bestD * 1000;
    return { ...n, offsetMs, grade: grade(offsetMs, windows) };
  });
  const extras = scored.filter((_, i) => !used.has(i)).map(h => ({ ...h, section: inSpan(h.t).section }));

  const summarise = (rs, ex) => {
    const counts = { perfect: 0, good: 0, ok: 0, miss: 0 };
    rs.forEach(r => counts[r.grade]++);
    const pts = rs.reduce((s, r) => s + POINTS[r.grade], 0) - EXTRA_PENALTY * ex.length;
    const percent = rs.length ? Math.max(0, pts) / (100 * rs.length) * 100 : 0;
    const offs = rs.filter(r => r.offsetMs !== null).map(r => r.offsetMs);
    const mean = offs.length ? offs.reduce((a, b) => a + b, 0) / offs.length : 0;
    const sd = offs.length > 1 ? Math.sqrt(offs.reduce((a, b) => a + (b - mean) ** 2, 0) / (offs.length - 1)) : 0;
    return { percent, counts, extras: ex.length, notes: rs.length, meanOffsetMs: mean, sdMs: sd };
  };

  const sectionsOut = spans.map(s => ({
    section: s.section,
    ...summarise(results.filter(r => r.section === s.section), extras.filter(e => e.section === s.section)),
  }));

  return { overall: summarise(results, extras), sections: sectionsOut, notes: results, extraHits: extras };
}

export function stars(percent) {
  return percent >= 95 ? 3 : percent >= 85 ? 2 : percent >= 70 ? 1 : 0;
}

// Encouragement for the result, from the score as shown (rounded to a whole percent).
export function cheerText(percent) {
  const p = Math.round(percent);
  return p >= 100 ? 'ROCKSTAR!' : p >= 90 ? 'Pro Drummer!!!' : p >= 80 ? 'Amazing!' : p >= 70 ? 'Doing Great!' : 'Keep it up!';
}

// A tip, only when the student clearly leans early or late on average (null otherwise).
// Needs a few played hits so one stray hit doesn't decide it.
export function timingTip(meanMs, playedHits) {
  if (playedHits < 4 || Math.abs(meanMs) < 30) return null;
  const lot = Math.abs(meanMs) >= 70;
  return meanMs < 0
    ? `Tip: you're rushing${lot ? '' : ' a little'} (playing early). Try to wait for the beat.`
    : `Tip: you're dragging${lot ? '' : ' a little'} (playing late). Try to play right on the beat.`;
}

// Live judging during play (for the on-screen feedback only; scoreRun gives the final score).
export class LiveJudge {
  constructor(song, notes, windows = DEFAULT_WINDOWS, sectionIds = null) {
    this.notes = notes.map(n => ({ ...n, grade: null, offsetMs: null }));
    this.windows = windows;
    this.spans = sectionSpans(song, sectionIds);
    this.next = 0;        // first note not yet past its window
    this.points = 0; this.judged = 0; this.extras = 0; this.streak = 0; this.bestStreak = 0;
    this.events = [];     // {t, grade, offsetMs} for the display
  }

  // A hit at song time t. Returns the judged note or null (extra / break).
  hit(t) {
    const okS = this.windows.ok / 1000;
    let best = null, bestD = Infinity;
    for (let i = this.next; i < this.notes.length; i++) {
      const n = this.notes[i];
      const d = t - n.t;
      if (d < -okS) break;
      if (Math.abs(d) <= okS && n.grade === null && Math.abs(d) < Math.abs(bestD)) { best = n; bestD = d; }
    }
    if (!best) {
      if (this.inTurn(t)) {
        this.extras++; this.points -= EXTRA_PENALTY;
        this.events.push({ t, grade: 'extra', offsetMs: null });
      }
      return null;
    }
    best.offsetMs = bestD * 1000;
    best.grade = grade(best.offsetMs, this.windows);
    this.points += POINTS[best.grade]; this.judged++;
    this.streak = best.grade === 'perfect' || best.grade === 'good' ? this.streak + 1 : 0;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    this.events.push({ t, grade: best.grade, offsetMs: best.offsetMs, note: best });
    return best;
  }

  // True while hits count, i.e. inside a section (for an exercise: a student's turn).
  inTurn(t) { return this.spans.some(s => t >= s.from && t <= s.to); }

  // Call regularly with the current song time to mark misses.
  tick(t) {
    const okS = this.windows.ok / 1000;
    while (this.next < this.notes.length && this.notes[this.next].t + okS < t) {
      const n = this.notes[this.next];
      if (n.grade === null) {
        n.grade = 'miss'; this.judged++; this.streak = 0;
        this.events.push({ t: n.t, grade: 'miss', offsetMs: null, note: n });
      }
      this.next++;
    }
  }

  percent() { return this.judged ? Math.max(0, this.points) / (100 * this.judged) * 100 : 100; }
}
