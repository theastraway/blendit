// Bake grains sims (sand, snow, jello, mud, water) with blender/addons/mpm_grains.py before the Blender export.
// Fracture and cloth bake inside Blender itself (see src/core/blender_sims.js), so they need nothing here.
// Caches live in <project dir>/sims/<fingerprint>/ and are reused while the physics settings are unchanged.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mpmArgs, normalizeSim, simFingerprint, simFrames, simObjects } from '../src/core/sims.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MPM_SCRIPT = path.join(ROOT, 'blender', 'addons', 'mpm_grains.py');

// The Python with Taichi. Setup: uv venv -p 3.12 ~/.cache/mind-mpm && uv pip install -p ~/.cache/mind-mpm/bin/python taichi numpy
export function findMpmPython() {
  const c = [process.env.MIND_MPM_PYTHON, path.join(os.homedir(), '.cache', 'mind-mpm', 'bin', 'python')];
  return c.find((p) => p && fs.existsSync(p)) || null;
}

export function cacheDirFor(dir, sim, fps) {
  return path.join(dir, 'sims', simFingerprint(sim, fps));
}

export function cacheReady(cache, sim, fps) {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(cache, 'meta.json'), 'utf8'));
    return meta.frames === simFrames(sim, fps) && fs.existsSync(path.join(cache, `frame_${String(meta.frames).padStart(4, '0')}.npz`));
  } catch { return false; }
}

function run(cmd, args, onLine) {
  return new Promise((resolve, reject) => {
    const pr = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const take = (d) => { const s = d.toString(); tail = (tail + s).slice(-4000); s.split('\n').filter(Boolean).forEach((l) => onLine?.(l)); };
    pr.stdout.on('data', take); pr.stderr.on('data', take);
    pr.on('error', reject);
    pr.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`mpm_grains exited ${c}: ${tail.split('\n').slice(-4).join(' ')}`))));
  });
}

// Returns { caches: {objectId: dir}, baked: [ids], reused: [ids], skipped: [{id, why}] }.
export async function bakeSims(project, dir, { force = false, python = findMpmPython(), arch = process.env.MIND_MPM_ARCH || 'gpu', log = () => {} } = {}) {
  const fps = project.fps || 24;
  const out = { caches: {}, baked: [], reused: [], skipped: [] };
  for (const o of simObjects(project)) {
    const sim = normalizeSim(o.sim);
    if (sim.kind !== 'grains') continue;
    const cache = cacheDirFor(dir, sim, fps);
    if (!force && cacheReady(cache, sim, fps)) { out.caches[o.id] = cache; out.reused.push(o.id); continue; }
    if (!python) { out.skipped.push({ id: o.id, why: 'no Taichi Python (set MIND_MPM_PYTHON or create ~/.cache/mind-mpm, see docs/SIMS.md)' }); continue; }
    fs.rmSync(cache, { recursive: true, force: true });
    const t0 = Date.now();
    log(`baking ${o.name}: ${sim.material} ${sim.mpm}, ${simFrames(sim, fps)} frames`);
    await run(python, [MPM_SCRIPT, ...mpmArgs(sim, fps), '--arch', arch, '--out', cache], (l) => { if (/^frame /.test(l)) log(`  ${o.name} ${l}`); });
    if (!cacheReady(cache, sim, fps)) throw new Error(`mpm_grains did not write a full cache for ${o.name}`);
    log(`  ${o.name} baked in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    out.caches[o.id] = cache; out.baked.push(o.id);
  }
  return out;
}
