// Re-edit loop (docs/LOOP.md step 4): a note on one beat re-designs, re-renders and re-sends only that beat.
//
// The key is an exact per-beat frame hash: every frame the beat owns is evaluated (camera pose, lens,
// focus and every object's state) and hashed, together with the static scene. Two projects give the
// same hash for a beat exactly when that beat's blockout frames come out the same, so a change that
// stays inside one beat invalidates one beat, and a change that leaks (a speed ramp that shifts scene
// time for everything after it) is caught and billed honestly instead of being missed.
//
// Browser-safe: no Node APIs here. Files, renders and Kie calls live in server/reedit.mjs.
import { evaluate } from './evaluate.js';
import { applyCameraPreset, PRESETS_BY_ID } from './presets.js';
import { presetChoices, shotsInBeat, beatAt } from './beats.js';
import { notesIn, estimateCost } from './describe.js';

const CAST_TYPES = new Set(['person', 'car', 'truck', 'bike', 'ball']);

// 128-bit FNV-style hash over a string (four lanes). Stable across Node and browsers.
export function hash128(s) {
  let a = 0x811c9dc5, b = 0x01000193, c = 0x9e3779b9, d = 0x85ebca6b;
  for (let i = 0; i < s.length; i++) {
    const x = s.charCodeAt(i);
    a = Math.imul(a ^ x, 16777619) >>> 0;
    b = Math.imul(b + x, 2246822519) >>> 0;
    c = Math.imul(c ^ (x + i), 3266489917) >>> 0;
    d = Math.imul(d + (x ^ (i >>> 3)), 668265263) >>> 0;
  }
  return [a, b, c, d].map((h) => h.toString(16).padStart(8, '0')).join('');
}

const round = (k, v) => (typeof v === 'number' ? Math.round(v * 1e5) / 1e5 : k === 'id' || k === 'tracked' ? undefined : v);

/**
 * Frame range a beat owns: [f0, f1). Frame f shows time f/fps, so a beat owns exactly the frames whose
 * time falls inside it (ceil, not round: with round, a beat's first frame could still show the previous
 * beat's shot, and a v2v clip of that beat would carry a one-frame flash of the wrong shot).
 * render --beats uses the same tiling, so the ranges always tile the clip with no gap or overlap.
 */
export function beatFrames(p, beat) {
  const at = (t) => Math.max(0, Math.ceil(t * p.fps - 1e-6));
  return { f0: at(beat.start), f1: at(beat.end) };
}

/** What every frame of a scene shares: look, aspect, depth of field and the objects' static props. */
function staticScene(p) {
  const objs = p.objects.map(({ keys, id, ...rest }) => rest);
  return JSON.stringify([p.aspect, p.fps, p.dof, p.world, objs], round);
}

/**
 * Exact fingerprint of a beat's blockout frames. `extra` adds render settings (width, look).
 */
export function beatFrameHash(p, beat, extra = '') {
  const { f0, f1 } = beatFrames(p, beat);
  const parts = [staticScene(p), extra, f0, f1];
  for (let f = f0; f < f1; f++) {
    const e = evaluate(p, f / p.fps);
    const c = e.camera;
    parts.push(JSON.stringify([c.pos, c.quat, c.lens, c.focus, e.objects], round));
  }
  return hash128(parts.join('|'));
}

/** HappyWan rejects reference videos shorter than this; short beats are padded, and billed as this long (src/core/real.js). */
export const MIN_REF_SECONDS = 2;

/** What a beat's v2v prompt is made from (render --real's beatPrompt reads the same fields). */
function promptMaterial(p, beat) {
  const notes = (beat.notes || []).map((n) => (typeof n === 'string' ? n : n.text)).filter(Boolean);
  return JSON.stringify([p.style || '', p.objects.filter((o) => o.desc).map((o) => [o.name, o.type, o.desc]), beat.what || '', notes, notesIn(p, beat.start, beat.end).map((n) => n.fix)]);
}

/**
 * v2v cache key for a beat: its frames, what its prompt is made from, the model and the resolution.
 * The server passes render --real's own key instead (`keyFor`), so both paths share one cache.
 */
export function v2vKey(p, beat, { model = 'happywan/video', resolution = '1080P', extra = '' } = {}) {
  return hash128([beatFrameHash(p, beat, extra), promptMaterial(p, beat), model, resolution].join('\u241e'));
}

