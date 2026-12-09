// Evaluate a project at an output time t: scene time, every object's state and the camera.
import { Euler, Quaternion, Vector3 } from 'three';
import { CATALOG, shotAt } from './model.js';
import { DEG, interpScalar, speedIntegral, speedAt, unwrapDegrees, wrap180, normSpeed } from './curves.js';

// ---------- time ----------
export function sceneStartOf(p, idx) {
  let s = 0;
  for (let i = 0; i < p.shots.length; i++) {
    const sh = p.shots[i];
    s += sh.sceneOffset || 0;
    if (i === idx) return s;
    s += (sh.end - sh.start) * speedIntegral(sh.speed, 1);
  }
  return s;
}

export function sceneAt(p, t) {
  let s = 0;
  const n = p.shots.length;
  for (let i = 0; i < n; i++) {
    const sh = p.shots[i];
    s += sh.sceneOffset || 0;
    const len = sh.end - sh.start;
    if (t < sh.end || i === n - 1) {
      const u = len > 1e-9 ? Math.min(1, Math.max(0, (t - sh.start) / len)) : 0;
      return s + len * speedIntegral(sh.speed, u) + (t > sh.end ? t - sh.end : 0);
    }
    s += len * speedIntegral(sh.speed, 1);
  }
  return t;
}

export function playbackSpeedAt(p, t) {
  const sh = p.shots[shotAt(p, t)];
  if (!sh) return 1;
  const len = sh.end - sh.start;
  return speedAt(sh.speed, len > 0 ? (t - sh.start) / len : 0);
}

// First output time where scene time reaches s (bisection; scene time is non-decreasing inside a take).
export function outputAt(p, s) {
  let lo = 0, hi = p.duration;
  if (sceneAt(p, hi) < s) return hi;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (sceneAt(p, mid) < s) lo = mid; else hi = mid;
  }
  return hi;
}

export function takes(p) {
  const out = [];
  p.shots.forEach((sh, i) => {
    if (i === 0 || sh.cut) out.push({ start: sh.start, end: sh.end, shots: [i] });
    else { const tk = out[out.length - 1]; tk.end = sh.end; tk.shots.push(i); }
  });
  return out;
}

export function takeAt(p, t) {
  const tk = takes(p);
  for (let i = 0; i < tk.length; i++) if (t < tk[i].end || i === tk.length - 1) return { ...tk[i], index: i, last: i === tk.length - 1 };
  return { ...tk[0], index: 0, last: true };
}

// ---------- objects ----------
const pathCache = new Map();

function objCurves(obj) {
  const sig = JSON.stringify(obj.keys) + obj.autoHeading;
  const c = pathCache.get(obj.id);
  if (c && c.sig === sig) return c;
  const keys = obj.keys.slice().sort((a, b) => a.s - b.s);
  const times = keys.map((k) => k.s);
  const eases = keys.map((k) => k.ease || 'smooth');
  const xs = keys.map((k) => k.pos[0]), ys = keys.map((k) => k.pos[1]), zs = keys.map((k) => k.pos[2]);
  const rots = unwrapDegrees(keys.map((k) => k.rotY || 0));
  const pos = (s) => [interpScalar(times, xs, eases, s), interpScalar(times, ys, eases, s), interpScalar(times, zs, eases, s)];
  // cumulative distance samples for gait phase and wheel spin
  const s0 = times[0] ?? 0, s1 = times[times.length - 1] ?? 0;
  const step = 1 / 30;
  const dist = [0];
  let prev = pos(s0);
  for (let s = s0 + step; s <= s1 + 1e-9; s += step) {
    const q = pos(s);
    dist.push(dist[dist.length - 1] + Math.hypot(q[0] - prev[0], q[1] - prev[1], q[2] - prev[2]));
    prev = q;
  }
  const out = { sig, keys, times, eases, pos, rots, s0, s1, step, dist };
  pathCache.set(obj.id, out);
  return out;
}

