// What the shot camera actually sees of its subject: how much of the frame the subject fills,
// how much of it is hidden behind other objects, and whether the camera sits inside it.
// Pure geometry (boxes per catalog part), shared by the Checks panel, the CLI and the tests.
import { Quaternion, Vector3 } from 'three';
import { CATALOG } from './model.js';
import { evaluate, aspectNumber } from './evaluate.js';

const DEG = Math.PI / 180;
const SKIP = new Set(['water']);

// Subject bounding box in its own frame: half extents and centre height, pose aware.
function subjectBox(obj, st) {
  const cat = CATALOG[obj.type] || CATALOG.box;
  const sc = obj.scale || [1, 1, 1];
  let [w, h, d] = cat.size;
  if (obj.type === 'person') {
    if (st.pose === 'sit') { h = 1.3; d = 0.7; }
    else if (st.pose === 'crouch') { h = 1.15; d = 0.6; }
    else if (st.pose === 'fall') { h = 0.45; d = 1.8; }
    else { w = 0.45; d = 0.3; }
  }
  return { half: [(w * sc[0]) / 2, (h * sc[1]) / 2, (d * sc[2]) / 2], cy: (h * sc[1]) / 2 };
}

// Solid boxes (world-axis-aligned in object frame) that can block the view, per object.
function blockerBoxes(obj, st) {
  const cat = CATALOG[obj.type] || CATALOG.box;
  const sc = obj.scale || [1, 1, 1];
  if (obj.type === 'person') { const b = subjectBox(obj, st); return [{ c: [0, b.cy, 0], h: b.half }]; }
  const out = [];
  for (const pt of cat.parts) {
    if (pt.wheel || pt.tone) continue;
    let size;
    const ps = pt.scale || [1, 1, 1];
    if (pt.shape === 'box') size = pt.size;
    else if (pt.shape === 'cyl') size = [pt.size[0] * 2, pt.size[1], pt.size[0] * 2];
    else if (pt.shape === 'cone') size = [pt.size[0] * 1.2, pt.size[1] * 0.8, pt.size[0] * 1.2]; // a cone is thinner than its bounding box
    else if (pt.shape === 'profile') { const ys = pt.pts.map((q) => q[1]), zs = pt.pts.map((q) => q[0]); size = [pt.width, Math.max(...ys) - Math.min(...ys), Math.max(...zs) - Math.min(...zs)]; out.push({ c: [pt.at[0] * sc[0], (pt.at[1] + (Math.max(...ys) + Math.min(...ys)) / 2) * sc[1], (pt.at[2] + (Math.max(...zs) + Math.min(...zs)) / 2) * sc[2]], h: [size[0] * sc[0] / 2, size[1] * sc[1] / 2, size[2] * sc[2] / 2] }); continue; }
    else size = [pt.size[0] * 2, pt.size[0] * 2, pt.size[0] * 2];
    const cy = pt.shape === 'cone' ? pt.at[1] - pt.size[1] * 0.1 : pt.at[1];
    out.push({ c: [pt.at[0] * sc[0], cy * sc[1], pt.at[2] * sc[2]], h: [size[0] * ps[0] * sc[0] / 2, size[1] * ps[1] * sc[1] / 2, size[2] * ps[2] * sc[2] / 2] });
  }
  return out;
}

const toLocal = (v, st) => {
  const dx = v[0] - st.pos[0], dy = v[1] - st.pos[1], dz = v[2] - st.pos[2];
  const a = -(st.rotY || 0) * DEG;
  return [dx * Math.cos(a) + dz * Math.sin(a), dy, -dx * Math.sin(a) + dz * Math.cos(a)];
};
const toWorld = (l, st) => {
  const a = (st.rotY || 0) * DEG;
  return [st.pos[0] + l[0] * Math.cos(a) + l[2] * Math.sin(a), st.pos[1] + l[1], st.pos[2] - l[0] * Math.sin(a) + l[2] * Math.cos(a)];
};

// Ray (origin o, direction d, length up to tMax) against a box in the object's frame.
function rayHitsBox(o, d, tMax, box) {
  let t0 = 0.02, t1 = tMax;
  for (let k = 0; k < 3; k++) {
    const lo = box.c[k] - box.h[k], hi = box.c[k] + box.h[k];
    if (Math.abs(d[k]) < 1e-9) { if (o[k] < lo || o[k] > hi) return false; continue; }
    let a = (lo - o[k]) / d[k], b = (hi - o[k]) / d[k];
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    if (t0 > t1) return false;
  }
  return true;
}

