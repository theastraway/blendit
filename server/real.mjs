// render --real: turn each beat's blockout clip into real footage with a HappyWan edit task, one Kie task
// per beat, then join the beats into <out>/real.mp4.
//
//   blockout beats/bNN.mp4 ─► (pad to 2 s if short) ─► upload ─► HappyWan edit ─► real/raw/bNN.mp4
//                                         ▲ Image1 = last frame of the previous beat's real clip
//   ─► real/real_bNN.mp4 (trimmed to the beat, same size and fps for every beat) ─► real.mp4
//
// Cache: real/manifest.json keeps, per beat, a key made of the beat fingerprint + prompt + model +
// resolution. A beat whose key did not change is never sent again. A task that was created but not
// finished is stored as "pending" and resumed on the next run, so a crash never pays twice.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { normalizeProject } from '../src/core/model.js';
import { beatPrompt, realMaterial, realMaterialV1, realPlan, MIN_REF_SECONDS } from '../src/core/real.js';
import { editTaskBody, waitTask } from './kie.mjs';
import { findFfmpeg } from './paths.mjs';

const r2 = (x) => Math.round(x * 100) / 100;

function ff(args) {
  const bin = findFfmpeg(); if (!bin) throw new Error('ffmpeg not found (brew install ffmpeg or set FFMPEG_PATH).');
  return execFileSync(bin, ['-y', '-loglevel', 'error', ...args], { encoding: 'utf8', maxBuffer: 16 << 20 });
}

/** Output frame size for a resolution and aspect, e.g. 480P + 16:9 -> 854x480 (even numbers). */
export function frameSize(resolution, aspect = '16:9') {
  const h = { '480P': 480, '720P': 720, '1080P': 1080 }[String(resolution).toUpperCase()] || 480;
  const [aw, ah] = String(aspect).split(':').map(Number);
  const ratio = aw > 0 && ah > 0 ? aw / ah : 16 / 9;
  const even = (x) => Math.max(2, Math.round(x / 2) * 2);
  return ratio >= 1 ? { w: even(h * ratio), h } : { w: h, h: even(h / ratio) };
}

/** Hold the last frame so a short clip reaches `seconds` (HappyWan needs 2 s of reference video). */
export function padClip(src, out, seconds) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  ff(['-i', src, '-vf', `tpad=stop_mode=clone:stop_duration=${seconds}`, '-t', String(seconds), '-an', '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
  return out;
}

export function lastFrame(src, out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  ff(['-sseof', '-0.25', '-i', src, '-update', '1', '-frames:v', '1', out]);
  if (!fs.existsSync(out)) ff(['-i', src, '-vf', 'reverse', '-frames:v', '1', out]);
  return out;
}

/** Trim/extend a clip to exactly `seconds` at `fps`, letterboxed into w x h, no audio, H.264. */
export function normalizeClip(src, out, { seconds, fps, w, h }) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const vf = `fps=${fps},scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,tpad=stop_mode=clone:stop_duration=${seconds}`;
  ff(['-i', src, '-vf', vf, '-t', String(seconds), '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
  return out;
}

export function joinClips(files, out) {
  const list = out.replace(/\.mp4$/, '.concat.txt');
  fs.writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out]);
  return out;
}

export function cacheKey(material) { return crypto.createHash('sha256').update(material).digest('hex').slice(0, 20); }

/** Per beat: the prompt render --real sends, its cache key, and the v1 key (still accepted as cached). */
export function realKeys(p, { model = 'happywan/video', resolution = '1080P', continuity = true, width = 1280, look = 'grey' } = {}) {
  const prompts = {}, keys = {}, legacyKeys = {};
  resolution = String(resolution).toUpperCase();
  (p.beats || []).forEach((b, i) => {
    prompts[b.id] = beatPrompt(p, b, { continuity: continuity && i > 0 });
    const m = { model, resolution, prompt: prompts[b.id], width, look };
    keys[b.id] = cacheKey(realMaterial(p, b, m));
    legacyKeys[b.id] = cacheKey(realMaterialV1(p, b, m));
  });
  return { prompts, keys, legacyKeys };
}

function readManifest(file) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}

/**
 * Plan (and, with send=true, run) the per-beat v2v pass.
 * - client: a Kie client (server/kie.mjs kieClient) or a fake in tests. Not needed for a plan.
 * - renderBlockout({ p, outDir, width, look }): makes beats/bNN.mp4 (default: renderBeats, which reuses
 *   unchanged beats for free).
 * Returns { plan, sent: [ids], resumed: [ids], cached: [ids], out, files, billed }.
 */
