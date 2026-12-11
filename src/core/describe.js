// Plain-language camera descriptions, the timed prompt, the conflict check and the pacing check.
import { CATALOG, GROUNDS, objectById } from './model.js';
import { evaluateCamera, objectState, sceneAt, takes, aimPoint, cameraForward, vfovDeg, aspectNumber } from './evaluate.js';
import { PRESETS_BY_ID, SPEED_BY_ID } from './presets.js';
import { normSpeed, speedIntegral } from './curves.js';
import { subjectVisibility } from './visibility.js';

// Presets that are meant to show the subject small against a big world.
export const WIDE_PRESETS = new Set(['establishing', 'pull-back-reveal', 'drone-flyover', 'gods-eye-to-hero', 'tilt-up-reveal', 'crash-zoom']);

const r1 = (x) => Math.round(x * 10) / 10;
const rx = (x) => (x < 0.1 ? Math.round(x * 100) / 100 : r1(x));
const fmtS = (x) => (Math.abs(x - Math.round(x)) < 0.05 ? String(Math.round(x)) : r1(x).toFixed(1));
const meters = (x) => (x < 1 ? `${r1(x)} m` : x < 10 ? `${r1(x)} m` : `${Math.round(x)} m`);

export function lensWord(mm) {
  if (mm < 16) return 'fisheye-wide';
  if (mm < 24) return 'ultra-wide';
  if (mm < 35) return 'wide';
  if (mm < 60) return 'normal';
  if (mm < 100) return 'portrait telephoto';
  return 'long telephoto';
}

// fill = subject height / visible frame height
export function shotSize(fill, person = true) {
  if (person) {
    if (fill > 7) return 'extreme close-up';
    if (fill > 3.6) return 'close-up';
    if (fill > 2.25) return 'medium close-up';
    if (fill > 1.5) return 'medium shot';
    if (fill > 0.75) return 'full shot';
    if (fill > 0.3) return 'wide shot';
    return 'extreme wide shot';
  }
  if (fill > 1.5) return 'tight detail shot';
  if (fill > 0.75) return 'frame-filling shot';
  if (fill > 0.3) return 'wide shot';
  return 'extreme wide shot';
}