// Fraction-of-frame and visibility of object `id` from the shot camera at output time t.
export function subjectVisibility(p, t, id) {
  const obj = p.objects.find((o) => o.id === id);
  if (!obj) return null;
  const ev = evaluate(p, t);
  const cam = ev.camera;
  const st = ev.objects[id];
  const aspect = aspectNumber(p.aspect);
  const tx = Math.tan(Math.atan(18 / cam.lens)), ty = tx / aspect;
  const qi = new Quaternion(...cam.quat).invert();
  const project = (w) => {
    const v = new Vector3(w[0] - cam.pos[0], w[1] - cam.pos[1], w[2] - cam.pos[2]).applyQuaternion(qi);
    if (v.z > -0.05) return null;
    return [v.x / -v.z / tx, v.y / -v.z / ty, -v.z];
  };
  const box = subjectBox(obj, st);
  const camLocal = toLocal(cam.pos, st);
  const inside = Math.abs(camLocal[0]) < box.half[0] && Math.abs(camLocal[2]) < box.half[2] && camLocal[1] > 0 && camLocal[1] < box.cy * 2;
  // frame fill from the 8 corners (clipped to the frame)
  const corners = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) corners.push(toWorld([sx * box.half[0], box.cy + sy * box.half[1], sz * box.half[2]], st));
  const pc = corners.map(project);
  let fill;
  if (pc.every((q) => !q)) fill = 0;
  else if (pc.some((q) => !q)) fill = 1; // camera is right up against it
  else {
    const xs = pc.map((q) => q[0]), ys = pc.map((q) => q[1]);
    const w = Math.max(0, Math.min(1, Math.max(...xs)) - Math.max(-1, Math.min(...xs)));
    const h = Math.max(0, Math.min(1, Math.max(...ys)) - Math.max(-1, Math.min(...ys)));
    fill = (w * h) / 4;
  }
  // sample points inside the subject, ray-tested against everything else
  const others = p.objects.filter((o) => o.id !== id && !SKIP.has(o.type)).map((o) => ({ o, st: ev.objects[o.id], boxes: blockerBoxes(o, ev.objects[o.id]) }));
  let inFrame = 0, seen = 0;
  const hits = new Map();
  const n = 3;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
    const l = [((i / (n - 1)) * 2 - 1) * box.half[0] * 0.7, box.cy + ((j / (n - 1)) * 2 - 1) * box.half[1] * 0.75, ((k / (n - 1)) * 2 - 1) * box.half[2] * 0.7];
    const w = toWorld(l, st);
    const q = project(w);
    if (!q || Math.abs(q[0]) > 1 || Math.abs(q[1]) > 1) continue;
    inFrame++;
    const dir = [w[0] - cam.pos[0], w[1] - cam.pos[1], w[2] - cam.pos[2]];
    const len = Math.hypot(...dir);
    const dn = dir.map((v) => v / len);
    let blocked = null;
    for (const ob of others) {
      // quick reject by distance
      const oc = ob.st.pos;
      const r = Math.max(...(CATALOG[ob.o.type] || CATALOG.box).size) * Math.max(...(ob.o.scale || [1, 1, 1]));
      const along = (oc[0] - cam.pos[0]) * dn[0] + (oc[1] - cam.pos[1]) * dn[1] + (oc[2] - cam.pos[2]) * dn[2];
      if (along < -r || along > len + r) continue;
      const ol = toLocal(cam.pos, ob.st);
      const a = -(ob.st.rotY || 0) * DEG;
      const dl = [dn[0] * Math.cos(a) + dn[2] * Math.sin(a), dn[1], -dn[0] * Math.sin(a) + dn[2] * Math.cos(a)];
      if (ob.boxes.some((b) => rayHitsBox(ol, dl, len - 0.05, b))) { blocked = ob.o; break; }
    }
    if (blocked) hits.set(blocked.name || blocked.type, (hits.get(blocked.name || blocked.type) || 0) + 1);
    else seen++;
  }
  const total = n * n * n;
  const blocker = [...hits.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  return {
    t, fill, inside,
    inFrame: inFrame / total,
    visible: inFrame ? seen / inFrame : 0,
    blocker,
    distance: Math.hypot(st.pos[0] - cam.pos[0], st.pos[1] + box.cy - cam.pos[1], st.pos[2] - cam.pos[2]),
  };
}
