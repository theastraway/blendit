// BlendIt editor: app state, views, panels, shortcuts, exports.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import './style.css';

import { World, LAYER_CONTENT, LAYER_HELPERS, depthMaterial } from './world.js';
import { PlanView } from './plan.js';
import { Timeline } from './timeline.js';
import { CATALOG, GROUNDS, POSES, newObject, newCameraKey, newShot, newProject, clone, normalizeProject, sortProject, shotAt, uid } from '../core/model.js';
import { evaluate, sceneAt, keyWorldPos, followBase, worldToOffset, aimAngles, vfovDeg, aspectNumber, takeAt, objectState, aimPoint } from '../core/evaluate.js';
import { CAMERA_PRESETS, SPEED_PRESETS, applyCameraPreset, applySpeedPreset, firstSubject } from '../core/presets.js';
import { describeShot, buildPrompt, checkProject, pacing, exportSheet, estimateCost, presetLabel, notesIn, fmtS } from '../core/describe.js';
import { buildFromSheet, validateSheet, slug, applySheetShots, setBeats } from '../core/sheet.js';
import { laneTrim, setBeatTrim, isBlockoutClip } from '../core/edit.js';
import { INTENTS, parseTranscript, splitBeats, tagBeats, designShots, roughCut, shotsInBeat, beatAt } from '../core/beats.js';
import { blenderScript } from '../core/blender.js';
import { addonsByStage, installCommand, packSummary } from '../core/addons.js';
import ADDON_PACK from '../../blender/addons/pack.json';
import { subjectVisibility } from '../core/visibility.js';
import { SIM_PRESETS, SIM_MATERIALS, COLLIDERS, applySimPreset, normalizeSim, simLabel, simFrames, describeSim } from '../core/sims.js';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const r2 = (x) => Math.round(x * 100) / 100;
const AUTOSAVE = 'blendit:autosave';
const params = new URLSearchParams(location.search);
const RENDER_MODE = params.has('render');

// ---------------------------------------------------------------- app
const app = {
  p: newProject('untitled'),
  t: 0, playing: false, sel: null, version: 0,
  history: [], hIndex: -1, helper: false, health: null, edit: null, editBusy: '',
  dirty: true, look: 'grey', lastFrame: performance.now(),
  shotIndex() { if (this.sel?.kind === 'shot') { const i = this.p.shots.findIndex((s) => s.id === this.sel.id); if (i >= 0) return i; } return shotAt(this.p, this.t); },
  requestDraw() { this.dirty = true; },
  changed(live = false) { this.version++; this.dirty = true; if (!live) refreshPanels(); else { refreshPanelsSoon(); } if (!live) world.rebuildPaths(this.p, this.sel); else pathsDirty = true; },
  commit(label = 'Edit') { sortProject(this.p); this.version++; pushHistory(label); world.rebuildPaths(this.p, this.sel); reattachGizmo(); refreshPanels(); this.dirty = true; scheduleSave(); },
  select(s) { this.sel = s; world.rebuildPaths(this.p, s); reattachGizmo(); refreshPanels(); if (s) showTab(s.kind === 'note' ? 'notes' : 'inspect'); this.dirty = true; },
  setTime(t) { this.t = Math.max(0, Math.min(this.p.duration, t)); this.dirty = true; refreshPanelsSoon(); },
  showTab(n) { showTab(n); },
  addNote(t0, t1) { const n = { id: uid('note'), t0: r2(t0), t1: r2(t1), what: '', fix: '' }; this.p.notes.push(n); this.sel = { kind: 'note', id: n.id }; this.commit('Add note'); showTab('notes'); setTimeout(() => document.querySelector(`[data-note="${n.id}"] textarea`)?.focus(), 30); },
  addCameraKey() { addCameraKey(); },
  selectBeat(id) { showTab('beats'); setTimeout(() => document.querySelector(`[data-beat="${id}"]`)?.scrollIntoView({ block: 'nearest' }), 30); },
};
window.__app = app;
let pathsDirty = false;

// ---------------------------------------------------------------- three
const world = new World();
const orbitHost = $('#vOrbit');
const shotHost = $('#shotFrame');
const orbitR = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
orbitR.shadowMap.enabled = true; orbitR.shadowMap.type = THREE.PCFSoftShadowMap;
orbitR.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
orbitHost.appendChild(orbitR.domElement);
const orbitCam = new THREE.PerspectiveCamera(45, 1, 0.05, 2000);
orbitCam.position.set(14, 10, 16);
orbitCam.layers.enable(LAYER_HELPERS);
const controls = new OrbitControls(orbitCam, orbitR.domElement);
controls.target.set(0, 1, 0);
controls.enableDamping = true;

const shotR = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
shotR.shadowMap.enabled = true; shotR.shadowMap.type = THREE.PCFSoftShadowMap;
shotR.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
shotHost.appendChild(shotR.domElement);
const shotCam = new THREE.PerspectiveCamera(30, 16 / 9, 0.05, 2000);
shotCam.layers.set(LAYER_CONTENT);
let composer = null, bokeh = null;
function ensureComposer(r, w, h) {
  if (!composer || composer.renderer !== r) {
    composer = new EffectComposer(r);
    composer.addPass(new RenderPass(world.scene, shotCam));
    bokeh = new BokehPass(world.scene, shotCam, { focus: 5, aperture: 0.01, maxblur: 0.012 });
    composer.addPass(bokeh);
    composer.addPass(new OutputPass());
  }
  composer.setSize(w, h);
  return composer;
}

const gizmo = new TransformControls(orbitCam, orbitR.domElement);
gizmo.setSize(0.8);
const gizmoHelper = gizmo.getHelper();
world.scene.add(gizmoHelper);
gizmoHelper.traverse((o) => o.layers.set(LAYER_HELPERS));
gizmo.addEventListener('dragging-changed', (e) => { controls.enabled = !e.value; if (e.value) gizmoStart(); else gizmoEnd(); });
gizmo.addEventListener('objectChange', () => gizmoChange());

// ---------------------------------------------------------------- history / persistence
function pushHistory(label) {
  const snap = JSON.stringify(app.p);
  if (app.history[app.hIndex] === snap) return;
  app.history = app.history.slice(0, app.hIndex + 1);
  app.history.push(snap);
  if (app.history.length > 200) app.history.shift();
  app.hIndex = app.history.length - 1;
}
function undo() { if (app.hIndex <= 0) return toast('Nothing to undo'); app.hIndex--; restore(); toast('Undo'); }
function redo() { if (app.hIndex >= app.history.length - 1) return toast('Nothing to redo'); app.hIndex++; restore(); toast('Redo'); }
function restore() { app.p = JSON.parse(app.history[app.hIndex]); app.version++; validateSel(); world.rebuildPaths(app.p, app.sel); reattachGizmo(); refreshPanels(); app.dirty = true; scheduleSave(); }
function validateSel() {
  const s = app.sel; if (!s) return;
  const ok = s.kind === 'camkey' ? app.p.camera.keys.some((k) => k.id === s.id) : s.kind === 'shot' ? app.p.shots.some((k) => k.id === s.id) : s.kind === 'note' ? app.p.notes.some((k) => k.id === s.id) : app.p.objects.some((o) => o.id === s.id && (s.kind !== 'objkey' || o.keys[s.index]));
  if (!ok) app.sel = null;
}
let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { localStorage.setItem(AUTOSAVE, JSON.stringify(app.p)); } catch {}
    if (app.helper) { try { await api(`/api/projects/${encodeURIComponent(app.p.name)}?autosave=1`, { method: 'PUT', body: JSON.stringify(app.p) }); } catch {} }
  }, 900);
}
async function api(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { 'content-type': 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) { let m = r.statusText; try { m = (await r.json()).error || m; } catch {} throw new Error(m); }
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r.text();
}
function loadProject(p, { fit = true } = {}) {
  app.p = normalizeProject(clone(p));
  app.t = 0; app.sel = null; app.history = []; app.hIndex = -1; app.version++;
  pushHistory('Open');
  world.sig = '';
  world.update(app.p, 0);
  world.rebuildPaths(app.p, null);
  reattachGizmo();
  if (fit) { frameAll(); plan.fit(app.p); }
  syncTopbar(); refreshPanels(); app.dirty = true;
  scheduleSave();
  app.edit = null; loadEdit();
}
// ---------------------------------------------------------------- edit stage (Real lane + Blender VSE)
async function loadEdit() {
  if (!app.helper || !app.p.beats?.length || !app.p.name) return;
  try { app.edit = await api(`/api/edit/${encodeURIComponent(app.p.name)}`); } catch { app.edit = null; }
  app.dirty = true; if (activeTab() === 'beats') renderBeats();
}
/** Copy the server's resolved clip + trim fields onto our beats (project.json is shared with Blender). */
function mergeEditBeats(beats) {
  for (const sb of beats || []) {
    const b = (app.p.beats || []).find((x) => x.id === sb.id); if (!b) continue;
    for (const k of ['clip', 'in', 'out', 'clipDur']) if (sb[k] !== undefined) b[k] = sb[k];
  }
}
async function editAction(action, extra = {}) {
  if (!app.helper) return toast('The edit stage needs the local helper (npm start)');
  if (!app.p.beats?.length) return toast('No beats yet: import a transcript first');
  if (app.editBusy) return;
  const label = { build: 'Building edit.blend in Blender…', pull: 'Reading trims from edit.blend…', export: 'Exporting the final MP4…' }[action];
  app.editBusy = action; renderBeats(); toast(label);
  try {
    clearTimeout(saveTimer);
    await api(`/api/projects/${encodeURIComponent(app.p.name)}?autosave=1`, { method: 'PUT', body: JSON.stringify(app.p) });
    const r = await api(`/api/edit/${encodeURIComponent(app.p.name)}`, { method: 'POST', body: JSON.stringify({ action, ...extra }) });
    if (r.beats) { mergeEditBeats(r.beats); if (r.edit) app.p.edit = r.edit; app.commit(action === 'pull' ? 'Pull trims' : 'Edit build'); }
    app.edit = r.status || app.edit;
    if (action === 'build') toast(`edit.blend: ${r.blender.strips.length} beat strips (${r.blender.strips.filter((x) => x.kind === 'real').length} real), ${r.blender.captionCount} captions, ${r.seconds} s`);
    if (action === 'pull') toast(r.changes.length ? `Pulled ${r.changes.length} trim(s) from Blender: ${r.changes.map((c) => c.id).join(', ')}` : 'No trim changes in edit.blend');
    if (action === 'export') { toast(`Final MP4: ${r.duration.toFixed(2)} s, fast start ${r.faststart ? 'yes' : 'no'}`); window.open(r.url, '_blank'); }
  } catch (e) { toast(`Edit ${action} failed: ${e.message}`); }
  app.editBusy = ''; app.dirty = true; renderBeats();
}