/** Per-beat state of a project: frame hash and v2v key for every beat. `keyFor(beat)` overrides the key. */
export function beatStates(p, opts = {}) {
  return (p.beats || []).map((b) => {
    const { f0, f1 } = beatFrames(p, b);
    return { id: b.id, start: b.start, end: b.end, f0, f1, frameHash: beatFrameHash(p, b, opts.extra || ''), v2vKey: opts.keyFor ? opts.keyFor(b) : v2vKey(p, b, opts) };
  });
}

/**
 * Compare two beat-state lists. A beat re-renders when its frames changed, and re-bills when its
 * v2v key changed and no cached real clip already exists for the new key (`cached` is a Set of keys).
 */
export function planReedit(before, after, { cached = new Set(), model = 'happywan/video', resolution = '1080P' } = {}) {
  const prev = new Map((before || []).map((s) => [s.id, s]));
  const beats = after.map((s) => {
    const was = prev.get(s.id);
    const rerender = !was || was.frameHash !== s.frameHash || was.f0 !== s.f0 || was.f1 !== s.f1;
    const changed = !was || was.v2vKey !== s.v2vKey;
    const fromCache = changed && cached.has(s.v2vKey);
    const rebill = changed && !fromCache;
    const seconds = Math.round((s.end - s.start) * 100) / 100;
    const billed = Math.max(MIN_REF_SECONDS, seconds);
    const cost = rebill ? estimateCost({ model, resolution, seconds: billed, refSeconds: billed }) : null;
    return { id: s.id, rerender, rev2v: changed, fromCache, rebill, seconds, credits: cost ? cost.credits : 0, usd: cost ? cost.usd : 0 };
  });
  const billed = beats.filter((b) => b.rebill);
  return {
    beats,
    rerender: beats.filter((b) => b.rerender).map((b) => b.id),
    rev2v: beats.filter((b) => b.rev2v).map((b) => b.id),
    rebill: billed.map((b) => b.id),
    reused: beats.filter((b) => !b.rerender && !b.rev2v).map((b) => b.id),
    credits: Math.round(billed.reduce((a, b) => a + b.credits, 0) * 100) / 100,
    usd: Math.round(billed.reduce((a, b) => a + b.usd, 0) * 100) / 100,
  };
}

/** The beat a note points at: by id, by output time in seconds, or by frame number. */
export function beatForNote(p, { beat, t, frame } = {}) {
  const beats = p.beats || [];
  if (beat) return beats.find((b) => b.id === String(beat).toLowerCase()) || null;
  const time = Number.isFinite(frame) ? frame / p.fps : t;
  if (!Number.isFinite(time)) return null;
  const i = beatAt(beats, time);
  return i >= 0 ? beats[i] : null;
}

