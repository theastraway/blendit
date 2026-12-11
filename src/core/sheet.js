// Story sheets: a small hand-written JSON (one line per shot) that builds into a full project.
//
// {
//   "title": "Snowy pass", "aspect": "16:9", "ground": "snow", "style": "...", "sound": "...",
//   "cast":  [{ "id": "car", "type": "car", "name": "Rally car", "desc": "red 90s rally hatchback",
//               "path": [[x, z, s], ...] | "at": [x, z], "face": deg, "pose": "stand", "poses": [[s, "run"], ...] }],
//   "props": [{ "type": "tree", "at": [x, z], "rot": 0, "scale": 1 }],
//   "roads": [{ "follow": "car", "width": 9, "banks": 1.2, "extend": [30, 30] } | { "points": [[x, z], ...], "width": 8 }],
//   "dress": [{ "road": 0, "type": "tree", "every": 12, "offset": [9, 20], "scale": [0.8, 1.4], "seed": 1, "keepClear": [[x, z, r]] }],
//   "shots": [{ "len": 4, "preset": "wheel-level-chase", "subject": "car", "speed": "slow-mo-hit",
//               "name": "...", "what": "...", "fix": "...", "cut": true }],
//   "beats": [1.0, 2.5]   or beat objects (see beats.js):
//   "beats": [{ "id": "b01", "start": 0, "end": 3.2, "text": "...", "intent": "hook", "what": "...", "notes": [] }]
// }
import { CATALOG, newObject, newProject, newShot, normalizeProject, sortProject, uid } from './model.js';
import { roadAlong, dressRoad } from './roads.js';
import { applyCameraPreset, applySpeedPreset, PRESETS_BY_ID, SPEED_BY_ID, firstSubject } from './presets.js';
import { normalizeBeats, validateBeats } from './beats.js';

export function validateSheet(sheet) {
  const errs = [];
  if (!sheet || typeof sheet !== 'object') return ['Sheet is not a JSON object.'];
  if (!Array.isArray(sheet.shots) || !sheet.shots.length) errs.push('Sheet needs a non-empty "shots" array.');
  const ids = new Set();
  for (const c of sheet.cast || []) {
    if (!c.id) errs.push('Every cast member needs an "id".');
    if (ids.has(c.id)) errs.push(`Duplicate cast id "${c.id}".`);
    ids.add(c.id);
    if (c.type && !CATALOG[c.type]) errs.push(`Cast "${c.id}": unknown type "${c.type}". Types: ${Object.keys(CATALOG).join(', ')}.`);
    if (!c.path && !c.at) errs.push(`Cast "${c.id}": give "at": [x, z] or "path": [[x, z, seconds], ...].`);
  }
  for (const pr of sheet.props || []) if (!CATALOG[pr.type]) errs.push(`Prop: unknown type "${pr.type}".`);
  (sheet.roads || []).forEach((r, i) => {
    if (r.follow && !ids.has(r.follow)) errs.push(`Road ${i + 1}: "follow" names "${r.follow}", which is not in the cast.`);
    if (!r.follow && !(Array.isArray(r.points) && r.points.length >= 2)) errs.push(`Road ${i + 1}: give "follow": castId or "points": [[x, z], ...] (two or more).`);
  });
  (sheet.dress || []).forEach((d, i) => {
    if (!CATALOG[d.type]) errs.push(`Dress ${i + 1}: unknown type "${d.type}".`);
    if (!(sheet.roads || [])[d.road || 0]) errs.push(`Dress ${i + 1}: road ${d.road || 0} does not exist.`);
  });
  (sheet.shots || []).forEach((s, i) => {
    if (!(s.len > 0)) errs.push(`Shot ${i + 1}: "len" (seconds) must be > 0.`);
    if (s.preset && !PRESETS_BY_ID[s.preset]) errs.push(`Shot ${i + 1}: unknown preset "${s.preset}". Presets: ${Object.keys(PRESETS_BY_ID).join(', ')}.`);
    if (s.speed && !SPEED_BY_ID[s.speed]) errs.push(`Shot ${i + 1}: unknown speed ramp "${s.speed}". Ramps: ${Object.keys(SPEED_BY_ID).join(', ')}.`);
    if (s.subject && !ids.has(s.subject)) errs.push(`Shot ${i + 1}: subject "${s.subject}" is not in the cast.`);
  });
  errs.push(...validateBeats(sheet.beats));
  return errs;
}

