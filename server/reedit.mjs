// Re-edit loop (docs/REEDIT.md): a note on one beat -> redesign that beat -> re-render its blockout ->
// re-v2v it (render --real, only that beat) -> swap its strip in edit.blend. Every other beat's files stay
// byte-identical, and the report proves it with sha256.
//
// Project folder (shared with render --beats, render --real and blendit edit):
//   project.json             notes are saved on the beat; project.prev.json is the version before a re-edit
//   beats/bNN.mp4            blockout per beat (render --beats)
//   real/real_bNN.mp4        real clip per beat + real/manifest.json (render --real)
//   real/cache/<key>.mp4     every real clip made, by render --real's cache key, so an undo is free
//   real/pending/bNN.json    dry run: the exact Kie request that would be sent, with its cost
//   real/reedit.json         beat states the current clips were made from, applied markers, note counts
//   edit.blend               Blender VSE edit (blendit edit): one strip per beat, named by beat id
//   reedit/report-*.md|json  what changed, what re-billed, sha256 before -> after
//
// Paid sending needs BLENDIT_SEND=1, approve (CLI --yes) and a Kie client; otherwise it is a dry run.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { normalizeProject } from '../src/core/model.js';
import { beatStates, planReedit, redesignBeat, beatForNote, notesFromMarkers, notesFromTab, noteCounts, reeditReport, beatFrames } from '../src/core/reedit.js';
import { beatCost } from '../src/core/real.js';
import { editTaskBody } from './kie.mjs';
import { realKeys, renderReal } from './real.mjs';
import { findBlender } from './paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'blender', 'reedit');

export const sha256 = (file) => (file && fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, j) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(j, null, 1)); };

export function layout(dir) {
  return {
    project: path.join(dir, 'project.json'),
    blockout: (id) => path.join(dir, 'beats', `${id}.mp4`),
    real: (id) => path.join(dir, 'real', `real_${id}.mp4`),
    manifest: path.join(dir, 'real', 'manifest.json'),
    cache: (key) => path.join(dir, 'real', 'cache', `${key}.mp4`),
    cacheDir: path.join(dir, 'real', 'cache'),
    pending: (id) => path.join(dir, 'real', 'pending', `${id}.json`),
    state: path.join(dir, 'real', 'reedit.json'),
    edit: path.join(dir, 'edit.blend'),
    reports: path.join(dir, 'reedit'),
  };
}

/** Run a BlendIt Blender script headless and return the JSON it prints after `tag`. */
export function runBlender(script, { blend = null, args = [], tag, blender = findBlender() } = {}) {
  if (!blender) throw new Error('Blender not found (install it or set BLENDER_PATH).');
  const argv = ['-b', ...(blend ? [blend] : []), '--factory-startup', '--python', path.join(SCRIPTS, script), ...(args.length ? ['--', ...args] : [])];
  const out = execFileSync(blender, argv, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60 * 1000 });
  const line = out.split('\n').find((l) => l.startsWith(tag + ' '));
  if (!line) throw new Error(`Blender ${script} printed no ${tag}:\n${out.slice(-800)}`);
  return JSON.parse(line.slice(tag.length + 1));
}

/** Notes left as timeline markers in edit.blend ("note: tighter"), minus the ones already applied. */
export function readVseNotes(dir, p, applied = []) {
  const L = layout(dir);
  if (!fs.existsSync(L.edit)) return { notes: [], vse: null };
  const vse = runBlender('vse_read.py', { blend: L.edit, tag: 'BLENDIT_VSE' });
  return { notes: notesFromMarkers(p, vse, new Set(applied)), vse };
}

/**
 * The re-edit. `notes`: [{ beat | t | frame, text, preset }]; notes typed in the Beats tab since the last
 * re-edit are picked up too, and `vse: true` also reads "note:" markers from edit.blend. `undo: true` puts
 * project.prev.json back first (the real clips come back from the cache, so it costs nothing).
 * `renderFn` (blockouts) and `client` (Kie) are injectable for tests.
 */