// ---------------------------------------------------------------- selection + gizmo
function selObject() { return app.sel && (app.sel.kind === 'object' || app.sel.kind === 'objkey') ? app.p.objects.find((o) => o.id === app.sel.id) : null; }
function selCamKey() { return app.sel?.kind === 'camkey' ? app.p.camera.keys.find((k) => k.id === app.sel.id) : null; }
world.onRebuild = () => reattachGizmo();
function reattachGizmo() {
  gizmo.detach();
  const s = app.sel; if (!s) return;
  if (s.kind === 'object') { const g = world.objects.get(s.id); if (g) gizmo.attach(g); }
  else { const h = world.handles.find((m) => m.userData.handle.kind === s.kind && m.userData.handle.id === s.id && (s.kind !== 'objkey' || m.userData.handle.index === s.index)); if (h) { if (gizmo.mode !== 'translate') gizmo.setMode('translate'); gizmo.attach(h); } }
}
let gz = null;
function gizmoStart() {
  const s = app.sel; const o = selObject();
  gz = { kind: s?.kind };
  if (s?.kind === 'object' && o) { const g = world.objects.get(o.id); gz.keys = o.keys.map((k) => ({ pos: [...k.pos], rotY: k.rotY })); gz.p0 = g.position.clone(); gz.r0 = g.rotation.y; gz.scale0 = [...o.scale]; }
}
function gizmoChange() {
  const s = app.sel; if (!s || !gz) return;
  const obj = gizmo.object; if (!obj) return;
  if (s.kind === 'object') {
    const o = selObject(); if (!o) return;
    if (gizmo.mode === 'translate') { const d = obj.position.clone().sub(gz.p0); o.keys.forEach((k, i) => { k.pos = [gz.keys[i].pos[0] + d.x, Math.max(0, gz.keys[i].pos[1] + d.y), gz.keys[i].pos[2] + d.z]; }); }
    else if (gizmo.mode === 'rotate') { const dr = ((obj.rotation.y - gz.r0) * 180) / Math.PI; o.autoHeading = o.keys.length > 1 ? o.autoHeading : false; o.keys.forEach((k, i) => { k.rotY = r2(gz.keys[i].rotY + dr); }); if (o.keys.length > 1) o.autoHeading = false; }
    // scale is applied on release
  } else if (s.kind === 'camkey') {
    const k = selCamKey(); if (!k) return;
    const w = [obj.position.x, obj.position.y, obj.position.z];
    const fb = followBase(app.p, app.p.shots[shotAt(app.p, k.t)], sceneAt(app.p, k.t));
    k.pos = fb ? worldToOffset(fb.pos, fb.heading, w, fb.mode) : w;
  } else if (s.kind === 'objkey') {
    const o = selObject(); if (!o) return;
    o.keys[s.index].pos = [obj.position.x, Math.max(0, obj.position.y - 0.2), obj.position.z];
  }
  app.version++; app.dirty = true; refreshPanelsSoon();
}
function gizmoEnd() {
  const s = app.sel; const o = selObject();
  if (s?.kind === 'object' && o && gizmo.mode === 'scale') { const g = world.objects.get(o.id); o.scale = gz.scale0.map((v, i) => r2(Math.max(0.05, v * [g.scale.x, g.scale.y, g.scale.z][i]))); g.scale.set(1, 1, 1); }
  gz = null;
  app.commit('Transform');
}

// ---------------------------------------------------------------- picking in the 3D view
const ray = new THREE.Raycaster();
ray.layers.enableAll();
let downAt = null;
orbitR.domElement.addEventListener('pointerdown', (e) => { downAt = [e.clientX, e.clientY]; });
orbitR.domElement.addEventListener('pointerup', (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4 || gizmo.dragging || e.button !== 0) return;
  const r = orbitR.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), orbitCam);
  const hh = ray.intersectObjects(world.handles, false);
  if (hh.length) return app.select({ ...hh[0].object.userData.handle });
  const hits = ray.intersectObjects([...world.objects.values()], true).filter((h) => h.object.visible);
  if (hits.length) return app.select({ kind: 'object', id: hits[0].object.userData.objId });
  app.select(null);
});
orbitR.domElement.addEventListener('dblclick', () => { if (selObject()) frameSelection(); });

function frameAll() {
  // frame the action: subjects' paths and the camera path (scenery far off is left out)
  const p = app.p; const pts = [];
  const subjects = p.objects.filter((o) => CATALOG[o.type]?.subject || o.keys.length > 1);
  for (const o of subjects.length ? subjects : p.objects) for (const k of o.keys) pts.push(k.pos);
  for (let t = 0; t <= p.duration; t += Math.max(0.25, p.duration / 80)) pts.push(evaluate(p, t).camera.pos);
  if (!pts.length) return;
  const b = new THREE.Box3(); pts.forEach((q) => b.expandByPoint(new THREE.Vector3(...q)));
  const c = b.getCenter(new THREE.Vector3()); const s = Math.max(8, b.getSize(new THREE.Vector3()).length());
  controls.target.copy(c); orbitCam.position.set(c.x + s * 0.55, c.y + s * 0.45, c.z + s * 0.7); controls.update(); app.dirty = true;
}
function frameSelection() {
  const o = selObject(); if (!o) return frameAll();
  const st = objectState(o, sceneAt(app.p, app.t));
  controls.target.set(st.pos[0], st.pos[1] + 1, st.pos[2]);
  const dir = orbitCam.position.clone().sub(controls.target).normalize();
  orbitCam.position.copy(controls.target.clone().add(dir.multiplyScalar(8))); controls.update(); app.dirty = true;
}

// ---------------------------------------------------------------- shot camera rendering
function setupShotCam(ev, aspect) {
  const c = ev.camera;
  shotCam.position.set(...c.pos);
  shotCam.quaternion.set(...c.quat);
  shotCam.fov = vfovDeg(c.lens, aspect);
  shotCam.aspect = aspect;
  shotCam.near = 0.05; shotCam.far = 2000;
  shotCam.updateProjectionMatrix();
}
function renderShot(renderer, w, h, t, look = app.look, dof = app.p.dof?.enabled) {
  const p = app.p; const aspect = aspectNumber(p.aspect);
  const ev = world.update(p, t);
  setupShotCam(ev, aspect);
  world.setLook(look);
  world.scene.background = new THREE.Color(world.bg());
  world.scene.overrideMaterial = look === 'depth' ? depthMaterial : null;
  if (look === 'depth') {
    const ds = Object.values(ev.objects).map((st) => Math.hypot(st.pos[0] - ev.camera.pos[0], st.pos[2] - ev.camera.pos[2]));
    depthMaterial.uniforms.far.value = Math.max(15, Math.min(300, (Math.max(0, ...ds) || 30) * 1.6));
  }
  gizmoHelper.visible = false;
  if (dof && look !== 'depth') {
    const comp = ensureComposer(renderer, w, h);
    bokeh.uniforms.focus.value = ev.camera.focus;
    bokeh.uniforms.aperture.value = (0.0009 * ev.camera.lens) / Math.max(0.7, p.dof.fstop || 2.8);
    bokeh.uniforms.maxblur.value = 0.014;
    bokeh.uniforms.aspect.value = w / h;
    comp.render();
  } else renderer.render(world.scene, shotCam);
  world.scene.overrideMaterial = null;
  gizmoHelper.visible = !!gizmo.object;
  return ev;
}

let offscreen = null;
function offscreenRenderer(w, h) {
  if (!offscreen) { offscreen = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); offscreen.shadowMap.enabled = true; offscreen.shadowMap.type = THREE.PCFSoftShadowMap; offscreen.setPixelRatio(1); }
  offscreen.setSize(w, h, false);
  return offscreen;
}
function frameCanvas(t, w, look) {
  const h = Math.round(w / aspectNumber(app.p.aspect) / 2) * 2;
  const r = offscreenRenderer(w, h);
  const ev = renderShot(r, w, h, t, look || app.look);
  composer = null; // composer is tied to the renderer
  return { canvas: r.domElement, ev, w, h };
}

// ---------------------------------------------------------------- main loop
const plan = new PlanView($('#plan'), app);
const timeline = new Timeline($('#timeline'), app);
function sizeRenderers() {
  const r = orbitHost.getBoundingClientRect();
  orbitR.setSize(r.width, r.height); orbitCam.aspect = r.width / Math.max(1, r.height); orbitCam.updateProjectionMatrix();
  const f = shotHost.getBoundingClientRect(); const a = aspectNumber(app.p.aspect);
  let w = f.width, h = w / a; if (h > f.height) { h = f.height; w = h * a; }
  shotR.setSize(Math.max(2, Math.floor(w)), Math.max(2, Math.floor(h)));
  app.dirty = true;
}
new ResizeObserver(sizeRenderers).observe(document.body);
let lastAspect = '';
function tick(now) {
  requestAnimationFrame(tick);
  const dt = Math.min(0.1, (now - app.lastFrame) / 1000); app.lastFrame = now;
  if (app.playing) {
    app.t += dt;
    if (app.t >= app.p.duration) { if ($('#loopOn').checked) app.t = 0; else { app.t = app.p.duration; setPlaying(false); } }
    app.dirty = true;
    syncRefVideo();
  }
  const moved = controls.update();
  if (!app.dirty && !moved) return;
  app.dirty = false;
  if (lastAspect !== app.p.aspect) { lastAspect = app.p.aspect; sizeRenderers(); }
  if (pathsDirty && !gizmo.dragging) { pathsDirty = false; world.rebuildPaths(app.p, app.sel); reattachGizmo(); }
  // orbit view always grey or sketch (depth is for the shot view)
  const ev = world.update(app.p, app.t);
  world.setLook(app.look === 'depth' ? 'grey' : app.look);
  world.scene.background = new THREE.Color(app.look === 'sketch' ? 0xf4f4f4 : 0x1a1a1a);
  world.camMarker.visible = true;
  gizmoHelper.visible = !!gizmo.object;
  orbitR.render(world.scene, orbitCam);
  const sz = shotR.getSize(new THREE.Vector2());
  renderShot(shotR, sz.x, sz.y, app.t);
  plan.draw();
  timeline.draw();
  const c = ev.camera; const si = c.shotIndex;
  $('#tc').textContent = `${app.t.toFixed(2)} s · f${Math.round(app.t * app.p.fps)} · shot ${si + 1}`;
  $('#shotInfo').textContent = `${Math.round(c.lens)} mm · h ${c.pos[1].toFixed(1)} m · pan ${Math.round(c.pan)}° tilt ${Math.round(c.tilt)}°${c.roll ? ` roll ${Math.round(c.roll)}°` : ''} · scene ${ev.s.toFixed(2)} s${c.tracked ? ' · tracking' : ''}`;
}