export function objectState(obj, s) {
  const c = objCurves(obj);
  const pos = c.pos(s);
  const a = c.pos(s - 0.06), b = c.pos(s + 0.06);
  const vx = (b[0] - a[0]) / 0.12, vz = (b[2] - a[2]) / 0.12, vy = (b[1] - a[1]) / 0.12;
  const speed = Math.hypot(vx, vy, vz);
  let rotY = interpScalar(c.times, c.rots, c.eases, s) || 0;
  if (obj.autoHeading && c.keys.length > 1) {
    // heading follows the path direction; sample a little ahead so it turns smoothly and stays put when stopped
    let hx = vx, hz = vz;
    if (Math.hypot(hx, hz) < 0.05) {
      // stopped: keep the heading of the closest moving moment before (or after) this time
      for (let k = 1; k <= 40 && Math.hypot(hx, hz) < 0.05; k++) {
        const d = k * 0.1;
        const p0 = c.pos(Math.max(c.s0, s - d) - 0.06), p1 = c.pos(Math.max(c.s0, s - d) + 0.06);
        hx = p1[0] - p0[0]; hz = p1[2] - p0[2];
        if (Math.hypot(hx, hz) < 0.005) { const q0 = c.pos(s + d - 0.06), q1 = c.pos(s + d + 0.06); hx = q1[0] - q0[0]; hz = q1[2] - q0[2]; }
      }
    }
    if (Math.hypot(hx, hz) > 0.001) rotY = Math.atan2(hx, hz) / DEG + (c.keys[0].rotY || 0) * 0; // key rotY ignored when auto heading
  }
  const di = Math.max(0, Math.min(c.dist.length - 1, (s - c.s0) / c.step));
  const i0 = Math.floor(di);
  const dist = c.dist[i0] + (c.dist[Math.min(c.dist.length - 1, i0 + 1)] - c.dist[i0]) * (di - i0) + (s < c.s0 ? 0 : 0);
  // pose: step from the last key at or before s
  let pose = c.keys[0]?.pose || 'auto';
  for (const k of c.keys) if (k.s <= s + 1e-6) pose = k.pose || pose;
  if (pose === 'auto') pose = speed < 0.25 ? 'stand' : speed < 2.6 ? 'walk' : 'run';
  return { pos, rotY, speed, dist, pose, vel: [vx, vy, vz] };
}

export function aimPoint(obj, st, aim) {
  const cat = CATALOG[obj.type] || CATALOG.box;
  const h = (aim ?? cat.aim) * (obj.scale?.[1] ?? 1);
  const pose = st.pose;
  const crouch = obj.type === 'person' && (pose === 'sit' || pose === 'crouch') ? 0.62 : obj.type === 'person' && pose === 'fall' ? 0.2 : 1;
  return [st.pos[0], st.pos[1] + h * crouch, st.pos[2]];
}

// heading frame: right, up, forward for a subject heading in degrees
export function headingFrame(deg) {
  const h = deg * DEG;
  return { f: [Math.sin(h), 0, Math.cos(h)], r: [-Math.cos(h), 0, Math.sin(h)] };
}

export function offsetToWorld(base, headingDeg, off, mode) {
  if (mode === 'world') return [base[0] + off[0], base[1] + off[1], base[2] + off[2]];
  const { f, r } = headingFrame(headingDeg);
  return [base[0] + r[0] * off[0] + f[0] * off[2], base[1] + off[1], base[2] + r[2] * off[0] + f[2] * off[2]];
}

export function worldToOffset(base, headingDeg, w, mode) {
  const d = [w[0] - base[0], w[1] - base[1], w[2] - base[2]];
  if (mode === 'world') return d;
  const { f, r } = headingFrame(headingDeg);
  return [d[0] * r[0] + d[2] * r[2], d[1], d[0] * f[0] + d[2] * f[2]];
}

// pan/tilt (degrees) to look from a to b
export function aimAngles(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const pan = Math.atan2(-dx, -dz) / DEG;
  const tilt = Math.atan2(dy, Math.hypot(dx, dz)) / DEG;
  return { pan, tilt };
}

