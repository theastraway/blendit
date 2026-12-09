// Camera templates (moves and angles) and speed ramps. Our own implementations.
// Each camera template returns keys in the subject's heading frame ([right, up, forward] offsets)
// or in world space, and `finalize` turns them into project camera keys for the shot.
import { CATALOG, newCameraKey, objectById } from './model.js';
import { aimAngles, aimPoint, headingFrame, objectState, offsetToWorld, sceneAt, hfovDeg, keyWorldPos } from './evaluate.js';
const prevWorld = (p, k) => keyWorldPos(p, k);

const R = (a) => (a * Math.PI) / 180;
const orbitOff = (deg, r, h) => [Math.sin(R(deg)) * r, h, Math.cos(R(deg)) * r];

function subjectInfo(p, id, t) {
  const obj = id ? objectById(p, id) : null;
  if (!obj) return { obj: null, pos: [0, 0, 0], heading: 0, aim: [0, 1.5, 0], aimH: 1.5, width: 0.5, length: 0.3, height: 1.8, reach: 1 };
  const st = objectState(obj, sceneAt(p, t));
  const cat = CATALOG[obj.type] || CATALOG.box;
  const aim = aimPoint(obj, st);
  const sc = obj.scale || [1, 1, 1];
  const dims = cat.size.map((v, k) => v * (sc[k] || 1));
  // templates are framed for a 1.8 m person; bigger subjects (cars, trucks) push the camera out by `reach`
  const reach = obj.type === 'person' ? 1 : Math.max(1, Math.hypot(...dims) / 2);
  return { obj, pos: st.pos, heading: st.rotY, aim, aimH: aim[1] - st.pos[1], width: dims[0], length: dims[2], height: cat.height * (sc[1] || 1), reach, st };
}

// eye-line height for a person, following the pose (matches the mannequin head centre: 1.72 m standing, 1.27 m seated)
function headHeight(s) {
  if (s.obj?.type !== 'person') return s.aimH;
  const pose = s.st?.pose;
  const k = s.obj.scale?.[1] ?? 1;
  return (pose === 'sit' ? 1.25 : pose === 'crouch' ? 1.3 : pose === 'fall' ? 0.3 : 1.68) * k;
}
// shot.aim is a standing height; aimPoint() lowers it for seated or crouched poses
function standingAim(s, h) {
  const pose = s.st?.pose;
  const k = s.obj.scale?.[1] ?? 1;
  return (pose === 'sit' || pose === 'crouch' ? h / 0.62 : pose === 'fall' ? h / 0.2 : h) / k;
}
function otherPerson(p, subjId, t) {
  const a = subjectInfo(p, subjId, t);
  let best = null, bd = Infinity;
  for (const o of p.objects) {
    if (o.id === subjId || o.type !== 'person') continue;
    const st = objectState(o, sceneAt(p, t));
    const d = Math.hypot(st.pos[0] - a.pos[0], st.pos[2] - a.pos[2]);
    if (d < bd) { bd = d; best = o; }
  }
  return best ? subjectInfo(p, best.id, t) : null;
}

// frac: 0..1 within the shot
const K = (frac, pos, o = {}) => ({ frac, pos, ...o });