// Words in a note that ask for a kind of shot. First match wins; the list is ordered best first.
const NOTE_WORDS = [
  [/\b(tighter|closer|tight|close[- ]?up|face|punch in)\b/, ['close-up', 'push-in', 'crash-zoom']],
  [/\b(wider|wide|establish|show (the )?(place|room|world)|pull (out|back))\b/, ['pull-back-reveal', 'establishing', 'high-angle', 'drone-flyover']],
  [/\b(energy|punchier|faster|snappier|hit harder|more impact)\b/, ['crash-zoom', 'whip-pan', 'low-hero']],
  [/\b(calmer|slower|gentle|softer|smooth)\b/, ['push-in', 'hero-arc']],
  [/\b(heroic|low angle|from below|powerful)\b/, ['low-hero', 'hero-arc', 'crane-up']],
  [/\b(overhead|from above|top down|bird'?s eye|high angle)\b/, ['high-angle', 'gods-eye-to-hero', 'drone-flyover']],
  [/\b(orbit|circle|around)\b/, ['orbit-360', 'hero-arc']],
  [/\b(reveal|unveil)\b/, ['tilt-up-reveal', 'pull-back-reveal', 'crane-up']],
  [/\b(uneasy|unease|tension|tilted|dutch|off balance)\b/, ['dutch', 'vertigo']],
  [/\b(follow|chase|track(ing)? (him|her|them|it))\b/, ['follow-and-reveal', 'wheel-level-chase']],
];

/** Camera templates a note asks for, best first (an exact template id or label in the note wins). */
export function presetsFromNote(text) {
  const t = String(text || '').toLowerCase();
  for (const id of Object.keys(PRESETS_BY_ID)) {
    if (t.includes(id) || t.includes(PRESETS_BY_ID[id].label.toLowerCase())) return [id];
  }
  for (const [re, ids] of NOTE_WORDS) if (re.test(t)) return ids;
  return [];
}

/** The cast list designShots expects, rebuilt from a project's objects. */
export function castOf(p) {
  return p.objects.filter((o) => CAST_TYPES.has(o.type)).map((o) => ({ id: o.id, type: o.type, name: o.name, ...(o.keys.length > 1 ? { path: true } : {}), ...(o.presenter ? { presenter: true } : {}) }));
}

/**
 * Re-design the shots of one beat only. Other beats' shots and camera keys are not touched; each
 * re-designed shot keeps its speed ramp and cut, so scene time (and so every later beat) stays put.
 * `preset` forces a template; otherwise the note's words pick one, else the next best template for
 * the beat's intent that differs from the current shot and its neighbours. `record: false` when the note
 * is already in beat.notes (typed in the Beats tab).
 * Returns { beat, shots: [{ index, from, to }] }.
 */
export function redesignBeat(p, beatId, { preset = null, note = '', record = true } = {}) {
  const beat = (p.beats || []).find((b) => b.id === String(beatId).toLowerCase());
  if (!beat) throw new Error(`No beat "${beatId}". Beats: ${(p.beats || []).map((b) => b.id).join(', ') || 'none'}.`);
  if (preset && !PRESETS_BY_ID[preset]) throw new Error(`Unknown camera preset: ${preset}`);
  const idx = shotsInBeat(p, beat).filter((i) => p.shots[i].start >= beat.start - 1e-3 && p.shots[i].end <= beat.end + 1e-3);
  if (!idx.length) throw new Error(`Beat ${beat.id} has no shot of its own (a shot spans past its edges). Run "redesign" once so cuts land on beats.`);
  const choice = presetChoices(beat, castOf(p));
  const wanted = preset ? [preset] : presetsFromNote(note);
  const changes = [];
  for (const i of idx) {
    const sh = p.shots[i];
    const from = sh.preset || null;
    const avoid = new Set([from, p.shots[i - 1]?.preset, p.shots[i + 1]?.preset].filter(Boolean));
    const to = preset
      || wanted.find((id) => !avoid.has(id))
      || wanted.find((id) => id !== from)
      || choice.presets.find((id) => !avoid.has(id))
      || Object.keys(PRESETS_BY_ID).find((id) => !avoid.has(id));
    const keep = { speed: sh.speed ? JSON.parse(JSON.stringify(sh.speed)) : sh.speed, cut: sh.cut, ramp: sh.ramp, name: sh.name, beat: sh.beat };
    applyCameraPreset(p, i, to, sh.track || sh.follow?.id || choice.subject || undefined);
    // keep timing: a template may set its own speed ramp, which would shift scene time for every later beat
    if (keep.speed === undefined) delete sh.speed; else sh.speed = keep.speed;
    if (keep.ramp === undefined) delete sh.ramp; else sh.ramp = keep.ramp;
    sh.cut = i === 0 ? true : keep.cut;
    sh.name = keep.name; if (keep.beat) sh.beat = keep.beat;
    changes.push({ index: i, from, to });
  }
  if (note && record) beat.notes = [...(beat.notes || []), { text: note, at: new Date().toISOString() }];
  beat.approved = false;
  return { beat, shots: changes };
}

/**
 * Notes typed in the Beats tab since the last re-edit. `seen` maps beat id -> how many notes that beat had
 * then. Returns [{ beat, text, tab: true }], one per beat (its newest note drives the redesign).
 */
export function notesFromTab(p, seen = {}) {
  const out = [];
  for (const b of p.beats || []) {
    const list = (b.notes || []).map((n) => (typeof n === 'string' ? n : n.text)).filter(Boolean);
    if (list.length > (seen[b.id] || 0)) out.push({ beat: b.id, text: list[list.length - 1], tab: true });
  }
  return out;
}

/** How many notes each beat has, for notesFromTab next time. */
export function noteCounts(p) {
  return Object.fromEntries((p.beats || []).map((b) => [b.id, (b.notes || []).length]));
}

/**
 * Re-edit notes from an edit .blend's timeline markers (blender/reedit/vse_read.py output).
 * A marker named "note: ..." (or "NOTE b03 ...", any case) is a note on the beat under it; a beat id
 * right after "note" wins over the marker's frame. `applied` (Set of "frame|name") skips old notes.
 */
export function notesFromMarkers(p, vse, applied = new Set()) {
  const out = [];
  const start = vse?.frame_start ?? 1;
  for (const m of vse?.markers || []) {
    const mm = /^\s*note\b[\s:.-]*(b\d+\b)?[\s:.-]*(.*)$/i.exec(m.name || '');
    if (!mm) continue;
    const sig = `${m.frame}|${m.name}`;
    if (applied.has(sig)) continue;
    const frame = m.frame - start;
    // The beat strip under the marker wins (trims in the edit shift the timeline away from project time);
    // with no tagged strips, the marker's frame is read as project time.
    const under = (vse.strips || []).find((s) => s.beat && (s.type === 'MOVIE' || s.type === 'COLOR') && m.frame >= s.start && m.frame < s.end);
    const beat = mm[1] ? beatForNote(p, { beat: mm[1] }) : under ? beatForNote(p, { beat: under.beat }) : beatForNote(p, { frame });
    if (!beat) continue;
    out.push({ beat: beat.id, text: mm[2].trim(), frame, marker: m.name, sig });
  }
  return out;
}

/**
 * A plain report of one re-edit: which beats changed, what re-billed, and sha256 proof that every other
 * beat's files are byte-identical. `files` maps beat id -> { blockout: [shaBefore, shaAfter], real: [...] }.
 */
export function reeditReport({ plan, notes = [], files = {}, sent = [], dryRun = [], strips = [], model, resolution, gate = null }) {
  const short = (h) => (h ? h.slice(0, 12) : '-');
  const lines = ['# Re-edit report', '', `Model ${model}, ${resolution}. Billed lines are estimates (Kie bills input + output seconds).`, ''];
  if (notes.length) {
    lines.push('## Notes');
    for (const n of notes) lines.push(`- ${n.beat}: "${n.text}"${n.marker ? ` (VSE marker at frame ${n.frame})` : ''}${n.shots ? ` -> ${n.shots.map((s) => `${s.from || 'none'} => ${s.to}`).join(', ')}` : ''}`);
    lines.push('');
  }
  lines.push('## Beats', '', '| Beat | Blockout | v2v | Billed | Blockout sha256 before -> after | Real sha256 before -> after |', '|---|---|---|---|---|---|');
  let identical = 0, ok = true;
  for (const b of plan.beats) {
    const f = files[b.id] || {};
    const bl = f.blockout || [], rl = f.real || [];
    const same = bl[0] === bl[1] && rl[0] === rl[1];
    if (!b.rerender && !b.rev2v) { if (same) identical++; else ok = false; }
    const v2v = b.rev2v ? (b.fromCache ? 'from cache' : sent.includes(b.id) ? 'sent' : dryRun.includes(b.id) ? 'dry run' : 'pending') : 'kept';
    const col = (x) => `${short(x[0])} -> ${short(x[1])}${x[0] && x[0] === x[1] ? ' (same)' : ''}`;
    lines.push(`| ${b.id} | ${b.rerender ? 're-rendered' : 'kept'} | ${v2v} | ${b.rebill ? `${b.credits} cr ($${b.usd.toFixed(2)})` : '-'} | ${col(bl)} | ${col(rl)} |`);
  }
  const untouched = plan.beats.filter((b) => !b.rerender && !b.rev2v).length;
  lines.push('', `${dryRun.length && !sent.length ? 'Would re-bill' : 'Re-billed'}: ${plan.rebill.length ? plan.rebill.join(', ') : 'nothing'} = ${plan.credits} credits ($${plan.usd.toFixed(2)})${dryRun.length ? `. Not sent (${gate || 'dry run'}); nothing was billed. BLENDIT_SEND=1 and --yes send it` : ''}.`);
  lines.push(`Untouched beats byte-identical: ${identical}/${untouched}${ok ? '' : ' (MISMATCH: a beat that should not change did)'}.`);
  if (strips.length) {
    lines.push('', '## Edit strips swapped');
    for (const s of strips) lines.push(`- ${s.id}: frames ${s.start}-${s.end}, ${s.from ? s.from.split('/').pop() : 'new'} -> ${s.to.split('/').pop()}`);
  }
  return { markdown: lines.join('\n') + '\n', identical, untouched, ok };
}