const COMMON = new Set(['person', 'runner', 'man', 'woman', 'driver', 'hero', 'villain', 'kid', 'child', 'girl', 'boy', 'guard', 'courier', 'cop', 'soldier', 'rider', 'dancer', 'stranger', 'pilot']);
export function ref(o) {
  if (!o) return 'the subject';
  const n = String(o.name || CATALOG[o.type]?.label || 'subject');
  if (o.type === 'person' && /^[A-Z][a-z]+( [A-Z][a-z]+)?$/.test(n) && !COMMON.has(n.toLowerCase())) return n;
  return 'the ' + n.charAt(0).toLowerCase() + n.slice(1);
}
const endDot = (x) => x.trim().replace(/([^.!?"\u201d'])$/, '$1.');
const rel = (p, shot, c) => {
  if (!shot.follow) return c.pos;
  const o = objectById(p, shot.follow.id);
  if (!o) return c.pos;
  const st = objectState(o, c.s).pos;
  return [c.pos[0] - st[0], c.pos[1] - st[1], c.pos[2] - st[2]];
};

function subjectOf(p, shot) {
  const id = shot.track || shot.follow?.id;
  return id ? objectById(p, id) : null;
}

// How much of the frame height the subject fills (1 = exactly frame height).
function frameFill(p, cam, obj) {
  if (!obj) return null;
  const st = objectState(obj, cam.s);
  const cat = CATALOG[obj.type] || CATALOG.box;
  const aim = aimPoint(obj, st);
  const d = Math.hypot(aim[0] - cam.pos[0], aim[1] - cam.pos[1], aim[2] - cam.pos[2]);
  const frameH = 2 * d * Math.tan((vfovDeg(cam.lens, aspectNumber(p.aspect)) * Math.PI) / 360);
  const sitting = obj.type === 'person' && ['sit', 'crouch'].includes(st.pose) ? 0.72 : 1;
  const h = obj.type === 'person' ? cat.height * sitting * (obj.scale?.[1] || 1) : Math.max(cat.size[1], Math.min(cat.size[0], cat.size[2])) * (obj.scale?.[1] || 1);
  return { fill: h / frameH, dist: d };
}

export function describeSpeed(p, shot) {
  const prof = normSpeed(shot.speed);
  const len = shot.end - shot.start;
  const vs = prof.map((x) => x[1]);
  const min = Math.min(...vs), max = Math.max(...vs);
  if (Math.abs(min - 1) < 0.01 && Math.abs(max - 1) < 0.01) return '';
  if (Math.abs(min - max) < 0.01) return min < 1 ? `in slow motion at ${rx(min)}x speed` : `sped up ${r1(max)}x`;
  const parts = [];
  const name = shot.ramp && SPEED_BY_ID[shot.ramp] ? SPEED_BY_ID[shot.ramp].label.toLowerCase() : 'speed ramp';
  // find slowest stretch
  let a = null, b = null;
  for (const [u, v] of prof) if (Math.abs(v - min) < 0.01) { if (a === null) a = u; b = u; }
  const ta = shot.start + a * len, tb = shot.start + b * len;
  if (min === 0) parts.push(`${name}: the action freezes at ${fmtS(ta)} s while the camera keeps moving`);
  else if (min < 1) parts.push(`${name}: action slows to ${rx(min)}x from ${fmtS(ta)} to ${fmtS(tb)} s`);
  if (max > 1.05) parts.push(`action speeds up to ${r1(max)}x`);
  return parts.join(', ');
}

function movementWords(p, shot, c0, c1, cm) {
  const words = [];
  const a0 = rel(p, shot, c0), a1 = rel(p, shot, c1);
  const d = [a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]];
  const dist = Math.hypot(...d);
  const f = cameraForward(cm);
  const right = [-f[2], 0, f[0]];
  const rl = Math.hypot(right[0], right[2]) || 1;
  const fwd = (d[0] * f[0] + d[1] * f[1] + d[2] * f[2]);
  const side = (d[0] * right[0] + d[2] * right[2]) / rl;
  const dPan = ((c1.pan - c0.pan + 540) % 360) - 180;
  const len = shot.end - shot.start;
  const fast = dist / Math.max(0.1, len) > 6;
  if (shot.follow?.mode === 'mount') words.push('riding with the subject');
  else if (shot.follow) words.push(`travelling with ${ref(subjectOf(p, shot))}`);
  if (dist < 0.3 && Math.abs(dPan) < 3 && Math.abs(c1.lens - c0.lens) < 2) words.push(shot.follow ? 'holding its distance' : 'locked off');
  else {
    if (Math.abs(fwd) > 0.6 && Math.abs(fwd) >= Math.abs(side)) words.push(fwd > 0 ? (fast ? 'rushing forward' : 'pushing in') : 'pulling back');
    if (Math.abs(side) > 0.8 && Math.abs(side) > Math.abs(fwd) * 0.6) words.push(shot.track ? `arcing ${side > 0 ? 'right' : 'left'} around the subject` : `trucking ${side > 0 ? 'right' : 'left'}`);
    if (Math.abs(d[1]) > 1) words.push(d[1] > 0 ? `craning up to ${meters(c1.pos[1])}` : `descending to ${meters(Math.max(0, c1.pos[1]))}`);
    if (Math.abs(dPan) > 25 && !shot.track) words.push(`panning ${dPan > 0 ? 'left' : 'right'} ${Math.round(Math.abs(dPan))}°`);
    if (Math.abs(c1.lens - c0.lens) > 4) words.push(`${c1.lens > c0.lens ? 'zooming in' : 'zooming out'} to ${Math.round(c1.lens)} mm`);
    if (Math.abs(c1.roll - c0.roll) > 90) words.push(`rolling ${Math.round(Math.abs(c1.roll - c0.roll))}°`);
  }
  return words;
}

// One sentence per shot: lens, height, angle, framing, movement, speed.
export function describeShot(p, si) {
  const shot = p.shots[si];
  const len = shot.end - shot.start;
  const c0 = evaluateCamera(p, shot.start + 0.001);
  const c1 = evaluateCamera(p, Math.max(shot.start, shot.end - 0.02));
  const cm = evaluateCamera(p, shot.start + len / 2);
  const ground = GROUNDS[p.world?.ground]?.word || 'the ground';
  const subj = subjectOf(p, shot);
  const bits = [];
  const lens0 = Math.round(c0.lens), lens1 = Math.round(c1.lens);
  bits.push(lens0 === lens1 ? `${lens0} mm ${lensWord(lens0)} lens` : `${lens0} to ${lens1} mm`);
  const h = cm.pos[1];
  if (h < 0) bits.push(`starting below ${ground}`);
  else if (h < 1.0) bits.push(`${meters(h)} off ${ground}`);
  else if (h < 2.2) bits.push(`at ${meters(h)}, eye level`);
  else bits.push(`${meters(h)} up`);
  const tilt = cm.tilt;
  if (tilt < -75) bits.push("looking straight down (god's eye)");
  else if (tilt < -25) bits.push('high angle looking down');
  else if (tilt > 12) bits.push('low angle looking up');
  if (Math.abs(cm.roll % 360) > 8 && Math.abs(c1.roll - c0.roll) < 90) bits.push(`dutch tilt ${Math.round(cm.roll)}°`);
  if (subj) {
    const ff = frameFill(p, cm, subj);
    if (ff) bits.push(`${shotSize(ff.fill, subj.type === 'person')} of ${ref(subj)} from ${meters(ff.dist)}`);
  }
  if (shot.track && subj) bits.push(`keeping ${ref(subj)} framed`);
  bits.push(...movementWords(p, shot, c0, c1, cm));
  if (p.dof?.enabled) bits.push(`shallow focus at f/${p.dof.fstop}`);
  const sp = describeSpeed(p, shot);
  if (sp) bits.push(sp);
  return bits.join(', ');
}

export function presetLabel(shot) {
  if (shot.name) return shot.name;
  if (shot.preset && PRESETS_BY_ID[shot.preset]) return PRESETS_BY_ID[shot.preset].label.toLowerCase();
  return 'shot';
}

export function notesIn(p, t0, t1) {
  return p.notes.filter((n) => n.t1 > t0 + 0.05 && n.t0 < t1 - 0.05);
}

export function shotLines(p) {
  return p.shots.map((sh, i) => {
    const notes = notesIn(p, sh.start, sh.end);
    const what = notes.map((n) => n.what).filter(Boolean).join(' ');
    const fix = notes.map((n) => n.fix).filter(Boolean).join(' ');
    const desc = describeShot(p, i);
    return { index: i + 1, start: sh.start, end: sh.end, label: presetLabel(sh), cut: i > 0 && sh.cut, camera: desc, what, fix, preset: sh.preset, ramp: sh.ramp };
  });
}

// HappyWan / Seedance style timed prompt.
export function buildPrompt(p, opts = {}) {
  const lines = shotLines(p);
  const cuts = lines.filter((l) => l.cut).length;
  const tk = takes(p).length;
  const out = [];
  const shotsWord = tk === 1 ? 'One single continuous take, no cuts' : `${tk} shots joined by hard cuts`;
  out.push(`${shotsWord}, ${fmtS(p.duration)} seconds, ${p.aspect}.${p.title ? ` "${p.title}".` : ''}`);
  if (opts.withReference !== false) out.push('Video1 is a grey 3D blockout: follow its camera path, lens, framing, timing and the blocking of every subject exactly, and replace every grey placeholder with real, fully detailed people, vehicles and places.');
  const cast = p.objects.filter((o) => o.desc || CATALOG[o.type]?.subject);
  if (cast.length) out.push('Cast: ' + cast.map((o) => `${ref(o)}${o.desc ? ` is ${o.desc}` : ''}`).join('; ') + '.');
  if (p.style) out.push(`Style: ${p.style}`);
  // group lines into takes for the shot numbering
  let shotNo = 0;
  for (const l of lines) {
    if (l.index === 1 || l.cut) shotNo++;
    const head = l.index === 1 || l.cut ? `Shot ${shotNo} (${fmtS(l.start)}-${fmtS(l.end)} s), ${l.label}` : `Continuing (${fmtS(l.start)}-${fmtS(l.end)} s), ${l.label}`;
    let s = `${head}: ${l.camera}.`;
    if (l.what) s += ` ${endDot(l.what)}`;
    if (l.fix) s += ` Camera note: ${endDot(l.fix)}`;
    out.push(s);
  }
  if (p.sound) out.push(`Sound: ${endDot(p.sound)}`);
  out.push('No subtitles, no on-screen text, no logos, no grey placeholder look in the final image.');
  return out.join('\n');
}

// ---------- checks ----------
const has = (txt, re) => re.test(String(txt || '').toLowerCase());

export function checkProject(p) {
  const issues = [];
  const add = (level, where, msg, fix) => issues.push({ level, where, msg, fix });
  if (p.duration > 45) add('error', 'project', `Take is ${fmtS(p.duration)} s; HappyWan accepts at most 45 s per generation.`, 'Split into two projects or shorten shots.');
  if (p.duration < 2) add('error', 'project', 'Take is shorter than 2 s; video models need at least 2 s.', 'Lengthen the take.');
  const ids = new Set(p.objects.map((o) => o.id));
  const persons = p.objects.filter((o) => o.type === 'person');
  let prevSide = null;
  p.shots.forEach((sh, i) => {
    const where = `shot ${i + 1} (${fmtS(sh.start)}-${fmtS(sh.end)} s)`;
    const len = sh.end - sh.start;
    if (len < 0.5) add('error', where, `Shot is only ${fmtS(len)} s long; models drop cuts shorter than half a second.`, 'Merge it or make it at least 0.8 s.');
    else if (len < 0.9) add('warn', where, `Shot is ${fmtS(len)} s; very short shots are often skipped by the model.`, 'Aim for 1 s or more.');
    if (sh.track && !ids.has(sh.track)) add('error', where, 'Tracks a subject that no longer exists.', 'Pick a new subject or turn tracking off.');
    if (sh.follow && !ids.has(sh.follow.id)) add('error', where, 'Follows a subject that no longer exists.', 'Pick a new subject or turn follow off.');
    const c0 = evaluateCamera(p, sh.start + 0.001), c1 = evaluateCamera(p, Math.max(sh.start, sh.end - 0.02)), cm = evaluateCamera(p, (sh.start + sh.end) / 2);
    const ra = rel(p, sh, c0), rb = rel(p, sh, c1);
    const moved = Math.hypot(rb[0] - ra[0], rb[1] - ra[1], rb[2] - ra[2]);
    const panned = Math.abs(((c1.pan - c0.pan + 540) % 360) - 180);
    const zoomed = Math.abs(c1.lens - c0.lens);
    const notes = notesIn(p, sh.start, sh.end);
    const text = notes.map((n) => `${n.what} ${n.fix}`).join(' ');
    if (has(text, /\b(static|locked[- ]off|on a tripod|tripod shot|does not move|doesn't move|no camera move(ment)?)\b/) && (moved > 0.5 || panned > 5)) add('warn', where, `Notes say the camera is static, but it moves ${r1(moved)} m and pans ${Math.round(panned)}°.`, 'Remove the camera keys or change the note.');
    if (has(text, /\b(slow[- ]?mo(tion)?|slowed|in slow)\b/) && Math.min(...normSpeed(sh.speed).map((x) => x[1])) > 0.95) add('warn', where, 'Notes mention slow motion, but the shot plays at real time.', 'Apply a speed ramp (Slow-mo hit, Ramp in) to the shot.');
    if (has(text, /\bclose[- ]?up\b/)) {
      const subj = subjectOf(p, sh);
      const ff = subj && frameFill(p, cm, subj);
      if (ff && ff.fill < (subj.type === 'person' ? 3 : 1)) add('warn', where, `Notes ask for a close-up, but the camera sees a ${shotSize(ff.fill, subj.type === 'person')}.`, 'Move the camera closer or use a longer lens (85 mm).');
    }
    if (has(text, /\bzoom/) && zoomed < 2 && !has(text, /no zoom/)) add('info', where, 'Notes mention a zoom, but the lens does not change.', 'Key the lens, or use the Crash zoom / Vertigo template.');
    if (has(text, /\bpan(s|ning)? left\b/) && panned > 5 && ((c1.pan - c0.pan + 540) % 360) - 180 < 0) add('warn', where, 'Notes say pan left, but the camera pans right.', 'Swap the pan keys.');
    if (has(text, /\bpan(s|ning)? right\b/) && panned > 5 && ((c1.pan - c0.pan + 540) % 360) - 180 > 0) add('warn', where, 'Notes say pan right, but the camera pans left.', 'Swap the pan keys.');
    if (has(text, /\bhandheld\b/)) add('info', where, 'Handheld is described only in words; the blockout camera is smooth.', 'Keep the word in the note; the model adds the shake.');
    // camera under ground (fine only for breaking-the-surface)
    if (cm.pos[1] < 0.05 && sh.preset !== 'breaking-the-surface') add('warn', where, `Camera is ${r1(cm.pos[1])} m from the ground at mid-shot.`, 'Raise the camera above 0.1 m.');
    // camera inside a solid object
    for (const o of p.objects) {
      if (['water'].includes(o.type) || o.id === sh.follow?.id) continue;
      const cat = CATALOG[o.type] || CATALOG.box;
      const st = objectState(o, cm.s);
      const sz = cat.size.map((v, k) => v * (o.scale?.[k] || 1) / 2);
      const dx = cm.pos[0] - st.pos[0], dz = cm.pos[2] - st.pos[2];
      const a = (-st.rotY * Math.PI) / 180;
      const lx = dx * Math.cos(a) + dz * Math.sin(a), lz = -dx * Math.sin(a) + dz * Math.cos(a);
      if (Math.abs(lx) < sz[0] * 0.9 && Math.abs(lz) < sz[2] * 0.9 && cm.pos[1] > st.pos[1] && cm.pos[1] < st.pos[1] + cat.size[1] * (o.scale?.[1] || 1) * 0.95) {
        add('warn', where, `Camera is inside the ${o.name} at mid-shot.`, 'Move the camera key out of the object.');
        break;
      }
    }
    // is the tracked / followed subject actually visible and big enough?
    const subj = subjectOf(p, sh);
    if (subj) {
      const v = subjectVisibility(p, (sh.start + sh.end) / 2, subj.id);
      const wide = WIDE_PRESETS.has(sh.preset);
      if (v.inside) add('warn', where, `Camera is inside ${subj.name} at mid-shot; the frame shows the inside of the grey box.`, 'Move the camera out, or widen the template distance.');
      else if (v.inFrame === 0) add('warn', where, `${subj.name} is out of frame at mid-shot.`, 'Turn on Track for this shot, or re-aim the key.');
      else if (v.visible < 0.35) add('warn', where, `${subj.name} is hidden at mid-shot (${Math.round(v.visible * 100)}% visible${v.blocker ? `, blocked by the ${v.blocker}` : ''}).`, v.blocker ? `Move the ${v.blocker} or the camera so the line of sight is clear.` : 'Move the camera so the line of sight is clear.');
      if (!v.inside && v.inFrame > 0 && v.fill < 0.03 && !(wide && v.fill >= 0.004)) add('warn', where, `${subj.name} fills only ${(v.fill * 100).toFixed(1)}% of the frame at mid-shot (${Math.round(v.distance)} m away).`, 'Move the camera closer or use a longer lens; aim for 3% or more.');
      else if (!v.inside && v.inFrame > 0 && v.fill < 0.03 && wide) add('info', where, `${subj.name} is small in frame (${(v.fill * 100).toFixed(1)}%), as a ${PRESETS_BY_ID[sh.preset]?.label || 'wide'} shot intends.`, 'Fine for a reveal; make sure the model knows where to look.');
    }
    // 180 degree rule across hard cuts for two-person scenes
    if (persons.length >= 2) {
      const a = objectState(persons[0], cm.s).pos, b = objectState(persons[1], cm.s).pos;
      const side = Math.sign((b[0] - a[0]) * (cm.pos[2] - a[2]) - (b[2] - a[2]) * (cm.pos[0] - a[0]));
      if (i > 0 && sh.cut && prevSide !== null && side !== 0 && side !== prevSide && sh.preset !== 'pov') add('warn', where, `Camera crosses the line between ${persons[0].name} and ${persons[1].name} on this cut (180 degree rule).`, 'Keep the camera on the same side, or show the move on screen.');
      if (side !== 0) prevSide = side;
    }
    const camKeys = p.camera.keys.filter((k) => k.t >= sh.start && k.t < sh.end);
    if (!camKeys.length && i > 0 && sh.cut) add('info', where, 'No camera keys: the shot repeats the last framing.', 'Apply a template or add a key (K).');
  });
  for (const n of p.notes) if (n.t1 <= n.t0) add('warn', `note at ${fmtS(n.t0)} s`, 'Note has no length.', 'Drag its end handle.');
  return issues;
}

export function pacing(p) {
  const lens = takes(p).map((t) => t.end - t.start);
  const n = lens.length;
  const avg = p.duration / n;
  const out = { shots: n, cutsPerMinute: r1(((n - 1) / p.duration) * 60), averageShot: r1(avg), shortest: r1(Math.min(...lens)), longest: r1(Math.max(...lens)), notes: [] };
  if (n > 1 && avg < 1.2) out.notes.push('Very fast cutting (under 1.2 s average). Video models may merge or drop shots.');
  if (n === 1 && p.duration > 12) out.notes.push('One long take: make sure the camera move has a clear beginning, middle and end.');
  if (Math.max(...lens) > 3 * avg && n > 2) out.notes.push('One shot is much longer than the rest; check it is meant to breathe.');
  const beats = p.reference?.beats || [];
  if (beats.length && n > 1) {
    const offs = takes(p).slice(1).map((t) => Math.min(...beats.map((b) => Math.abs(b - t.start))));
    const off = offs.filter((x) => x > 0.15).length;
    if (off) out.notes.push(`${off} cut(s) land more than 0.15 s from a beat marker. Snap cuts to beats with the timeline (hold Shift while dragging).`);
    else out.notes.push('Every cut lands on a beat marker.');
  }
  const lastStill = p.shots[p.shots.length - 1];
  if (lastStill && !notesIn(p, lastStill.start, lastStill.end).some((x) => x.what)) out.notes.push('The final shot has no "what happens" note: write the ending, or the model will drift in the last seconds.');
  return out;
}

// ---------- shot sheet export ----------
export function exportSheet(p) {
  return {
    app: 'blendit', kind: 'shot-sheet', version: 1,
    title: p.title, duration: p.duration, fps: p.fps, aspect: p.aspect, ground: p.world?.ground,
    style: p.style, sound: p.sound,
    cast: p.objects.map((o) => ({ id: o.id, type: o.type, name: o.name, desc: o.desc || '' })),
    shots: shotLines(p).map((l, i) => ({ ...l, track: p.shots[i].track, follow: p.shots[i].follow, speed: p.shots[i].speed, sceneStart: r1(sceneAt(p, l.start)), sceneEnd: r1(sceneAt(p, l.end)) })),
    notes: p.notes,
    beats: p.beats?.length ? p.beats : p.reference?.beats || [],
    pacing: pacing(p),
    issues: checkProject(p),
    prompt: buildPrompt(p),
  };
}

// ---------- cost ----------
export const RATES = {
  'happywan/video': { '480P': 10, '720P': 20, '1080P': 40, refFactor: 1 },
  'happywan/video-prime': { '480P': 13.6, '720P': 28, '1080P': 56, ref: { '480P': 8.16, '720P': 16.8, '1080P': 33.6 } },
};
export const USD_PER_CREDIT = 0.005;

export function estimateCost({ model = 'happywan/video', resolution = '480P', seconds = 10, refSeconds = 0 }) {
  const r = RATES[model] || RATES['happywan/video'];
  const out = (r[resolution] || r['1080P']) * seconds;
  const refRate = r.ref ? r.ref[resolution] : r[resolution];
  const inp = refRate * refSeconds;
  const credits = Math.round((out + inp) * 100) / 100;
  return { model, resolution, seconds, refSeconds, credits, usd: Math.round(credits * USD_PER_CREDIT * 100) / 100, perSecond: r[resolution], refPerSecond: refRate };
}

export { fmtS };
