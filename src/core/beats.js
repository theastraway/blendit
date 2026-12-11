// Beats: cut a video's words into story beats, then design the blockout shots from those beats.
//
// A beat is one idea on screen: a few words (usually 1.5 to 7 seconds) with its own job in the edit
// (hook, setup, explain, action, reveal, turn, question, payoff, call to action). Beats are tied to
// word indexes, not only to seconds, so trimming the talk later does not break them.
//
// Flow: transcript (Whisper JSON, SRT, VTT incl. YouTube auto-captions, or plain text)
//   -> parseTranscript -> words [{ w, start, end }]
//   -> splitBeats (sentence ends, pauses, scene cuts) -> beats [{ id, start, end, w0, w1, text }]
//   -> tagBeats (intent + energy) -> designShots (one or two camera shots per beat)
//   -> beatSheet: a story sheet whose shots tile the beats, so every cut lands on a beat.
// Pure JS; shared by the editor, the CLI and the tests.

const r2 = (x) => Math.round(x * 100) / 100;

// ---------------------------------------------------------------- transcripts
const ts = (s) => {
  const m = String(s).trim().replace(',', '.').match(/^(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (!m) return NaN;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
};
const clean = (w) => String(w).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
const splitWords = (text) => clean(text).split(' ').filter(Boolean);

// Spread the words of one cue evenly across its time span, weighted by word length.
function spread(text, start, end) {
  const ws = splitWords(text);
  if (!ws.length) return [];
  const weight = ws.map((w) => 1 + w.length / 6);
  const total = weight.reduce((a, b) => a + b, 0);
  let t = start; const out = [];
  ws.forEach((w, i) => { const d = ((end - start) * weight[i]) / total; out.push({ w, start: r2(t), end: r2(t + d) }); t += d; });
  return out;
}

function parseCues(text) {
  // SRT and VTT: blocks of "start --> end" followed by text lines.
  const blocks = String(text).replace(/\r/g, '').split(/\n\s*\n/);
  const cues = [];
  for (const b of blocks) {
    const lines = b.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, z] = lines[i].split('-->').map((x) => x.trim().split(/\s+/)[0]);
    const start = ts(a), end = ts(z);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    cues.push({ start, end, lines: lines.slice(i + 1).filter((l) => l.trim()) });
  }
  return cues;
}

// YouTube auto-captions carry word timings inline: "word<00:00:01.240><c> next</c>".
// Each cue also repeats the previous line, so only lines with inline tags hold new words.
function youtubeWords(cues) {
  const words = [];
  for (const c of cues) {
    for (const line of c.lines) {
      if (!/<\d{2}:\d{2}:\d{2}\.\d{3}>/.test(line)) continue;
      const parts = line.split(/<(\d{2}:\d{2}:\d{2}\.\d{3})>/);
      let t = c.start;
      for (let k = 0; k < parts.length; k += 2) {
        for (const w of splitWords(parts[k])) words.push({ w, start: r2(t), end: r2(t) });
        if (k + 1 < parts.length) t = ts(parts[k + 1]);
      }
    }
  }
  for (let i = 0; i < words.length; i++) words[i].end = r2(Math.max(words[i].start + 0.12, Math.min(words[i].start + 0.9, words[i + 1]?.start ?? words[i].start + 0.4)));
  return words;
}

// Plain text without timings: about 2.6 words a second, with a short breath after each sentence.
function estimateWords(text, wps = 2.6) {
  const out = []; let t = 0;
  for (const w of splitWords(text)) {
    const d = (1 / wps) * (0.7 + Math.min(1.2, w.length / 7));
    out.push({ w, start: r2(t), end: r2(t + d) });
    t += d + (/[.!?]$/.test(w) ? 0.3 : /[,;:]$/.test(w) ? 0.12 : 0);
  }
  return out;
}

/**
 * Read a transcript in any common shape and return timed words.
 * Accepts: Whisper / faster-whisper JSON ({ segments: [{ start, end, text, words: [{ word, start, end }] }] }),
 * a bare word list ([{ word|text|w, start, end }]), SRT, WebVTT (YouTube auto-captions keep word timings),
 * or plain text (timings estimated).
 */
export function parseTranscript(input, hint = '') {
  const text = typeof input === 'string' ? input : JSON.stringify(input);
  const trimmed = text.trim();
  let words = [], source = 'text';
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const j = typeof input === 'string' ? JSON.parse(trimmed) : input;
    const segs = Array.isArray(j) ? j : j.segments || j.chunks || null;
    const flat = Array.isArray(j?.words) ? j.words : null;
    const fromWord = (x) => ({ w: clean(x.word ?? x.text ?? x.w ?? ''), start: Number(x.start ?? x.timestamp?.[0]), end: Number(x.end ?? x.timestamp?.[1]) });
    if (flat) { words = flat.map(fromWord); source = 'words'; }
    else if (segs && segs.length && (segs[0].words || segs[0].word !== undefined)) {
      words = segs[0].word !== undefined ? segs.map(fromWord) : segs.flatMap((s) => (s.words || []).map(fromWord));
      source = 'whisper';
    } else if (segs) {
      words = segs.flatMap((s) => spread(s.text ?? '', Number(s.start ?? s.timestamp?.[0]), Number(s.end ?? s.timestamp?.[1])));
      source = 'segments';
    }
  } else if (trimmed.includes('-->')) {
    const cues = parseCues(trimmed);
    const yt = youtubeWords(cues);
    if (yt.length) { words = yt; source = 'youtube-vtt'; }
    else {
      // Rolling captions repeat the last line of the previous cue: drop exact repeats.
      let prev = '';
      for (const c of cues) {
        const lines = c.lines.map(clean).filter((l) => l && l !== prev);
        if (c.lines.length) prev = clean(c.lines[c.lines.length - 1]);
        words.push(...spread(lines.join(' '), c.start, c.end));
      }
      source = /^WEBVTT/.test(trimmed) || /\.vtt$/i.test(hint) ? 'vtt' : 'srt';
    }
  } else {
    words = estimateWords(trimmed); source = 'text (timings estimated)';
  }
  words = words.filter((x) => x.w && Number.isFinite(x.start) && Number.isFinite(x.end)).map((x) => ({ w: x.w, start: r2(x.start), end: r2(Math.max(x.start, x.end)) }));
  words.sort((a, b) => a.start - b.start);
  return { words, source };
}

