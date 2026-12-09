#!/usr/bin/env node
// Core tests. No browser, no network, no paid calls. Run with `npm test`.
import fs from 'node:fs';
import path from 'node:path';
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

console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail ? 1 : 0);
