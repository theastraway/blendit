#!/usr/bin/env node
// Re-edit loop + match-move tests. No paid calls: Kie is a local fake. Blender and OpenCV parts run when
// those tools are installed and are skipped (and say so) when they are not.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { clone } from '../src/core/model.js';
import { evaluate } from '../src/core/evaluate.js';
import { shotsInBeat, parseTranscript, splitBeats, beatSheet } from '../src/core/beats.js';
import { buildFromSheet } from '../src/core/sheet.js';
import { blenderScript } from '../src/core/blender.js';
import { applySpeedPreset } from '../src/core/presets.js';
import { beatFrames, beatFrameHash, beatStates, planReedit, redesignBeat, beatForNote, presetsFromNote, notesFromMarkers, reeditReport, v2vKey, hash128 } from '../src/core/reedit.js';
import { realPlan } from '../src/core/real.js';
import { realKeys } from '../server/real.mjs';
import { reedit, sha256, layout } from '../server/reedit.mjs';
import { findBlender, findFfmpeg } from '../server/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0, skip = 0;
async function t(name, fn) {
  try { const r = await fn(); if (r === 'skip') { skip++; console.log(`skip ${name}`); } else { pass++; console.log(`ok   ${name}`); } } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.stack?.split('\n').slice(0, 3).join('\n     ') || e.message}`); }
}
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }

const SRT = fs.readFileSync(path.join(ROOT, 'tools/fixtures/talk.srt'), 'utf8');
const { words } = parseTranscript(SRT);
const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/snowy-pass.sheet.json'), 'utf8'));
const makeProject = () => buildFromSheet(beatSheet(splitBeats(words, { duration: 20.5 }), { words, base }), 'reedit-test');
const P = makeProject();

// ---------------------------------------------------------------- core
await t('reedit: beat frame ranges tile the clip and every frame shows its own beat', () => {
  let next = 0;
  for (const b of P.beats) {
    const { f0, f1 } = beatFrames(P, b);
    ok(f0 === next, `${b.id} starts at ${f0}, expected ${next}`); next = f1;
    for (const f of [f0, f1 - 1]) { const tt = f / P.fps; ok(tt >= b.start - 1e-9 && tt < b.end + 1e-9, `${b.id} frame ${f} (t=${tt}) outside ${b.start}-${b.end}`); }
    // the first frame of a beat must not still be on the previous beat's shot
    const si = evaluate(P, f0 / P.fps).camera.shotIndex;
    ok(shotsInBeat(P, b).includes(si), `${b.id} frame ${f0} shows shot ${si}`);
  }
  ok(next === Math.ceil(P.duration * P.fps - 1e-6), `tiles to ${next}`);
});
await t('reedit: Blender beat markers use the same frames as render --beats', () => {
  const py = blenderScript(P);
  const data = JSON.parse(py.match(/DATA = json.loads\(r'''([\s\S]*?)'''\)/)?.[1] || py.match(/DATA = (\{[\s\S]*?\})\n/)?.[1] || 'null');
  ok(data && data.beats, 'beats in DATA');
  for (const b of data.beats) { const r = beatFrames(P, P.beats.find((x) => x.id === b.id)); ok(b.start === r.f0 + 1 && b.end === r.f1, `${b.id}: ${b.start}-${b.end} vs ${r.f0 + 1}-${r.f1}`); }
});
await t('reedit: frame hash ignores ids and is stable', () => {
  const q = clone(P); q.camera.keys.forEach((k, i) => { k.id = `x${i}`; }); q.shots.forEach((s, i) => { s.id = `s${i}`; }); q.objects.forEach((o) => { o.tracked = true; });
  ok(P.beats.every((b, i) => beatFrameHash(P, b) === beatFrameHash(q, q.beats[i])), 'ids changed the hash');
  ok(hash128('a') !== hash128('b') && hash128('abc').length === 32);
});
await t('reedit: a one-beat redesign re-bills exactly that beat, for every beat', () => {
  const before = beatStates(P);
  for (const b of P.beats) {
    const q = clone(P);
    const r = redesignBeat(q, b.id, { note: 'tighter on him' });
    ok(r.shots.length && r.shots.every((s) => s.to !== s.from), `${b.id} shot did not change`);
    const plan = planReedit(before, beatStates(q));
    ok(plan.rerender.join() === b.id && plan.rebill.join() === b.id, `${b.id}: rerender ${plan.rerender} rebill ${plan.rebill}`);
    ok(plan.reused.length === P.beats.length - 1 && plan.usd > 0, 'others reused, cost shown');
    // shot timing is untouched, so scene time for every later beat is identical
    ok(q.shots.every((s, i) => s.start === P.shots[i].start && s.end === P.shots[i].end && JSON.stringify(s.speed) === JSON.stringify(P.shots[i].speed)), 'timing moved');
  }
});
await t('reedit: a change that leaks (speed ramp shifts scene time) is caught, not missed', () => {
  const q = clone(P); applySpeedPreset(q, 1, q.shots[1].ramp === 'hang-time' ? 'slow-mo-hit' : 'hang-time');
  const plan = planReedit(beatStates(P), beatStates(q));
  ok(plan.rerender.includes(q.beats[1].id), 'changed beat');
  ok(plan.rerender.length > 1, `ramp in beat 2 must invalidate later beats too: ${plan.rerender}`);
});
await t('reedit: a note alone (no frame change) re-sends v2v but does not re-render', () => {
  const q = clone(P); q.beats[2].notes = ['make the snow heavier'];
  const plan = planReedit(beatStates(P), beatStates(q));
  ok(plan.rerender.length === 0 && plan.rev2v.join() === q.beats[2].id, JSON.stringify(plan));
  ok(realKeys(q, {}).prompts[q.beats[2].id].includes('make the snow heavier'), 'note reaches the render --real prompt');
  ok(realKeys(q, {}).keys[q.beats[2].id] !== realKeys(P, {}).keys[P.beats[2].id], 'and its key');
});
await t('reedit: undoing a redesign comes back from the cache for free', () => {
  const s0 = beatStates(P);
  const q = clone(P); redesignBeat(q, 'b03', { preset: 'orbit-360' });
  const s1 = beatStates(q);
  const back = planReedit(s1, s0, { cached: new Set(s0.map((s) => s.v2vKey)) });
  ok(back.rev2v.join() === 'b03' && back.rebill.length === 0 && back.usd === 0 && back.beats.find((b) => b.id === 'b03').fromCache, JSON.stringify(back));
});
await t('reedit: v2v key changes with model and resolution, not with ids', () => {
  const b = P.beats[0];
  ok(v2vKey(P, b) !== v2vKey(P, b, { resolution: '720P' }) && v2vKey(P, b) !== v2vKey(P, b, { model: 'happywan/video-prime' }));
  const q = clone(P); q.shots.forEach((s, i) => { s.id = `z${i}`; }); ok(v2vKey(q, q.beats[0]) === v2vKey(P, b));
});
await t('reedit: short beats bill Kie\'s 2 s minimum', () => {
  const q = clone(P); q.beats = [{ ...q.beats[0], id: 'b01', start: 0, end: 1 }];
  const plan = planReedit([], beatStates(q));
  ok(plan.beats[0].seconds === 1 && plan.credits > 0, JSON.stringify(plan.beats[0]));
  const two = clone(P); two.beats = [{ ...two.beats[0], id: 'b01', start: 0, end: 2 }];
  ok(planReedit([], beatStates(two)).credits === plan.credits, 'billed as 2 s');
});
await t('reedit: notes find their beat by id, seconds or frame; words pick a camera', () => {
  ok(beatForNote(P, { beat: 'B02' }).id === 'b02');
  ok(beatForNote(P, { t: 9.2 }).id === P.beats.find((b) => 9.2 >= b.start && 9.2 < b.end).id);
  ok(beatForNote(P, { frame: beatFrames(P, P.beats[3]).f0 }).id === P.beats[3].id, 'frame on boundary');
  ok(beatForNote(P, { t: 999 }).id === P.beats.at(-1).id && beatForNote(P, {}) === null && beatForNote(P, { beat: 'b99' }) === null);
  ok(presetsFromNote('go tighter on his face')[0] === 'close-up');
  ok(presetsFromNote('needs to feel heroic')[0] === 'low-hero');
  ok(presetsFromNote('use orbit-360 here').join() === 'orbit-360' && presetsFromNote('a Full orbit please').join() === 'orbit-360', 'template id or label wins');
  ok(presetsFromNote('hmm').length === 0);
  const q = clone(P); const r = redesignBeat(q, 'b02', { note: 'from above' });
  ok(['high-angle', 'gods-eye-to-hero', 'drone-flyover'].includes(r.shots[0].to), r.shots[0].to);
  ok(q.beats[1].notes.at(-1).text === 'from above' && q.beats[1].approved === false);
  let threw = false; try { redesignBeat(clone(P), 'b42'); } catch { threw = true; } ok(threw, 'unknown beat throws');
});
await t('reedit: VSE note markers map to beats, explicit ids win, applied ones are skipped', () => {
  const f3 = beatFrames(P, P.beats[2]).f0 + 5;
  const vse = { frame_start: 1, markers: [{ name: 'B01 hook: so here', frame: 1 }, { name: 'note: tighter', frame: f3 + 1 }, { name: 'NOTE b05 swap the car', frame: 3 }, { name: 'done: old', frame: 9 }] };
  const n = notesFromMarkers(P, vse);
  ok(n.length === 2, JSON.stringify(n));
  ok(n[0].beat === P.beats[2].id && n[0].text === 'tighter' && n[0].frame === f3, JSON.stringify(n[0]));
  ok(n[1].beat === 'b05' && n[1].text === 'swap the car', JSON.stringify(n[1]));
  ok(notesFromMarkers(P, vse, new Set([n[0].sig])).length === 1, 'applied skipped');
});
await t('reedit: report counts byte-identical beats and flags a mismatch', () => {
  const q = clone(P); redesignBeat(q, 'b02', {});
  const plan = planReedit(beatStates(P), beatStates(q));
  const files = Object.fromEntries(P.beats.map((b) => [b.id, { blockout: ['a' + b.id, b.id === 'b02' ? 'z' : 'a' + b.id], real: [null, null] }]));
  const r = reeditReport({ plan, files, dryRun: ['b02'], model: 'happywan/video', resolution: '1080P', gate: 'dry run: BLENDIT_SEND is not 1' });
  ok(r.ok && r.identical === 4 && r.untouched === 4 && /Would re-bill: b02/.test(r.markdown) && /Not sent \(dry run/.test(r.markdown), r.markdown);
  ok(/Re-billed: b02/.test(reeditReport({ plan, files, sent: ['b02'], model: 'm', resolution: '1080P' }).markdown), 'sent wording');
  files.b04.blockout[1] = 'changed';
  ok(!reeditReport({ plan, files, model: 'm', resolution: '1080P' }).ok, 'mismatch not flagged');
});

// ---------------------------------------------------------------- server, end to end (fake Kie)
const ff = findFfmpeg();
function clip(out, { seconds, color = 'gray', fps = 24 }) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(ff, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=${fps}:d=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
}
/** Fake Kie client (same shape as server/kie.mjs kieClient): nothing leaves the machine, nothing is billed. */
function fakeKie() {
  const calls = { upload: [], createTask: [], status: [], download: [] };
  let n = 0;
  return {
    calls,
    async credit() { return 1e6; },
    async upload(file) { ok(fs.existsSync(file), 'upload of a missing file'); calls.upload.push(file); return `https://files.example/${path.basename(file)}`; },
    async createTask(body) { ok(body.input.reference_task_type === 'edit' && body.input.duration === -1, 'edit request shape'); calls.createTask.push(body); return `task${++n}`; },
    async status(id) { calls.status.push(id); return { state: 'success', url: `https://cdn.example/${id}.mp4`, credits: 1 }; },
    async download(url, file) { calls.download.push(url); clip(file, { seconds: 6, color: 'green', fps: 30 }); return file; },
  };
}
const fastPoll = { every: 1, sleep: async () => {} };
async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-reedit-'));
  const p = makeProject();
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(p));
  const L = layout(dir);
  // every beat has a blockout and a finished real clip, recorded in render --real's manifest
  const { keys } = realKeys(p, {});
  const man = { model: 'happywan/video', resolution: '1080P', beats: {} };
  for (const b of p.beats) {
    const { f0, f1 } = beatFrames(p, b);
    clip(L.blockout(b.id), { seconds: (f1 - f0) / p.fps });
    clip(L.real(b.id), { seconds: (f1 - f0) / p.fps, color: 'blue' });
    man.beats[b.id] = { key: keys[b.id], status: 'done', file: `real/real_${b.id}.mp4` };
  }
  fs.writeFileSync(L.manifest, JSON.stringify(man));
  // stand-in for render --beats: writes a visibly different clip for each beat it is asked to render
  const rendered = [];
  const renderFn = async ({ project, outDir, only }) => { for (const id of only || project.beats.map((b) => b.id)) { const b = project.beats.find((x) => x.id === id); const { f0, f1 } = beatFrames(project, b); clip(layout(outDir).blockout(id), { seconds: (f1 - f0) / project.fps, color: 'red' }); rendered.push(id); } };
  return { dir, p, L, renderFn, rendered };
}

