// Top-down plan view on a 2D canvas: footprints, paths, camera keys and the current frustum.
import { CATALOG } from '../core/model.js';
import { evaluate, keyWorldPos, takes, objectState, hfovDeg, worldToOffset, followBase, sceneAt } from '../core/evaluate.js';
import { shotAt } from '../core/model.js';
import { smoothPath } from '../core/roads.js';

const RED = '#e10600';

export class PlanView {
  constructor(canvas, app) {
    this.c = canvas; this.app = app;
    this.ctx = canvas.getContext('2d');
    this.center = [0, 0]; this.scale = 12; // px per meter
    this.drag = null;
    this.cache = null; this.cacheVer = -1;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    window.addEventListener('pointerup', () => this.up());
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); const f = Math.exp(-e.deltaY * 0.0015); this.scale = Math.min(200, Math.max(1.5, this.scale * f)); this.app.requestDraw(); }, { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  fit(p) {
    const xs = [], zs = [];
    const subjects = p.objects.filter((o) => CATALOG[o.type]?.subject || o.keys.length > 1);
    for (const o of subjects.length ? subjects : p.objects) for (const k of o.keys) { xs.push(k.pos[0]); zs.push(k.pos[2]); }
    for (const k of p.camera.keys) { const w = keyWorldPos(p, k); xs.push(w[0]); zs.push(w[2]); }
    if (!xs.length) { this.center = [0, 0]; this.scale = 12; return; }
    const minx = Math.min(...xs), maxx = Math.max(...xs), minz = Math.min(...zs), maxz = Math.max(...zs);
    this.center = [(minx + maxx) / 2, (minz + maxz) / 2];
    const r = this.c.getBoundingClientRect();
    this.scale = Math.min(60, Math.max(2, 0.8 * Math.min(r.width / Math.max(4, maxx - minx), r.height / Math.max(4, maxz - minz))));
  }
  toScreen(x, z) { const r = this.size; return [r.w / 2 + (x - this.center[0]) * this.scale, r.h / 2 + (z - this.center[1]) * this.scale]; }
  toWorld(sx, sy) { const r = this.size; return [(sx - r.w / 2) / this.scale + this.center[0], (sy - r.h / 2) / this.scale + this.center[1]]; }
  resize() {
    const r = this.c.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.size = { w: r.width, h: r.height };
    if (this.c.width !== Math.round(r.width * dpr) || this.c.height !== Math.round(r.height * dpr)) { this.c.width = Math.round(r.width * dpr); this.c.height = Math.round(r.height * dpr); }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  paths(p) {
    if (this.cacheVer === this.app.version) return this.cache;
    const cam = [];
    for (const tk of takes(p)) {
      const pts = [];
      for (let t = tk.start; t <= tk.end - 0.005; t += 1 / 24) { const c = evaluate(p, t).camera; pts.push([c.pos[0], c.pos[2]]); }
      cam.push(pts);
    }
    const subj = p.objects.filter((o) => o.keys.length > 1).map((o) => {
      const s0 = o.keys[0].s, s1 = o.keys[o.keys.length - 1].s, pts = [];
      for (let s = s0; s <= s1 + 1e-6; s += Math.max(0.04, (s1 - s0) / 200)) { const st = objectState(o, s); pts.push([st.pos[0], st.pos[2]]); }
      return { id: o.id, pts };
    });
    this.cache = { cam, subj }; this.cacheVer = this.app.version;
    return this.cache;
  }
  draw() {
    this.resize();
    const { ctx } = this; const p = this.app.p; const { w, h } = this.size;
    ctx.fillStyle = '#0d0d0d'; ctx.fillRect(0, 0, w, h);
    // grid
    const step = this.scale > 25 ? 1 : this.scale > 6 ? 5 : 10;
    const [x0, z0] = this.toWorld(0, 0), [x1, z1] = this.toWorld(w, h);
    ctx.lineWidth = 1;
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) { const [sx] = this.toScreen(x, 0); ctx.strokeStyle = x === 0 ? '#3a3a3a' : '#1c1c1c'; ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, h); ctx.stroke(); }
    for (let z = Math.floor(z0 / step) * step; z <= z1; z += step) { const [, sy] = this.toScreen(0, z); ctx.strokeStyle = z === 0 ? '#3a3a3a' : '#1c1c1c'; ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(w, sy); ctx.stroke(); }
    ctx.fillStyle = '#555'; ctx.font = '10px ui-monospace, Menlo, monospace'; ctx.fillText(`grid ${step} m`, 8, h - 8);
    // roads
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const r of p.world.roads || []) {
      const pts = smoothPath(r.points, 3).map(([x, z]) => this.toScreen(x, z));
      ctx.strokeStyle = '#262626'; ctx.lineWidth = Math.max(2, (r.width + 2 * 4 * (r.banks ? 1 : 0)) * this.scale);
      if (r.banks) { ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.stroke(); }
      ctx.strokeStyle = '#3d3d3d'; ctx.lineWidth = Math.max(2, r.width * this.scale);
      ctx.beginPath(); pts.forEach(([a, b], i) => (i ? ctx.lineTo(a, b) : ctx.moveTo(a, b))); ctx.stroke();
    }
    ctx.lineWidth = 1; ctx.lineCap = 'butt';
    const ev = evaluate(p, this.app.t);
    const pc = this.paths(p);
    // subject paths
    ctx.setLineDash([4, 4]); ctx.strokeStyle = '#777';
    for (const sp of pc.subj) { ctx.beginPath(); sp.pts.forEach(([x, z], i) => { const [a, b] = this.toScreen(x, z); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); }); ctx.stroke(); }
    ctx.setLineDash([]);
    // objects
    const sel = this.app.sel;
    for (const o of p.objects) {
      const st = ev.objects[o.id]; if (!st) continue;
      const cat = CATALOG[o.type] || CATALOG.box;
      const sw = cat.size[0] * o.scale[0], sd = cat.size[2] * o.scale[2];
      const [cx, cy] = this.toScreen(st.pos[0], st.pos[2]);
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(-(st.rotY * Math.PI) / 180);
      const isSel = sel?.kind === 'object' && sel.id === o.id;
      ctx.fillStyle = isSel ? '#5a0a08' : '#3b3b3b'; ctx.strokeStyle = isSel ? RED : '#9a9a9a';
      ctx.fillRect((-sw / 2) * this.scale, (-sd / 2) * this.scale, sw * this.scale, sd * this.scale);
      ctx.strokeRect((-sw / 2) * this.scale, (-sd / 2) * this.scale, sw * this.scale, sd * this.scale);
      if (cat.subject) { ctx.beginPath(); ctx.moveTo(0, (sd / 2) * this.scale); ctx.lineTo(0, (sd / 2) * this.scale + 6); ctx.stroke(); }
      ctx.restore();
      if (cat.subject || isSel) { ctx.fillStyle = '#bbb'; ctx.font = '10px sans-serif'; ctx.fillText(o.name, cx + 6, cy - 6); }
      // subject keys
      if (o.keys.length > 1 || isSel) o.keys.forEach((k, i) => {
        const [a, b] = this.toScreen(k.pos[0], k.pos[2]);
        const ks = sel?.kind === 'objkey' && sel.id === o.id && sel.index === i;
        ctx.fillStyle = ks ? RED : '#ddd'; ctx.fillRect(a - 3, b - 3, 6, 6);
      });
    }
    // camera paths
    ctx.strokeStyle = RED; ctx.lineWidth = 1.5;
    for (const pts of pc.cam) { ctx.beginPath(); pts.forEach(([x, z], i) => { const [a, b] = this.toScreen(x, z); i ? ctx.lineTo(a, b) : ctx.moveTo(a, b); }); ctx.stroke(); }
    // camera keys
    for (const k of p.camera.keys) {
      const wpos = keyWorldPos(p, k); const [a, b] = this.toScreen(wpos[0], wpos[2]);
      const ks = sel?.kind === 'camkey' && sel.id === k.id;
      ctx.beginPath(); ctx.arc(a, b, ks ? 6 : 4.5, 0, Math.PI * 2); ctx.fillStyle = ks ? '#fff' : RED; ctx.fill();
    }
    // frustum
    const c = ev.camera; const [ca, cb] = this.toScreen(c.pos[0], c.pos[2]);
    const half = (hfovDeg(c.lens) / 2) * Math.PI / 180; const pan = (c.pan * Math.PI) / 180; const L = 2000;
    const dir = (a) => [-Math.sin(a), -Math.cos(a)];
    const [lx, lz] = dir(pan + half), [rx, rz] = dir(pan - half);
    ctx.fillStyle = 'rgba(225,6,0,0.10)'; ctx.strokeStyle = 'rgba(225,6,0,0.55)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(ca, cb); ctx.lineTo(ca + lx * L, cb + lz * L); ctx.lineTo(ca + rx * L, cb + rz * L); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(ca, cb, 3, 0, Math.PI * 2); ctx.fill();
  }
  hit(sx, sy) {
    const p = this.app.p;
    for (const k of p.camera.keys) { const w = keyWorldPos(p, k); const [a, b] = this.toScreen(w[0], w[2]); if (Math.hypot(a - sx, b - sy) < 8) return { kind: 'camkey', id: k.id }; }
    for (const o of p.objects) for (let i = 0; i < o.keys.length; i++) { const k = o.keys[i]; const [a, b] = this.toScreen(k.pos[0], k.pos[2]); if ((o.keys.length > 1 || this.app.sel?.id === o.id) && Math.abs(a - sx) < 6 && Math.abs(b - sy) < 6) return { kind: 'objkey', id: o.id, index: i }; }
    const ev = evaluate(p, this.app.t);
    const [wx, wz] = this.toWorld(sx, sy);
    for (const o of [...p.objects].reverse()) {
      const st = ev.objects[o.id]; const cat = CATALOG[o.type] || CATALOG.box;
      const h = (-st.rotY * Math.PI) / 180; const dx = wx - st.pos[0], dz = wz - st.pos[2];
      const lx = dx * Math.cos(h) + dz * Math.sin(h), lz = -dx * Math.sin(h) + dz * Math.cos(h);
      if (Math.abs(lx) <= (cat.size[0] * o.scale[0]) / 2 + 0.2 && Math.abs(lz) <= (cat.size[2] * o.scale[2]) / 2 + 0.2) return { kind: 'object', id: o.id };
    }
    return null;
  }
  down(e) {
    const r = this.c.getBoundingClientRect(); const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (e.button === 2 || e.button === 1) { this.drag = { pan: true, sx, sy, c: [...this.center] }; return; }
    const h = this.hit(sx, sy);
    if (!h) { this.app.select(null); return; }
    this.app.select(h);
    this.drag = { ...h, sx, sy, moved: false };
    this.c.setPointerCapture(e.pointerId);
  }
  move(e) {
    if (!this.drag) return;
    const r = this.c.getBoundingClientRect(); const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const d = this.drag; const p = this.app.p;
    if (d.pan) { this.center = [d.c[0] - (sx - d.sx) / this.scale, d.c[1] - (sy - d.sy) / this.scale]; this.app.requestDraw(); return; }
    const [wx, wz] = this.toWorld(sx, sy);
    if (d.kind === 'camkey') {
      const k = p.camera.keys.find((x) => x.id === d.id); if (!k) return;
      const fb = followBase(p, p.shots[shotAt(p, k.t)], sceneAt(p, k.t));
      const cur = keyWorldPos(p, k);
      const w = [wx, cur[1], wz];
      k.pos = fb ? worldToOffset(fb.pos, fb.heading, w, fb.mode) : w;
    } else if (d.kind === 'objkey') {
      const o = p.objects.find((x) => x.id === d.id); if (!o) return;
      o.keys[d.index].pos[0] = wx; o.keys[d.index].pos[2] = wz;
    } else if (d.kind === 'object') {
      const o = p.objects.find((x) => x.id === d.id); if (!o) return;
      if (!d.start) d.start = o.keys.map((k) => [...k.pos]), d.w0 = [wx, wz];
      o.keys.forEach((k, i) => { k.pos[0] = d.start[i][0] + wx - d.w0[0]; k.pos[2] = d.start[i][2] + wz - d.w0[1]; });
    }
    d.moved = true;
    this.app.changed(true);
  }
  up() {
    if (this.drag && this.drag.moved && !this.drag.pan) this.app.commit('Move on plan');
    this.drag = null;
  }
}