// ---------------------------------------------------------------- rough cut hints
const FILLERS = new Set(['um', 'uh', 'erm', 'er', 'ah', 'hmm', 'mm', 'uhm', 'umm']);
const bare = (w) => w.toLowerCase().replace(/[^a-z']/g, '');

/** Dead air and filler words a rough cut would remove. BlendIt only marks them; it never edits footage. */
export function roughCut(words, { maxGap = 0.7 } = {}) {
  const fillers = [], gaps = [];
  words.forEach((x, i) => {
    if (FILLERS.has(bare(x.w))) fillers.push({ index: i, word: x.w, start: x.start, end: x.end });
    const n = words[i + 1];
    if (n && n.start - x.end > maxGap) gaps.push({ start: x.end, end: n.start, seconds: r2(n.start - x.end) });
  });
  const removable = r2(gaps.reduce((a, g) => a + g.seconds - 0.25, 0) + fillers.reduce((a, f) => a + (f.end - f.start), 0));
  return { fillers, gaps, removable };
}

// ---------------------------------------------------------------- beats
/**
 * Split timed words into beats. Breaks prefer sentence ends, then pauses, then scene cuts in the video,
 * then commas once a beat is long enough. Beats tile [0, duration] so shots built on them tile the clip.
 */
export function splitBeats(words, { min = 1.6, target = 3.6, max = 7, cuts = [], duration } = {}) {
  const ws = words.filter((x) => !FILLERS.has(bare(x.w)));
  if (!ws.length) return [];
  const cutsSorted = [...cuts].sort((a, b) => a - b);
  const cutBetween = (a, b) => cutsSorted.some((c) => c >= a - 0.05 && c <= b + 0.05);
  // Cost of ending a beat after word i: sentence ends, pauses and scene cuts are free-ish, commas cost a
  // little, breaking a phrase costs a lot.
  const breakCost = ws.map((x, i) => {
    const next = ws[i + 1];
    if (!next) return 0;
    const gap = next.start - x.end;
    if (/[.!?]["')\]]*$/.test(x.w) || cutBetween(x.end, next.start)) return 0;
    if (gap >= 0.45) return 0.4;
    if (/[,;:\u2014-]["')\]]*$/.test(x.w)) return gap >= 0.2 ? 1.2 : 1.6;
    return gap >= 0.25 ? 2.5 : 5;
  });
  const lenCost = (len) => (len > max ? 50 + (len - max) * 10 : 0) + (len < min ? 4 * (min - len) / min * 3 : 0) + 1.2 * ((len - target) / target) ** 2;
  // Best split by dynamic programming over word boundaries.
  const n = ws.length;
  const best = new Array(n + 1).fill(Infinity); const from = new Array(n + 1).fill(-1);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    for (let i = j - 1; i >= 0; i--) {
      const len = ws[j - 1].end - ws[i].start;
      if (len > max * 2 && i < j - 1) break;
      const c = best[i] + lenCost(len) + breakCost[j - 1] + 0.6; // 0.6 per beat keeps beats from getting tiny
      if (c < best[j]) { best[j] = c; from[j] = i; }
    }
  }
  const raw = [];
  for (let j = n; j > 0; j = from[j]) raw.unshift([from[j], j - 1]);
  // Fold a too-short last beat into the one before it.
  if (raw.length > 1) {
    const [a, b] = raw[raw.length - 1];
    if (ws[b].end - ws[a].start < min * 0.75) { raw[raw.length - 2][1] = b; raw.pop(); }
  }
  const total = Math.max(duration || 0, ws[ws.length - 1].end);
  const beats = raw.map(([a, b], k) => ({
    id: `b${String(k + 1).padStart(2, '0')}`,
    start: ws[a].start, end: ws[b].end,
    w0: words.indexOf(ws[a]), w1: words.indexOf(ws[b]),
    text: ws.slice(a, b + 1).map((x) => x.w).join(' '),
  }));
  // Tile: each beat runs until the next one starts; the first starts at 0 and the last ends at the clip end.
  beats.forEach((bt, k) => {
    bt.start = k === 0 ? 0 : r2(bt.start);
    bt.end = k === beats.length - 1 ? r2(total) : r2(beats[k + 1].start);
  });
  for (let k = 1; k < beats.length; k++) beats[k].start = beats[k - 1].end;
  return beats.filter((bt) => bt.end - bt.start > 0.05);
}

// ---------------------------------------------------------------- intent
export const INTENTS = {
  hook: { label: 'Hook', color: '#e10600', job: 'grab attention in the first seconds' },
  setup: { label: 'Setup', color: '#6b7cff', job: 'show where we are and who it is about' },
  explain: { label: 'Explain', color: '#9a9a9a', job: 'carry the information, keep it readable' },
  action: { label: 'Action', color: '#ff8a00', job: 'movement and energy' },
  reveal: { label: 'Reveal', color: '#2bd47d', job: 'show the new thing' },
  turn: { label: 'Turn', color: '#c04cff', job: 'tension, a problem or a twist' },
  question: { label: 'Question', color: '#00b7ff', job: 'pull the viewer in close' },
  payoff: { label: 'Payoff', color: '#ffd400', job: 'the result, the big finish' },
  cta: { label: 'Call to action', color: '#ffffff', job: 'talk straight to the viewer' },
};
const RX = {
  cta: /\b(subscribe|follow|comment|link|download|sign up|signup|try it|grab|join|check out|dm me|in the description)\b/,
  reveal: /\b(look at|here's|here is|introducing|meet|reveal|finally|check this|this is|watch|behold|turns out|result)\b/,
  action: /\b(run|race|drive|jump|fight|chase|crash|fast|rush|launch|hit|break|explode|fly|sprint|smash|build|ship|go)\b/,
  turn: /\b(but|however|problem|wrong|fail|failed|never|stop|wait|mistake|broke|instead|actually)\b/,
  explain: /\b(step|first|second|third|next|then|how|because|so that|setup|install|open|use|works)\b/,
};

/** Give every beat an intent (its job in the edit) and an energy level from speech rate and punctuation. */
export function tagBeats(beats, words = []) {
  const n = beats.length;
  return beats.map((bt, i) => {
    const t = bt.text.toLowerCase();
    let intent;
    if (bt.intent && INTENTS[bt.intent]) intent = bt.intent;
    else if (i === 0) intent = 'hook';
    else if (i === n - 1) intent = RX.cta.test(t) ? 'cta' : 'payoff';
    else if (RX.cta.test(t) && i >= n - 2) intent = 'cta';
    else if (/\?/.test(bt.text)) intent = 'question';
    else if (RX.reveal.test(t)) intent = 'reveal';
    else if (RX.turn.test(t)) intent = 'turn';
    else if (RX.action.test(t) || /!/.test(bt.text)) intent = 'action';
    else if (i < Math.max(2, n * 0.2)) intent = 'setup';
    else if (RX.explain.test(t)) intent = 'explain';
    else intent = 'explain';
    const count = bt.w1 >= bt.w0 && words.length ? bt.w1 - bt.w0 + 1 : bt.text.split(/\s+/).length;
    const rate = count / Math.max(0.5, bt.end - bt.start);
    const energy = bt.energy || (/!/.test(bt.text) || rate > 3.3 ? 'high' : rate < 2 ? 'low' : 'mid');
    return { what: '', notes: [], approved: false, ...bt, intent, energy };
  });
}

// ---------------------------------------------------------------- shot design
// Camera choice per intent. Person-led and vehicle-led scenes get different moves.
const PICKS = {
  hook: { person: ['crash-zoom', 'low-hero', 'push-in'], vehicle: ['wheel-level-chase', 'crash-zoom', 'dive'] },
  setup: { person: ['establishing', 'drone-flyover', 'pull-back-reveal'], vehicle: ['establishing', 'drone-flyover', 'follow-and-reveal'] },
  explain: { person: ['push-in', 'over-the-shoulder', 'two-shot', 'hero-arc', 'close-up', 'high-angle'], vehicle: ['hero-arc', 'follow-and-reveal', 'wheel-level-chase', 'orbit-360'] },
  action: { person: ['follow-and-reveal', 'threading-the-needle', 'dive', 'low-hero'], vehicle: ['wheel-level-chase', 'threading-the-needle', 'barrel-roll', 'dive'] },
  reveal: { person: ['tilt-up-reveal', 'pull-back-reveal', 'crane-up', 'gods-eye-to-hero'], vehicle: ['gods-eye-to-hero', 'pull-back-reveal', 'crane-up', 'tilt-up-reveal'] },
  turn: { person: ['dutch', 'vertigo', 'whip-pan'], vehicle: ['whip-pan', 'vertigo', 'dutch'] },
  question: { person: ['close-up', 'push-in'], vehicle: ['push-in', 'hero-arc'] },
  payoff: { person: ['hero-arc', 'orbit-360', 'crane-up', 'pull-back-reveal'], vehicle: ['orbit-360', 'hero-arc', 'drone-flyover', 'pull-back-reveal'] },
  cta: { person: ['close-up', 'push-in'], vehicle: ['hero-arc', 'push-in'] },
};
// A presenter who stays in place, filmed from the front half only (no moves that go behind the set).
const PRESENTER = {
  hook: ['crash-zoom', 'push-in', 'low-hero'],
  setup: ['pull-back-reveal', 'high-angle', 'push-in'],
  explain: ['push-in', 'hero-arc', 'close-up', 'high-angle', 'low-hero'],
  action: ['crash-zoom', 'low-hero', 'dutch', 'push-in'],
  reveal: ['pull-back-reveal', 'tilt-up-reveal', 'crane-up'],
  turn: ['dutch', 'vertigo', 'crash-zoom'],
  question: ['push-in', 'close-up'],
  payoff: ['crane-up', 'pull-back-reveal', 'hero-arc'],
  cta: ['push-in', 'hero-arc'],
};
const TWO_PEOPLE = new Set(['over-the-shoulder', 'two-shot']);
const VEHICLES = new Set(['car', 'truck', 'bike']);
const SPEED = { action: { high: 'slow-mo-hit' }, hook: { high: 'speed-burst' }, reveal: { high: 'ramp-in', mid: 'ramp-in' }, payoff: { high: 'hang-time' } };

function subjectFor(beat, cast) {
  const subjects = cast.filter((c) => c.subject !== false);
  const t = beat.text.toLowerCase();
  const named = subjects.find((c) => [c.id, c.name].filter(Boolean).some((n) => new RegExp(`\\b${String(n).toLowerCase().replace(/[^a-z0-9 ]/g, '')}\\b`).test(t)));
  return named || subjects[0] || null;
}

/**
 * Design camera shots for tagged beats. Every beat gets one shot; a beat longer than `maxShot` seconds
 * gets a second, tighter shot at its middle. Consecutive shots never repeat a template.
 * `cast` is the story sheet cast ([{ id, type, name }]).
 */
export function designShots(beats, cast = [], { maxShot = 6, presets = null } = {}) {
  const people = cast.filter((c) => (c.type || 'person') === 'person').length;
  const allowed = (id) => (!presets || presets[id]) && (!TWO_PEOPLE.has(id) || people >= 2);
  const shots = []; let last = null; const used = {};
  const pick = (intent, kind, avoid) => {
    const list = (kind === 'presenter' ? PRESENTER[intent] || PRESENTER.explain : (PICKS[intent] || PICKS.explain)[kind]).filter(allowed);
    // least used first, never the same as the previous shot
    const ranked = list.filter((id) => id !== avoid).sort((a, b) => (used[a] || 0) - (used[b] || 0) || list.indexOf(a) - list.indexOf(b));
    const id = ranked[0] || list[0] || 'push-in';
    used[id] = (used[id] || 0) + 1;
    return id;
  };
  for (const bt of beats) {
    const subj = subjectFor(bt, cast);
    const kind = subj && VEHICLES.has(subj.type) ? 'vehicle' : subj && !subj.path && (subj.presenter || cast.length === 1) ? 'presenter' : 'person';
    const len = r2(bt.end - bt.start);
    const parts = len > maxShot ? [r2(len / 2), r2(len - r2(len / 2))] : [len];
    parts.forEach((pl, k) => {
      const preset = k === 0 ? pick(bt.intent, kind, last) : pick(bt.intent === 'explain' ? 'question' : 'explain', kind, last);
      const speed = k === 0 ? SPEED[bt.intent]?.[bt.energy] : undefined;
      const line = bt.text.length > 140 ? bt.text.slice(0, 137) + '…' : bt.text;
      shots.push({
        len: pl, preset, ...(subj ? { subject: subj.id } : {}), ...(speed ? { speed } : {}),
        name: `${bt.id.toUpperCase()} ${INTENTS[bt.intent]?.label || bt.intent}${parts.length > 1 ? (k ? ' b' : ' a') : ''}`,
        beat: bt.id,
        what: bt.what || (k === 0 ? `Beat ${bt.id.slice(1)} (${INTENTS[bt.intent]?.label.toLowerCase() || bt.intent}): "${line}"` : ''),
        ...(bt.notes?.length ? { fix: bt.notes.map((x) => (typeof x === 'string' ? x : x.text)).join(' ') } : {}),
      });
      last = preset;
    });
  }
  // Lengths must add up to the beats exactly (rounding).
  const total = r2(beats.length ? beats[beats.length - 1].end - beats[0].start : 0);
  const sum = r2(shots.reduce((a, s) => a + s.len, 0));
  if (shots.length && sum !== total) shots[shots.length - 1].len = r2(shots[shots.length - 1].len + total - sum);
  return shots;
}

/** The camera templates that suit one beat, best first (same rules as designShots). Used by the re-edit loop. */
export function presetChoices(beat, cast = []) {
  const people = cast.filter((c) => (c.type || 'person') === 'person').length;
  const subj = subjectFor(beat, cast);
  const kind = subj && VEHICLES.has(subj.type) ? 'vehicle' : subj && !subj.path && (subj.presenter || cast.length === 1) ? 'presenter' : 'person';
  const list = kind === 'presenter' ? PRESENTER[beat.intent] || PRESENTER.explain : (PICKS[beat.intent] || PICKS.explain)[kind];
  return { kind, subject: subj?.id || null, presets: list.filter((id) => !TWO_PEOPLE.has(id) || people >= 2) };
}

// A talking-head stage for when no scene is given: the host, a back wall and two lights (no desk: it blocks low angles).
export const DEFAULT_STAGE = {
  ground: 'floor',
  style: 'Photoreal, cinematic studio look, soft key light, shallow depth of field.',
  cast: [{ id: 'host', type: 'person', name: 'Host', desc: 'the presenter, speaking to camera', at: [0, 0], face: 0, pose: 'stand', presenter: true }],
  props: [
    { type: 'wall', at: [0, -3], name: 'Back wall', scale: [2.5, 1.2, 1] },
    { type: 'lamp', at: [-2.6, -1.5], rot: 30 },
    { type: 'lamp', at: [2.6, -1.5], rot: -30 },
  ],
};

/** Stretch the cast's timed paths and poses from one clip length to another, so the action spans the beats. */
export function fitCastTiming(cast, from, to) {
  if (!(from > 0) || !(to > 0) || Math.abs(from - to) < 0.01) return cast;
  const k = to / from;
  return cast.map((c) => ({
    ...c,
    ...(c.path ? { path: c.path.map((q) => (q.length >= 4 ? [q[0], q[1], q[2], r2(q[3] * k)] : [q[0], q[1], r2(q[2] * k)])) } : {}),
    ...(c.poses ? { poses: c.poses.map(([s, pose]) => [r2(s * k), pose]) } : {}),
  }));
}

/**
 * Turn beats into a complete story sheet. `base` (optional) is an existing story sheet: its cast, props,
 * roads, style and sound are kept, its shots are replaced by beat shots, and its cast timing is stretched
 * to the new length. Without a base, the talking-head stage is used.
 */
export function beatSheet(beats, { base = null, title, words = [], maxShot = 6, presets = null } = {}) {
  const tagged = tagBeats(beats, words);
  const duration = tagged.length ? tagged[tagged.length - 1].end : 0;
  const stage = base || DEFAULT_STAGE;
  const baseLen = base?.shots ? base.shots.reduce((a, s) => a + (s.len || 0), 0) : 0;
  const cast = base ? fitCastTiming(stage.cast || [], baseLen, duration) : stage.cast;
  const shots = designShots(tagged, cast, { maxShot, presets });
  const sheet = {
    title: title || base?.title || 'Beat cut',
    aspect: base?.aspect || '16:9',
    ground: stage.ground || 'floor',
    style: stage.style,
    ...(stage.sound ? { sound: stage.sound } : {}),
    ...(base?.dof ? { dof: base.dof } : { dof: { fstop: 2 } }),
    cast,
    props: stage.props || [],
    ...(base?.roads ? { roads: base.roads } : {}),
    ...(base?.dress ? { dress: base.dress } : {}),
    shots,
    beats: tagged.map(({ id, start, end, w0, w1, text, intent, energy, what, notes, approved }) => ({ id, start, end, w0, w1, text, intent, energy, what, notes, approved })),
  };
  return sheet;
}

/** Beats as objects, from a sheet or project field that may hold plain seconds (older files). */
export function normalizeBeats(list, duration) {
  if (!Array.isArray(list) || !list.length) return [];
  if (typeof list[0] === 'number') return [];
  const out = list.filter((b) => b && Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start)
    .map((b, i) => ({ id: b.id || `b${String(i + 1).padStart(2, '0')}`, start: r2(b.start), end: r2(b.end), text: b.text || '', intent: INTENTS[b.intent] ? b.intent : 'explain', energy: b.energy || 'mid', what: b.what || '', notes: (b.notes || []).map((n) => (typeof n === 'string' ? { text: n } : n)), approved: !!b.approved, ...(Number.isInteger(b.w0) ? { w0: b.w0, w1: b.w1 } : {}), ...(b.clip ? { clip: String(b.clip) } : {}), ...(Number.isFinite(b.in) ? { in: b.in } : {}), ...(Number.isFinite(b.out) ? { out: b.out } : {}), ...(Number.isFinite(b.clipDur) ? { clipDur: b.clipDur } : {}) }))
    .sort((a, b) => a.start - b.start);
  if (duration && out.length) out[out.length - 1].end = Math.min(out[out.length - 1].end, duration);
  return out;
}

/** Validate beat objects from a sheet. Returns error strings. */
export function validateBeats(list) {
  const errs = [];
  if (!Array.isArray(list) || !list.length || typeof list[0] === 'number') return errs;
  const ids = new Set();
  list.forEach((b, i) => {
    if (!b || !Number.isFinite(b.start) || !Number.isFinite(b.end)) { errs.push(`Beat ${i + 1}: needs numeric "start" and "end".`); return; }
    if (b.end <= b.start) errs.push(`Beat ${i + 1}: "end" must be after "start".`);
    if (b.intent && !INTENTS[b.intent]) errs.push(`Beat ${i + 1}: unknown intent "${b.intent}". Intents: ${Object.keys(INTENTS).join(', ')}.`);
    if (b.id) { if (ids.has(b.id)) errs.push(`Duplicate beat id "${b.id}".`); ids.add(b.id); }
    if (i > 0 && b.start < list[i - 1].start) errs.push(`Beat ${i + 1}: beats must be in time order.`);
  });
  return errs;
}

/** The beat a time falls in (index), or -1. */
export function beatAt(beats, t) {
  for (let i = 0; i < beats.length; i++) if (t >= beats[i].start && (t < beats[i].end || i === beats.length - 1)) return i;
  return -1;
}

/** Shots (indexes) that overlap a beat. */
export function shotsInBeat(p, beat) {
  return p.shots.map((s, i) => ({ s, i })).filter(({ s }) => s.end > beat.start + 1e-3 && s.start < beat.end - 1e-3).map(({ i }) => i);
}

/**
 * A stable fingerprint of everything that changes how a beat's frames look, so per-beat renders can be
 * reused when nothing in that beat changed.
 */
export function beatFingerprint(p, beat, extra = '') {
  const pad = 0.5;
  const keys = p.camera.keys;
  const inRange = keys.filter((k) => k.t >= beat.start - pad && k.t <= beat.end + pad);
  const before = [...keys].reverse().find((k) => k.t < beat.start - pad);
  const after = keys.find((k) => k.t > beat.end + pad);
  const shots = shotsInBeat(p, beat).map((i) => p.shots[i]);
  const noId = (k, v) => (k === 'id' ? undefined : v);
  const payload = JSON.stringify([beat.start, beat.end, p.aspect, p.fps, p.dof, p.world, p.objects, shots, before, inRange, after, extra], noId);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < payload.length; i++) { const c = payload.charCodeAt(i); h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 + c, 2246822519) >>> 0; }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/** One line per beat for people and agents: time, intent, energy, the words and the shots on it. */
export function beatLines(p) {
  return (p.beats || []).map((b, i) => {
    const shots = shotsInBeat(p, b).map((k) => k + 1);
    return { index: i + 1, id: b.id, start: b.start, end: b.end, intent: b.intent, energy: b.energy, text: b.text, what: b.what, notes: b.notes, approved: b.approved, shots };
  });
}