// ---------------------------------------------------------------- actions
function setPlaying(v) { app.playing = v; $('#bPlay').textContent = v ? '❚❚' : '▶'; if (v && app.t >= app.p.duration - 0.01) app.t = 0; const rv = $('#refVideo'); if (rv.src) { if (v) rv.play().catch(() => {}); else rv.pause(); } }
function syncRefVideo() { const rv = $('#refVideo'); if (!rv.src || rv.hidden) return; if (Math.abs(rv.currentTime - app.t) > 0.2) rv.currentTime = app.t; }
function addCameraKey() {
  const p = app.p; const t = Math.round(app.t * p.fps) / p.fps; const c = evaluate(p, t).camera;
  const fb = followBase(p, p.shots[shotAt(p, t)], sceneAt(p, t));
  let pos = fb ? worldToOffset(fb.pos, fb.heading, c.pos, fb.mode) : c.pos;
  let pan = c.pan; if (fb?.mode === 'mount') pan = c.pan - fb.heading - 180;
  const ex = p.camera.keys.find((k) => Math.abs(k.t - t) < 0.5 / p.fps);
  if (ex) { Object.assign(ex, { pos: pos.map(r2), pan: r2(pan), tilt: r2(c.tilt), roll: r2(c.roll), lens: r2(c.lens), focus: r2(c.focus) }); app.sel = { kind: 'camkey', id: ex.id }; app.commit('Update key'); toast('Key updated'); return; }
  const k = newCameraKey(t, pos.map(r2), { pan: r2(pan), tilt: r2(c.tilt), roll: r2(c.roll), lens: r2(c.lens), focus: r2(c.focus) });
  p.camera.keys.push(k); app.sel = { kind: 'camkey', id: k.id }; app.commit('Add key'); toast(`Camera key at ${t.toFixed(2)} s`);
}
function keyFromView() {
  const k = selCamKey(); if (!k) return toast('Select a camera key first');
  const p = app.p; const w = orbitCam.position.toArray();
  const fb = followBase(p, p.shots[shotAt(p, k.t)], sceneAt(p, k.t));
  k.pos = (fb ? worldToOffset(fb.pos, fb.heading, w, fb.mode) : w).map(r2);
  const a = aimAngles(w, controls.target.toArray());
  k.pan = r2(fb?.mode === 'mount' ? a.pan - fb.heading - 180 : a.pan); k.tilt = r2(a.tilt);
  k.focus = r2(orbitCam.position.distanceTo(controls.target));
  app.commit('Key from view'); toast('Key set from the 3D view');
}
function viewFromShot() { const c = evaluate(app.p, app.t).camera; orbitCam.position.set(...c.pos); const f = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(...c.quat)); controls.target.copy(orbitCam.position.clone().add(f.multiplyScalar(Math.max(2, c.focus)))); controls.update(); app.dirty = true; }
function splitShot() {
  const p = app.p; const t = Math.round(app.t * p.fps) / p.fps; const i = shotAt(p, t); const sh = p.shots[i];
  if (t - sh.start < 0.3 || sh.end - t < 0.3) return toast('Too close to a shot edge');
  const u = (t - sh.start) / (sh.end - sh.start);
  const nsh = { ...clone(sh), id: uid('shot'), start: t, cut: false, name: '', sceneOffset: 0 };
  // keep the speed profile continuous across the split
  const cutProf = (prof, a, b) => { const pts = [[0, interpProf(prof, a)]]; for (const [x, v] of prof) if (x > a && x < b) pts.push([(x - a) / (b - a), v]); pts.push([1, interpProf(prof, b)]); return pts; };
  nsh.speed = cutProf(sh.speed, u, 1); sh.speed = cutProf(sh.speed, 0, u);
  sh.end = t; p.shots.splice(i + 1, 0, nsh);
  app.sel = { kind: 'shot', id: nsh.id }; app.commit('Split shot'); toast(`Split at ${t.toFixed(2)} s (same take; press C for a hard cut)`);
}
function interpProf(prof, u) { for (let i = 0; i < prof.length - 1; i++) { const [a, va] = prof[i], [b, vb] = prof[i + 1]; if (u >= a && u <= b) return b > a ? va + ((vb - va) * (u - a)) / (b - a) : vb; } return prof[prof.length - 1][1]; }
function toggleCut() {
  const p = app.p; const i = app.shotIndex(); if (i === 0) return toast('The first shot always starts the film');
  const sh = p.shots[i];
  if (!sh.cut) {
    const c = evaluate(p, sh.start).camera; // hold the current framing as the first key of the new take
    sh.cut = true;
    if (!p.camera.keys.some((k) => k.t >= sh.start - 1e-6 && k.t < sh.end - 1e-6)) {
      const fb = followBase(p, sh, sceneAt(p, sh.start));
      p.camera.keys.push(newCameraKey(sh.start, (fb ? worldToOffset(fb.pos, fb.heading, c.pos, fb.mode) : c.pos).map(r2), { pan: r2(fb?.mode === 'mount' ? c.pan - fb.heading - 180 : c.pan), tilt: r2(c.tilt), roll: r2(c.roll), lens: r2(c.lens), focus: r2(c.focus) }));
    }
  } else {
    sh.cut = false;
    if (!sh.preset) { /* keys stay; they now blend with the previous take */ }
  }
  app.commit(sh.cut ? 'Hard cut' : 'Remove cut'); toast(sh.cut ? `Hard cut at ${sh.start.toFixed(2)} s` : 'Cut removed: shots play as one take');
}
function deleteSelection() {
  const s = app.sel; const p = app.p; if (!s) return;
  if (s.kind === 'camkey') { if (p.camera.keys.length <= 1) return toast('Keep at least one camera key'); p.camera.keys = p.camera.keys.filter((k) => k.id !== s.id); }
  else if (s.kind === 'object') p.objects = p.objects.filter((o) => o.id !== s.id);
  else if (s.kind === 'objkey') { const o = selObject(); if (o.keys.length <= 1) return toast('Keep at least one key'); o.keys.splice(s.index, 1); }
  else if (s.kind === 'note') p.notes = p.notes.filter((n) => n.id !== s.id);
  else if (s.kind === 'shot') { const i = p.shots.findIndex((x) => x.id === s.id); if (p.shots.length <= 1) return toast('Keep at least one shot'); if (i > 0) p.shots[i - 1].end = p.shots[i].end; else p.shots[1].start = 0; p.shots.splice(i, 1); }
  app.sel = null; app.commit('Delete'); toast('Deleted');
}
function addObject(type) {
  const tgt = controls.target; const s = sceneAt(app.p, app.t);
  const o = newObject(type, { pos: [r2(tgt.x), 0, r2(tgt.z)] });
  o.keys[0].s = 0;
  if (type === 'person') o.name = nextName('Person');
  if (type === 'car') o.name = nextName('Car');
  if (type === 'sim') { o.sim = normalizeSim({ ...o.sim, start: r2(sceneAt(app.p, app.t)) }); o.name = nextName(simLabel(o.sim)); }
  app.p.objects.push(o); app.sel = { kind: 'object', id: o.id }; app.commit(`Add ${type}`); toast(`Added ${CATALOG[type].label}. Drag it, or add path keys in the inspector.`);
  void s;
}
function nextName(base) { let n = 1; while (app.p.objects.some((o) => o.name === `${base} ${n}`)) n++; return `${base} ${n}`; }
function toggleTrack() {
  const o = selObject(); const sh = app.p.shots[app.shotIndex()];
  if (!o) { if (sh.track) { sh.track = null; app.commit('Stop tracking'); toast('Camera no longer tracks'); } else toast('Select a person or prop to track'); return; }
  sh.track = sh.track === o.id ? null : o.id; app.commit('Track'); toast(sh.track ? `Shot ${app.shotIndex() + 1} keeps ${o.name} framed` : 'Tracking off');
}
function addBeat() { const b = r2(app.t); app.p.reference.beats = [...new Set([...(app.p.reference.beats || []), b])].sort((a, c) => a - c); app.commit('Beat'); toast(`Beat at ${b.toFixed(2)} s`); }
function setDuration(d) {
  const p = app.p; d = Math.max(2, Math.min(600, d));
  p.shots = p.shots.filter((s, i) => i === 0 || s.start < d - 0.3);
  p.duration = d; p.notes.forEach((n) => { n.t1 = Math.min(n.t1, d); n.t0 = Math.min(n.t0, d - 0.1); });
  app.t = Math.min(app.t, d); app.commit('Length');
}