// ---------- camera ----------
export function cameraKeysForTake(p, tk) {
  const ks = p.camera.keys.filter((k) => k.t >= tk.start - 1e-6 && (k.t < tk.end - 1e-6 || (tk.last && k.t <= tk.end + 1e-6)));
  if (ks.length) return ks;
  let prev = null;
  for (const k of p.camera.keys) if (k.t < tk.start) prev = k;
  return [prev || p.camera.keys[0]].filter(Boolean);
}

export function followBase(p, shot, s) {
  if (!shot?.follow?.id) return null;
  const obj = p.objects.find((o) => o.id === shot.follow.id);
  if (!obj) return null;
  const st = objectState(obj, s);
  return { pos: st.pos, heading: st.rotY, mode: shot.follow.mode || 'heading' };
}

// World position of a camera key (resolving follow offsets at the key's own time).
export function keyWorldPos(p, key) {
  const sh = p.shots[shotAt(p, key.t)];
  const fb = followBase(p, sh, sceneAt(p, key.t));
  return fb ? offsetToWorld(fb.pos, fb.heading, key.pos, fb.mode) : key.pos.slice();
}

export function evaluateCamera(p, t, s = sceneAt(p, t)) {
  const si = shotAt(p, t);
  const shot = p.shots[si];
  const tk = takeAt(p, t);
  const ks = cameraKeysForTake(p, tk);
  const times = ks.map((k) => k.t), eases = ks.map((k) => k.ease || 'smooth');
  const ch = (f) => interpScalar(times, ks.map(f), eases, t);
  let pos = [ch((k) => k.pos[0]), ch((k) => k.pos[1]), ch((k) => k.pos[2])];
  const pans = unwrapDegrees(ks.map((k) => k.pan || 0));
  let pan = interpScalar(times, pans, eases, t);
  let tilt = ch((k) => k.tilt || 0);
  const roll = ch((k) => k.roll || 0);
  const lens = Math.max(6, ch((k) => k.lens || 35));
  let focus = Math.max(0.1, ch((k) => k.focus || 5));
  const fb = followBase(p, shot, s);
  if (fb) {
    pos = offsetToWorld(fb.pos, fb.heading, pos, fb.mode);
    if (fb.mode === 'mount') pan = pan + fb.heading + 180; // pan 0 = looking where the subject faces
  }
  let tracked = null;
  if (shot?.track) {
    const obj = p.objects.find((o) => o.id === shot.track);
    if (obj) {
      const st = objectState(obj, s);
      const target = aimPoint(obj, st, shot.aim);
      const a = aimAngles(pos, target);
      pan = a.pan + (shot.trackPan || 0);
      tilt = a.tilt + (shot.trackTilt || 0);
      focus = Math.hypot(target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]);
      tracked = { id: obj.id, target, distance: focus };
    }
  }
  const q = new Quaternion().setFromEuler(new Euler(tilt * DEG, pan * DEG, roll * DEG, 'YXZ'));
  return { t, s, shotIndex: si, pos, pan: wrap180(pan), tilt, roll, lens, focus, quat: [q.x, q.y, q.z, q.w], tracked };
}

export function evaluate(p, t) {
  const s = sceneAt(p, t);
  const objects = {};
  for (const o of p.objects) objects[o.id] = objectState(o, s);
  return { t, s, camera: evaluateCamera(p, t, s), objects };
}

// Vertical field of view for a 36 mm wide sensor at the given aspect (16:9 default)
export function vfovDeg(lens, aspect = 16 / 9) {
  const hf = 2 * Math.atan(18 / lens);
  return 2 * Math.atan(Math.tan(hf / 2) / aspect) / DEG;
}
export function hfovDeg(lens) { return 2 * Math.atan(18 / lens) / DEG; }
export function aspectNumber(a) { const [w, h] = String(a || '16:9').split(':').map(Number); return w && h ? w / h : 16 / 9; }

export function cameraForward(cam) {
  const v = new Vector3(0, 0, -1).applyQuaternion(new Quaternion(...cam.quat));
  return [v.x, v.y, v.z];
}

export { normSpeed };
