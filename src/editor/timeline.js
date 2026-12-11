// Timeline on a 2D canvas: ruler with beats, shots (cuts, speed curve), camera keys, subject keys, notes.
import { outputAt } from '../core/evaluate.js';
import { speedAt } from '../core/curves.js';
import { presetLabel } from '../core/describe.js';
import { sortProject } from '../core/model.js';
import { INTENTS } from '../core/beats.js';
import { laneTrim, setBeatTrim, isBlockoutClip } from '../core/edit.js';

const RED = '#e10600';
const ROW = { ruler: [0, 20], shots: [20, 56], cam: [56, 74], notes: [74, 92], real: [92, 112], subj: 112 };
// Real lane colours: the v2v clip, the blockout stand-in, nothing rendered yet.
const LANE = { real: '#1f7a4a', blockout: '#4a4a4a', none: '#222' };
const LEFT = 86;

export class Timeline {
  constructor(canvas, app) {
    this.c = canvas; this.app = app; this.ctx = canvas.getContext('2d');
    this.drag = null;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('dblclick', (e) => this.dbl(e));
    window.addEventListener('pointerup', () => this.up());
  }
  resize() {
    const r = this.c.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1;
    this.w = r.width; this.h = r.height;
    if (this.c.width !== Math.round(r.width * dpr) || this.c.height !== Math.round(r.height * dpr)) { this.c.width = Math.round(r.width * dpr); this.c.height = Math.round(r.height * dpr); }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  x(t) { return LEFT + (t / this.app.p.duration) * (this.w - LEFT - 10); }
  t(x) { return Math.max(0, Math.min(this.app.p.duration, ((x - LEFT) / (this.w - LEFT - 10)) * this.app.p.duration)); }
  subjects() { return this.app.p.objects.filter((o) => o.keys.length > 1).slice(0, 4); }
  draw() {
    this.resize();
    const { ctx } = this; const p = this.app.p; const sel = this.app.sel;
    ctx.fillStyle = '#101010'; ctx.fillRect(0, 0, this.w, this.h);
    ctx.font = '10px ui-sans-serif, -apple-system, sans-serif';
    // labels
    ctx.fillStyle = '#777';
    ctx.fillText('SHOTS', 8, 41); ctx.fillText('CAMERA', 8, 69); ctx.fillText('NOTES', 8, 87); ctx.fillText('REAL', 8, 106);
    this.subjects().forEach((o, i) => ctx.fillText(o.name.slice(0, 12).toUpperCase(), 8, ROW.subj + 13 + i * 16));
    // beat lane: colored bands behind the ruler, one per beat
    for (const b of p.beats || []) {
      const x0 = this.x(b.start), x1 = this.x(b.end); const col = INTENTS[b.intent]?.color || '#666';
      ctx.globalAlpha = 0.22; ctx.fillStyle = col; ctx.fillRect(x0, 0, x1 - x0, 20); ctx.globalAlpha = 1;
      ctx.fillStyle = col; ctx.fillRect(x0, 18, x1 - x0 - 1, 2);
      ctx.save(); ctx.beginPath(); ctx.rect(x0, 0, x1 - x0 - 2, 20); ctx.clip(); ctx.fillStyle = '#eee';
      ctx.fillText(`${b.id.toUpperCase()} ${INTENTS[b.intent]?.label || ''}${b.approved ? ' ✓' : ''}`, x0 + 3, 17); ctx.restore();
      ctx.strokeStyle = 'rgba(255,255,255,0.12)'; ctx.beginPath(); ctx.moveTo(x0, 20); ctx.lineTo(x0, this.h); ctx.stroke();
    }
    // ruler
    const step = p.duration > 30 ? 5 : p.duration > 12 ? 2 : 1;
    ctx.strokeStyle = '#333'; ctx.fillStyle = '#888';
    for (let s = 0; s <= p.duration + 1e-6; s += 0.5) {
      const x = this.x(s); const major = Math.abs(s / step - Math.round(s / step)) < 1e-6;
      ctx.beginPath(); ctx.moveTo(x, major ? 8 : 14); ctx.lineTo(x, 20); ctx.stroke();
      if (major) ctx.fillText(`${s}s`, x + 2, 10);
    }
    // beats
    if (!p.beats?.length) for (const b of p.reference?.beats || []) { const x = this.x(b); ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(x - 4, 12); ctx.lineTo(x + 4, 12); ctx.lineTo(x, 19); ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,0.15)'; ctx.beginPath(); ctx.moveTo(x, 20); ctx.lineTo(x, this.h); ctx.stroke(); }
    // shots
    p.shots.forEach((sh, i) => {
      const x0 = this.x(sh.start), x1 = this.x(sh.end);
      const isSel = sel?.kind === 'shot' && sel.id === sh.id; const cur = i === this.app.shotIndex();
      ctx.fillStyle = isSel ? '#3a0503' : cur ? '#262626' : '#1c1c1c';
      ctx.fillRect(x0 + 1, 22, x1 - x0 - 2, 32);
      ctx.strokeStyle = isSel ? RED : '#3a3a3a'; ctx.strokeRect(x0 + 1.5, 22.5, x1 - x0 - 3, 31);
      // speed curve (0..2x mapped to the box height)
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.beginPath();
      for (let k = 0; k <= 40; k++) { const u = k / 40; const v = Math.min(2, speedAt(sh.speed, u)); const xx = x0 + u * (x1 - x0); const yy = 52 - v * 13; k ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); }
      ctx.stroke();
      ctx.save(); ctx.beginPath(); ctx.rect(x0 + 2, 22, x1 - x0 - 4, 32); ctx.clip();
      ctx.fillStyle = '#ddd'; ctx.fillText(`${i + 1}  ${sh.name || presetLabel(sh) || 'Shot'}`, x0 + 6, 34);
      if (sh.ramp) { ctx.fillStyle = '#999'; ctx.fillText(sh.ramp, x0 + 6, 46); }
      ctx.restore();
      if (i > 0) { ctx.fillStyle = sh.cut ? RED : '#666'; ctx.fillRect(x0 - 1.5, 20, 3, 36); if (!sh.cut) { ctx.fillStyle = '#888'; ctx.fillText('~', x0 - 3, 62); } }
    });
    // camera keys
    for (const k of p.camera.keys) {
      const x = this.x(k.t); const isSel = sel?.kind === 'camkey' && sel.id === k.id;
      ctx.fillStyle = isSel ? '#fff' : RED; ctx.beginPath(); ctx.moveTo(x, 59); ctx.lineTo(x + 5, 65); ctx.lineTo(x, 71); ctx.lineTo(x - 5, 65); ctx.closePath(); ctx.fill();
    }
    // notes
    for (const n of p.notes) {
      const x0 = this.x(n.t0), x1 = this.x(n.t1); const isSel = sel?.kind === 'note' && sel.id === n.id;
      ctx.fillStyle = isSel ? '#e10600' : '#555'; ctx.fillRect(x0, 77, Math.max(3, x1 - x0), 12);
      ctx.save(); ctx.beginPath(); ctx.rect(x0, 77, x1 - x0, 12); ctx.clip(); ctx.fillStyle = '#fff'; ctx.fillText((n.what || n.fix || 'note').slice(0, 80), x0 + 3, 86); ctx.restore();
    }
    if (this.drag?.kind === 'newnote') { const a = this.x(Math.min(this.drag.t0, this.drag.t1)), b = this.x(Math.max(this.drag.t0, this.drag.t1)); ctx.fillStyle = 'rgba(225,6,0,0.4)'; ctx.fillRect(a, 77, b - a, 12); }
    // Real lane: per beat, the clip it cuts from (real v2v, else blockout) and the trimmed part of that clip
    for (const b of p.beats || []) {
      const x0 = this.x(b.start), x1 = this.x(b.end); const w = x1 - x0 - 2; if (w < 2) continue;
      const kind = this.kindOf(b); const lt = laneTrim(b, p.fps);
      const isSel = sel?.kind === 'beat' && sel.id === b.id;
      ctx.fillStyle = '#161616'; ctx.fillRect(x0 + 1, 94, w, 16);
      if (kind === 'none' && !b.clip) { ctx.strokeStyle = '#444'; ctx.setLineDash([3, 3]); ctx.strokeRect(x0 + 1.5, 94.5, w - 1, 15); ctx.setLineDash([]); }
      else {
        ctx.fillStyle = LANE[kind] || LANE.blockout; ctx.globalAlpha = 0.35; ctx.fillRect(x0 + 1, 94, w, 16); ctx.globalAlpha = 1;
        ctx.fillRect(x0 + 1 + lt.a * w, 94, Math.max(2, (lt.z - lt.a) * w), 16);
        ctx.fillStyle = '#fff'; ctx.fillRect(x0 + 1 + lt.a * w, 94, 2, 16); ctx.fillRect(x0 + lt.z * w - 1, 94, 2, 16);
      }
      if (isSel) { ctx.strokeStyle = RED; ctx.strokeRect(x0 + 1.5, 94.5, w - 1, 15); }
      ctx.save(); ctx.beginPath(); ctx.rect(x0 + 1, 94, w, 16); ctx.clip(); ctx.fillStyle = '#eee';
      const label = kind === 'none' && !b.clip ? `${b.id.toUpperCase()} no clip` : `${b.id.toUpperCase()} ${kind === 'real' ? 'REAL' : 'blockout'}${lt.trimmed ? ` ${lt.in.toFixed(2)}–${lt.out.toFixed(2)}/${lt.len.toFixed(2)}s` : ''}`;
      ctx.fillText(label, x0 + 5, 106); ctx.restore();
    }
    // subject keys (scene time mapped to output time)
    this.subjects().forEach((o, i) => {
      const y = ROW.subj + 9 + i * 16;
      ctx.strokeStyle = '#333'; ctx.beginPath(); ctx.moveTo(LEFT, y); ctx.lineTo(this.w - 10, y); ctx.stroke();
      o.keys.forEach((k, j) => {
        const t = outputAt(p, k.s); if (t < 0 || t > p.duration + 0.01) return;
        const isSel = sel?.kind === 'objkey' && sel.id === o.id && sel.index === j;
        ctx.fillStyle = isSel ? RED : '#bbb'; ctx.fillRect(this.x(t) - 3, y - 3, 6, 6);
      });
    });
    // playhead
    const px = this.x(this.app.t); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, this.h); ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.fillRect(px - 4, 0, 8, 6);
  }
  hit(x, y) {
    const p = this.app.p;
    if (y < ROW.ruler[1]) return { kind: 'scrub' };
    if (y < ROW.shots[1]) {
      for (let i = 1; i < p.shots.length; i++) if (Math.abs(this.x(p.shots[i].start) - x) < 5) return { kind: 'boundary', index: i };
      const t = this.t(x); const i = p.shots.findIndex((s, j) => t >= s.start && (t < s.end || j === p.shots.length - 1));
      return { kind: 'shot', id: p.shots[i]?.id, index: i };
    }
    if (y < ROW.cam[1]) { for (const k of p.camera.keys) if (Math.abs(this.x(k.t) - x) < 6) return { kind: 'camkey', id: k.id }; return { kind: 'scrub' }; }
    if (y < ROW.notes[1]) {
      for (const n of [...p.notes].reverse()) { if (Math.abs(this.x(n.t1) - x) < 4) return { kind: 'noteEnd', id: n.id }; if (x >= this.x(n.t0) && x <= this.x(n.t1)) return { kind: 'note', id: n.id }; }
      return { kind: 'newnote' };
    }
    if (y < ROW.real[1]) {
      const b = (p.beats || []).find((q) => x >= this.x(q.start) && x < this.x(q.end)); if (!b) return { kind: 'scrub' };
      const x0 = this.x(b.start), w = this.x(b.end) - x0 - 2; const lt = laneTrim(b, p.fps);
      if (b.clip || this.kindOf(b) !== 'none') {
        if (Math.abs(x - (x0 + 1 + lt.a * w)) < 6) return { kind: 'trimIn', id: b.id };
        if (Math.abs(x - (x0 + lt.z * w)) < 6) return { kind: 'trimOut', id: b.id };
      }
      return { kind: 'realbeat', id: b.id };
    }
    const subs = this.subjects(); const i = Math.floor((y - ROW.subj) / 16);
    if (subs[i]) { const o = subs[i]; for (let j = 0; j < o.keys.length; j++) if (Math.abs(this.x(outputAt(p, o.keys[j].s)) - x) < 5) return { kind: 'objkey', id: o.id, index: j }; }
    return { kind: 'scrub' };
  }
  down(e) {
    const r = this.c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    if (x < LEFT) return;
    const h = this.hit(x, y); const p = this.app.p;
    this.c.setPointerCapture(e.pointerId);
    if (h.kind === 'scrub') { this.drag = h; this.app.setTime(this.t(x)); return; }
    if (h.kind === 'boundary') { this.drag = h; return; }
    if (h.kind === 'shot') { this.app.select({ kind: 'shot', id: h.id }); this.app.setTime(this.t(x)); this.drag = { kind: 'scrub' }; return; }
    if (h.kind === 'camkey') { this.app.select(h); const k = p.camera.keys.find((q) => q.id === h.id); this.app.setTime(k.t); this.drag = { ...h, moved: false }; return; }
    if (h.kind === 'note' || h.kind === 'noteEnd') { this.app.select({ kind: 'note', id: h.id }); this.app.showTab('notes'); this.drag = { ...h, t: this.t(x), moved: false }; return; }
    if (h.kind === 'newnote') { this.drag = { kind: 'newnote', t0: this.t(x), t1: this.t(x) }; return; }
    if (h.kind === 'trimIn' || h.kind === 'trimOut') { this.drag = { ...h, moved: false }; return; }
    if (h.kind === 'realbeat') { const b = p.beats.find((q) => q.id === h.id); this.app.selectBeat?.(b.id); this.app.setTime(b.start + 0.01); this.drag = { kind: 'scrub' }; return; }
    if (h.kind === 'objkey') { this.app.select(h); this.app.setTime(outputAt(p, p.objects.find((o) => o.id === h.id).keys[h.index].s)); return; }
  }
  move(e) {
    if (!this.drag) return;
    const r = this.c.getBoundingClientRect(); const x = e.clientX - r.left; const t = this.t(x); const p = this.app.p; const d = this.drag;
    if (d.kind === 'scrub') { this.app.setTime(t); return; }
    if (d.kind === 'boundary') {
      const a = p.shots[d.index - 1], b = p.shots[d.index]; const nt = Math.max(a.start + 0.3, Math.min(b.end - 0.3, Math.round(t * 24) / 24));
      a.end = nt; b.start = nt; d.moved = true; this.app.changed(true); return;
    }
    if (d.kind === 'camkey') { const k = p.camera.keys.find((q) => q.id === d.id); if (!k) return; k.t = Math.round(t * 24) / 24; this.app.setTime(k.t); d.moved = true; this.app.changed(true); return; }
    if (d.kind === 'note') { const n = p.notes.find((q) => q.id === d.id); const dt = t - d.t; const len = n.t1 - n.t0; n.t0 = Math.max(0, Math.min(p.duration - len, n.t0 + dt)); n.t1 = n.t0 + len; d.t = t; d.moved = true; this.app.changed(true); return; }
    if (d.kind === 'noteEnd') { const n = p.notes.find((q) => q.id === d.id); n.t1 = Math.max(n.t0 + 0.2, t); d.moved = true; this.app.changed(true); return; }
    if (d.kind === 'newnote') { d.t1 = t; this.app.requestDraw(); }
    if (d.kind === 'trimIn' || d.kind === 'trimOut') {
      // Drag a trim handle: the beat's lane box stands for the whole clip, so x maps to seconds in the clip.
      const b = p.beats.find((q) => q.id === d.id); if (!b) return;
      const x0 = this.x(b.start), w = this.x(b.end) - x0 - 2; const len = b.clipDur || (b.end - b.start);
      const sec = Math.max(0, Math.min(1, (x - x0 - 1) / w)) * len;
      if (!b.clip) b.clip = this.app.edit?.beats?.[b.id]?.clip || undefined;
      setBeatTrim(p, b.id, d.kind === 'trimIn' ? { in: Math.min(sec, (b.out ?? len) - 1 / p.fps) } : { out: Math.max(sec, (b.in ?? 0) + 1 / p.fps) });
      d.moved = true; this.app.changed(true); this.app.requestDraw();
    }
  }
  kindOf(b) {
    const st = this.app.edit?.beats?.[b.id];
    if (st?.kind) return st.kind;
    return b.clip ? (isBlockoutClip(b.clip) ? 'blockout' : 'real') : 'none';
  }
  up() {
    const d = this.drag; this.drag = null; if (!d) return;
    if (d.kind === 'newnote') {
      const t0 = Math.min(d.t0, d.t1), t1 = Math.max(d.t0, d.t1);
      if (t1 - t0 > 0.15) this.app.addNote(t0, t1);
      else this.app.requestDraw();
      return;
    }
    if (d.moved && (d.kind === 'trimIn' || d.kind === 'trimOut')) { this.app.commit('Trim beat'); return; }
    if (d.moved) { sortProject(this.app.p); this.app.commit('Timeline edit'); }
  }
  dbl(e) {
    const r = this.c.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
    const h = this.hit(x, y);
    if (h.kind === 'shot') { this.app.select({ kind: 'shot', id: h.id }); this.app.showTab('templates'); }
    if (y >= ROW.cam[0] && y < ROW.cam[1] && h.kind !== 'camkey') { this.app.setTime(this.t(x)); this.app.addCameraKey(); }
  }
}