// ---------------------------------------------------------------- panels
function showTab(n) { document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === n)); document.querySelectorAll('.tabbody').forEach((d) => { d.hidden = d.id !== `tab-${n}`; }); refreshPanels(); }
let panelTimer = null;
function refreshPanelsSoon() { if (panelTimer) return; panelTimer = setTimeout(() => { panelTimer = null; refreshPanels(true); }, 120); }
function activeTab() { return document.querySelector('#tabs button.on')?.dataset.tab || 'inspect'; }
function refreshPanels(soft = false) {
  const focused = document.activeElement;
  const editing = focused && (focused.tagName === 'INPUT' || focused.tagName === 'TEXTAREA' || focused.tagName === 'SELECT') && focused.closest('#right, #left');
  renderOutliner();
  if (soft && editing) return;
  const tab = activeTab();
  if (tab === 'inspect') renderInspector();
  if (tab === 'templates') renderTemplates();
  if (tab === 'notes') renderNotes();
  if (tab === 'prompt') renderPrompt();
  if (tab === 'beats') renderBeats();
  if (tab === 'addons') renderAddons();
  if (!(editing && focused.closest('#left'))) renderWorldPanel();
}
function syncTopbar() {
  $('#projName').value = app.p.title || app.p.name;
  document.querySelectorAll('#looks button').forEach((b) => b.classList.toggle('on', b.dataset.look === app.look));
  $('#dofOn').checked = !!app.p.dof?.enabled;
  $('#durIn').value = app.p.duration;
}
function renderPalette() {
  const order = ['person', 'car', 'truck', 'bike', 'box', 'crate', 'cylinder', 'ball', 'wall', 'ramp', 'tree', 'rock', 'mountain', 'building', 'tower', 'lamp', 'barrier', 'chair', 'table', 'water', 'sim'];
  $('#palette').innerHTML = order.filter((t) => CATALOG[t]).map((t) => `<button data-add="${t}">+ ${esc(CATALOG[t].label)}</button>`).join('');
}
function renderOutliner() {
  const p = app.p; const s = app.sel;
  const rows = p.objects.map((o) => `<div class="row ${s && s.id === o.id ? 'sel' : ''}" data-obj="${o.id}">${esc(o.name)}<span class="ty">${esc(o.type)}${o.keys.length > 1 ? ' · path' : ''}</span></div>`);
  const k = p.camera.keys.length;
  $('#outliner').innerHTML = `<div class="row cam ${s?.kind === 'camkey' ? 'sel' : ''}" data-camfirst="1">Camera<span class="ty">${k} key${k === 1 ? '' : 's'}</span></div>` + (rows.join('') || '<div class="hint" style="padding:6px">Empty. Add a person or a car above.</div>');
}
function renderWorldPanel() {
  const p = app.p;
  $('#worldPanel').innerHTML = `
    <div class="field"><span>Ground</span><select data-world="ground">${Object.entries(GROUNDS).map(([k, g]) => `<option value="${k}" ${p.world.ground === k ? 'selected' : ''}>${esc(g.label)}</option>`).join('')}</select></div>
    <div class="field"><span>Aspect</span><select data-proj="aspect">${['16:9', '9:16', '1:1', '4:3', '2.39:1'].map((a) => `<option ${p.aspect === a ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
    <div class="field"><span>f-stop</span><input type="number" step="0.1" min="0.7" max="22" class="num" data-dof="fstop" value="${p.dof.fstop}" /></div>
    <div class="field"><span>Beats (s)</span><input data-beats value="${esc((p.reference.beats || []).join(', '))}" placeholder="1.2, 3.5, 6" /></div>
    ${p.reference.name ? `<div class="hint">Reference: ${esc(p.reference.name)} (${fmtS(p.reference.duration)} s)</div>` : ''}`;
}
function fieldNum(label, attr, v, step = 0.1, extra = '') { return `<div class="field"><span>${label}</span><input type="number" step="${step}" ${attr} value="${v === '' || v == null ? '' : r2(v)}" ${extra}/></div>`; }
function xyz(label, attr, v) { return `<div class="field"><span>${label}</span><div class="xyz">${[0, 1, 2].map((i) => `<input type="number" step="0.1" ${attr}="${i}" value="${r2(v[i])}" title="${'xyz'[i]}" />`).join('')}</div></div>`; }
// Sim settings: one-click preset plus the fields that preset uses. Bakes for real on Blender export.
function simFields(o) {
  const s = normalizeSim(o.sim); const fps = app.p.fps || 24;
  const sel = (f, list, v) => `<select data-sim="${f}">${list.map((x) => `<option value="${x}" ${v === x ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
  return `<h4>Sim <span class="hint">${esc(s.kind)}, bakes on Blender export</span></h4>
    <div class="field"><span>Preset</span><select data-sim="preset">${Object.entries(SIM_PRESETS).map(([id, x]) => `<option value="${id}" ${s.preset === id ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></div>
    ${s.kind === 'grains' ? `<div class="field"><span>Material</span>${sel('material', SIM_MATERIALS, s.material)}</div><div class="field"><span>Collider</span>${sel('collider', COLLIDERS, s.collider)}</div>` : ''}
    ${fieldNum('Size (m)', 'data-sim="size"', s.size, 0.1)}
    ${fieldNum('Starts (s)', 'data-sim="start"', s.start, 0.1)}
    ${fieldNum('Length (s)', 'data-sim="dur"', s.dur, 0.1)}
    ${s.kind === 'fracture' ? fieldNum('Pieces', 'data-sim="pieces"', s.pieces, 1) : ''}
    ${s.kind !== 'grains' ? fieldNum('Drop height (m)', 'data-sim="height"', s.height, 0.1) : ''}
    <div class="hint">${esc(describeSim(o))}. ${simFrames(s, fps)} frames at ${fps} fps. Export &gt; Blender bakes it into the .blend.</div>`;
}
function renderInspector() {
  const el = $('#tab-inspect'); const p = app.p; const s = app.sel;
  const si = app.shotIndex(); const sh = p.shots[si];
  if (s?.kind === 'camkey') {
    const k = selCamKey(); if (!k) { el.innerHTML = ''; return; }
    const ksh = p.shots[shotAt(p, k.t)]; const fb = followBase(p, ksh, sceneAt(p, k.t));
    const w = keyWorldPos(p, k);
    el.innerHTML = `<h3>Camera key</h3>
      ${fieldNum('Time (s)', 'data-ck="t"', k.t, 1 / 24)}
      ${xyz(fb ? `Offset (${fb.mode})` : 'Position', 'data-ckpos', k.pos)}
      ${fieldNum('Height (m)', 'data-ckh', w[1], 0.1)}
      ${fieldNum('Pan°', 'data-ck="pan"', k.pan, 1, ksh.track ? 'disabled title="Tracking controls pan"' : '')}
      ${fieldNum('Tilt°', 'data-ck="tilt"', k.tilt, 1, ksh.track ? 'disabled title="Tracking controls tilt"' : '')}
      ${fieldNum('Roll°', 'data-ck="roll"', k.roll, 1)}
      <div class="field"><span>Lens (mm)</span><input type="range" min="10" max="200" step="1" data-ck="lens" value="${k.lens}" /></div>
      ${fieldNum('', 'data-ck="lens"', k.lens, 1)}
      ${fieldNum('Focus (m)', 'data-ck="focus"', k.focus, 0.1, ksh.track ? 'disabled title="Auto focus on the tracked subject"' : '')}
      <div class="field"><span>Ease</span><select data-ck="ease">${['smooth', 'ease', 'linear', 'hold'].map((e) => `<option ${k.ease === e ? 'selected' : ''}>${e}</option>`).join('')}</select></div>
      ${ksh.track ? `<div class="hint">Shot ${shotAt(p, k.t) + 1} tracks ${esc(p.objects.find((o) => o.id === ksh.track)?.name)}: pan, tilt and focus follow it.</div>` : ''}
      <div class="btnrow"><button data-act="keyFromView" title="Copy the 3D view into this key">Set from 3D view</button><button data-act="viewFromShot">Look through</button><button data-act="aimKey">Aim at subject</button><button data-act="delete" class="danger">Delete</button></div>`;
    return;
  }
  if (s?.kind === 'object' || s?.kind === 'objkey') {
    const o = selObject(); if (!o) { el.innerHTML = ''; return; }
    const cs = sceneAt(p, app.t);
    el.innerHTML = `<h3>${esc(CATALOG[o.type]?.label || o.type)}</h3>
      <div class="field"><span>Name</span><input data-obj-f="name" value="${esc(o.name)}" /></div>
      <div class="field"><span>Look</span><input data-obj-f="desc" value="${esc(o.desc || '')}" placeholder="e.g. red parka, black hair" /></div>
      ${o.type === 'sim' ? simFields(o) : ''}
      ${xyz('Scale', 'data-objscale', o.scale)}
      <div class="field"><span>Heading</span><label class="chk"><input type="checkbox" data-obj-f="autoHeading" ${o.autoHeading ? 'checked' : ''}/> face direction of travel</label></div>
      <h4>Path keys (scene time) <span class="hint">now ${cs.toFixed(2)} s</span></h4>
      ${o.keys.map((k, i) => `<div class="note ${s.kind === 'objkey' && s.index === i ? 'cur' : ''}" data-ok="${i}">
        <div class="range"><input type="number" step="0.1" class="num" data-okf="s" value="${r2(k.s)}" title="scene time (s)"/> s
          <select data-okf="pose">${POSES.map((q) => `<option ${k.pose === q ? 'selected' : ''}>${q}</option>`).join('')}</select>
          <button class="small danger" data-okdel="${i}">×</button></div>
        <div class="xyz" style="display:flex;gap:3px">${[0, 1, 2].map((j) => `<input type="number" step="0.1" style="width:33%" data-okpos="${j}" value="${r2(k.pos[j])}"/>`).join('')}<input type="number" step="5" style="width:33%" data-okf="rotY" value="${r2(k.rotY)}" title="heading°"/></div></div>`).join('')}
      <div class="btnrow"><button data-act="objKey">+ Key at playhead</button><button data-act="frameSel">Frame</button></div>
      <h4>Camera for shot ${si + 1}</h4>
      <div class="btnrow"><button data-act="track" class="${sh.track === o.id ? 'on' : ''}">${sh.track === o.id ? 'Tracking (T)' : 'Track (T)'}</button>
        <select data-follow><option value="">no follow</option>${['heading', 'world', 'mount'].map((m) => `<option value="${m}" ${sh.follow?.id === o.id && sh.follow.mode === m ? 'selected' : ''}>follow: ${m}</option>`).join('')}</select></div>
      <div class="btnrow"><button data-act="delete" class="danger">Delete object</button></div>`;
    return;
  }
  if (s?.kind === 'note') { renderNotes(el); return; }
  // shot (selected or under the playhead) + project
  const subj = p.objects.filter((o) => CATALOG[o.type]?.subject || o.keys.length > 1);
  el.innerHTML = `<h3>Shot ${si + 1} <span class="hint">${fmtS(sh.start)}–${fmtS(sh.end)} s</span></h3>
    <div class="field"><span>Name</span><input data-shot="name" value="${esc(sh.name || '')}" placeholder="${esc(presetLabel(sh) || 'Shot')}" /></div>
    <div class="field"><span>Template</span><button data-act="tabTemplates">${esc(presetLabel(sh) || 'Pick a template…')}</button></div>
    <div class="field"><span>Hard cut</span><label class="chk"><input type="checkbox" data-shot="cut" ${sh.cut ? 'checked' : ''} ${si === 0 ? 'disabled' : ''}/> starts a new take (C)</label></div>
    <div class="field"><span>Track</span><select data-shot="track"><option value="">none</option>${p.objects.map((o) => `<option value="${o.id}" ${sh.track === o.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></div>
    <div class="field"><span>Follow</span><select data-shot="follow"><option value="">none (world)</option>${subj.map((o) => ['heading', 'world', 'mount'].map((m) => `<option value="${o.id}|${m}" ${sh.follow?.id === o.id && sh.follow.mode === m ? 'selected' : ''}>${esc(o.name)} · ${m}</option>`).join('')).join('')}</select></div>
    ${fieldNum('Aim height', 'data-shot="aim" placeholder="auto"', sh.aim ?? '', 0.1)}
    <div class="field"><span>Speed</span><select data-shot="ramp">${SPEED_PRESETS.map((x) => `<option value="${x.id}" ${(sh.ramp || 'real-time') === x.id ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}${sh.ramp && !SPEED_PRESETS.some((x) => x.id === sh.ramp) ? `<option selected>${esc(sh.ramp)}</option>` : ''}</select></div>
    ${fieldNum('Scene skip (s)', 'data-shot="sceneOffset"', sh.sceneOffset || 0, 0.1)}
    <h4>Camera description</h4><div class="desc">${esc(describeShot(p, si))}</div>
    <div class="btnrow"><button data-act="split">Split at playhead (S)</button><button data-act="key">+ Camera key (K)</button>${p.shots.length > 1 ? '<button data-act="deleteShot" class="danger">Merge away</button>' : ''}</div>
    <h3 style="margin-top:16px">Project</h3>
    <div class="field"><span>Title</span><input data-proj="title" value="${esc(p.title)}" /></div>
    <div class="field"><span>Style</span><textarea data-proj="style">${esc(p.style)}</textarea></div>
    <div class="field"><span>Sound</span><textarea data-proj="sound" placeholder="engine roar, wind…">${esc(p.sound)}</textarea></div>`;
}
function renderTemplates() {
  const el = $('#tab-templates'); const p = app.p; const si = app.shotIndex(); const sh = p.shots[si];
  const subjects = p.objects.filter((o) => CATALOG[o.type]?.subject);
  const cur = sh.track || sh.follow?.id || firstSubject(p);
  const list = (g) => CAMERA_PRESETS.filter((x) => x.group === g).map((x) => `<button class="preset ${sh.preset === x.id ? 'cur' : ''}" data-preset="${x.id}"><b>${esc(x.label)}</b><span>${esc(x.hint)}</span></button>`).join('');
  el.innerHTML = `<h3>Shot ${si + 1} <span class="hint">${fmtS(sh.start)}–${fmtS(sh.end)} s</span></h3>
    <div class="field"><span>Subject</span><select id="tplSubject">${subjects.map((o) => `<option value="${o.id}" ${cur === o.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('') || '<option value="">(none: add a person)</option>'}</select></div>
    <h4>Camera moves</h4><div class="card-list">${list('move')}</div>
    <h4>Angles</h4><div class="card-list">${list('angle')}</div>
    <h4>Speed ramps</h4><div class="btnrow">${SPEED_PRESETS.map((x) => `<button class="${(sh.ramp || 'real-time') === x.id ? 'on' : ''}" data-speed="${x.id}">${esc(x.label)}</button>`).join('')}</div>`;
}
function renderNotes(target) {
  const el = target || $('#tab-notes'); const p = app.p; const si = app.shotIndex();
  const notes = [...p.notes].sort((a, b) => a.t0 - b.t0);
  el.innerHTML = `<h3>Notes <span class="hint">drag on the NOTES row to add a range</span></h3>
    <div class="btnrow"><button data-act="noteShot">+ Note for shot ${si + 1}</button></div>
    ${notes.map((n) => { const ss = shotAt(p, n.t0 + 0.001); return `<div class="note ${app.sel?.id === n.id ? 'cur' : ''}" data-note="${n.id}">
      <div class="range"><input type="number" step="0.1" class="num" data-nf="t0" value="${r2(n.t0)}"/>–<input type="number" step="0.1" class="num" data-nf="t1" value="${r2(n.t1)}"/> s <span class="spacer"></span><button class="small danger" data-ndel="${n.id}">×</button></div>
      <div class="hint">What happens</div><textarea data-nf="what" placeholder="Maya vaults the gap…">${esc(n.what)}</textarea>
      <div class="hint">Camera fix</div><textarea data-nf="fix" placeholder="keep her feet in frame…">${esc(n.fix)}</textarea>
      <div class="hint" style="margin-top:4px">Camera (auto): ${esc(describeShot(p, ss))}</div></div>`; }).join('') || '<div class="hint">No notes yet.</div>'}`;
}
// ---------------------------------------------------------------- beats
function castFromProject(p) {
  return p.objects.filter((o) => CATALOG[o.type]?.subject).map((o) => ({ id: o.id, type: o.type, name: o.name, ...(o.keys.length > 1 ? { path: true } : {}) }));
}
// Rebuild the shots and camera from the beats (keeps the scene, the beats and their edits).
function redesignFromBeats() {
  const p = app.p; if (!p.beats?.length) return toast('No beats yet: import a transcript first');
  const tagged = tagBeats(p.beats);
  p.notes = p.notes.filter((n) => !n.beat);
  applySheetShots(p, designShots(tagged, castFromProject(p)));
  setBeats(p, tagged);
  app.version++; world.rebuildPaths(app.p, app.sel); app.commit('Shots from beats'); syncTopbar();
  toast(`${p.shots.length} shots designed from ${p.beats.length} beats`);
}
function importTranscript(text, name = '') {
  try {
    const { words, source } = parseTranscript(text, name);
    if (!words.length) throw new Error('no words found');
    const duration = app.p.reference.duration || undefined;
    const beats = splitBeats(words, { duration });
    app.p.beats = tagBeats(beats, words);
    app.p.transcript = { source, name, words: words.length, rough: roughCut(words) };
    redesignFromBeats();
    showTab('beats');
    const rc = app.p.transcript.rough;
    toast(`${beats.length} beats from ${words.length} words (${source})${rc.removable > 0.5 ? ` · ${rc.removable.toFixed(1)} s of dead air and fillers marked` : ''}`);
  } catch (e) { toast(`Transcript import failed: ${e.message}`); }
}
function renderBeats() {
  const el = $('#tab-beats'); const p = app.p; const beats = p.beats || [];
  const cur = beatAt(beats, app.t);
  const rc = p.transcript?.rough;
  el.innerHTML = `<h3>Beats <span class="hint">one idea per beat · cuts land on beats</span></h3>
    <div class="btnrow"><button data-act="beatImport">Import transcript</button><button data-act="beatPaste">Paste text</button>${beats.length ? '<button data-act="beatRedesign">Re-design shots</button><button data-exp="storyboard">Storyboard PNG</button>' : ''}</div>
    ${p.transcript ? `<div class="hint">From ${esc(p.transcript.name || 'pasted text')} · ${p.transcript.words} words · ${esc(p.transcript.source)}${rc && (rc.fillers.length || rc.gaps.length) ? ` · rough cut: ${rc.fillers.length} filler word(s), ${rc.gaps.length} pause(s), about ${rc.removable} s to trim` : ''}</div>` : ''}
    ${beats.length ? editPanel() : ''}
    ${beats.length ? `<div class="hint">${beats.filter((b) => b.approved).length} of ${beats.length} approved <button class="small" data-act="beatApproveAll">Approve all</button></div>` : '<div class="hint">Import an SRT, VTT (YouTube auto-captions keep word timing), Whisper JSON or plain text. BlendIt cuts it into beats, gives each beat a job (hook, setup, reveal…) and designs a camera shot for every beat. Tip: load the reference video first so the beats match its length.</div>'}
    ${beats.map((b, i) => `<div class="note beat ${i === cur ? 'cur' : ''}" data-beat="${b.id}" style="border-left:3px solid ${INTENTS[b.intent]?.color || '#666'}">
      <div class="range"><b>${esc(b.id.toUpperCase())}</b>&nbsp;<select data-bf="intent">${Object.entries(INTENTS).map(([k, v]) => `<option value="${k}" ${b.intent === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select>
        <span class="hint">&nbsp;${b.start.toFixed(1)}–${b.end.toFixed(1)} s · shot ${shotsInBeat(p, b).map((k) => k + 1).join(', ')}</span><span class="spacer"></span>
        <label class="hint"><input type="checkbox" data-bf="approved" ${b.approved ? 'checked' : ''}/> ok</label></div>
      ${clipRow(b)}
      <div class="desc" data-bjump="${i}" style="cursor:pointer">${b.text ? `“${esc(b.text)}”` : '<i>no words</i>'}</div>
      <div class="hint">What happens</div><textarea data-bf="what" placeholder="what the viewer sees on this beat…">${esc(b.what || '')}</textarea>
      <div class="hint">Notes</div><textarea data-bf="notes" placeholder="change requests for this beat, one per line…">${esc((b.notes || []).map((n) => (typeof n === 'string' ? n : n.text)).join('\n'))}</textarea></div>`).join('')}`;
}
function editPanel() {
  const e = app.edit; const busy = app.editBusy; const real = e ? Object.values(e.beats).filter((x) => x.kind === 'real').length : 0;
  const dis = !app.helper || busy ? 'disabled' : '';
  return `<div class="astage"><div class="ahead"><b>Edit</b> <span class="hint">cut the real clips in Blender's sequencer · trims round-trip through project.json</span></div>
    <div class="btnrow"><button data-act="editBuild" ${dis}>${busy === 'build' ? 'Building…' : 'Build edit.blend'}</button><button data-act="editPull" ${dis || (!e?.blend ? 'disabled' : '')}>${busy === 'pull' ? 'Reading…' : 'Pull trims from Blender'}</button><button data-act="editExport" ${dis || (!e?.blend ? 'disabled' : '')}>${busy === 'export' ? 'Exporting…' : 'Export MP4'}</button></div>
    <div class="hint">${!app.helper ? 'Open BlendIt with npm start to build the Blender edit.' : e ? `${real} of ${(app.p.beats || []).length} beats have a real clip · ${e.blend ? `edit.blend saved ${esc(new Date(e.blend.modified).toLocaleString())}` : 'no edit.blend yet'}${e.final ? ` · <a href="${esc(e.final)}" target="_blank">final.mp4</a>` : ''}` : 'Save the project, then build.'} · drag the white handles on the REAL lane to trim a beat.</div></div>`;
}
function clipRow(b) {
  const st = app.edit?.beats?.[b.id]; const kind = st?.kind || (b.clip ? (isBlockoutClip(b.clip) ? 'blockout' : 'real') : 'none');
  if (kind === 'none' && !b.clip) return '<div class="hint">Clip: none yet (Build edit.blend renders the blockout)</div>';
  const lt = laneTrim(b, app.p.fps);
  return `<div class="hint">Clip ${kind === 'real' ? '<b style="color:#3ad07f">REAL</b>' : 'blockout'} <code>${esc(b.clip || st?.clip || '')}</code></div>
    <div class="range hint" style="flex-wrap:nowrap;gap:4px">in <input type="number" step="0.04" min="0" data-bt="in" value="${lt.in}" style="width:62px"/> out <input type="number" step="0.04" min="0" data-bt="out" value="${lt.out}" style="width:62px"/> <span style="white-space:nowrap">of ${lt.len.toFixed(2)} s</span></div>`;
}
// Blender add-ons tab: the free MIND Builder Pack, grouped by stage, with live status from the helper.
const addonsState = { data: null, loading: false, checking: false, failed: false };
async function loadAddons(force = false) {
  if (!app.helper || addonsState.loading || (!force && (addonsState.data || addonsState.failed))) return;
  addonsState.loading = true;
  try { addonsState.data = await api('/api/addons'); addonsState.failed = false; } catch { addonsState.failed = true; }
  addonsState.loading = false;
  if (activeTab() === 'addons') renderAddons();
}
function renderAddons() {
  const el = $('#tab-addons');
  const d = addonsState.data;
  if (!d) loadAddons();
  const stages = d ? d.stages : addonsByStage(ADDON_PACK);
  const sm = d ? d.summary : packSummary(ADDON_PACK);
  const st = d?.status;
  const badge = (s) => ({ on: '<span class="ab on">on</span>', off: '<span class="ab off">off</span>', missing: '<span class="ab miss">not installed</span>', tool: '<span class="ab tool">BlendIt tool</span>' }[s] || '');
  el.innerHTML = `<h3>Blender add-ons <span class="hint">${esc(sm.name)} ${esc(sm.version)} · ${sm.total} free</span></h3>
    <div class="hint">Free, open-source add-ons BlendIt sets up in Blender for the whole loop: build, simulate, camera, render, then edit the real video in Blender's sequencer. Paid add-ons are listed, never installed.</div>
    <div class="btnrow">${app.helper ? `<button data-act="addonsCheck">${addonsState.checking ? 'Checking Blender…' : 'Check Blender'}</button>` : ''}<button data-act="addonsCopy">Copy install command</button></div>
    <div class="hint" id="addonsStatus">${st ? `Blender ${esc(st.blender)}: <b>${st.enabled}/${st.total}</b> enabled${st.ok ? '' : ' · run the install command'} · checked ${esc(new Date(st.checked).toLocaleString())}` : app.helper ? (d && !d.blender ? 'Blender not found on this machine.' : 'Not checked yet.') : 'Open BlendIt with npm start to check your Blender.'}</div>
    ${stages.map((s) => `<div class="astage"><div class="ahead"><b>${esc(s.label)}</b> <span class="hint">${esc(s.hint)}</span></div>
      ${s.addons.map((a) => `<div class="addon" title="${esc(a.when)}"><div><b>${esc(a.id)}</b> ${badge(a.state)}<span class="hint"> ${esc(a.license)}</span></div><div class="desc">${esc(a.what)}</div><div class="hint">When: ${esc(a.when)}</div></div>`).join('')}</div>`).join('')}
    ${(d ? d.paid : ADDON_PACK.paid_flagged || []).map((p) => `<div class="issue warn"><b>Paid, not installed: ${esc(p.name)}</b> (${esc(p.author)})<small>${esc(p.decision)}</small></div>`).join('')}`;
}
function renderPrompt() {
  const el = $('#tab-prompt'); const p = app.p;
  const text = buildPrompt(p); const issues = checkProject(p); const pc = pacing(p);
  el.innerHTML = `<h3>Timed prompt</h3><pre class="prompt" id="promptText">${esc(text)}</pre>
    <div class="btnrow"><button data-act="copyPrompt">Copy</button><button data-exp="prompt">Save .txt</button><button data-exp="sheet">Shot sheet JSON</button></div>
    <h3 style="margin-top:12px">Check</h3>
    ${issues.length ? issues.map((i) => `<div class="issue ${i.level}"><b>${esc(i.where)}</b>: ${esc(i.msg)}${i.fix ? `<small>${esc(i.fix)}</small>` : ''}</div>`).join('') : '<div class="issue"><b>No conflicts found.</b></div>'}
    <h3 style="margin-top:12px">Pacing</h3>
    <div class="desc">${pc.shots} shot(s) · ${pc.cutsPerMinute} cuts/min · average ${pc.averageShot} s (shortest ${pc.shortest} s, longest ${pc.longest} s)${pc.notes.map((n) => `<br>– ${esc(n)}`).join('')}</div>`;
}

// panel events (delegated)
function num(v) { const x = parseFloat(v); return Number.isFinite(x) ? x : 0; }
document.addEventListener('click', (e) => {
  const b = e.target.closest('button, .row'); if (!b) return;
  const d = b.dataset;
  if (d.add) return addObject(d.add);
  if (d.obj) return app.select({ kind: 'object', id: d.obj });
  if (d.camfirst) { const k = app.p.camera.keys.find((q) => q.t >= app.t - 1e-6) || app.p.camera.keys[app.p.camera.keys.length - 1]; return app.select({ kind: 'camkey', id: k.id }); }
  if (d.tab) return showTab(d.tab);
  if (d.look) { app.look = d.look; syncTopbar(); app.dirty = true; return; }
  if (d.exp) { $('#exportMenu').classList.remove('open'); return doExport(d.exp); }
  if (d.preset) {
    const si = app.shotIndex(); const subj = $('#tplSubject')?.value || undefined;
    try { applyCameraPreset(app.p, si, d.preset, subj); app.sel = { kind: 'shot', id: app.p.shots[si].id }; app.commit('Template'); toast(`${presetLabel(app.p.shots[si])} applied to shot ${si + 1}`); app.setTime(app.p.shots[si].start); } catch (err) { toast(err.message); }
    return;
  }
  if (d.speed) { const si = app.shotIndex(); applySpeedPreset(app.p, si, d.speed); app.commit('Speed'); return; }
  if (d.ndel) { app.p.notes = app.p.notes.filter((n) => n.id !== d.ndel); app.commit('Delete note'); return; }
  if (d.okdel !== undefined) { const o = selObject(); if (o && o.keys.length > 1) { o.keys.splice(+d.okdel, 1); app.sel = { kind: 'object', id: o.id }; app.commit('Delete key'); } return; }
  if (b.closest('.note[data-note]') && !d.act && e.target.tagName !== 'TEXTAREA' && e.target.tagName !== 'INPUT') { const id = b.closest('.note').dataset.note; const n = app.p.notes.find((x) => x.id === id); if (n) { app.sel = { kind: 'note', id }; app.setTime(n.t0); } }
  switch (d.act) {
    case 'keyFromView': return keyFromView();
    case 'viewFromShot': return viewFromShot();
    case 'aimKey': { const k = selCamKey(); const sh = app.p.shots[shotAt(app.p, k.t)]; const id = sh.track || sh.follow?.id || firstSubject(app.p); const o = app.p.objects.find((q) => q.id === id); if (!o) return toast('No subject'); const s = sceneAt(app.p, k.t); const target = aimPoint(o, objectState(o, s), sh.aim); const w = keyWorldPos(app.p, k); const a = aimAngles(w, target); const fb = followBase(app.p, sh, s); k.pan = r2(fb?.mode === 'mount' ? a.pan - fb.heading - 180 : a.pan); k.tilt = r2(a.tilt); k.focus = r2(Math.hypot(target[0] - w[0], target[1] - w[1], target[2] - w[2])); app.commit('Aim'); return; }
    case 'delete': return deleteSelection();
    case 'deleteShot': app.sel = { kind: 'shot', id: app.p.shots[app.shotIndex()].id }; return deleteSelection();
    case 'objKey': { const o = selObject(); const s = r2(sceneAt(app.p, app.t)); const st = objectState(o, s); const ex = o.keys.findIndex((k) => Math.abs(k.s - s) < 0.02); const key = { s, pos: st.pos.map(r2), rotY: r2(st.rotY), pose: o.keys[o.keys.length - 1].pose || 'auto' }; if (ex >= 0) o.keys[ex] = { ...o.keys[ex], ...key }; else { if (o.keys.length === 1 && o.keys[0].s === s) return; o.keys.push(key); } o.keys.sort((a, c) => a.s - c.s); app.sel = { kind: 'objkey', id: o.id, index: o.keys.findIndex((k) => k.s === s) }; app.commit('Path key'); toast('Path key added: drag it in the plan or 3D view'); return; }
    case 'frameSel': return frameSelection();
    case 'track': return toggleTrack();
    case 'split': return splitShot();
    case 'key': return addCameraKey();
    case 'tabTemplates': return showTab('templates');
    case 'noteShot': { const sh = app.p.shots[app.shotIndex()]; return app.addNote(sh.start, sh.end); }
    case 'copyPrompt': navigator.clipboard?.writeText($('#promptText').textContent).then(() => toast('Prompt copied'), () => toast('Copy failed')); return;
    case 'start': return startScreen();
    case 'beatImport': { const f = $('#transcriptFile'); f.onchange = async () => { const file = f.files[0]; if (file) importTranscript(await file.text(), file.name); }; f.click(); return; }
    case 'beatPaste': return modal(`<h2><span class="dot"></span>Paste a transcript</h2><p class="hint">SRT, VTT, Whisper JSON or plain text. Plain text gets estimated timings.</p><textarea id="pasteT" style="width:100%;height:220px"></textarea><div class="btnrow"><button data-m="go" class="accent">Cut into beats</button><button data-m="close">Cancel</button></div>`, (m) => { if (m === 'go') { const t = $('#pasteT').value; closeModal(); if (t.trim()) importTranscript(t, ''); } else closeModal(); });
    case 'beatRedesign': return redesignFromBeats();
    case 'addonsCopy': { const cmd = addonsState.data?.install || installCommand(); navigator.clipboard?.writeText(cmd).then(() => toast('Install command copied'), () => toast(cmd)); return; }
    case 'addonsCheck': {
      if (addonsState.checking) return;
      addonsState.checking = true; renderAddons(); toast('Checking Blender add-ons…');
      api('/api/addons/check', { method: 'POST', body: '{}' }).then((r) => { toast(`${r.enabled}/${r.total} add-ons enabled in Blender ${r.blender}`); }, (e) => toast(`Check failed: ${e.message}`)).finally(() => { addonsState.checking = false; loadAddons(true); });
      return;
    }
    case 'editBuild': return editAction('build');
    case 'editPull': return editAction('pull');
    case 'editExport': return editAction('export', { fast: e.shiftKey });
    case 'beatApproveAll': (app.p.beats || []).forEach((b) => { b.approved = true; }); return app.commit('Approve beats');
  }
});
document.addEventListener('click', (e) => { const j = e.target.closest('[data-bjump]'); if (j) { const b = app.p.beats?.[+j.dataset.bjump]; if (b) app.setTime(b.start + 0.01); } });
document.addEventListener('change', (e) => {
  const t = e.target; const d = t.dataset; const p = app.p;
  if (d.world) { p.world[d.world] = t.value; return app.commit('World'); }
  if (d.proj) { p[d.proj] = t.value; if (d.proj === 'aspect') sizeRenderers(); return app.commit('Project'); }
  if (d.dof) { p.dof[d.dof] = num(t.value); return app.commit('DOF'); }
  if (d.beats !== undefined) { p.reference.beats = t.value.split(/[ ,;]+/).map(parseFloat).filter((x) => Number.isFinite(x) && x >= 0 && x <= p.duration).sort((a, b) => a - b); return app.commit('Beats'); }
  const k = selCamKey();
  if (k && d.ck) { k[d.ck] = d.ck === 'ease' ? t.value : num(t.value); if (d.ck === 't') { k.t = Math.max(0, Math.min(p.duration, k.t)); app.t = k.t; } return app.commit('Key'); }
  if (k && d.ckpos !== undefined) { k.pos[+d.ckpos] = num(t.value); return app.commit('Key'); }
  if (k && d.ckh !== undefined) { const w = keyWorldPos(p, k); const dy = num(t.value) - w[1]; k.pos[1] += dy; return app.commit('Key'); }
  const o = selObject();
  if (o && d.objF) { o[d.objF] = t.type === 'checkbox' ? t.checked : t.value; return app.commit('Object'); }
  if (o && d.sim) {
    const f = d.sim; const prev = normalizeSim(o.sim);
    if (f === 'preset') { o.sim = applySimPreset(prev, t.value); if (o.name.startsWith(simLabel(prev))) o.name = nextName(simLabel(o.sim)); }
    else o.sim = normalizeSim({ ...prev, [f]: ['material', 'collider'].includes(f) ? t.value : num(t.value) });
    return app.commit('Sim');
  }
  if (o && d.objscale !== undefined) { o.scale[+d.objscale] = Math.max(0.05, num(t.value)); return app.commit('Scale'); }
  if (o && (d.okf || d.okpos !== undefined)) { const i = +t.closest('[data-ok]').dataset.ok; const key = o.keys[i]; if (d.okf === 'pose') key.pose = t.value; else if (d.okf) key[d.okf] = num(t.value); else key.pos[+d.okpos] = num(t.value); return app.commit('Path key'); }
  if (o && d.follow !== undefined) { const sh = p.shots[app.shotIndex()]; convertFollow(sh, t.value ? { id: o.id, mode: t.value } : null); return app.commit('Follow'); }
  if (d.shot) {
    const sh = p.shots[app.shotIndex()];
    if (d.shot === 'cut') { if (t.checked !== sh.cut) { app.sel = { kind: 'shot', id: sh.id }; toggleCut(); } return; }
    if (d.shot === 'track') sh.track = t.value || null;
    else if (d.shot === 'follow') { const [id, mode] = t.value.split('|'); convertFollow(sh, id ? { id, mode } : null); }
    else if (d.shot === 'aim') sh.aim = t.value === '' ? undefined : num(t.value);
    else if (d.shot === 'ramp') { applySpeedPreset(p, app.shotIndex(), t.value); }
    else if (d.shot === 'sceneOffset') sh.sceneOffset = num(t.value);
    else sh[d.shot] = t.value;
    app.sel = { kind: 'shot', id: sh.id };
    return app.commit('Shot');
  }
  if (d.bt) {
    const id = t.closest('[data-beat]').dataset.beat; const b = (p.beats || []).find((x) => x.id === id); if (!b) return;
    if (!b.clip && app.edit?.beats?.[id]?.clip) b.clip = app.edit.beats[id].clip;
    setBeatTrim(p, id, { [d.bt]: num(t.value) }); return app.commit('Trim beat');
  }
  if (d.bf) {
    const b = (p.beats || []).find((x) => x.id === t.closest('[data-beat]').dataset.beat); if (!b) return;
    if (d.bf === 'approved') b.approved = t.checked;
    else if (d.bf === 'notes') b.notes = t.value.split('\n').map((x) => x.trim()).filter(Boolean).map((text) => ({ text }));
    else b[d.bf] = t.value;
    return app.commit('Beat');
  }
  if (d.nf) { const n = p.notes.find((x) => x.id === t.closest('[data-note]').dataset.note); if (!n) return; n[d.nf] = d.nf === 't0' || d.nf === 't1' ? Math.max(0, Math.min(p.duration, num(t.value))) : t.value; if (n.t1 < n.t0) [n.t0, n.t1] = [n.t1, n.t0]; return app.commit('Note'); }
});
document.addEventListener('input', (e) => { const t = e.target; if (t.type === 'range' && t.dataset.ck) { const k = selCamKey(); if (k) { k[t.dataset.ck] = num(t.value); app.version++; app.dirty = true; } } });
// Switching follow keeps the camera where it is: convert this take's keys between world and offset space.
function convertFollow(sh, follow) {
  const p = app.p; const tk = takeAt(p, sh.start);
  const keys = p.camera.keys.filter((k) => k.t >= sh.start - 1e-6 && k.t < sh.end - 1e-6);
  const worlds = keys.map((k) => ({ k, w: keyWorldPos(p, k), pan: evaluate(p, k.t).camera.pan }));
  sh.follow = follow;
  for (const { k, w, pan } of worlds) { const fb = followBase(p, sh, sceneAt(p, k.t)); k.pos = (fb ? worldToOffset(fb.pos, fb.heading, w, fb.mode) : w).map(r2); if (fb?.mode === 'mount') k.pan = r2(pan - fb.heading - 180); }
  void tk;
}

// ---------------------------------------------------------------- top bar + transport
$('#projName').addEventListener('change', (e) => { app.p.title = e.target.value; if (!app.p.name || app.p.name === 'untitled') app.p.name = slug(e.target.value); app.commit('Rename'); });
$('#bUndo').onclick = undo; $('#bRedo').onclick = redo;
$('#dofOn').onchange = (e) => { app.p.dof.enabled = e.target.checked; app.commit('DOF'); };
$('#bPlay').onclick = () => setPlaying(!app.playing);
$('#bStart').onclick = () => app.setTime(0);
$('#bKey').onclick = addCameraKey; $('#bSplit').onclick = splitShot; $('#bCut').onclick = toggleCut; $('#bBeat').onclick = addBeat;
$('#durIn').onchange = (e) => setDuration(num(e.target.value));
$('#bExport').onclick = (e) => { e.stopPropagation(); $('#exportMenu').classList.toggle('open'); };
document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) $('#exportMenu').classList.remove('open'); });
$('#bSave').onclick = () => saveProject();
$('#bOpen').onclick = () => startScreen();
$('#bGenerate').onclick = () => generateDialog();
$('#bHelp').onclick = () => helpDialog();
$('#bRef').onclick = () => $('#refFile').click();
$('#refFile').onchange = (e) => importReference(e.target.files[0]);

function importReference(file) {
  if (!file) return;
  const v = $('#refVideo'); v.src = URL.createObjectURL(file); v.hidden = false;
  v.onloadedmetadata = () => {
    const d = r2(v.duration); app.p.reference.name = file.name; app.p.reference.duration = d;
    modal(`<h2><span class="dot"></span>Reference video</h2><p>${esc(file.name)} is <b>${fmtS(d)} s</b> long. It plays in sync in the corner. Tap <kbd>B</kbd> while playing to drop beat markers on the timeline, or type them in the World panel.</p>
      <div class="btnrow"><button class="accent" data-m="match">Match project length (${fmtS(Math.min(45, d))} s)</button><button data-m="keep">Keep ${fmtS(app.p.duration)} s</button><button data-m="hide">Hide the video</button></div>`, (m) => {
      if (m === 'match') setDuration(Math.min(45, d)); else app.commit('Reference');
      if (m === 'hide') v.hidden = true;
      syncTopbar(); closeModal();
    });
  };
}

// ---------------------------------------------------------------- keyboard
window.addEventListener('keydown', (e) => {
  const tag = e.target.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') { if (e.key === 'Escape') e.target.blur(); return; }
  const mod = e.metaKey || e.ctrlKey; const k = e.key;
  if (mod && k.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && k.toLowerCase() === 'y') { e.preventDefault(); return redo(); }
  if (mod && k.toLowerCase() === 's') { e.preventDefault(); return saveProject(); }
  if (mod) return;
  const fps = app.p.fps;
  switch (k) {
    case ' ': e.preventDefault(); return setPlaying(!app.playing);
    case 'k': return addCameraKey();
    case 'K': { const ks = app.p.camera.keys; const nxt = ks.find((q) => q.t > app.t + 1e-3) || ks[0]; app.select({ kind: 'camkey', id: nxt.id }); return app.setTime(nxt.t); }
    case 's': case 'S': return splitShot();
    case 'c': case 'C': return toggleCut();
    case 'Delete': case 'Backspace': return deleteSelection();
    case 't': case 'T': return toggleTrack();
    case '1': app.look = 'grey'; syncTopbar(); app.dirty = true; return;
    case '2': app.look = 'sketch'; syncTopbar(); app.dirty = true; return;
    case '3': app.look = 'depth'; syncTopbar(); app.dirty = true; return;
    case 'ArrowLeft': return app.setTime(app.t - (e.shiftKey ? 1 : 1 / fps));
    case 'ArrowRight': return app.setTime(app.t + (e.shiftKey ? 1 : 1 / fps));
    case 'ArrowUp': { const sh = app.p.shots.filter((s) => s.start < app.t - 1e-3).pop(); return app.setTime(sh ? sh.start : 0); }
    case 'ArrowDown': { const sh = app.p.shots.find((s) => s.start > app.t + 1e-3); return app.setTime(sh ? sh.start : app.p.duration); }
    case 'Home': return app.setTime(0);
    case 'End': return app.setTime(app.p.duration);
    case 'b': case 'B': return addBeat();
    case 'w': case 'W': gizmo.setMode('translate'); return;
    case 'e': case 'E': if (app.sel?.kind === 'object') gizmo.setMode('rotate'); return;
    case 'r': case 'R': if (app.sel?.kind === 'object') gizmo.setMode('scale'); return;
    case 'f': case 'F': return frameSelection();
    case 'v': case 'V': return viewFromShot();
    case 'n': case 'N': { const sh = app.p.shots[app.shotIndex()]; return app.addNote(sh.start, sh.end); }
    case 'Escape': closeModal(); return app.select(null);
    case '?': return helpDialog();
  }
});

// ---------------------------------------------------------------- modal / toast
let modalCb = null;
function modal(html, cb) { $('#modalCard').innerHTML = html; $('#modal').hidden = false; modalCb = cb; }
function closeModal() { $('#modal').hidden = true; modalCb = null; }
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') return closeModal(); const b = e.target.closest('[data-m]'); if (b && modalCb) modalCb(b.dataset.m, b); });
let toastT = null;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2200); }

function helpDialog() {
  const rows = [['Space', 'Play / pause'], ['K', 'Add (or update) a camera key at the playhead'], ['Shift+K', 'Jump to the next camera key'], ['S', 'Split the shot at the playhead'], ['C', 'Toggle a hard cut at the shot start'], ['T', 'Track the selected subject in this shot'], ['N', 'Note for the current shot'], ['B', 'Beat marker at the playhead'], ['W / E / R', 'Move / rotate / scale gizmo'], ['F', 'Frame the selection'], ['V', 'Put the 3D view where the shot camera is'], ['1 / 2 / 3', 'Grey / sketch / depth look'], ['← →', 'Step one frame (Shift: one second)'], ['↑ ↓', 'Previous / next shot'], ['Delete', 'Delete the selection'], ['Ctrl/Cmd+Z', 'Undo (Shift for redo)'], ['Ctrl/Cmd+S', 'Save to projects/']];
  modal(`<h2><span class="dot"></span>Shortcuts</h2><table class="kv">${rows.map(([a, b]) => `<tr><td><kbd>${a}</kbd></td><td>${b}</td></tr>`).join('')}</table>
    <p class="hint">Timeline: drag shot edges, drag camera keys, drag on the NOTES row to add a note, double-click the CAMERA row to add a key. Plan: drag keys and objects.</p><div class="btnrow"><button data-m="close">Close</button></div>`, () => closeModal());
}

// ---------------------------------------------------------------- start screen / open / save
const EXAMPLES = [
  { id: 'snowy-pass', title: 'Snowy pass chase', text: 'Two cars on a mountain road: wheel-level chase, god\'s eye, crash zoom.' },
  { id: 'rooftop-runner', title: 'Rooftop runner', text: 'A runner leaps between roofs: follow and reveal, hang time, dive.' },
  { id: 'two-person-dialogue', title: 'Two-person dialogue', text: 'Kitchen-table scene: establishing, over-the-shoulders, close-ups.' },
];
async function startScreen() {
  let saved = [];
  if (app.helper) { try { saved = (await api('/api/projects')).projects || []; } catch {} }
  const auto = localStorage.getItem(AUTOSAVE);
  modal(`<h2><span class="dot"></span>BlendIt</h2>
    <p class="hint">Block out camera moves for AI video. Free, local, no account.</p>
    <div class="starts">${EXAMPLES.map((x) => `<button data-m="ex:${x.id}"><b>${esc(x.title)}</b><span>${esc(x.text)}</span></button>`).join('')}</div>
    <div class="btnrow"><button data-m="blank">Blank project</button>${auto ? '<button data-m="resume">Resume last session</button>' : ''}<button data-m="import">Import story sheet or project…</button></div>
    ${saved.length ? `<h4>Saved projects</h4><div class="btnrow">${saved.map((s) => `<button data-m="open:${esc(s.name)}">${esc(s.title || s.name)}</button>`).join('')}</div>` : ''}
    <input type="file" id="importFile" accept=".json,application/json" hidden />`, async (m) => {
    if (m.startsWith('ex:')) { try { loadProject(await api(`/examples/${m.slice(3)}/project.json`)); closeModal(); toast('Example loaded'); } catch (e) { toast(`Could not load example: ${e.message}`); } return; }
    if (m === 'blank') { const p = newProject('untitled', { duration: 10 }); p.objects.push(newObject('person', { name: 'Person 1', pos: [0, 0, 0] })); p.camera.keys = [newCameraKey(0, [0, 1.6, 6], { lens: 35, tilt: -2, focus: 6 })]; loadProject(p); closeModal(); return; }
    if (m === 'resume') { loadProject(JSON.parse(auto)); closeModal(); return; }
    if (m === 'import') { const f = $('#importFile'); f.onchange = () => importFile(f.files[0]); f.click(); return; }
    if (m.startsWith('open:')) { try { loadProject(await api(`/api/projects/${encodeURIComponent(m.slice(5))}`)); closeModal(); } catch (e) { toast(e.message); } }
  });
}
async function importFile(file) {
  if (!file) return;
  try {
    const j = JSON.parse(await file.text());
    if (j.app === 'blendit' && j.objects) loadProject(j);
    else if (Array.isArray(j.shots) && j.shots[0] && 'len' in j.shots[0]) { const errs = validateSheet(j); if (errs.length) throw new Error(errs.join('; ')); loadProject(buildFromSheet(j, slug(j.title || file.name))); }
    else throw new Error('Not a BlendIt project or story sheet');
    closeModal(); toast(`Imported ${file.name}`);
  } catch (e) { toast(`Import failed: ${e.message}`); }
}
async function saveProject() {
  if (!app.p.name || app.p.name === 'untitled') app.p.name = slug(app.p.title || 'untitled');
  if (!app.helper) { download(`${app.p.name}.blendit.json`, JSON.stringify(app.p, null, 1), 'application/json'); return toast('Helper offline: downloaded the project file'); }
  try { const r = await api(`/api/projects/${encodeURIComponent(app.p.name)}`, { method: 'PUT', body: JSON.stringify(app.p) }); toast(`Saved to ${r.path}`); } catch (e) { toast(`Save failed: ${e.message}`); }
}

// ---------------------------------------------------------------- exports
function download(name, data, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
async function saveToHelper(file, data, type) {
  if (!app.helper) return null;
  try { return await api(`/api/export/${encodeURIComponent(app.p.name || 'untitled')}/${encodeURIComponent(file)}`, { method: 'POST', body: data, headers: { 'content-type': type } }); } catch { return null; }
}
// Storyboard: one row per beat with two shot-camera stills (early and late in the beat) and the beat's words,
// job, "what happens" and notes. This is the sheet to approve before anything is rendered.
function wrapText(g, text, x, y, w, lh, maxLines = 4) {
  const words = String(text || '').split(/\s+/); let line = ''; let n = 0;
  for (const wd of words) {
    const test = line ? `${line} ${wd}` : wd;
    if (g.measureText(test).width > w && line) { if (n === maxLines - 1) { g.fillText(line + ' …', x, y + n * lh); return n + 1; } g.fillText(line, x, y + n * lh); n++; line = wd; } else line = test;
  }
  if (line) { g.fillText(line, x, y + n * lh); n++; }
  return n;
}
function storyboardSheet(look) {
  const p = app.p; const beats = p.beats || [];
  if (!beats.length) return contactSheet(look, { stills: true });
  const fw = 400; const fh = Math.round(fw / aspectNumber(p.aspect)); const tw = 520; const pad = 12, head = 50;
  const rowH = Math.max(fh, 150) + pad;
  const out = document.createElement('canvas'); out.width = pad * 4 + fw * 2 + tw; out.height = head + beats.length * rowH + pad;
  const g = out.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, out.width, out.height);
  g.fillStyle = '#e10600'; g.beginPath(); g.arc(pad + 8, 26, 6, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.font = '600 18px -apple-system, Helvetica, Arial, sans-serif'; g.fillText(`${p.title || p.name}  ·  storyboard  ·  ${beats.length} beats  ·  ${fmtS(p.duration)} s`, pad + 22, 32);
  g.fillStyle = '#888'; g.font = '12px -apple-system, Helvetica, Arial, sans-serif'; g.textAlign = 'right'; g.fillText('BlendIt · approve the beats before rendering', out.width - pad, 32); g.textAlign = 'left';
  beats.forEach((b, k) => {
    const y = head + k * rowH; const len = b.end - b.start;
    [0.25, 0.75].forEach((u, j) => { const { canvas } = frameCanvas(b.start + len * u, fw, look); g.drawImage(canvas, pad + j * (fw + pad), y, fw, fh); });
    const col = INTENTS[b.intent]?.color || '#999';
    const x = pad * 3 + fw * 2;
    g.fillStyle = col; g.fillRect(x, y, 4, Math.max(fh, 150) - 4);
    g.fillStyle = '#fff'; g.font = '600 15px -apple-system, Helvetica, Arial, sans-serif';
    const shots = shotsInBeat(p, b).map((i) => i + 1).join(', ');
    g.fillText(`${b.id.toUpperCase()}  ${INTENTS[b.intent]?.label || b.intent}${b.approved ? '  ✓ approved' : ''}`, x + 14, y + 16);
    g.fillStyle = '#999'; g.font = '12px -apple-system, Helvetica, Arial, sans-serif';
    g.fillText(`${b.start.toFixed(2)}–${b.end.toFixed(2)} s · ${len.toFixed(1)} s · energy ${b.energy} · shot ${shots}`, x + 14, y + 34);
    g.fillStyle = '#ddd'; g.font = 'italic 13px -apple-system, Helvetica, Arial, sans-serif';
    let yy = y + 56; yy += wrapText(g, b.text ? `“${b.text}”` : '(no words)', x + 14, yy, tw - 24, 17, 3) * 17 + 4;
    g.font = '12px -apple-system, Helvetica, Arial, sans-serif';
    if (b.what) { g.fillStyle = '#bbb'; yy += wrapText(g, `What: ${b.what}`, x + 14, yy, tw - 24, 16, 2) * 16 + 2; }
    const notes = (b.notes || []).map((n) => (typeof n === 'string' ? n : n.text)).filter(Boolean);
    if (notes.length) { g.fillStyle = '#e10600'; wrapText(g, `Notes: ${notes.join(' · ')}`, x + 14, yy, tw - 24, 16, 2); }
  });
  app.dirty = true;
  return out;
}
// Key-frame sheet: 12 evenly spaced frames, or (stills) one frame at the middle of every shot.
function contactSheet(look, { stills = false } = {}) {
  const p = app.p;
  const items = stills
    ? p.shots.map((sh, i) => ({ t: (sh.start + sh.end) / 2, i }))
    : Array.from({ length: 12 }, (_, i) => ({ t: ((i + 0.5) / 12) * p.duration, i }));
  const n = items.length;
  const cols = stills ? (n <= 4 ? n : n <= 6 ? 3 : 4) : 4, rows = Math.ceil(n / cols);
  const fw = stills ? 640 : 480; const fh = Math.round(fw / aspectNumber(p.aspect)); const pad = 10, head = 46, lab = 34;
  const out = document.createElement('canvas'); out.width = cols * fw + (cols + 1) * pad; out.height = head + rows * (fh + lab) + (rows + 1) * pad;
  const g = out.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, out.width, out.height);
  g.fillStyle = '#e10600'; g.beginPath(); g.arc(pad + 8, 24, 6, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.font = '600 18px -apple-system, Helvetica, Arial, sans-serif'; g.fillText(`${p.title || p.name}  ·  ${fmtS(p.duration)} s  ·  ${p.aspect}`, pad + 22, 30);
  g.fillStyle = '#888'; g.font = '12px -apple-system, Helvetica, Arial, sans-serif'; g.textAlign = 'right'; g.fillText(stills ? 'BlendIt · shot camera at the middle of each shot' : 'BlendIt key frames', out.width - pad, 30); g.textAlign = 'left';
  items.forEach(({ t, i }, k) => {
    const { canvas, ev } = frameCanvas(t, fw, look);
    const x = pad + (k % cols) * (fw + pad), y = head + pad + Math.floor(k / cols) * (fh + lab + pad);
    g.drawImage(canvas, x, y, fw, fh);
    const c = ev.camera; const sh = p.shots[c.shotIndex];
    const subj = sh.track || sh.follow?.id;
    const vis = subj ? subjectVisibility(p, t, subj) : null;
    const title = stills ? `Shot ${c.shotIndex + 1}${sh.name ? `  ${sh.name}` : presetLabel(sh) ? `  ${presetLabel(sh)}` : ''}  ·  ${t.toFixed(2)} s` : `${String(k + 1).padStart(2, '0')}  ${t.toFixed(2)} s  ·  Shot ${c.shotIndex + 1}${presetLabel(sh) ? ` · ${presetLabel(sh)}` : ''}`;
    g.fillStyle = '#fff'; g.font = '600 12px -apple-system, Helvetica, Arial, sans-serif'; g.fillText(title, x, y + fh + 14);
    const visTxt = vis ? ` · subject ${(vis.fill * 100).toFixed(vis.fill < 0.1 ? 1 : 0)}% of frame${vis.visible < 0.35 ? ', hidden' : ''}` : '';
    g.fillStyle = '#999'; g.font = '11px -apple-system, Helvetica, Arial, sans-serif'; g.fillText(`${Math.round(c.lens)} mm · ${c.pos[1].toFixed(1)} m high · pan ${Math.round(c.pan)}° · tilt ${Math.round(c.tilt)}°${visTxt}`, x, y + fh + 29);
  });
  app.dirty = true;
  return out;
}
async function renderMp4({ width = 1280, look } = {}) {
  if (!app.helper) return toast('MP4 needs the local helper (npm start)');
  const p = app.p; const fps = p.fps; const n = Math.round(p.duration * fps); const w = width; const h = Math.round(w / aspectNumber(p.aspect) / 2) * 2;
  const job = await api('/api/render/start', { method: 'POST', body: JSON.stringify({ name: p.name || 'untitled', fps, width: w, height: h }) });
  modal(`<h2><span class="dot"></span>Rendering blockout</h2><p id="rprog">0 / ${n}</p>`, () => {});
  for (let i = 0; i < n; i++) {
    const { canvas } = frameCanvas(i / fps, w, look);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
    await fetch(`/api/render/${job.job}/frame`, { method: 'POST', body: blob, headers: { 'content-type': 'image/jpeg' } });
    if (i % 6 === 0) { const el = document.getElementById('rprog'); if (el) el.textContent = `${i + 1} / ${n} frames`; await new Promise((r) => setTimeout(r)); }
  }
  const res = await api(`/api/render/${job.job}/finish`, { method: 'POST', body: '{}' });
  app.dirty = true;
  modal(`<h2><span class="dot"></span>Blockout video ready</h2><p>${esc(res.path)}</p><video src="${esc(res.url)}" controls autoplay muted loop style="width:100%"></video><div class="btnrow"><a href="${esc(res.url)}" download><button>Download MP4</button></a><button data-m="close">Close</button></div>`, () => closeModal());
  return res;
}
async function doExport(kind) {
  const p = app.p; const name = p.name || 'untitled';
  try {
    if (kind === 'sheet') { const s = JSON.stringify(exportSheet(p), null, 1); const r = await saveToHelper('sheet.json', s, 'application/json'); download(`${name}.sheet.json`, s, 'application/json'); toast(r ? `Shot sheet saved to ${r.path}` : 'Shot sheet downloaded'); }
    if (kind === 'prompt') { const s = buildPrompt(p); const r = await saveToHelper('prompt.txt', s, 'text/plain'); download(`${name}.prompt.txt`, s, 'text/plain'); toast(r ? `Prompt saved to ${r.path}` : 'Prompt downloaded'); }
    if (kind === 'project') download(`${name}.blendit.json`, JSON.stringify(p, null, 1), 'application/json');
    if (kind === 'blender') { const s = blenderScript(p); const r = await saveToHelper('export_scene.py', s, 'text/x-python'); download(`${name}_blender.py`, s, 'text/x-python'); toast(r ? `Blender script saved to ${r.path}. Run: blender --python it` : 'Blender script downloaded'); }
    if (kind === 'blend') {
      if (!app.helper) return toast('Open BlendIt with npm start to build the .blend (it runs Blender for you)');
      modal('<h2><span class="dot"></span>Building the .blend</h2><p>Baking sims and writing the scene in Blender. Grains sims take about a minute the first time, then reuse their cache.</p>', () => {});
      let r; try { r = await api('/api/blender', { method: 'POST', body: JSON.stringify({ project: p }) }); } catch (e) { closeModal(); throw e; }
      const sims = r.sims ? `<h3>Sims</h3>${r.sims.report.map((l) => `<div class="issue ${/FAILED|NOT BAKED/.test(l) ? 'warn' : ''}">${esc(l)}</div>`).join('')}${r.sims.skipped.map((x) => `<div class="issue warn">${esc(x.id)}: ${esc(x.why)}</div>`).join('')}` : '';
      modal(`<h2><span class="dot"></span>${r.blend ? 'Blender file ready' : 'Blender script ready'}</h2><p>${esc(r.blend || r.script)}</p>${r.note ? `<p class="hint">${esc(r.note)}</p>` : ''}${sims}<div class="btnrow"><button data-m="close">Close</button></div>`, () => closeModal());
    }
    if (kind === 'frames') { const c = contactSheet(); const blob = await new Promise((res) => c.toBlob(res, 'image/png')); const r = await saveToHelper('frames.png', blob, 'image/png'); download(`${name}.frames.png`, blob); toast(r ? `Frames sheet saved to ${r.path}` : 'Frames sheet downloaded'); }
    if (kind === 'stills') { const c = contactSheet(undefined, { stills: true }); const blob = await new Promise((res) => c.toBlob(res, 'image/png')); const r = await saveToHelper('stills.png', blob, 'image/png'); download(`${name}.stills.png`, blob); toast(r ? `Shot stills saved to ${r.path}` : 'Shot stills downloaded'); }
    if (kind === 'storyboard') { const c = storyboardSheet(); const blob = await new Promise((res) => c.toBlob(res, 'image/png')); const r = await saveToHelper('storyboard.png', blob, 'image/png'); download(`${name}.storyboard.png`, blob); toast(r ? `Storyboard saved to ${r.path}` : 'Storyboard downloaded'); }
    if (kind === 'mp4') await renderMp4();
  } catch (e) { toast(`Export failed: ${e.message}`); }
}

// ---------------------------------------------------------------- generate (Kie.ai HappyWan)
async function generateDialog() {
  const p = app.p; let h = app.health;
  if (app.helper) { try { h = app.health = await api('/api/health'); } catch {} }
  const gen = h?.generate || {}; const secs = Math.round(p.duration);
  const draw = () => {
    const res = $('#gRes')?.value || '480P'; const model = $('#gModel')?.value || 'happywan/video'; const mode = $('#gMode')?.value || 'reference';
    const est = estimateCost({ model, resolution: res, seconds: secs, refSeconds: secs });
    $('#gEst').innerHTML = `<b>${est.credits} credits</b> (about $${est.usd.toFixed(2)}): ${secs} s out at ${est.perSecond} cr/s + ${secs} s reference input at ${est.refPerSecond} cr/s. ${mode === 'edit' ? 'Edit mode keeps the input length and aspect.' : ''}`;
  };
  modal(`<h2><span class="dot"></span>Generate with HappyWan (Kie.ai)</h2>
    <p class="hint">Sends the rendered blockout video plus the timed prompt. You always see the cost first. Paid calls are off unless you start the helper with <kbd>BLENDIT_SEND=1</kbd> and a key in <kbd>KIE_API_KEY</kbd> or the macOS Keychain item <kbd>blendit-kie</kbd>.</p>
    <div class="field"><span>Model</span><select id="gModel"><option value="happywan/video">happywan/video</option><option value="happywan/video-prime">happywan/video (Prime)</option></select></div>
    <div class="field"><span>Mode</span><select id="gMode"><option value="reference">reference (camera + layout guide)</option><option value="edit">edit (restyle the blockout)</option></select></div>
    <div class="field"><span>Resolution</span><select id="gRes"><option>480P</option><option>720P</option><option>1080P</option></select></div>
    <div class="desc" id="gEst"></div>
    <p>Status: ${gen.send ? '<b style="color:#e10600">paid sending ON</b>' : '<b>dry run</b> (BLENDIT_SEND is not 1)'} · key ${gen.keyPresent ? 'found' : 'not found'} · helper ${app.helper ? 'online' : 'offline'}</p>
    <div class="btnrow"><button data-m="dry">Show the request (free)</button><button data-m="send" class="accent" ${gen.send && gen.keyPresent ? '' : 'disabled'}>Render + send (paid)</button><button data-m="close">Close</button></div>
    <pre class="prompt" id="gOut" hidden></pre>`, async (m) => {
    if (m === 'close') return closeModal();
    const body = { name: p.name, prompt: buildPrompt(p), model: $('#gModel').value, mode: $('#gMode').value, resolution: $('#gRes').value, seconds: secs, aspect: p.aspect };
    const out = $('#gOut'); out.hidden = false;
    if (m === 'dry') { if (!app.helper) { out.textContent = JSON.stringify(body, null, 1); return; } try { out.textContent = JSON.stringify(await api('/api/generate', { method: 'POST', body: JSON.stringify({ ...body, dryRun: true }) }), null, 1); } catch (e) { out.textContent = e.message; } return; }
    if (m === 'send') {
      if (!confirm(`This spends about ${estimateCost({ model: body.model, resolution: body.resolution, seconds: secs, refSeconds: secs }).credits} Kie credits. Continue?`)) return;
      out.textContent = 'Rendering the blockout…';
      try { const r = await renderMp4(); body.video = r.file; out.textContent = JSON.stringify(await api('/api/generate', { method: 'POST', body: JSON.stringify(body) }), null, 1); } catch (e) { out.textContent = e.message; }
    }
  });
  ['#gRes', '#gModel', '#gMode'].forEach((s) => $(s).addEventListener('change', draw)); draw();
}

// ---------------------------------------------------------------- boot
async function boot() {
  renderPalette();
  try { app.health = await api('/api/health'); app.helper = !!app.health?.ok; } catch { app.helper = false; }
  if (RENDER_MODE) return bootRender();
  const qp = params.get('project'); const ex = params.get('example');
  if (qp || ex) { try { loadProject(await api(qp ? `/api/projects/${encodeURIComponent(qp)}` : `/examples/${ex}/project.json`)); } catch (e) { toast(e.message); loadProject(newProject('untitled')); } }
  else {
    const auto = localStorage.getItem(AUTOSAVE);
    loadProject(auto ? JSON.parse(auto) : newProject('untitled'));
    if (!params.has('nostart')) startScreen();
  }
  sizeRenderers();
  requestAnimationFrame(tick);
  window.__blenditReady = true;
}

// Headless render mode, driven by server/render.mjs through puppeteer.
async function bootRender() {
  document.body.classList.add('render');
  const src = params.get('render');
  const p = src.startsWith('/') ? await api(src) : JSON.parse(localStorage.getItem(AUTOSAVE));
  loadProject(p, { fit: false });
  const look = params.get('look') || 'grey';
  window.__blendit = {
    info: { duration: app.p.duration, fps: app.p.fps, aspect: app.p.aspect, title: app.p.title, name: app.p.name },
    frame(t, width = 1280, q = 0.92) { const { canvas } = frameCanvas(t, width, look); return canvas.toDataURL('image/jpeg', q); },
    contactSheet(opts) { return contactSheet(look, opts || {}).toDataURL('image/png'); },
    stills() { return contactSheet(look, { stills: true }).toDataURL('image/png'); },
    storyboard() { return storyboardSheet(look).toDataURL('image/png'); },
    beats: app.p.beats || [],
    prompt() { return buildPrompt(app.p); },
  };
  window.__blenditReady = true;
}
boot();

// exposed for headless checks
window.__blenditApi = { applyCameraPreset: (si, id, subj) => { applyCameraPreset(app.p, si, id, subj); app.commit('Template'); }, exportSheet: () => exportSheet(app.p), buildPrompt: () => buildPrompt(app.p), checkProject: () => checkProject(app.p), doExport, contactSheet, renderMp4, loadExample: async (id) => loadProject(await api(`/examples/${id}/project.json`)), select: (s) => app.select(s), showTab, setTime: (t) => app.setTime(t), setLook: (l) => { app.look = l; syncTopbar(); app.dirty = true; }, closeModal, frameAll, importTranscript, storyboard: () => storyboardSheet().toDataURL('image/png'), exportProject: () => JSON.stringify(app.p), setTarget: (x, z) => { controls.target.set(x, 0, z); controls.update(); }, proxyMeshes: () => { world.syncObjects(app.p); let n = 0; for (const o of app.p.objects) { if (o.type !== 'sim') continue; world.objects.get(o.id)?.userData.inner.traverse((m) => { if (m.isMesh) n++; }); } return n; } };