export async function renderReal({
  projectFile, project, outDir, model = 'happywan/video', resolution = '1080P', only = null, force = false,
  continuity = true, send = false, client = null, width = 1280, look = 'grey', renderBlockout = null,
  poll = {}, log = () => {},
} = {}) {
  const p = normalizeProject(project || JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  outDir = path.resolve(outDir || path.dirname(projectFile));
  if (!p.beats?.length) throw new Error('This project has no beats. Run "blendit beats" on a transcript first.');
  resolution = String(resolution).toUpperCase();
  const dir = path.join(outDir, 'real');
  const manFile = path.join(dir, 'manifest.json');
  const man = readManifest(manFile);
  man.beats = man.beats || {};
  const fileFor = (b) => path.join(dir, `real_${b.id}.mp4`);
  const { prompts, keys, legacyKeys } = realKeys(p, { model, resolution, continuity, width, look });
  const plan = realPlan(p, { manifest: man.beats, keys, legacyKeys, only, force, model, resolution, exists: fs.existsSync, fileFor });
  const tooLong = plan.rows.filter((r) => r.tooLong);
  if (tooLong.length) throw new Error(`Beats over 45 s cannot be sent: ${tooLong.map((r) => r.id).join(', ')}. Split them.`);
  const result = { plan, prompts, sent: [], resumed: [], cached: plan.rows.filter((r) => r.action === 'cached').map((r) => r.id), billed: 0, out: path.join(outDir, 'real.mp4'), files: [] };
  if (!send) return result;
  if (!client && (plan.send || plan.resume)) throw new Error('No Kie client.');

  // Balance check (free) before spending anything.
  if (plan.send && client.credit) {
    const bal = await client.credit().catch(() => null);
    const n = typeof bal === 'number' ? bal : Number(bal?.credit ?? bal?.credits ?? bal?.balance);
    if (Number.isFinite(n) && n < plan.credits) throw new Error(`Kie balance is ${n} credits; this pass needs about ${plan.credits}. Top up first.`);
    result.balanceBefore = Number.isFinite(n) ? n : null;
  }

  // Blockout clips for every beat (free, local; unchanged beats are reused by renderBeats).
  const work = plan.rows.filter((r) => r.action === 'send' || r.action === 'resume');
  if (work.length) {
    if (renderBlockout) await renderBlockout({ p, outDir, width, look });
    else { const { renderBeats } = await import('./render.mjs'); await renderBeats({ project: p, outDir, width, look }); }
  }
  const size = frameSize(resolution, p.aspect);
  const save = () => { fs.mkdirSync(dir, { recursive: true }); man.model = model; man.resolution = resolution; fs.writeFileSync(manFile, JSON.stringify(man, null, 1)); };

  for (let i = 0; i < plan.rows.length; i++) {
    const row = plan.rows[i]; const b = row.beat;
    if (row.action !== 'send' && row.action !== 'resume') continue;
    const len = r2(b.end - b.start);
    let taskId = row.action === 'resume' ? man.beats[b.id].taskId : null;
    if (!taskId) {
      const blockout = path.join(outDir, 'beats', `${b.id}.mp4`);
      if (!fs.existsSync(blockout)) throw new Error(`No blockout clip for ${b.id} (${blockout}).`);
      const ref = len < MIN_REF_SECONDS ? padClip(blockout, path.join(dir, 'ref', `${b.id}.mp4`), MIN_REF_SECONDS) : blockout;
      const videoUrl = await client.upload(ref);
      const imageUrls = [];
      const prev = i > 0 ? plan.rows[i - 1] : null;
      if (continuity && prev && fs.existsSync(fileFor(prev.beat))) imageUrls.push(await client.upload(lastFrame(fileFor(prev.beat), path.join(dir, 'frames', `${prev.id}_last.png`))));
      const prompt = imageUrls.length ? prompts[b.id] : beatPrompt(p, b, { continuity: false });
      taskId = await client.createTask(editTaskBody({ model, prompt, videoUrl, imageUrls, resolution }));
      man.beats[b.id] = { key: row.key, status: 'pending', taskId, model, resolution, seconds: row.seconds, estimate: row.credits, continuity: imageUrls.length > 0, at: new Date().toISOString() };
      save();
      result.sent.push(b.id); result.billed = r2(result.billed + row.credits);
      log(`${b.id}  sent task ${taskId} (~${row.credits} credits)`);
    } else { result.resumed.push(b.id); log(`${b.id}  resuming task ${taskId} (already paid)`); }
    let done;
    try { done = await waitTask(client, taskId, { ...poll, onState: (s) => log(`${b.id}  ${s.state}`) }); } catch (e) {
      if (e.failed) { man.beats[b.id] = { ...man.beats[b.id], status: 'failed', error: e.message }; save(); }
      throw e;
    }
    const raw = path.join(dir, 'raw', `${b.id}.mp4`);
    await client.download(done.url, raw);
    normalizeClip(raw, fileFor(b), { seconds: len, fps: p.fps, ...size });
    man.beats[b.id] = { ...man.beats[b.id], status: 'done', url: done.url, credits: done.credits ?? man.beats[b.id].estimate, file: path.relative(outDir, fileFor(b)), doneAt: new Date().toISOString() };
    save();
  }

  // Join: real clip where we have one, else the blockout clip (so the cut is always full length).
  const files = [], missing = [];
  for (const row of plan.rows) {
    const b = row.beat; const len = r2(b.end - b.start);
    if (fs.existsSync(fileFor(b)) && man.beats[b.id]?.status === 'done') { files.push(fileFor(b)); continue; }
    const blockout = path.join(outDir, 'beats', `${b.id}.mp4`);
    if (!fs.existsSync(blockout)) { missing.push(b.id); continue; }
    files.push(normalizeClip(blockout, path.join(dir, 'fill', `${b.id}.mp4`), { seconds: len, fps: p.fps, ...size }));
    missing.push(`${b.id} (blockout)`);
  }
  if (files.length) joinClips(files, result.out);
  result.files = files; result.fill = missing;
  return result;
}
