#!/usr/bin/env node
// Core tests. No browser, no network, no paid calls. Run with `npm test`.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { normalizeProject, newProject, newObject, clone } from '../src/core/model.js';
import { speedIntegral, normSpeed, interpScalar, unwrapDegrees } from '../src/core/curves.js';
import { sceneAt, outputAt, takes, evaluate, hfovDeg, aimPoint, objectState } from '../src/core/evaluate.js';
import { CAMERA_PRESETS, SPEED_PRESETS, applyCameraPreset, applySpeedPreset } from '../src/core/presets.js';
import { buildPrompt, checkProject, pacing, exportSheet, shotLines, estimateCost, WIDE_PRESETS } from '../src/core/describe.js';
import { subjectVisibility } from '../src/core/visibility.js';
import { roadMeshes, smoothPath } from '../src/core/roads.js';
import { validateSheet, buildFromSheet } from '../src/core/sheet.js';
import { blenderScript } from '../src/core/blender.js';
import { kieRequest, kieUpload, kieCreate, parseUpload, parseCreate, parseRecord, KIE_UPLOAD } from '../server/kie.mjs';
import { validatePack, addonsByStage, installCommand, parseCheckOutput, packSummary, isFreeLicense, STAGES } from '../src/core/addons.js';
import { execFileSync } from 'node:child_process';
import { editPlan, stampPlan, trimOf, beatSource, planSrt, bpmFrames, estimateBpm, applyTrims, setBeatTrim, laneTrim, editScript, pullScript, EDIT_ADDONS } from '../src/core/edit.js';
import { SIM_PRESETS, SIM_PRESET_IDS, normalizeSim, applySimPreset, simParts, simSize, simFrames, mpmArgs, simFingerprint, simObjects, describeSim } from '../src/core/sims.js';
import { objectParts, objectSize, CATALOG } from '../src/core/model.js';
import { SIM_PY } from '../src/core/blender_sims.js';
import { parseTranscript, splitBeats, tagBeats, beatSheet, roughCut, beatFingerprint, normalizeBeats } from '../src/core/beats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); }
}
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;

t('lens maths: 36 mm sensor', () => {
  ok(near(hfovDeg(18), 90, 0.01), `hfov(18) = ${hfovDeg(18)}`);
  ok(hfovDeg(85) < hfovDeg(24));
});

t('speed profile integral matches the trapezoid area', () => {
  for (const s of SPEED_PRESETS) {
    const p = normSpeed(s.profile);
    let area = 0;
    for (let i = 1; i < p.length; i++) area += (p[i][0] - p[i - 1][0]) * (p[i][1] + p[i - 1][1]) / 2;
    ok(near(speedIntegral(p, 1), area, 1e-6), `${s.id}: ${speedIntegral(p, 1)} vs ${area}`);
    ok(speedIntegral(p, 0.5) <= speedIntegral(p, 1) + 1e-9, `${s.id} not monotonic`);
  }
});

t('interpolation and angle unwrapping', () => {
  ok(near(interpScalar([0, 1], [0, 10], ['linear', 'linear'], 0.5), 5));
  const u = unwrapDegrees([170, -170]);
  ok(near(u[1] - u[0], 20), JSON.stringify(u));
});