export function buildFromSheet(sheet, name) {
  const errs = validateSheet(sheet);
  if (errs.length) { const e = new Error('Sheet is not valid:\n- ' + errs.join('\n- ')); e.errors = errs; throw e; }
  const duration = sheet.shots.reduce((a, s) => a + s.len, 0);
  const p = newProject(name || slug(sheet.title || 'story'), { duration, title: sheet.title, style: sheet.style, sound: sheet.sound });
  p.aspect = sheet.aspect || '16:9';
  p.fps = sheet.fps || 24;
  p.world.ground = sheet.ground || 'asphalt';
  if (sheet.dof) p.dof = { enabled: true, fstop: sheet.dof.fstop || 2.8 };
  for (const c of sheet.cast || []) {
    const type = c.type || 'person';
    const o = newObject(type, { id: c.id, name: c.name || CATALOG[type].label });
    if (c.desc) o.desc = c.desc;
    if (c.scale) o.scale = Array.isArray(c.scale) ? c.scale : [c.scale, c.scale, c.scale];
    const y = c.y || 0;
    if (c.path) {
      o.keys = c.path.map((q) => (q.length >= 4 ? { s: q[3], pos: [q[0], q[1], q[2]], rotY: 0, pose: 'auto' } : { s: q[2], pos: [q[0], y, q[1]], rotY: 0, pose: 'auto' }));
      o.autoHeading = c.autoHeading ?? true;
    } else {
      o.keys = [{ s: 0, pos: [c.at[0], y, c.at[1]], rotY: c.face || 0, pose: c.pose || 'auto' }];
      o.autoHeading = false;
    }
    for (const [s, pose] of c.poses || []) {
      const k = o.keys.find((x) => Math.abs(x.s - s) < 0.01);
      if (k) k.pose = pose; else o.keys.push({ s, pos: null, rotY: c.face || 0, pose, poseOnly: true });
    }
    // pose-only keys borrow the path position at that time (keeps the path shape)
    o.keys = o.keys.filter((k) => !k.poseOnly).concat(o.keys.filter((k) => k.poseOnly).map((k) => ({ ...k, poseOnly: undefined, pos: interpLinear(o.keys.filter((x) => !x.poseOnly), k.s) })));
    o.keys.sort((a, b) => a.s - b.s);
    p.objects.push(o);
  }
  p.world.roads = (sheet.roads || []).map((r) => {
    const points = r.follow ? roadAlong(p.objects.find((o) => o.id === r.follow), r.extend ?? [30, 30]) : r.points;
    return { width: r.width || 8, banks: r.banks || 0, points, ...(r.color ? { color: r.color } : {}) };
  }).filter((r) => r.points && r.points.length >= 2);
  const props = [...(sheet.props || [])];
  for (const d of sheet.dress || []) {
    const road = p.world.roads[d.road || 0];
    if (road) for (const x of dressRoad(road, d)) props.push({ type: d.type, at: x.at, rot: x.rot, scale: x.scale, name: d.name });
  }
  for (const pr of props) {
    const o = newObject(pr.type, { name: pr.name || CATALOG[pr.type].label, pos: [pr.at[0], pr.y || 0, pr.at[1]], rotY: pr.rot || 0 });
    if (pr.scale) o.scale = Array.isArray(pr.scale) ? pr.scale : [pr.scale, pr.scale, pr.scale];
    o.autoHeading = false;
    p.objects.push(o);
  }
  applySheetShots(p, sheet.shots);
  setBeats(p, sheet.beats);
  return normalizeProject(p);
}

// Replace a project's shots and camera with sheet-style shot specs ({ len, preset, subject, speed, name, what, fix, cut, beat }).
export function applySheetShots(p, specs) {
  p.duration = Math.round(specs.reduce((a, s) => a + s.len, 0) * 1000) / 1000;
  p.shots = [];
  let t = 0;
  specs.forEach((s, i) => {
    const sh = newShot(t, t + s.len, { name: s.name || '', cut: i === 0 ? true : s.cut !== false });
    if (s.beat) sh.beat = s.beat;
    p.shots.push(sh);
    t += s.len;
  });
  sortProject(p);
  p.camera.keys = [];
  specs.forEach((s, i) => {
    if (s.speed) applySpeedPreset(p, i, s.speed);
  });
  specs.forEach((s, i) => {
    const cut = p.shots[i].cut;
    applyCameraPreset(p, i, s.preset || 'push-in', s.subject || firstSubject(p));
    p.shots[i].cut = cut;
    if (s.name) p.shots[i].name = s.name;
    if (s.what || s.fix) p.notes.push({ id: uid('note'), t0: p.shots[i].start, t1: p.shots[i].end, what: s.what || '', fix: s.fix || '', ...(s.beat ? { beat: s.beat } : {}) });
  });
  return p;
}

// Beats: objects go to p.beats, and their start times double as the timeline beat markers.
export function setBeats(p, list) {
  if (Array.isArray(list) && list.length && typeof list[0] === 'number') { p.reference.beats = list; return p; }
  p.beats = normalizeBeats(list || [], p.duration);
  p.reference.beats = p.beats.map((b) => b.start).filter((x) => x > 0.01);
  return p;
}

function interpLinear(keys, s) {
  if (!keys.length) return [0, 0, 0];
  if (s <= keys[0].s) return keys[0].pos.slice();
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1];
    if (s <= b.s) { const u = (s - a.s) / (b.s - a.s || 1); return a.pos.map((v, k) => v + (b.pos[k] - v) * u); }
  }
  return keys[keys.length - 1].pos.slice();
}

export function slug(s) { return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'project'; }