export async function reedit({
  dir, notes = [], vse = false, model = 'happywan/video', resolution = '1080P', continuity = true, width = 1280, look = 'grey',
  send = process.env.BLENDIT_SEND === '1', approve = false, maxUsd = null, client = null,
  renderFn = null, edit = true, undo = false, poll, log = () => {},
} = {}) {
  const L = layout(dir);
  resolution = String(resolution).toUpperCase();
  const prev = path.join(dir, 'project.prev.json');
  if (undo) {
    if (!fs.existsSync(prev)) throw new Error('Nothing to undo (no project.prev.json).');
    const cur = fs.readFileSync(L.project);
    fs.copyFileSync(prev, L.project);
    fs.writeFileSync(prev, cur); // undo twice = redo
    log('Restored the project from before the last re-edit.');
  }
  const p = normalizeProject(readJson(L.project, null) || (() => { throw new Error(`No project.json in ${dir}`); })());
  if (!(p.beats || []).length) throw new Error('This project has no beats. Run "blendit beats" first.');
  const extra = `${width}|${look}`;
  const realOpts = { model, resolution, continuity, width, look };
  const statesOf = (proj) => { const { keys } = realKeys(proj, realOpts); return beatStates(proj, { extra, keyFor: (b) => keys[b.id] }); };
  const state = readJson(L.state, null);
  const sameSettings = state && state.model === model && state.resolution === resolution && state.extra === extra && state.continuity === continuity;
  // What the clips on disk were made from. First run: the project as it is now.
  const before = sameSettings ? state.states : statesOf(p);
  const applied = sameSettings ? state.applied || [] : [];

  // 1. Notes -> beats: CLI, Beats tab (new since last time), VSE markers.
  const todo = notes.map((n) => {
    const b = beatForNote(p, n);
    if (!b) throw new Error(`No beat for note ${JSON.stringify(n)}. Beats: ${p.beats.map((x) => `${x.id} ${x.start}-${x.end}s`).join(', ')}`);
    return { beat: b.id, text: n.text || '', preset: n.preset || null };
  });
  if (sameSettings) for (const n of notesFromTab(p, state.noted || {})) if (!todo.some((x) => x.beat === n.beat)) todo.push(n);
  if (vse) for (const n of readVseNotes(dir, p, applied).notes) todo.push(n);

  // Every real clip render --real finished goes into the cache under its key, so undoing a note is free.
  const man = readJson(L.manifest, {}); man.beats = man.beats || {};
  fs.mkdirSync(L.cacheDir, { recursive: true });
  for (const b of p.beats) {
    const m = man.beats[b.id];
    if (m?.status === 'done' && m.key && fs.existsSync(L.real(b.id)) && !fs.existsSync(L.cache(m.key))) fs.copyFileSync(L.real(b.id), L.cache(m.key));
  }

  // 2. Hashes of every beat's files before anything moves.
  const files = {};
  for (const b of p.beats) files[b.id] = { blockout: [sha256(L.blockout(b.id))], real: [sha256(L.real(b.id))] };

  // 3. Redesign each noted beat (only its own shots move; shot timing is kept).
  for (const n of todo) {
    const r = redesignBeat(p, n.beat, { preset: n.preset, note: n.text, record: !n.tab });
    n.shots = r.shots;
    log(`${n.beat}: ${r.shots.map((s) => `${s.from || 'none'} -> ${s.to}`).join(', ')}${n.text ? `  ("${n.text}")` : ''}`);
  }
  if (todo.length) { fs.copyFileSync(L.project, prev); writeJson(L.project, p); }

  // 4. Plan: which beats re-render, which re-v2v, which re-bill.
  const after = statesOf(p);
  const cached = new Set(fs.readdirSync(L.cacheDir).filter((f) => f.endsWith('.mp4')).map((f) => f.slice(0, -4)));
  const plan = planReedit(before, after, { cached, model, resolution });
  const missingBlockout = p.beats.filter((b) => !fs.existsSync(L.blockout(b.id))).map((b) => b.id);
  const rerender = [...new Set([...plan.rerender, ...missingBlockout])];

  // 5. Re-render only those blockouts.
  if (rerender.length && renderFn !== false) {
    const render = renderFn || (await import('./render.mjs')).renderBeats;
    log(`Rendering blockout for ${rerender.join(', ')} ...`);
    await render({ project: p, outDir: dir, only: missingBlockout.length === p.beats.length ? null : rerender, force: true, width, look });
  }

  // 6. v2v: from the cache, through render --real (paid, only these beats), or a dry run.
  const sent = [], dryRun = [], byId = new Map(after.map((s) => [s.id, s]));
  const fromCache = plan.beats.filter((x) => x.rev2v && x.fromCache).map((x) => x.id);
  for (const id of fromCache) {
    const key = byId.get(id).v2vKey;
    fs.copyFileSync(L.cache(key), L.real(id));
    man.beats[id] = { ...(man.beats[id] || {}), key, status: 'done', file: `real/real_${id}.mp4`, model, resolution, fromReeditCache: true, doneAt: new Date().toISOString() };
    log(`  ${id}: real clip from cache (no charge)`);
  }
  if (fromCache.length) writeJson(L.manifest, man);
  const toSend = plan.beats.filter((x) => x.rev2v && !x.fromCache).map((x) => x.id);
  let gate = null;
  if (toSend.length) {
    gate = !send ? 'dry run: BLENDIT_SEND is not 1' : !approve ? 'not approved (add --yes)' : !client ? 'no Kie client' : maxUsd !== null && plan.usd > maxUsd ? `cost $${plan.usd} is over --max-usd ${maxUsd}` : null;
    if (!gate) {
      log(`  sending ${toSend.join(', ')} to Kie (~${plan.credits} credits, $${plan.usd.toFixed(2)}) ...`);
      const res = await renderReal({ project: p, outDir: dir, only: toSend, send: true, client, renderBlockout: async () => {}, poll, log: (m) => log('  ' + m), ...realOpts });
      sent.push(...res.sent, ...res.resumed);
      const m2 = readJson(L.manifest, {});
      for (const id of toSend) {
        const k = byId.get(id).v2vKey;
        if (m2.beats?.[id]?.key === k && fs.existsSync(L.real(id))) { fs.copyFileSync(L.real(id), L.cache(k)); fs.rmSync(L.pending(id), { force: true }); }
      }
    } else {
      const { prompts } = realKeys(p, realOpts);
      for (const id of toSend) {
        const b = p.beats.find((x) => x.id === id);
        // The stale real clip leaves the edit (a finished one is already in the cache under its own key).
        fs.rmSync(L.real(id), { force: true });
        writeJson(L.pending(id), { beat: id, key: byId.get(id).v2vKey, why: gate, estimate: beatCost(b, { model, resolution }), body: editTaskBody({ model, prompt: prompts[id], videoUrl: `<upload of beats/${id}.mp4>`, resolution }) });
        dryRun.push(id);
      }
    }
  }

  // 7. Swap the changed beats' strips in edit.blend (real clip if there is one, else the new blockout).
  let strips = [];
  const changed = [...new Set([...rerender, ...plan.rev2v])];
  if (edit && !fs.existsSync(L.edit)) {
    const { buildEdit } = await import('./edit.mjs');
    const r = await buildEdit({ projectFile: L.project, render: false, pull: false, log });
    log(`edit.blend created with ${r.blender.strips.length} strips`);
  } else if (edit && changed.length) {
    const rel = (f) => path.relative(dir, f).split(path.sep).join('/');
    const swap = changed.map((id) => {
      const real = fs.existsSync(L.real(id));
      const file = real ? L.real(id) : L.blockout(id);
      const b = p.beats.find((x) => x.id === id); b.clip = rel(file);
      return { id, path: file, clip: rel(file), kind: real ? 'real' : 'blockout', ...beatFrames(p, b) };
    });
    writeJson(L.project, p);
    const jobFile = path.join(dir, 'real', 'swap-job.json');
    writeJson(jobFile, { blend: L.edit, swap, done_markers: todo.filter((n) => n.marker).map((n) => n.marker) });
    strips = runBlender('vse_swap.py', { blend: L.edit, args: [jobFile], tag: 'BLENDIT_SWAP' }).swapped;
    log(`edit.blend: swapped ${strips.map((s) => s.id).join(', ') || 'nothing'}`);
  }

  // 8. Proof and state.
  for (const b of p.beats) { files[b.id].blockout.push(sha256(L.blockout(b.id))); files[b.id].real.push(sha256(L.real(b.id))); }
  const report = reeditReport({ plan, notes: todo, files, sent, dryRun, strips, model, resolution, gate });
  writeJson(L.state, { model, resolution, extra, continuity, states: after, noted: noteCounts(p), applied: [...applied, ...todo.filter((n) => n.sig).map((n) => n.sig)], at: new Date().toISOString() });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  fs.mkdirSync(L.reports, { recursive: true });
  const reportFile = path.join(L.reports, `report-${stamp}.md`);
  fs.writeFileSync(reportFile, report.markdown);
  writeJson(reportFile.replace(/\.md$/, '.json'), { plan, notes: todo, files, sent, dryRun, gate, strips, model, resolution, identical: report.identical, untouched: report.untouched, ok: report.ok });
  return { plan, notes: todo, report, reportFile, files, sent, dryRun, gate, strips, rerendered: rerender };
}