const examples = ['snowy-pass', 'rooftop-runner', 'two-person-dialogue'];
for (const ex of examples) {
  const sheet = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', `${ex}.sheet.json`), 'utf8'));
  t(`${ex}: sheet is valid and builds`, () => {
    ok(validateSheet(sheet).length === 0, validateSheet(sheet).join('; '));
    const p = buildFromSheet(sheet, ex);
    ok(p.shots.length === sheet.shots.length, 'shot count');
    ok(near(p.duration, sheet.shots.reduce((a, s) => a + s.len, 0), 0.01), 'duration');
  });
  t(`${ex}: built project has no conflicts, a prompt and a sheet`, () => {
    const p = normalizeProject(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', ex, 'project.json'), 'utf8')));
    const errs = checkProject(p).filter((i) => i.level === 'error');
    ok(errs.length === 0, errs.map((e) => e.msg).join('; '));
    const prompt = buildPrompt(p);
    ok(prompt.includes('Shot 1') && prompt.length > 200, 'prompt');
    const sh = exportSheet(p);
    ok(sh.shots.length === p.shots.length, 'sheet shots');
    ok(shotLines(p).every((l) => l.camera.length > 10), 'camera lines');
    ok(pacing(p).shots === p.shots.length);
    ok(blenderScript(p).includes('import bpy'), 'blender script');
  });
  t(`${ex}: camera evaluates to finite values across the whole clip`, () => {
    const p = normalizeProject(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', ex, 'project.json'), 'utf8')));
    for (let x = 0; x <= p.duration; x += 0.25) {
      const r = evaluate(p, x);
      const c = r.camera;
      ok([...c.pos, c.pan, c.tilt, c.lens].every(Number.isFinite), `t=${x}: ${JSON.stringify(c)}`);
    }
  });
}

t('scene time and output time round-trip on a ramped shot', () => {
  const p = normalizeProject(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', 'snowy-pass', 'project.json'), 'utf8')));
  for (const x of [0.5, 5, 9.3, 12, 17]) {
    const s = sceneAt(p, x);
    ok(near(outputAt(p, s), x, 0.05), `t=${x} s=${s} back=${outputAt(p, s)}`);
  }
  ok(takes(p).length >= 2, 'takes');
});

t('every camera template applies to a person and a car without NaN', () => {
  ok(CAMERA_PRESETS.length >= 20, `only ${CAMERA_PRESETS.length} templates`);
  const base = newProject('t');
  base.objects.push(newObject('person', { id: 'hero' }), newObject('car', { id: 'car', pos: [4, 0, 0] }));
  for (const subj of ['hero', 'car']) {
    for (const pr of CAMERA_PRESETS) {
      const p = clone(base);
      applyCameraPreset(p, 0, pr.id, subj);
      const n = normalizeProject(p);
      for (const x of [0, n.duration / 2, n.duration - 0.01]) {
        const c = evaluate(n, x).camera;
        ok([...c.pos, c.pan, c.tilt, c.lens].every(Number.isFinite), `${pr.id} on ${subj} at ${x}`);
      }
    }
  }
});

t('close-up on a seated person aims at the head, not the chest', () => {
  const p = newProject('t');
  p.objects.push(newObject('person', { id: 'a', pose: 'sit' }));
  applyCameraPreset(p, 0, 'close-up', 'a');
  const n = normalizeProject(p);
  const obj = n.objects[0];
  const head = aimPoint(obj, objectState(obj, 0), n.shots[0].aim);
  ok(head[1] > 1.15 && head[1] < 1.35, `aim height ${head[1]}`);
});

t('speed ramps apply', () => {
  const p = newProject('t');
  p.objects.push(newObject('person', { id: 'a' }));
  applySpeedPreset(p, 0, SPEED_PRESETS[1].id);
  ok(p.shots[0].speed.length >= 2);
});

t('every template frames its subject at mid-shot (person and car)', () => {
  // by design these do not show the subject at mid-shot: whip pan looks away until its snap, tilt-up reveal is
  // still on the ground, POV is the subject's own eyes, and over-the-shoulder with no partner sits on the subject's shoulder
  const SKIP = new Set(['whip-pan', 'tilt-up-reveal', 'pov', 'over-the-shoulder']);
  const bad = [];
  for (const [subj, type, extra] of [['hero', 'person', {}], ['car', 'car', {}]]) {
    for (const pr of CAMERA_PRESETS) {
      if (SKIP.has(pr.id)) continue;
      const p = newProject('t');
      p.objects.push(newObject(type, { id: subj, ...extra }));
      applyCameraPreset(p, 0, pr.id, subj);
      const n = normalizeProject(p);
      const v = subjectVisibility(n, n.duration / 2, subj);
      const min = WIDE_PRESETS.has(pr.id) ? 0.004 : 0.03;
      if (v.inside || v.inFrame < 0.3 || v.fill < min || v.visible < 0.35) bad.push(`${pr.id} on ${type}: fill ${(v.fill * 100).toFixed(1)}% inFrame ${v.inFrame.toFixed(2)} inside ${v.inside}`);
    }
  }
  ok(bad.length === 0, bad.join('; '));
});

t('Checks warns when the subject is hidden behind a wall', () => {
  const p = newProject('t');
  p.objects.push(newObject('person', { id: 'hero' }));
  applyCameraPreset(p, 0, 'push-in', 'hero');
  const n0 = normalizeProject(clone(p));
  ok(!checkProject(n0).some((i) => /hidden/i.test(i.msg)), 'clear shot flagged as hidden');
  const cam = evaluate(n0, n0.duration / 2).camera.pos;
  const mid = [cam[0] / 2, 0, cam[2] / 2];
  const ang = Math.atan2(cam[0], cam[2]) * 180 / Math.PI;
  p.objects.push(newObject('wall', { id: 'w', name: 'Wall', pos: mid, rot: [0, ang, 0] }));
  const n = normalizeProject(p);
  const v = subjectVisibility(n, n.duration / 2, 'hero');
  ok(v.visible < 0.35 && v.blocker === 'Wall', JSON.stringify(v));
  ok(checkProject(n).some((i) => i.level === 'warn' && /hidden/i.test(i.msg) && /Wall/.test(i.msg)), 'no hidden warning');
});

t('roads: smooth path and swept meshes with snowbanks', () => {
  const pts = smoothPath([[0, 0, 0], [20, 0, 5], [40, 0, 0]], 2);
  ok(pts.length > 15, `only ${pts.length} points`);
  const p = normalizeProject(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', 'snowy-pass', 'project.json'), 'utf8')));
  ok(p.world.roads.length === 1, 'road count');
  const meshes = roadMeshes(p);
  ok(meshes.length >= 3, `meshes ${meshes.length}`);
  for (const m of meshes) ok(m.verts.length > 30 && m.faces.length > 10 && m.verts.flat().every(Number.isFinite), m.name);
});

for (const ex of examples) {
  t(`${ex}: every shot subject is clearly framed at mid-shot (no visibility warnings)`, () => {
    const p = normalizeProject(JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', ex, 'project.json'), 'utf8')));
    const w = checkProject(p).filter((i) => i.level === 'warn' && /(hidden|of the frame|out of frame|inside)/i.test(i.msg));
    ok(w.length === 0, w.map((i) => i.msg).join('; '));
    for (const sh of p.shots) {
      const id = sh.track || sh.follow?.id; if (!id) continue;
      const v = subjectVisibility(p, (sh.start + sh.end) / 2, id);
      ok(!v.inside && v.visible >= 0.35, `${sh.name}: ${JSON.stringify(v)}`);
    }
  });
}

t('cost estimate is positive and grows with length', () => {
  const a = estimateCost({ seconds: 5 }), b = estimateCost({ seconds: 10 });
  ok(a.usd > 0 && b.usd > a.usd, JSON.stringify([a, b]));
});

// ---------------------------------------------------------------- beats
const SRT = fs.readFileSync(path.join(ROOT, 'tools/fixtures/talk.srt'), 'utf8');
t('beats: SRT parses into timed words', () => {
  const { words, source } = parseTranscript(SRT, 'talk.srt');
  ok(source === 'srt' && words.length > 60, `${source} ${words.length}`);
  ok(words.every((w, i) => !i || w.start >= words[i - 1].start), 'words sorted');
});
t('beats: whisper JSON, VTT with inline word times, and plain text', () => {
  const wj = { segments: [{ start: 0, end: 2, text: 'Hello there. Big news!', words: [{ word: ' Hello', start: 0, end: 0.4 }, { word: ' there.', start: 0.4, end: 0.9 }, { word: ' Big', start: 1.3, end: 1.5 }, { word: ' news!', start: 1.5, end: 2 }] }] };
  const a = parseTranscript(JSON.stringify(wj)); ok(a.source === 'whisper' && a.words.length === 4 && a.words[2].start === 1.3, JSON.stringify(a));
  const vtt = 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nhello<00:00:00.500><c> world</c><00:00:01.000><c> again</c>\n';
  const b = parseTranscript(vtt); ok(b.source === 'youtube-vtt' && b.words.length === 3 && b.words[1].start === 0.5, JSON.stringify(b));
  const c = parseTranscript('One idea here. Then another idea, with a comma. And the end!'); ok(c.words.length === 12 && c.words[11].end > 3, JSON.stringify(c.words.slice(-1)));
});
t('beats: split tiles the clip, breaks on sentences, respects max', () => {
  const { words } = parseTranscript(SRT);
  const beats = splitBeats(words, { duration: 20.5 });
  ok(beats.length >= 4 && beats.length <= 7, `${beats.length} beats`);
  ok(beats[0].start === 0 && beats[beats.length - 1].end === 20.5, 'tiles 0..duration');
  for (let i = 1; i < beats.length; i++) ok(beats[i].start === beats[i - 1].end, 'contiguous');
  ok(beats.every((b) => b.end - b.start <= 7.5), 'max length');
  ok(beats.filter((b) => /[.!?]$/.test(b.text)).length >= beats.length - 1, 'sentence ends: ' + beats.map((b) => b.text).join(' | '));
});
t('beats: scene cuts pull beat breaks onto them', () => {
  const words = parseTranscript('alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa').words;
  const cut = words[7].end + 0.01;
  const beats = splitBeats(words, { cuts: [cut] });
  ok(beats.some((b) => Math.abs(b.start - words[8].start) < 0.05), beats.map((b) => b.start).join(','));
});
t('beats: roles: first is hook, last with a link is cta, questions are questions', () => {
  const tagged = tagBeats([{ id: 'b01', start: 0, end: 2, text: 'Stop scrolling.' }, { id: 'b02', start: 2, end: 4, text: 'Why does this keep happening?' }, { id: 'b03', start: 4, end: 6, text: 'Here is the result.' }, { id: 'b04', start: 6, end: 8, text: 'Subscribe for more.' }]);
  ok(tagged.map((b) => b.intent).join(',') === 'hook,question,reveal,cta', tagged.map((b) => b.intent).join(','));
});
t('beats: fillers and dead air are marked for the rough cut', () => {
  const words = [{ w: 'So', start: 0, end: 0.3 }, { w: 'um', start: 0.4, end: 0.7 }, { w: 'yes.', start: 2, end: 2.3 }];
  const rc = roughCut(words); ok(rc.fillers.length === 1 && rc.gaps.length === 1, JSON.stringify(rc));
});
t('beats: sheet builds, every cut lands on a beat, no repeated template back to back', () => {
  const { words } = parseTranscript(SRT);
  const sheet = beatSheet(splitBeats(words, { duration: 20.5 }), { words });
  ok(!validateSheet(sheet).length, validateSheet(sheet).join('; '));
  const p = buildFromSheet(sheet, 'beat-test');
  ok(near(p.duration, 20.5, 0.01) && p.beats.length === sheet.beats.length, `${p.duration}`);
  const starts = new Set(p.beats.map((b) => b.start.toFixed(2)));
  ok(p.shots.every((s) => starts.has(s.start.toFixed(2)) || p.beats.some((b) => s.start > b.start && s.start < b.end)), 'cuts on beats');
  ok(sheet.shots.every((s, i) => !i || s.preset !== sheet.shots[i - 1].preset), sheet.shots.map((s) => s.preset).join(','));
  ok(pacing(p).notes.some((n) => /every cut lands/i.test(n)), JSON.stringify(pacing(p)));
  ok(!checkProject(p).some((i) => i.level === 'error'), 'no errors');
});
t('beats: a base sheet keeps its cast and stretches its timing', () => {
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/snowy-pass.sheet.json'), 'utf8'));
  const { words } = parseTranscript(SRT);
  const sheet = beatSheet(splitBeats(words, { duration: 20.5 }), { base, words });
  ok(sheet.cast.map((c) => c.id).join() === base.cast.map((c) => c.id).join(), 'cast kept');
  ok(sheet.shots.every((s) => !s.subject || base.cast.some((c) => c.id === s.subject)), 'subjects from cast');
  const p = buildFromSheet(sheet, 'beat-base'); ok(near(p.duration, 20.5, 0.01), `${p.duration}`);
});
t('beats: fingerprint ignores ids, changes when a beat camera key moves', () => {
  const { words } = parseTranscript(SRT);
  const p = buildFromSheet(beatSheet(splitBeats(words, { duration: 20.5 }), { words }), 'fp');
  const b = p.beats[2]; const before = p.beats.map((x) => beatFingerprint(p, x));
  const q = clone(p); q.camera.keys.forEach((k, i) => { k.id = `x${i}`; }); q.shots.forEach((s, i) => { s.id = `s${i}`; });
  ok(q.beats.every((x, i) => beatFingerprint(q, x) === before[i]), 'ids ignored');
  const k = q.camera.keys.find((x) => x.t > b.start + 0.6 && x.t < b.end - 0.6) || q.camera.keys.find((x) => x.t >= b.start && x.t <= b.end); k.pos[0] += 1;
  const after = q.beats.map((x) => beatFingerprint(q, x));
  ok(after[2] !== before[2] && after[0] === before[0] && after[after.length - 1] === before[before.length - 1], 'only nearby beats change');
});
t('beats: old numeric beat markers still load', () => {
  const p = normalizeProject({ ...newProject('old', { duration: 6 }), reference: { name: '', duration: 0, beats: [1, 2.5] } });
  ok(p.reference.beats.length === 2 && p.beats.length === 0 && normalizeBeats([1, 2]).length === 0, 'back-compat');
});
t('beats: Blender export carries beat markers and ranges', () => {
  const { words } = parseTranscript(SRT);
  const p = buildFromSheet(beatSheet(splitBeats(words, { duration: 20.5 }), { words }), 'bl');
  const py = blenderScript(p);
  ok(py.includes('blendit_beats.txt') && /"beat": ?true/.test(py), 'beat markers in DATA');
  ok(py.includes("'--beat'"), 'per-beat frame range flag');
});

// ---- Kie.ai HappyWan request shape, checked against responses captured from the live run on
// 2026-12-11 (happywan/video-prime edit, task d93b296c..., 257.6 credits). No network here.
const kfx = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/fixtures/kie', n), 'utf8'));
async function ta(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); }
}

t('kie: edit request matches the body Kie accepted live', () => {
  const acc = kfx('accepted-request.json');
  const r = kieRequest({ prompt: acc.input.prompt, model: 'happywan/video-prime', mode: 'edit', resolution: '1080p', seconds: 3, aspect: '16:9', videoUrl: acc.input.reference_video_urls[0] });
  ok(r.url === 'https://api.kie.ai/api/v1/jobs/createTask' && r.method === 'POST');
  ok(JSON.stringify(r.body.model) === JSON.stringify(acc.model), `model ${r.body.model}`);
  for (const k of Object.keys(acc.input)) ok(JSON.stringify(r.body.input[k]) === JSON.stringify(acc.input[k]), `input.${k}: ${JSON.stringify(r.body.input[k])} vs ${JSON.stringify(acc.input[k])}`);
  ok(Object.keys(r.body.input).length === Object.keys(acc.input).length, 'no extra input fields');
});

t('kie: reference mode clamps duration and keeps the aspect; unknown models fall back', () => {
  const r = kieRequest({ prompt: 'x', mode: 'reference', seconds: 90, aspect: '9:16', model: 'happywan/nope' });
  ok(r.body.input.reference_task_type === 'reference' && r.body.input.duration === 45 && r.body.input.aspect_ratio === '9:16');
  ok(r.body.model === 'happywan/video');
  ok(kieRequest({ seconds: 1 }).body.input.duration === 2);
  ok(!JSON.stringify(kieRequest({})).match(/Bearer [A-Za-z0-9]{16}/), 'no real key in the dry-run request');
});

t('kie: parse live upload, createTask and recordInfo responses', () => {
  ok(parseUpload(200, kfx('upload.json')) === 'https://tempfile.redpandaai.co/kieai/000000/blendit/blockout.mp4');
  const c = parseCreate(200, kfx('createTask.json')); ok(c.ok && c.taskId === 'd93b296c1cb32bd776fc7243d18d3982');
  const rec = parseRecord(kfx('recordInfo.json'));
  ok(rec.state === 'success' && rec.done && rec.urls.length === 1 && /\.mp4$/.test(rec.urls[0]) && rec.credits === 257.6 && rec.model === 'happywan/video-prime');
  const w = parseRecord({ code: 200, data: { state: 'generating', resultJson: '' } }); ok(!w.done && w.urls.length === 0);
  const f = parseRecord({ code: 200, data: { state: 'fail', failMsg: 'bad input' } }); ok(f.done && f.error === 'bad input');
});

t('kie: HTTP 200 with an error code is still an error', () => {
  let threw = false; try { parseUpload(200, { code: 401, msg: 'Unauthorized', data: null }); } catch (e) { threw = /401/.test(e.message); } ok(threw, 'upload 401');
  const c = parseCreate(200, { code: 402, msg: 'Credits insufficient' }); ok(!c.ok && c.code === 402 && /Credits/.test(c.error));
  ok(!parseCreate(200, { code: 422, msg: 'bad', data: null }).ok);
});

await ta('kie: upload sends multipart with the file name and bearer key', async () => {
  let seen;
  const fakeFetch = async (url, init) => { seen = { url, init }; return { status: 200, json: async () => kfx('upload.json') }; };
  const url = await kieUpload(fakeFetch, { bytes: Buffer.from('mp4'), name: '/tmp/x/livetest-ab12cd34.mp4', key: 'k-test' });
  ok(url.startsWith('https://tempfile.redpandaai.co/'));
  ok(seen.url === KIE_UPLOAD && seen.init.method === 'POST' && seen.init.headers.authorization === 'Bearer k-test');
  const fd = seen.init.body; ok(fd.get('uploadPath') === 'blendit' && fd.get('fileName') === 'livetest-ab12cd34.mp4' && fd.get('file').name === 'livetest-ab12cd34.mp4');
});

await ta('kie: createTask posts the JSON body and returns the task id', async () => {
  let seen;
  const fakeFetch = async (url, init) => { seen = { url, init }; return { status: 200, json: async () => kfx('createTask.json') }; };
  const req = kieRequest({ prompt: 'p', model: 'happywan/video-prime', mode: 'edit', videoUrl: 'https://u/v.mp4' });
  const out = await kieCreate(fakeFetch, { request: req, key: 'k-test' });
  ok(out.ok && out.taskId === 'd93b296c1cb32bd776fc7243d18d3982');
  ok(seen.init.headers.authorization === 'Bearer k-test' && JSON.parse(seen.init.body).model === 'happywan/video-prime');
  const bad = await kieCreate(async () => ({ status: 200, json: async () => ({ code: 402, msg: 'Credits insufficient' }) }), { request: req, key: 'k' });
  ok(!bad.ok && bad.code === 402);
});

// ---- Blender add-on pack
const PACK = JSON.parse(fs.readFileSync(path.join(ROOT, 'blender', 'addons', 'pack.json'), 'utf8'));
t('add-on pack: valid, free licenses only, every stage covered', () => {
  const errs = validatePack(PACK); ok(errs.length === 0, errs.join('; '));
  ok(PACK.extensions.length >= 30, `only ${PACK.extensions.length} extensions`);
  for (const s of STAGES) ok(addonsByStage(PACK).some((g) => g.id === s.id), `no add-on for stage ${s.id}`);
  ok(PACK.extensions.every((x) => isFreeLicense(x.license)), 'non-free license in install list');
});
t('add-on pack: paid add-ons are flagged, never installed', () => {
  ok(isFreeLicense('SPDX:GPL-3.0-or-later') && isFreeLicense('MIT') && !isFreeLicense('Paid, closed source'));
  const ids = new Set([...PACK.core, ...PACK.extensions].map((x) => x.id));
  ok((PACK.paid_flagged || []).length >= 1 && PACK.paid_flagged.every((p) => !ids.has(p.id)), 'paid add-on in install list');
  const bad = { ...PACK, extensions: [...PACK.extensions, { id: 'grain_operator', stage: 'simulate', license: 'Paid', what: 'x', when: 'y' }] };
  ok(validatePack(bad).some((e) => e.includes('not a free license')), 'validator lets a paid add-on through');
});
t('add-on pack: status from Blender maps to on / off / missing', () => {
  const out = 'noise\nOK  build node_wrangler\nPACKJSON ' + JSON.stringify({ ok: false, enabled: 1, total: 3, blender: '5.3.0', addons: [{ id: 'node_wrangler', installed: true, enabled: true }, { id: 'cell_fracture', installed: true, enabled: false }] });
  const st = parseCheckOutput(out); ok(st && st.enabled === 1, 'parse');
  ok(parseCheckOutput('no status here') === null);
  const flat = addonsByStage(PACK, st).flatMap((g) => g.addons);
  ok(flat.find((a) => a.id === 'node_wrangler').state === 'on');
  ok(flat.find((a) => a.id === 'cell_fracture').state === 'off');
  ok(flat.find((a) => a.id === 'camera_shakify').state === 'unknown');
  ok(flat.find((a) => a.id === 'mpm_grains').state === 'tool');
  ok(packSummary(PACK, st).ok === false && packSummary(PACK).enabled === null);
});
t('add-on pack: install command quotes paths and stages', () => {
  ok(installCommand() === 'python3 blender/addons/install_pack.py');
  const c = installCommand({ script: '/a b/install_pack.py', profile: "/tmp/it's", only: ['camera', 'edit'] });
  ok(c === "python3 '/a b/install_pack.py' --profile '/tmp/it'\\''s' --only camera,edit", c);
});
t('add-on pack: bundled Python scripts compile', () => {
  const dir = path.join(ROOT, 'blender', 'addons');
  for (const f of ['install_pack.py', 'check_pack.py', 'mpm_grains.py', 'mpm_to_blender.py']) {
    ok(fs.existsSync(path.join(dir, f)), `missing ${f}`);
    try { execFileSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', path.join(dir, f)], { stdio: 'pipe' }); } catch (e) { throw new Error(`${f}: ${e.stderr}`); }
  }
  const dry = execFileSync('python3', [path.join(dir, 'install_pack.py'), '--dry-run', '--blender', '/bin/echo', '--only', 'edit'], { encoding: 'utf8' });
  ok(dry.includes('extension install -s --enable power_sequencer,VSE_SRT_Subtitle_Importer_4_2_extension,') && !dry.includes('camera_shakify'), dry);
});

// ------------------------------------------------------------------ edit stage
const editProj = () => normalizeProject({ ...newProject('cut'), fps: 24, beats: [
  { id: 'b01', start: 0, end: 2, text: 'Hook line', intent: 'hook' },
  { id: 'b02', start: 2, end: 5, text: '', intent: 'reveal', clip: 'takes/b02_v3.mp4', in: 0.5, out: 2.5 },
  { id: 'b03', start: 5, end: 6 },
] });
t('edit: beat source prefers an explicit real clip, then real/, then the blockout', () => {
  const have = (set) => (r) => set.includes(r);
  ok(beatSource({ id: 'b02', clip: 'takes/x.mp4' }, have(['takes/x.mp4', 'beats/b02.mp4'])).kind === 'real');
  ok(beatSource({ id: 'b02', clip: 'beats/b02.mp4' }, have(['real/b02.mp4', 'beats/b02.mp4'])).clip === 'real/b02.mp4');
  ok(beatSource({ id: 'b02', clip: 'beats/b02.mp4' }, have(['real/real_b02.mp4', 'real/b02.mp4'])).clip === 'real/real_b02.mp4', 'render --real output wins');
  ok(beatSource({ id: 'b02' }, have(['beats/b02.mp4'])).kind === 'blockout');
  ok(beatSource({ id: 'b02', clip: 'gone.mp4' }, have([])).kind === 'none');
});
t('edit: trims clamp to the clip and snap to frames', () => {
  const a = trimOf({ in: -1, out: 99 }, 3, 24); ok(a.inF === 0 && a.outF === 72 && a.out === 3, JSON.stringify(a));
  const b = trimOf({ in: 0.51, out: 0.5 }, 3, 24); ok(b.inF === 12 && b.outF === 13, JSON.stringify(b));
  const c = trimOf({}, 2.5, 24); ok(c.inF === 0 && c.outF === 60);
});
t('edit: plan lays beats end to end from frame 1, durations come from the trims', () => {
  const p = editProj();
  const plan = editPlan(p, { exists: (r) => ['beats/b01.mp4', 'takes/b02_v3.mp4'].includes(r), durations: { 'beats/b01.mp4': 2, 'takes/b02_v3.mp4': 4 } });
  const [s1, s2, s3] = plan.strips;
  ok(s1.kind === 'blockout' && s1.startF === 1 && s1.endF === 49, JSON.stringify(s1));
  ok(s2.kind === 'real' && s2.inF === 12 && s2.outF === 60 && s2.startF === 49 && s2.endF === 97, JSON.stringify(s2));
  ok(s3.kind === 'none' && s3.durF === 24 && s3.endF === 121);
  ok(plan.frames === 120 && plan.seconds === 5);
  stampPlan(p, plan);
  ok(p.beats[1].clip === 'takes/b02_v3.mp4' && p.beats[1].in === 0.5 && p.beats[1].out === 2.5 && p.beats[1].clipDur === 4);
  ok(p.beats[0].clip === 'beats/b01.mp4' && p.beats[0].out === 2 && !p.beats[2].clip);
});
t('edit: beat edit fields survive normalizeProject (project.json round-trip)', () => {
  const p = normalizeProject(JSON.parse(JSON.stringify(editProj())));
  ok(p.beats[1].clip === 'takes/b02_v3.mp4' && p.beats[1].in === 0.5 && p.beats[1].out === 2.5);
  ok(p.edit && p.edit.bpm === 0 && p.edit.music === '');
});
t('edit: SRT captions follow the cut, wordless beats get their id and job', () => {
  const plan = editPlan(editProj(), { exists: () => true, durations: { 'takes/b02_v3.mp4': 4 } });
  const srt = planSrt(plan);
  ok(srt.startsWith('1\n00:00:00,000 --> 00:00:02,000\nHook line\n'), srt);
  ok(srt.includes('2\n00:00:02,000 --> 00:00:04,000\nB02 reveal\n'), srt);
});
t('edit: BPM grid frames and tempo estimate', () => {
  const f = bpmFrames(120, 96, 24); ok(f.length === 8 && f[0] === 1 && f[1] === 13 && f[7] === 85, JSON.stringify(f));
  ok(bpmFrames(60, 48, 24, { offset: 0.5 })[0] === 13);
  ok(bpmFrames(0, 96).length === 0);
  const rate = 11025, sec = 12, bpm = 128; const x = new Float32Array(rate * sec);
  for (let k = 0; k * 60 / bpm < sec; k++) { const s0 = Math.round(k * 60 / bpm * rate); for (let i = 0; i < 400 && s0 + i < x.length; i++) x[s0 + i] = Math.sin(i * 0.3) * Math.exp(-i / 80); }
  const est = estimateBpm(x, rate); ok(est && Math.abs(est.bpm - bpm) < 1.5, JSON.stringify(est));
  ok(estimateBpm(new Float32Array(rate * 5), rate) === null);
});
t('edit: trims read from Blender apply to the beats and report changes', () => {
  const p = editProj();
  const ch = applyTrims(p, [{ beat: 'b02', clip: 'takes/b02_v3.mp4', inF: 24, outF: 72, lenF: 96 }, { beat: 'zz', inF: 0, outF: 1 }], 24);
  ok(ch.length === 1 && ch[0].id === 'b02' && p.beats[1].in === 1 && p.beats[1].out === 3 && p.beats[1].clipDur === 4, JSON.stringify(ch));
  ok(applyTrims(p, [{ beat: 'b02', clip: 'takes/b02_v3.mp4', inF: 24, outF: 72, lenF: 96 }], 24).length === 0, 'second apply is a no-op');
});
t('edit: editor trim sets the blockout clip by default and the lane shows the trimmed part', () => {
  const p = editProj();
  const b = setBeatTrim(p, 'b01', { in: 0.5 }); ok(b.clip === 'beats/b01.mp4' && b.in === 0.5 && b.out === 2 && b.clipDur === 2, JSON.stringify(b));
  const lt = laneTrim(b, 24); ok(near(lt.a, 0.25) && near(lt.z, 1) && lt.trimmed);
  ok(setBeatTrim(p, 'nope', {}) === null);
});
t('edit: Blender scripts are valid Python and use the pack add-ons', () => {
  ok(EDIT_ADDONS.includes('power_sequencer') && EDIT_ADDONS.includes('audio_trigger_lite') && EDIT_ADDONS.includes('VSE_SRT_Subtitle_Importer_4_2_extension'));
  const py = editScript({ fps: 24, resolution: [1920, 1080], strips: [{ id: 'b01', kind: 'real', clip: "it's.mp4", path: "/tmp/it's'''.mp4", inF: 0, outF: 10, intent: 'hook', text: 'Say "hi"' }], srt: '/tmp/e.srt', music: null, bpm: 120, bpmOffset: 0, out: '/tmp/e.blend', render: '//edit/final_' });
  for (const [name, src] of [['edit_build', py], ['edit_pull', pullScript()]]) {
    try { execFileSync('python3', ['-c', 'import ast,sys; ast.parse(sys.stdin.read())'], { input: src, stdio: 'pipe' }); } catch (e) { throw new Error(`${name}: ${e.stderr}`); }
  }
  ok(py.includes('import_srt') && py.includes('audio_trigger.create_markers') && py.includes('fast_start_settings_prop'));
});
// ---------------------------------------------------------------- sims
t('sims: every preset normalizes to its own kind with sane fields', () => {
  for (const id of SIM_PRESET_IDS) {
    const s = applySimPreset({ start: 1.5 }, id);
    ok(s.preset === id && s.kind === SIM_PRESETS[id].kind, `${id}: ${JSON.stringify(s)}`);
    ok(s.start === 1.5, `${id} lost start`);
    if (s.kind === 'grains') ok(s.material === SIM_PRESETS[id].material && mpmArgs(s).includes(s.material), id);
    else ok(mpmArgs(s) === null, `${id} should not call mpm_grains`);
    ok(simParts(s).some((pt) => pt.sim === 'emitter'), `${id} has no emitter proxy`);
  }
});
t('sims: normalize clamps bad input and falls back to the pour preset', () => {
  const s = normalizeSim({ preset: 'nope', size: 999, dur: -3, start: -1, material: 'lava', grid: 5 });
  ok(s.preset === 'pour' && s.kind === 'grains' && s.material === 'sand', JSON.stringify(s));
  ok(s.size === 20 && s.dur === 0.25 && s.start === 0 && s.grid === 24, JSON.stringify(s));
  const f = normalizeSim({ preset: 'shatter', pieces: 1000 });
  ok(f.pieces === 100 && f.material === undefined, JSON.stringify(f));
});
t('sims: mpm_grains args match the script flags and frame count', () => {
  const s = normalizeSim({ preset: 'crumble', dur: 2 });
  const a = mpmArgs(s, 24);
  ok(a[a.indexOf('--preset') + 1] === 'collapse' && a[a.indexOf('--material') + 1] === 'snow', a.join(' '));
  ok(a[a.indexOf('--frames') + 1] === '48' && simFrames(s, 30) === 60, a.join(' '));
  const src = fs.readFileSync(path.join(ROOT, 'blender', 'addons', 'mpm_grains.py'), 'utf8');
  for (const fl of a.filter((x) => x.startsWith('--'))) ok(src.includes(`'${fl}'`), `mpm_grains.py has no ${fl}`);
});
t('sims: cache fingerprint ignores start time but not physics', () => {
  const a = normalizeSim({ preset: 'pour' });
  ok(simFingerprint(a) === simFingerprint({ ...a, start: 3 }), 'start changed the cache key');
  ok(simFingerprint(a) !== simFingerprint({ ...a, material: 'snow' }), 'material did not change the cache key');
  ok(simFingerprint(a, 24) !== simFingerprint(a, 30), 'fps did not change the cache key');
});
t('sims: Sim object round-trips through the project and drives the proxy', () => {
  const p = newProject('simt');
  p.objects.push(newObject('sim', { pos: [2, 0, 1], sim: { preset: 'drape', height: 2 } }));
  p.objects.push(newObject('box'));
  const q = normalizeProject(JSON.parse(JSON.stringify(p)));
  const o = q.objects[0];
  ok(o.type === 'sim' && o.sim.kind === 'cloth' && o.sim.height === 2, JSON.stringify(o.sim));
  ok(simObjects(q).length === 1 && describeSim(o).includes('cloth'));
  ok(objectParts(o).find((pt) => pt.sim === 'emitter').at[1] === 2, 'cloth proxy not at drop height');
  ok(objectSize(o)[1] === 2 && objectParts(q.objects[1]) === CATALOG.box.parts, 'objectSize/objectParts');
  ok(simSize({ preset: 'shatter', size: 1, height: 2.5 })[1] === 3.5);
});
t('sims: Blender script carries sim data, cache path and the sim builders', () => {
  const p = newProject('simt');
  p.objects.push(newObject('sim', { id: 'sim_a', name: 'Sand', sim: { preset: 'pour', start: 1 } }));
  p.objects.push(newObject('sim', { id: 'sim_b', name: 'Block', sim: { preset: 'shatter' } }));
  const py = blenderScript(p, { simCaches: { sim_a: '/tmp/cache_a' } });
  const data = JSON.parse(/DATA = json\.loads\(r'''([\s\S]*?)'''\)/.exec(py)[1]);
  const a = data.objects.find((o) => o.id === 'sim_a'); const b = data.objects.find((o) => o.id === 'sim_b');
  ok(a.sim.cache === '/tmp/cache_a' && a.sim.start_frame === 25 && a.sim.frames === 72, JSON.stringify(a.sim));
  ok(b.sim.kind === 'fracture' && b.sim.cache === null, JSON.stringify(b.sim));
  ok(a.parts.some((pt) => pt.role === 'emitter'), 'proxy roles missing');
  for (const fn of ['def build_grains', 'def build_fracture', 'def build_cloth', 'def build_sim', 'build_sim(ob, roots']) ok(py.includes(fn), `missing ${fn}`);
  ok(!SIM_PY.includes('${') && !SIM_PY.includes('`'), 'SIM_PY must stay template-safe');
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-')), 'export_scene.py'); fs.writeFileSync(f, py);
  try { execFileSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', f], { stdio: 'pipe' }); } catch (e) { throw new Error(`export_scene.py: ${e.stderr}`); }
});

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
