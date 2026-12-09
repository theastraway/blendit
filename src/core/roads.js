// Roads: a centre line of [x, z] points swept into a flat ribbon, with optional banks (snowbanks,
// verges) along both edges. Shared by the editor, the plan view and the Blender exporter.
import { GROUNDS } from './model.js';
import { objectState } from './evaluate.js';

// Catmull-Rom through the points, resampled every `step` meters.
export function smoothPath(points, step = 2) {
  if (points.length < 2) return points.slice();
  const P = [points[0], ...points, points[points.length - 1]];
  const dense = [];
  for (let i = 1; i < P.length - 2; i++) {
    const [a, b, c, d] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
    const n = Math.max(2, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / (step / 2)));
    for (let k = 0; k < n; k++) {
      const u = k / n, u2 = u * u, u3 = u2 * u;
      dense.push([0, 1].map((j) => 0.5 * (2 * b[j] + (-a[j] + c[j]) * u + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * u2 + (-a[j] + 3 * b[j] - 3 * c[j] + d[j]) * u3)));
    }
  }
  dense.push(points[points.length - 1].slice());
  // resample by arc length
  const out = [dense[0]];
  let acc = 0;
  for (let i = 1; i < dense.length; i++) {
    acc += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]);
    if (acc >= step || i === dense.length - 1) { out.push(dense[i]); acc = 0; }
  }
  return out;
}

// Left-hand normals ([x, z]) along a sampled path.
function normals(path) {
  return path.map((q, i) => {
    const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)];
    const tx = b[0] - a[0], tz = b[1] - a[1], L = Math.hypot(tx, tz) || 1;
    return [tz / L, -tx / L];
  });
}

// Sweep a cross-section ([offset, height] pairs, left to right) along the path.
function sweep(path, profile) {
  const ns = normals(path);
  const verts = [], faces = [];
  path.forEach((q, i) => { for (const [o, y] of profile) verts.push([q[0] + ns[i][0] * o, y, q[1] + ns[i][1] * o]); });
  const m = profile.length;
  for (let i = 0; i < path.length - 1; i++) for (let j = 0; j < m - 1; j++) {
    const a = i * m + j;
    faces.push([a, a + 1, a + m + 1, a + m]);
  }
  return { verts, faces };
}

const ROAD_COLOR = { snow: '#b4b4b4', sand: '#a9a9a9', grass: '#7c7c7c', rooftop: '#808080' };
const BANK_COLOR = { snow: '#f6f6f6', sand: '#d8d8d8', grass: '#a8a8a8' };

// Meshes for every road in the project: [{ name, color, verts: [[x, y, z]], faces: [[i, j, k, l]] }]
export function roadMeshes(p) {
  const ground = p.world?.ground || 'asphalt';
  const out = [];
  (p.world?.roads || []).forEach((r, ri) => {
    const path = smoothPath(r.points, 2);
    if (path.length < 2) return;
    const w = (r.width || 8) / 2;
    out.push({ name: `Road ${ri + 1}`, color: r.color || ROAD_COLOR[ground] || '#6a6a6a', ...sweep(path, [[-w, 0.03], [-w * 0.5, 0.035], [0, 0.04], [w * 0.5, 0.035], [w, 0.03]]) });
    const h = r.banks || 0;
    if (h > 0) {
      const sec = [[0.05, 0], [0.5, 0.45], [1.3, 0.9], [2.3, 1], [3.4, 0.75], [4.6, 0.3], [5.6, 0]];
      const bc = r.bankColor || BANK_COLOR[ground] || '#9a9a9a';
      out.push({ name: `Road ${ri + 1} left bank`, color: bc, ...sweep(path, sec.slice().reverse().map(([o, y]) => [-(w + o * Math.max(1, h)), y * h])) });
      out.push({ name: `Road ${ri + 1} right bank`, color: bc, ...sweep(path, sec.map(([o, y]) => [w + o * Math.max(1, h), y * h])) });
    }
  });
  return out;
}

// Points for a road that follows a cast member's path, extended straight past both ends.
export function roadAlong(obj, extend = [25, 25]) {
  const ks = obj.keys;
  if (ks.length < 2) return null;
  const s0 = ks[0].s, s1 = ks[ks.length - 1].s;
  const pts = [];
  const n = Math.max(8, Math.ceil((s1 - s0) * 4));
  for (let i = 0; i <= n; i++) { const st = objectState(obj, s0 + ((s1 - s0) * i) / n); pts.push([st.pos[0], st.pos[2]]); }
  const ext = (a, b, d) => { const dx = a[0] - b[0], dz = a[1] - b[1], L = Math.hypot(dx, dz) || 1; return [a[0] + (dx / L) * d, a[1] + (dz / L) * d]; };
  const [e0, e1] = Array.isArray(extend) ? extend : [extend, extend];
  if (e0 > 0) pts.unshift(ext(pts[0], pts[1], e0));
  if (e1 > 0) pts.push(ext(pts[pts.length - 1], pts[pts.length - 2], e1));
  // thin to one point every ~6 m
  const out = [pts[0]];
  for (const q of pts.slice(1, -1)) if (Math.hypot(q[0] - out[out.length - 1][0], q[1] - out[out.length - 1][1]) > 6) out.push(q);
  out.push(pts[pts.length - 1]);
  return out.map((q) => [Math.round(q[0] * 100) / 100, Math.round(q[1] * 100) / 100]);
}

// Props lining a road: every `every` meters on each side, `offset` [min, max] meters from the centre line.
export function dressRoad(road, d) {
  const path = smoothPath(road.points, 1);
  const ns = normals(path);
  let seed = d.seed || 1;
  const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const [o0, o1] = d.offset || [road.width / 2 + 4, road.width / 2 + 14];
  const [s0, s1] = Array.isArray(d.scale) ? d.scale : [d.scale || 1, d.scale || 1];
  const sides = d.side === 'left' ? [1] : d.side === 'right' ? [-1] : [1, -1];
  const every = d.every || 12;
  const out = [];
  let acc = rnd() * every;
  for (let i = 1; i < path.length; i++) {
    acc += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    if (acc < every) continue;
    acc = (rnd() - 0.5) * every * 0.5;
    for (const sd of sides) {
      if (d.density !== undefined && rnd() > d.density) continue;
      const off = sd * (o0 + rnd() * (o1 - o0));
      const at = [path[i][0] + ns[i][0] * off, path[i][1] + ns[i][1] * off];
      if ((d.keepClear || []).some(([x, z, r]) => Math.hypot(at[0] - x, at[1] - z) < r)) continue;
      out.push({ at: at.map((v) => Math.round(v * 10) / 10), scale: Math.round((s0 + rnd() * (s1 - s0)) * 100) / 100, rot: Math.round(rnd() * 360) });
    }
  }
  return out;
}

export function groundColor(p) { return GROUNDS[p.world?.ground]?.color || '#8d8d8d'; }