await t('render --real: a one-beat redesign changes one cache key (v2 frame hash), old v1 keys still count', () => {
  const q = clone(P); redesignBeat(q, 'b03', {});
  const a = realKeys(P, {}), b = realKeys(q, {});
  const changed = P.beats.filter((x) => a.keys[x.id] !== b.keys[x.id]).map((x) => x.id);
  ok(changed.join() === 'b03', `changed keys: ${changed}`);
  const legacy = P.beats.filter((x) => a.legacyKeys[x.id] !== b.legacyKeys[x.id]).map((x) => x.id);
  ok(legacy.length > 1, `v1 keys over-invalidated neighbours (${legacy}), which is why v2 exists`);
  const man = Object.fromEntries(P.beats.map((x) => [x.id, { key: a.legacyKeys[x.id], status: 'done' }]));
  const plan = realPlan(P, { manifest: man, keys: a.keys, legacyKeys: a.legacyKeys, model: 'happywan/video', resolution: '1080P', fileFor: () => 'x', exists: () => true });
  ok(plan.cached === P.beats.length && plan.send === 0, 'clips made under v1 keys are not re-billed');
});
await t('reedit server: dry run re-renders one beat, sends nothing, other beats byte-identical', async () => {
  if (!ff) return 'skip';
  const { dir, p, L, renderFn, rendered } = await setup();
  const before = Object.fromEntries(p.beats.map((b) => [b.id, [sha256(L.blockout(b.id)), sha256(L.real(b.id))]]));
  const k = fakeKie();
  const r = await reedit({ dir, notes: [{ beat: 'b03', text: 'tighter' }], send: false, client: k, renderFn, edit: false });
  ok(rendered.join() === 'b03', `rendered ${rendered}`);
  ok(k.calls.createTask.length === 0 && k.calls.upload.length === 0, 'dry run must not call Kie');
  ok(r.dryRun.join() === 'b03' && r.plan.rebill.join() === 'b03' && r.report.ok && r.report.identical === 4, r.report.markdown);
  ok(/Would re-bill: b03/.test(r.report.markdown), r.report.markdown);
  for (const b of p.beats) if (b.id !== 'b03') ok(sha256(L.blockout(b.id)) === before[b.id][0] && sha256(L.real(b.id)) === before[b.id][1], `${b.id} changed`);
  ok(sha256(L.blockout('b03')) !== before.b03[0] && !fs.existsSync(L.real('b03')), 'stale real clip left in the edit');
  const pend = JSON.parse(fs.readFileSync(L.pending('b03'), 'utf8'));
  ok(pend.body.input.reference_task_type === 'edit' && pend.body.input.resolution === '1080P' && pend.estimate.credits > 0 && /tighter/.test(pend.body.input.prompt), JSON.stringify(pend).slice(0, 300));
  ok(JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')).beats[2].notes.at(-1).text === 'tighter', 'project saved with note');
  // the old real clip went into the cache, so putting the camera back costs nothing
  const back = await reedit({ dir, undo: true, send: false, client: k, renderFn, edit: false });
  ok(back.plan.rebill.length === 0 && back.plan.rerender.join() === 'b03' && back.plan.beats.find((b) => b.id === 'b03').fromCache, JSON.stringify(back.plan.beats.find((b) => b.id === 'b03')));
  ok(sha256(L.real('b03')) === before.b03[1] && k.calls.createTask.length === 0, 'undo brings the paid clip back from the cache');
  ok(JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')).beats[2].notes?.at?.(-1)?.text !== 'tighter', 'project restored');
});
await t('reedit server: paid path (fake Kie) sends one beat through render --real and caches it', async () => {
  if (!ff) return 'skip';
  const { dir, p, L, renderFn } = await setup();
  const k = fakeKie();
  const gated = await reedit({ dir, notes: [{ beat: 'b02', preset: 'orbit-360' }], send: true, approve: false, client: k, renderFn, edit: false });
  ok(k.calls.createTask.length === 0 && /not approved/.test(gated.gate), 'needs approval');
  const r = await reedit({ dir, notes: [{ beat: 'b02', preset: 'hero-arc' }], send: true, approve: true, client: k, renderFn, edit: false, poll: fastPoll });
  ok(r.sent.join() === 'b02' && k.calls.createTask.length === 1, `sent ${r.sent}, createTask x${k.calls.createTask.length}`);
  ok(k.calls.upload.some((u) => u.endsWith('beats/b02.mp4')), 'uploaded the new blockout');
  const man = JSON.parse(fs.readFileSync(L.manifest, 'utf8'));
  ok(man.beats.b02.status === 'done' && fs.existsSync(L.cache(man.beats.b02.key)), 'manifest + cache');
  for (const id of ['b01', 'b03', 'b04', 'b05']) ok(r.files[id].real[0] === r.files[id].real[1], `${id} real clip changed`);
  const again = await reedit({ dir, send: true, approve: true, client: k, renderFn, edit: false, poll: fastPoll });
  ok(again.plan.rebill.length === 0 && k.calls.createTask.length === 1, 'nothing new to send');
});
await t('reedit server: a note typed in the Beats tab re-does that beat once', async () => {
  if (!ff) return 'skip';
  const { dir, L, renderFn, rendered } = await setup();
  const base = await reedit({ dir, send: false, renderFn, edit: false });
  ok(base.notes.length === 0 && base.plan.rerender.length === 0, 'baseline changes nothing');
  const pj = JSON.parse(fs.readFileSync(L.project, 'utf8'));
  pj.beats[4].notes = [...(pj.beats[4].notes || []), { text: 'more heroic' }];
  fs.writeFileSync(L.project, JSON.stringify(pj));
  const r = await reedit({ dir, send: false, renderFn, edit: false });
  ok(r.notes.length === 1 && r.notes[0].beat === 'b05' && r.plan.rebill.join() === 'b05' && rendered.join() === 'b05', JSON.stringify(r.notes) + r.plan.rebill);
  const after = JSON.parse(fs.readFileSync(L.project, 'utf8'));
  ok(after.beats[4].notes.length === pj.beats[4].notes.length, 'note not duplicated');
  ok(['low-hero', 'hero-arc', 'crane-up'].includes(after.shots.find((s) => s.start >= after.beats[4].start - 1e-3).preset), 'heroic camera');
  const again = await reedit({ dir, send: false, renderFn, edit: false });
  ok(again.notes.length === 0 && again.plan.rebill.length === 0, 'applied once');
});
await t('reedit server: in edit.blend only the noted beat\'s strip is swapped, trims and props kept', async () => {
  if (!ff || !findBlender()) return 'skip';
  const { dir, p, L, renderFn } = await setup();
  const { runBlender } = await import('../server/reedit.mjs');
  const { buildEdit } = await import('../server/edit.mjs');
  // the edit stage builds edit.blend; trim b02 a little in the edit, like an editor would
  const pj = JSON.parse(fs.readFileSync(L.project, 'utf8')); pj.beats[1].in = 0.25; fs.writeFileSync(L.project, JSON.stringify(pj));
  await buildEdit({ projectFile: L.project, render: false, pull: false });
  const movies = (v) => v.strips.filter((s) => s.type === 'MOVIE' && s.beat);
  const v1 = runBlender('vse_read.py', { blend: L.edit, tag: 'BLENDIT_VSE' });
  ok(movies(v1).length === p.beats.length && movies(v1).every((s) => s.path === L.real(s.beat)), JSON.stringify(movies(v1)));
  // a note marker over b02's strip in the edit (its timeline is shifted by the trim, so the strip decides)
  const s2 = movies(v1).find((s) => s.beat === 'b02');
  execFileSync(findBlender(), ['-b', L.edit, '--factory-startup', '--python-expr', `import bpy; bpy.context.scene.timeline_markers.new('note: wider', frame=${s2.end - 2}); bpy.ops.wm.save_mainfile()`], { stdio: 'ignore' });
  const r = await reedit({ dir, vse: true, send: false, renderFn });
  ok(r.notes.length === 1 && r.notes[0].beat === 'b02' && r.notes[0].text === 'wider', JSON.stringify(r.notes));
  ok(r.strips.map((s) => s.id).join() === 'b02' && r.strips[0].inF === 6, JSON.stringify(r.strips));
  const v2 = runBlender('vse_read.py', { blend: L.edit, tag: 'BLENDIT_VSE' });
  ok(v2.strips.length === v1.strips.length, 'captions and other strips kept');
  for (const s of movies(v1)) {
    const n = movies(v2).find((x) => x.beat === s.beat);
    ok(n && n.start === s.start && n.end === s.end && n.channel === s.channel, `${s.beat} moved: ${JSON.stringify([s, n])}`);
    ok(s.beat === 'b02' ? n.path === L.blockout('b02') : n.path === s.path, `${s.beat} path`);
  }
  ok(v2.markers.some((m) => m.name === 'done: wider') && !v2.markers.some((m) => m.name === 'note: wider'), 'marker marked done');
  // edit --pull still reads every beat's trim after the swap
  const { pullEdit } = await import('../server/edit.mjs');
  const pulled = pullEdit({ projectFile: L.project });
  ok(pulled.strips.filter((s) => s.kind !== 'none').length === p.beats.length, JSON.stringify(pulled.strips));
  ok(pulled.strips.find((s) => s.beat === 'b02' || s.id === 'b02').clip === 'beats/b02.mp4', JSON.stringify(pulled.strips.find((s) => (s.beat || s.id) === 'b02')));
  const again = await reedit({ dir, vse: true, send: false, renderFn });
  ok(again.notes.length === 0 && again.plan.rerender.length === 0, 'notes are applied once');
});

// ---------------------------------------------------------------- match-move
await t('track: scripts compile', () => {
  for (const f of ['tools/track.py', 'blender/reedit/vse_read.py', 'blender/reedit/vse_swap.py', 'blender/reedit/clip_tracks.py']) {
    try { execFileSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', path.join(ROOT, f)], { stdio: 'pipe' }); } catch (e) { throw new Error(`${f}: ${e.stderr}`); }
  }
});
await t('track: follows a plane moving under a known homography to within 2 px', async () => {
  const { TRACK_VENV } = await import('../server/track.mjs');
  const py = process.env.BLENDIT_PYTHON || path.join(TRACK_VENV, 'bin', 'python');
  try { execFileSync(py, ['-c', 'import cv2'], { stdio: 'ignore' }); } catch { return 'skip'; }
  if (!ff) return 'skip';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-track-'));
  const src = path.join(dir, 'plane.mp4');
  // A textured plane pushed in and panned: frame k is the texture under a known homography Hk.
  const gen = `
import cv2, numpy as np, json, subprocess, sys
rng = np.random.default_rng(3); W, H = 640, 360
tex = cv2.resize((rng.random((90, 160)) * 255).astype(np.uint8), (1280, 720), interpolation=cv2.INTER_NEAREST)
tex = cv2.GaussianBlur(cv2.cvtColor(tex, cv2.COLOR_GRAY2BGR), (3, 3), 0)
p = subprocess.Popen([sys.argv[2], '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W}x{H}', '-r', '24', '-i', '-', '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', sys.argv[1]], stdin=subprocess.PIPE)
Hs = []
for k in range(48):
    s = 0.5 * (1 + 0.012 * k); a = np.deg2rad(0.15 * k)
    M = np.array([[s * np.cos(a), -s * np.sin(a), 0], [s * np.sin(a), s * np.cos(a), 0], [2e-6 * k, 0, 1]])
    c = M @ np.array([640, 360, 1]); M[0, 2] = W / 2 - c[0] / c[2] + 1.5 * k; M[1, 2] = H / 2 - c[1] / c[2] + 0.6 * k
    Hs.append(M.tolist()); p.stdin.write(cv2.warpPerspective(tex, M, (W, H)).tobytes())
p.stdin.close(); p.wait(); json.dump(Hs, open(sys.argv[1] + '.json', 'w'))
`;
  execFileSync(py, ['-I', '-c', gen, src, ff]);
  const { track } = await import('../server/track.mjs');
  const r = track({ clip: src, out: path.join(dir, 'out.mp4'), text: 'MIND', region: '0.4,0.4,0.2,0.2', grow: 1.0 });
  const per = JSON.parse(fs.readFileSync(r.json, 'utf8')).per_frame;
  const Hs = JSON.parse(fs.readFileSync(src + '.json', 'utf8'));
  // ground truth: the frame-0 quad mapped through Hk * H0^-1
  const inv = (m) => { const [[a, b, c], [d, e, f], [g, h, i]] = m; const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g; const det = a * A + b * B + c * C; return [[A / det, -(b * i - c * h) / det, (b * f - c * e) / det], [B / det, (a * i - c * g) / det, -(a * f - c * d) / det], [C / det, -(a * h - b * g) / det, (a * e - b * d) / det]]; };
  const mul = (x, y) => x.map((row) => y[0].map((_, j) => row.reduce((s, v, k) => s + v * y[k][j], 0)));
  const ap = (m, [x, y]) => { const w = m[2][0] * x + m[2][1] * y + m[2][2]; return [(m[0][0] * x + m[0][1] * y + m[0][2]) / w, (m[1][0] * x + m[1][1] * y + m[1][2]) / w]; };
  const H0i = inv(Hs[0]); let worst = 0;
  for (const fr of per) { const G = mul(Hs[fr.f], H0i); fr.quad.forEach((q, i) => { const g = ap(G, per[0].quad[i]); worst = Math.max(worst, Math.hypot(q[0] - g[0], q[1] - g[1])); }); }
  ok(per.length === 48, `${per.length} frames`);
  ok(worst < 2, `corner error up to ${worst.toFixed(2)} px`);
  ok(r.overlay_travel_px > 40 && r.drift_px.p95 < 2, JSON.stringify(r.drift_px));
  ok(fs.statSync(r.out).size > 1000, 'overlay video written');
  if (findBlender()) {
    const { runBlender } = await import('../server/reedit.mjs');
    const b = runBlender('clip_tracks.py', { args: [r.json, path.join(dir, 'tracks.blend')], tag: 'BLENDIT_CLIP' });
    ok(b.tracks >= 4 + 8 && b.frames[0] === 1 && b.frames[1] === 48, JSON.stringify(b));
  }
});

console.log(`\n${pass} passed, ${fail} failed, ${skip} skipped.`);
process.exit(fail ? 1 : 0);