export const CAMERA_PRESETS = [
  // ---------------- moves ----------------
  { id: 'bullet-time', group: 'move', label: 'Bullet time', hint: 'Half orbit around a frozen moment; action drops to 4% speed.',
    build: () => ({ frame: 'subject', track: true, lens: 32, speed: [[0, 1], [0.12, 0.04], [0.88, 0.04], [1, 1]],
      keys: [-90, -45, 0, 45, 90].map((a, i) => K(i / 4, orbitOff(a, 3.2, 1.4), { ease: i === 0 || i === 4 ? 'ease' : 'smooth' })) }) },
  { id: 'vertigo', group: 'move', label: 'Vertigo (dolly zoom)', hint: 'Pull back while zooming in: subject holds size, background stretches.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [0, 'aim', 3], { lens: 24, ease: 'linear' }), K(1, [0, 'aim', 9], { lens: 72, ease: 'ease' })] }) },
  { id: 'threading-the-needle', group: 'move', label: 'Threading the needle', hint: 'Fast low flight through the tightest gap near the subject.',
    build: (c) => threadNeedle(c) },
  { id: 'dive', group: 'move', label: 'Dive', hint: 'FPV dive from high above, pulling out just behind the subject.',
    build: () => ({ frame: 'subject', track: true, grow: 0.6, keys: [K(0, [0, 30, -10], { lens: 18 }), K(0.55, [0, 3.2, -3.2], { lens: 32 }), K(1, [0, 1.6, -4.2], { lens: 30, ease: 'ease' })] }) },
  { id: 'whip-pan', group: 'move', label: 'Whip pan', hint: 'Locked camera holds off-subject, then snaps onto it in a quarter second.',
    build: () => ({ frame: 'subject', track: false, keys: [K(0, [4, 1.6, 6], { aimAway: 110, ease: 'hold' }), K(0.42, [4, 1.6, 6], { aimAway: 110, ease: 'ease' }), K(0.42, [4, 1.6, 6], { dt: 0.26, aimSubject: true, ease: 'ease' }), K(1, [4, 1.6, 6], { aimSubject: true, ease: 'ease' })] }) },
  { id: 'gods-eye-to-hero', group: 'move', label: "God's eye to hero", hint: 'Straight down from 30 m, swooping to a low hero angle.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [0.05, 30, 0.05], { lens: 24 }), K(0.6, [3, 8, 6], { lens: 28 }), K(1, [1.5, 0.5, 3.5], { lens: 24, ease: 'ease' })] }) },
  { id: 'wheel-level-chase', group: 'move', label: 'Wheel-level chase', hint: 'Rides beside the subject a hand above the ground, creeping forward.',
    build: (c) => { const L = Math.max(1.8, c.s.length); const x = c.s.width / 2 + 2.2 + 0.22 * L; return { frame: 'follow', track: true, sized: true, aim: 0.7, keys: [K(0, [x, 0.55, -0.55 * L], { lens: 24, ease: 'smooth' }), K(1, [x, 0.55, 0.15 * L], { lens: 24, ease: 'smooth' })] }; } },
  { id: 'hero-arc', group: 'move', label: 'Hero arc', hint: 'Slow 120 degree arc at chest height, slightly low.',
    build: () => ({ frame: 'subject', track: true, keys: [-60, -20, 20, 60].map((a, i) => K(i / 3, orbitOff(a, 3.6, 0.9), { lens: 40, ease: i === 0 || i === 3 ? 'ease' : 'smooth' })) }) },
  { id: 'follow-and-reveal', group: 'move', label: 'Follow and reveal', hint: 'Follows behind, then cranes up and back to show the world.',
    build: () => ({ frame: 'follow', track: true, keys: [K(0, [0, 1.7, -3.2], { lens: 35 }), K(0.45, [0, 1.8, -3.6], { lens: 35 }), K(1, [0, 9, -14], { lens: 24, ease: 'ease' })] }) },
  { id: 'barrel-roll', group: 'move', label: 'Barrel roll', hint: 'Fly-by past the subject while rolling a full turn.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [-1.5, 2.2, -10], { lens: 18, roll: 0 }), K(1, [1.5, 2.2, 6], { lens: 18, roll: 360, ease: 'ease' })] }) },
  { id: 'crash-zoom', group: 'move', label: 'Crash zoom', hint: 'Locked wide, then slams to a long lens on the subject.',
    build: () => ({ frame: 'subject', track: true, grow: 0.5, keys: [K(0, [2, 1.6, 14], { lens: 28, ease: 'hold' }), K(0.6, [2, 1.6, 14], { lens: 28, ease: 'ease' }), K(0.6, [2, 1.6, 14], { dt: 0.35, lens: 135, ease: 'ease' }), K(1, [2, 1.6, 14], { lens: 135 })] }) },
  { id: 'breaking-the-surface', group: 'move', label: 'Breaking the surface', hint: 'Rises from below the water or ground line up into the scene.',
    build: () => ({ frame: 'subject', track: true, grow: 0.8, keys: [K(0, [0, -0.8, 5], { lens: 24 }), K(0.45, [0, -0.05, 4.5], { lens: 24 }), K(1, [0, 1.4, 3.6], { lens: 24, ease: 'ease' })] }) },
  { id: 'push-in', group: 'move', label: 'Slow push-in', hint: 'Dolly straight in toward the subject.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [0.3, 'aim', 6], { lens: 35 }), K(1, [0.2, 'aim', 2.2], { lens: 40, ease: 'ease' })] }) },
  { id: 'orbit-360', group: 'move', label: 'Full orbit', hint: 'One full circle around the subject.',
    build: () => ({ frame: 'subject', track: true, keys: Array.from({ length: 9 }, (_, i) => K(i / 8, orbitOff(-90 + i * 45, 5, 1.8), { lens: 32, ease: i === 0 || i === 8 ? 'ease' : 'smooth' })) }) },
  { id: 'crane-up', group: 'move', label: 'Crane up', hint: 'Rises from low to high while holding the subject.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [2, 0.8, 5], { lens: 35 }), K(1, [2, 7, 7], { lens: 35, ease: 'ease' })] }) },
  { id: 'drone-flyover', group: 'move', label: 'Drone flyover', hint: 'High pass over the subject, nose down, keeping it in frame as it slides under.',
    build: () => ({ frame: 'subject', track: true, grow: 0.5, keys: [K(0, [4, 16, -24], { lens: 45 }), K(0.5, [4, 14, 0], { lens: 45 }), K(1, [4, 16, 24], { lens: 45, ease: 'smooth' })] }) },
  // ---------------- angles ----------------
  { id: 'establishing', group: 'angle', label: 'Establishing', hint: 'High wide view of the place, slow creep (stays under the ceiling indoors).',
    build: (c) => (c.p.world?.ground === 'floor'
      ? { frame: 'subject', track: true, aim: 0.9, keys: [K(0, [-3.2, 2.5, 5.2], { lens: 24 }), K(1, [-2.9, 2.4, 4.8], { lens: 24, ease: 'ease' })] }
      : { frame: 'subject', track: true, aim: 0.5, grow: 0.3, keys: [...(() => { const k = c.s.reach > 1 ? 1 : 0.55, L = c.s.reach > 1 ? 32 : 35; return [K(0, [-20 * k, 14 * k, 30 * k], { lens: L }), K(1, [-17 * k, 12 * k, 26 * k], { lens: L, ease: 'ease' })]; })()] }) },
  { id: 'over-the-shoulder', group: 'angle', label: 'Over the shoulder', hint: 'Behind the other person’s shoulder, on the subject.',
    build: (c) => overShoulder(c) },
  { id: 'pov', group: 'angle', label: 'POV', hint: 'Through the subject’s eyes, riding with them.',
    build: (c) => ({ frame: 'mount', track: false, keys: [K(0, [0, (c.s.obj?.type === 'person' ? headHeight(c.s) + 0.05 : c.s.aimH + 0.3), 0.15], { lens: 24, pan: 0, tilt: -4 }), K(1, [0, (c.s.obj?.type === 'person' ? headHeight(c.s) + 0.05 : c.s.aimH + 0.3), 0.15], { lens: 24, pan: 0, tilt: -4 })] }) },
  { id: 'two-shot', group: 'angle', label: 'Two-shot', hint: 'Both people in frame, side-on to the line between them.',
    build: (c) => twoShot(c) },
  { id: 'close-up', group: 'angle', label: 'Close-up', hint: 'Face fills the frame on a long lens.',
    build: (c) => { const h = headHeight(c.s); return { frame: 'subject', track: true, aim: c.s.obj?.type === 'person' ? standingAim(c.s, h) : undefined, keys: [K(0, [1.15, h, 1.5], { lens: 85 }), K(1, [1.05, h, 1.4], { lens: 85, ease: 'ease' })] }; } },
  { id: 'high-angle', group: 'angle', label: 'High angle', hint: 'Looking down on the subject from 6 m.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [2.5, 6, 4.5], { lens: 35 }), K(1, [2.3, 5.8, 4.2], { lens: 35, ease: 'ease' })] }) },
  { id: 'low-hero', group: 'angle', label: 'Low hero', hint: 'Knee-height wide lens looking up, small arc.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [1.2, 0.35, 2.6], { lens: 21 }), K(1, [-0.6, 0.35, 2.4], { lens: 21, ease: 'ease' })] }) },
  { id: 'dutch', group: 'angle', label: 'Dutch angle', hint: 'Tilted horizon for unease.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [1.5, 1.5, 4], { lens: 40, roll: 18 }), K(1, [1.4, 1.5, 3.7], { lens: 40, roll: 22, ease: 'ease' })] }) },
  { id: 'tilt-up-reveal', group: 'angle', label: 'Tilt-up reveal', hint: 'Starts on the ground and tilts up to reveal the subject.',
    build: (c) => ({ frame: 'subject', track: false, keys: [K(0, [0.3, 1.2, Math.max(6, c.s.height * 0.6)], { aimSubject: true, tilt: -40, ease: 'ease' }), K(1, [0.3, 1.2, Math.max(6, c.s.height * 0.6)], { aimSubject: true, aimTop: true, ease: 'ease' })] }) },
  { id: 'pull-back-reveal', group: 'angle', label: 'Pull-back reveal', hint: 'Starts tight on the subject and pulls far back and up.',
    build: () => ({ frame: 'subject', track: true, keys: [K(0, [0.2, 'aim', 1.4], { lens: 50 }), K(1, [3, 14, 26], { lens: 24, ease: 'ease' })] }) },
];

export const SPEED_PRESETS = [
  { id: 'real-time', label: 'Real time', profile: [[0, 1], [1, 1]] },
  { id: 'slow-motion', label: 'Slow motion', profile: [[0, 0.4], [1, 0.4]] },
  { id: 'slow-mo-hit', label: 'Slow-mo hit', profile: [[0, 1], [0.35, 1], [0.42, 0.2], [0.8, 0.2], [0.9, 1], [1, 1]] },
  { id: 'ramp-in', label: 'Ramp in', profile: [[0, 1], [0.4, 1], [0.65, 0.25], [1, 0.25]] },
  { id: 'hang-time', label: 'Hang time', profile: [[0, 1], [0.3, 1], [0.4, 0.08], [0.7, 0.08], [0.8, 1], [1, 1]] },
  { id: 'freeze-frame', label: 'Freeze frame', profile: [[0, 1], [0.5, 1], [0.501, 0], [1, 0]] },
  { id: 'speed-burst', label: 'Speed burst', profile: [[0, 1], [0.3, 1], [0.45, 3], [0.7, 3], [0.85, 1], [1, 1]] },
  { id: 'ease-to-stop', label: 'Ease to stop', profile: [[0, 1], [1, 0]] },
  { id: 'fast-forward', label: 'Fast (2x)', profile: [[0, 2], [1, 2]] },
];

export const PRESETS_BY_ID = Object.fromEntries(CAMERA_PRESETS.map((x) => [x.id, x]));
export const SPEED_BY_ID = Object.fromEntries(SPEED_PRESETS.map((x) => [x.id, x]));

function threadNeedle(c) {
  const { p, t0, t1 } = c;
  // place the gap where the subject is mid-shot, so a moving subject is near the gap when the camera passes it
  const s = c.s.obj ? subjectInfo(p, c.s.obj.id, (t0 + t1) / 2) : c.s;
  const sc = sceneAt(p, (t0 + t1) / 2);
  // two nearest static non-subject objects make the gap
  const obs = p.objects.filter((o) => o.id !== s.obj?.id && !['water'].includes(o.type)).map((o) => ({ o, st: objectState(o, sc) }))
    .map((x) => ({ ...x, d: Math.hypot(x.st.pos[0] - s.pos[0], x.st.pos[2] - s.pos[2]) })).sort((a, b) => a.d - b.d).slice(0, 2);
  let gap;
  if (obs.length === 2) gap = [(obs[0].st.pos[0] + obs[1].st.pos[0]) / 2, 1.3, (obs[0].st.pos[2] + obs[1].st.pos[2]) / 2];
  else gap = offsetToWorld(s.pos, s.heading, [0, 1.3, -4.5], 'heading');
  let dx = s.pos[0] - gap[0], dz = s.pos[2] - gap[2];
  let L = Math.hypot(dx, dz);
  if (L < 0.5) { const f = headingFrame(s.heading).f; dx = f[0]; dz = f[2]; L = 1; }
  dx /= L; dz /= L;
  const start = [gap[0] - dx * 11, 1.6, gap[2] - dz * 11];
  // finish close behind where the subject is at the end of the shot, so a moving subject stays big in frame
  const e = subjectInfo(p, s.obj?.id, c.t1);
  let ex = e.pos[0] - gap[0], ez = e.pos[2] - gap[2];
  const EL = Math.hypot(ex, ez) || 1; ex /= EL; ez /= EL;
  const back = 3.2 * e.reach;
  const end = [e.pos[0] - ex * back, 1.5, e.pos[2] - ez * back];
  return { frame: 'world', track: !!s.obj, keys: [K(0, start, { lens: 18, lookAt: gap }), K(0.45, gap, { lens: 24, lookAt: s.aim }), K(1, end, { lens: 28, lookAt: e.aim, ease: 'ease' })] };
}

function overShoulder(c) {
  const { s, b } = c;
  if (!b) return { frame: 'subject', track: false, keys: [K(0, [0.45, 1.62, -0.9], { lens: 40, lookAhead: 6 }), K(1, [0.45, 1.62, -0.8], { lens: 40, lookAhead: 6, ease: 'ease' })] };
  const dx = s.pos[0] - b.pos[0], dz = s.pos[2] - b.pos[2], L = Math.hypot(dx, dz) || 1;
  const d = [dx / L, dz / L], r = [-d[1], d[0]];
  // pick the shoulder that keeps the camera on the same side of the A-B line as the previous shot (180 degree rule)
  let sgn = 1;
  const prev = c.p.camera.keys.filter((k) => k.t < c.t0 - 1e-6).pop();
  if (prev) {
    const side = (q) => Math.sign((s.pos[0] - b.pos[0]) * (q[2] - b.pos[2]) - (s.pos[2] - b.pos[2]) * (q[0] - b.pos[0]));
    const camA = [b.pos[0] - d[0] * 0.85 + r[0] * 0.45, 0, b.pos[2] - d[1] * 0.85 + r[1] * 0.45];
    const pw = c.p.shots.length ? prevWorld(c.p, prev) : prev.pos;
    if (side(pw) !== 0 && side(camA) !== side(pw)) sgn = -1;
  }
  const cam = (back, side) => [b.pos[0] - d[0] * back + r[0] * side * sgn, 1.62, b.pos[2] - d[1] * back + r[1] * side * sgn];
  return { frame: 'world', track: true, aim: 1.58, keys: [K(0, cam(0.85, 0.45), { lens: 50 }), K(1, cam(0.75, 0.42), { lens: 50, ease: 'ease' })] };
}

function twoShot(c) {
  const { p, s, b, t0 } = c;
  if (!b) return { frame: 'subject', track: true, keys: [K(0, [0, 1.6, 5], { lens: 35 }), K(1, [0, 1.6, 4.6], { lens: 35, ease: 'ease' })] };
  const m = [(s.pos[0] + b.pos[0]) / 2, 1.5, (s.pos[2] + b.pos[2]) / 2];
  const dx = b.pos[0] - s.pos[0], dz = b.pos[2] - s.pos[2], sep = Math.hypot(dx, dz) || 1;
  let n = [-dz / sep, dx / sep];
  // stay on the side of the line the camera is already on (180 degree rule)
  const prev = p.camera.keys.filter((k) => k.t < t0).pop();
  if (prev && (prev.pos[0] - m[0]) * n[0] + (prev.pos[2] - m[2]) * n[1] < 0) n = [-n[0], -n[1]];
  const lens = 35;
  const dist = (sep + 1.8) / (2 * Math.tan(R(hfovDeg(lens)) / 2));
  const cam = (k) => [m[0] + n[0] * dist * k, 1.6, m[2] + n[1] * dist * k];
  return { frame: 'world', track: false, keys: [K(0, cam(1), { lens, lookAt: m }), K(1, cam(0.92), { lens, lookAt: m, ease: 'ease' })] };
}

// Turn a template into camera keys for shot `si`. Mutates the project. Returns the new keys.
export function applyCameraPreset(p, si, presetId, subjectId) {
  const pre = PRESETS_BY_ID[presetId];
  if (!pre) throw new Error(`Unknown camera preset: ${presetId}`);
  const shot = p.shots[si];
  const t0 = shot.start, t1 = shot.end, len = t1 - t0;
  const subj = subjectId ?? shot.track ?? shot.follow?.id ?? firstSubject(p);
  const s = subjectInfo(p, subj, t0);
  const s1 = subjectInfo(p, subj, t1);
  const moving = Math.hypot(s1.pos[0] - s.pos[0], s1.pos[2] - s.pos[2]) > 0.75;
  const b = s.obj ? otherPerson(p, s.obj.id, t0) : null;
  const plan = pre.build({ p, s, b, t0, t1, shot });
  let frame = plan.frame;
  if (frame === 'subject') frame = moving && s.obj ? 'follow' : 'static';
  if (!s.obj && (frame === 'follow' || frame === 'mount')) frame = 'static';
  // remove existing keys inside this shot
  const end = t1 - 0.01;
  p.camera.keys = p.camera.keys.filter((k) => !(k.t >= t0 - 1e-6 && k.t < t1 - 1e-6));
  shot.cut = si === 0 ? true : true;
  shot.preset = presetId;
  shot.track = plan.track && s.obj ? s.obj.id : null;
  shot.aim = plan.aim;
  shot.follow = frame === 'follow' ? { id: s.obj.id, mode: 'heading' } : frame === 'mount' ? { id: s.obj.id, mode: 'mount' } : null;
  if (plan.speed) shot.speed = plan.speed;
  // 180 degree rule: with two people, mirror subject-frame templates to stay on the side already established
  let mirror = false;
  const prevKey = p.camera.keys.filter((k) => k.t < t0 - 1e-6).pop();
  if (b && prevKey && frame !== 'world' && frame !== 'mount' && plan.keys.length) {
    const side = (q) => Math.sign((b.pos[0] - s.pos[0]) * (q[2] - s.pos[2]) - (b.pos[2] - s.pos[2]) * (q[0] - s.pos[0]));
    const off0 = plan.keys[0].pos.map((v) => (v === 'aim' ? s.aimH : v));
    const w0 = offsetToWorld(s.pos, s.heading, off0, 'heading');
    const pw = keyWorldPos(p, prevKey);
    if (side(pw) !== 0 && side(w0) !== 0 && side(pw) !== side(w0)) mirror = true;
  }
  const out = [];
  let lastT = -1;
  for (const k0 of plan.keys) {
    const k = mirror ? { ...k0, pos: [typeof k0.pos[0] === 'number' ? -k0.pos[0] : k0.pos[0], k0.pos[1], k0.pos[2]], aimAway: k0.aimAway ? -k0.aimAway : k0.aimAway } : k0;
    let t = t0 + k.frac * (end - t0) + (k.dt || 0);
    t = Math.min(end, Math.max(t0, t));
    if (t <= lastT) t = Math.min(end, lastT + 0.02);
    lastT = t;
    const at = subjectInfo(p, s.obj?.id, t);
    const grow = plan.sized || frame === 'world' || frame === 'mount' ? 1 : Math.pow(s.reach, plan.grow ?? 1);
    const off = k.pos.map((v, i) => (v === 'aim' ? s.aimH : i === 1 ? v : v * grow));
    let pos;
    if (frame === 'world') pos = off;
    else if (frame === 'static') pos = offsetToWorld(s.pos, s.heading, off, 'heading');
    else pos = off; // follow / mount: offsets resolved at evaluation time
    const world = frame === 'world' || frame === 'static' ? pos : offsetToWorld(at.pos, at.heading, off, 'heading');
    const key = newCameraKey(t, pos, { lens: k.lens ?? plan.lens ?? 35, roll: k.roll || 0, ease: k.ease || 'smooth' });
    // orientation for untracked keys (also stored for tracked keys so the numbers stay meaningful)
    let look = k.lookAt || at.aim;
    if (k.aimTop) look = [at.pos[0], at.pos[1] + at.height * 0.95, at.pos[2]];
    if (k.lookAhead) look = offsetToWorld(at.pos, at.heading, [0, 1.5, k.lookAhead], 'heading');
    let { pan, tilt } = aimAngles(world, look);
    if (k.aimAway) pan += k.aimAway;
    if (k.travel) {
      const nk = plan.keys[plan.keys.length - 1], fk = plan.keys[0];
      const a = offsetToWorld(s.pos, s.heading, fk.pos, 'heading'), z = offsetToWorld(s.pos, s.heading, nk.pos, 'heading');
      pan = aimAngles(a, [z[0], a[1], z[2]]).pan;
    }
    if (k.tilt !== undefined && !k.aimTop) tilt = k.tilt;
    if (frame === 'mount') { pan = k.pan ?? 0; tilt = k.tilt ?? tilt; }
    key.pan = pan; key.tilt = tilt;
    key.focus = Math.max(0.3, Math.hypot(look[0] - world[0], look[1] - world[1], look[2] - world[2]));
    out.push(key);
  }
  p.camera.keys.push(...out);
  p.camera.keys.sort((a, b) => a.t - b.t);
  return out;
}

export function applySpeedPreset(p, si, id) {
  const sp = SPEED_BY_ID[id];
  if (!sp) throw new Error(`Unknown speed ramp: ${id}`);
  p.shots[si].speed = sp.profile.map((x) => x.slice());
  p.shots[si].ramp = id === 'real-time' ? null : id;
}

export function firstSubject(p) {
  const o = p.objects.find((x) => CATALOG[x.type]?.subject) || p.objects[0];
  return o ? o.id : null;
}
