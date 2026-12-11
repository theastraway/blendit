#!/usr/bin/env node
// End-to-end Sim test: real Blender, real bakes. `npm run test:sims`
// Builds a temp project with a sand pour, a fracture drop and a cloth drape through the CLI, exports the .blend
// (grains baked by mpm_grains, fracture and cloth baked inside Blender), then opens the .blend and checks the bakes.
// Needs Blender (BLENDER_PATH or on PATH). Grains also need the Taichi venv (MIND_MPM_PYTHON or ~/.cache/mind-mpm);
// without it the grains check is skipped and reported, the rest still runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { newProject } from '../src/core/model.js';
import { findBlender } from '../server/paths.mjs';
import { findMpmPython } from '../server/sims.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bl = findBlender();
if (!bl) { console.log('SKIP sim e2e: Blender not found (set BLENDER_PATH)'); process.exit(0); }
const grains = !!findMpmPython();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-sims-'));
const proj = path.join(dir, 'project.json');
const p = newProject('sime2e'); p.duration = 3; p.objects = [];
fs.writeFileSync(proj, JSON.stringify(p));
const cli = (...a) => execFileSync(process.execPath, [path.join(ROOT, 'tools', 'blendit.mjs'), ...a], { encoding: 'utf8', maxBuffer: 64 << 20 });
cli('sim', 'add', proj, '--preset', 'shatter', '--at', '-3,0', '--start', '0.25', '--pieces', '12');
cli('sim', 'add', proj, '--preset', 'drape', '--at', '3,0', '--dur', '2');
if (grains) cli('sim', 'add', proj, '--preset', 'pour', '--at', '0,0', '--dur', '1');
console.log(cli('sim', 'list', proj).trim());
const t0 = Date.now();
const log = cli('blender', proj, '--blend', path.join(dir, 'out.blend'));
console.log(log.split('\n').filter((l) => /BlendIt: sim|Grains:|WARN/.test(l)).join('\n'));
const res = path.join(dir, 'check.json');
execFileSync(bl, ['-b', path.join(dir, 'out.blend'), '--python', path.join(ROOT, 'tools', 'sim_check.py'), '--', res], { stdio: 'ignore' });
const r = JSON.parse(fs.readFileSync(res, 'utf8'));

let fail = 0;
const check = (c, msg) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${msg}`); if (!c) fail++; };
check(r.pieces >= 6 && r.pieces <= 12, `fracture: ${r.pieces} pieces (asked 12)`);
check(r.pieces_moved >= r.pieces / 2, `fracture: ${r.pieces_moved}/${r.pieces} pieces fell (keyframed rigid body)`);
check(!r.rigidbody_world, 'fracture: no rigid body world left in the file');
check(r.cloth_keys === 48, `cloth: ${r.cloth_keys} baked shape keys (2 s at 24 fps)`);
check(r.cloth_drop > 0.1, `cloth: drapes down ${r.cloth_drop.toFixed(2)} m`);
if (grains) {
  check(r.grain_frames === 24, `grains: ${r.grain_frames} baked frames`);
  check(r.grain_points > 500, `grains: ${r.grain_points} particles per frame`);
  // second export reuses the cache (no re-bake)
  const again = cli('blender', proj, '--blend', path.join(dir, 'out.blend'));
  check(/Grains: baked 0, reused 1/.test(again), 'grains: second export reuses the cache');
} else console.log('SKIP grains: no Taichi Python (MIND_MPM_PYTHON or ~/.cache/mind-mpm)');
check(!/FAILED|NOT BAKED/.test(r.report), 'report has no failed sims');
console.log(`\n${fail ? 'FAILED' : 'passed'} in ${((Date.now() - t0) / 1000).toFixed(0)} s. Files: ${dir}`);
process.exit(fail ? 1 : 0);
