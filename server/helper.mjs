#!/usr/bin/env node
// BlendIt local helper. Binds to 127.0.0.1 only.
// Serves the editor, saves/loads projects, encodes MP4s with ffmpeg, runs Blender, and (only when
// BLENDIT_SEND=1) forwards a generate request to Kie.ai. Default is a dry run: no paid calls.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findFfmpeg, findBlender, findChrome } from './paths.mjs';
import { estimateCost } from '../src/core/describe.js';
import { blenderScript } from '../src/core/blender.js';
import { normalizeProject } from '../src/core/model.js';
import { KIE, kieRequest, kieUpload, kieCreate, parseRecord, kieKey } from './kie.mjs';
import { simObjects } from '../src/core/sims.js';
import { bakeSims } from './sims.mjs';
import { addonsByStage, installCommand, parseCheckOutput, packSummary } from '../src/core/addons.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.join(ROOT, 'web-dist');
const ADDONS = path.join(ROOT, 'blender', 'addons');
const ADDON_STATUS = path.join(ROOT, '.cache', 'addons-status.json');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
let addonCheck = null; // one Blender check at a time
const editJobs = new Set(); // one edit job per project at a time
function runAddonCheck() {
  if (addonCheck) return addonCheck;
  const bl = findBlender();
  if (!bl) return Promise.resolve({ error: 'Blender not found' });
  addonCheck = new Promise((resolve) => {
    let out = '';
    const pr = spawn(bl, ['-b', '--python', path.join(ADDONS, 'check_pack.py'), '--', '--pack', path.join(ADDONS, 'pack.json')], { stdio: ['ignore', 'pipe', 'ignore'] });
    pr.stdout.on('data', (d) => { out += d; });
    pr.on('close', () => {
      const st = parseCheckOutput(out);
      if (st) { fs.mkdirSync(path.dirname(ADDON_STATUS), { recursive: true }); fs.writeFileSync(ADDON_STATUS, JSON.stringify({ ...st, checked: new Date().toISOString() }, null, 1)); }
      addonCheck = null;
      resolve(st ? { ...st, checked: new Date().toISOString() } : { error: 'Blender did not report a pack status' });
    });
  });
  return addonCheck;
}
const PROJECTS = path.resolve(process.env.BLENDIT_PROJECTS || path.join(ROOT, 'projects'));
const EXAMPLES = path.join(ROOT, 'examples');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8', '.py': 'text/x-python; charset=utf-8', '.blend': 'application/octet-stream', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };
const EXPORT_OK = /^(sheet\.json|prompt\.txt|frames\.png|export_scene\.py|project\.json|[a-z0-9_-]{1,40}\.(png|txt|json|py))$/i;
const NAME_OK = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

const sendEnabled = () => process.env.BLENDIT_SEND === '1';

function json(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(b); }
function readBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > limit) { reject(new Error('Body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function safeJoin(base, rel) {
  const p = path.resolve(base, '.' + path.sep + rel);
  if (p !== base && !p.startsWith(base + path.sep)) return null;
  return p;
}
function serveFile(res, file, req) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    const range = req?.headers.range;
    if (range && type === 'video/mp4') {
      const m = /bytes=(\d*)-(\d*)/.exec(range); const start = m[1] ? +m[1] : 0; const end = m[2] ? +m[2] : st.size - 1;
      res.writeHead(206, { 'content-type': type, 'content-range': `bytes ${start}-${end}/${st.size}`, 'accept-ranges': 'bytes', 'content-length': end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { 'content-type': type, 'content-length': st.size, 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}
function projectDir(name) { if (!NAME_OK.test(name)) throw Object.assign(new Error('Bad project name'), { code: 400 }); return path.join(PROJECTS, name); }

// ---------------- render jobs (browser posts JPEG frames, ffmpeg encodes) ----------------
const jobs = new Map();
function startEncode({ out, fps }) {
  const ff = findFfmpeg();
  if (!ff) throw Object.assign(new Error('ffmpeg not found. Install it (brew install ffmpeg) or set FFMPEG_PATH.'), { code: 501 });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const proc = spawn(ff, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  proc.stderr.on('data', (d) => { err += d; });
  const done = new Promise((resolve, reject) => proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg failed (${code}): ${err.slice(-400)}`)))));
  proc.stdin.on('error', () => {});
  return { proc, done, frames: 0, out };
}
function writeFrame(job, buf) { return new Promise((resolve) => { job.frames++; if (!job.proc.stdin.write(buf)) job.proc.stdin.once('drain', resolve); else resolve(); }); }

// ---------------- temp projects for headless rendering ----------------
const temp = new Map();
export function registerTemp(project) { const id = crypto.randomBytes(6).toString('hex'); temp.set(id, project); return `/api/temp/${id}`; }

// Generate (Kie.ai HappyWan): request shapes and parsing live in ./kie.mjs.

// ---------------- router ----------------
async function handle(req, res, opts) {
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = decodeURIComponent(u.pathname);
  const m = req.method;

  if (p === '/api/health') {
    return json(res, 200, { ok: true, app: 'blendit', version: VERSION, projects: PROJECTS, tools: { ffmpeg: !!findFfmpeg(), blender: !!findBlender(), chrome: !!findChrome() }, generate: { send: sendEnabled(), keyPresent: !!kieKey(), endpoint: `${KIE}/api/v1/jobs/createTask` } });
  }
  if (p.startsWith('/api/temp/') && m === 'GET') { const t = temp.get(p.slice(10)); return t ? json(res, 200, t) : json(res, 404, { error: 'gone' }); }
  if (p === '/api/projects' && m === 'GET') {
    fs.mkdirSync(PROJECTS, { recursive: true });
    const list = fs.readdirSync(PROJECTS).filter((n) => NAME_OK.test(n) && fs.existsSync(path.join(PROJECTS, n, 'project.json'))).map((n) => {
      const f = path.join(PROJECTS, n, 'project.json'); let title = n; try { title = JSON.parse(fs.readFileSync(f, 'utf8')).title || n; } catch {}
      return { name: n, title, modified: fs.statSync(f).mtimeMs };
    }).sort((a, b) => b.modified - a.modified);
    return json(res, 200, { projects: list });
  }
  let mm;
  if ((mm = /^\/api\/projects\/([^/]+)$/.exec(p))) {
    const dir = projectDir(mm[1]); const f = path.join(dir, 'project.json');
    if (m === 'GET') return fs.existsSync(f) ? serveFile(res, f, req) : json(res, 404, { error: 'No such project' });
    if (m === 'PUT') {
      const body = JSON.parse((await readBody(req, 32 * 1024 * 1024)).toString('utf8'));
      if (!body || !Array.isArray(body.objects) || !body.camera) return json(res, 400, { error: 'Not a project' });
      fs.mkdirSync(dir, { recursive: true });
      const text = JSON.stringify(body, null, 1);
      fs.writeFileSync(f + '.tmp', text); fs.renameSync(f + '.tmp', f);
      if (!u.searchParams.get('autosave')) {
        const hd = path.join(dir, 'history'); fs.mkdirSync(hd, { recursive: true });
        fs.writeFileSync(path.join(hd, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`), text);
        const old = fs.readdirSync(hd).sort(); while (old.length > 30) fs.unlinkSync(path.join(hd, old.shift()));
      }
      return json(res, 200, { ok: true, path: path.relative(ROOT, f) });
    }
  }
  if ((mm = /^\/api\/export\/([^/]+)\/([^/]+)$/.exec(p)) && m === 'POST') {
    const dir = projectDir(mm[1]); if (!EXPORT_OK.test(mm[2])) return json(res, 400, { error: 'Bad file name' });
    fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, mm[2]);
    fs.writeFileSync(f, await readBody(req));
    return json(res, 200, { ok: true, path: path.relative(ROOT, f), url: `/files/${mm[1]}/${mm[2]}` });
  }
  if (p === '/api/render/start' && m === 'POST') {
    const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const name = NAME_OK.test(b.name || '') ? b.name : 'untitled';
    const file = b.file && /^[a-z0-9_-]{1,40}\.mp4$/i.test(b.file) ? b.file : 'blockout.mp4';
    const out = path.join(projectDir(name), file);
    const id = crypto.randomBytes(6).toString('hex');
    jobs.set(id, { ...startEncode({ out, fps: Math.max(1, Math.min(60, +b.fps || 24)) }), name, file });
    return json(res, 200, { job: id });
  }
  if ((mm = /^\/api\/render\/([a-f0-9]+)\/(frame|finish)$/.exec(p)) && m === 'POST') {
    const job = jobs.get(mm[1]); if (!job) return json(res, 404, { error: 'No such job' });
    if (mm[2] === 'frame') { await writeFrame(job, await readBody(req, 16 * 1024 * 1024)); return json(res, 200, { ok: true, frames: job.frames }); }
    job.proc.stdin.end(); await job.done; jobs.delete(mm[1]);
    return json(res, 200, { ok: true, frames: job.frames, file: job.out, path: path.relative(ROOT, job.out), url: `/files/${job.name}/${job.file}` });
  }
  if (p === '/api/blender' && m === 'POST') {
    const b = JSON.parse((await readBody(req)).toString('utf8'));
    const proj = normalizeProject(b.project); const name = NAME_OK.test(proj.name || '') ? proj.name : 'untitled';
    const dir = projectDir(name); fs.mkdirSync(dir, { recursive: true });
    // Sims: grains bake with mpm_grains first (cached per fingerprint); fracture and cloth bake inside Blender.
    let sims = null;
    if (simObjects(proj).length) {
      const r = await bakeSims(proj, dir, { log: (l) => console.log(`[sims] ${l}`) });
      sims = { caches: r.caches, baked: r.baked, reused: r.reused, skipped: r.skipped, report: [] };
    }
    const py = path.join(dir, 'export_scene.py'); fs.writeFileSync(py, blenderScript(proj, { simCaches: sims?.caches || {} }));
    const bl = findBlender(); if (!bl) return json(res, 200, { ok: true, script: path.relative(ROOT, py), blend: null, note: 'Blender not found; run the script inside Blender.' });
    const out = path.join(dir, `${name}.blend`);
    // No --factory-startup when there are sims: the user's enabled extensions (Cell Fracture) take part in the bake.
    const blArgs = [...(sims ? [] : ['--factory-startup']), '-b', '--python', py, '--', out];
    let log = '';
    await new Promise((resolve, reject) => { const pr = spawn(bl, blArgs, { stdio: ['ignore', 'pipe', 'pipe'] }); pr.stdout.on('data', (d) => { log += d; }); pr.stderr.on('data', () => {}); pr.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`Blender exited ${c}`)))); });
    if (sims) sims.report = log.split('\n').filter((l) => l.startsWith('BlendIt: sim ')).map((l) => l.slice(13));
    return json(res, 200, { ok: true, script: path.relative(ROOT, py), blend: path.relative(ROOT, out), ...(sims ? { sims: { baked: sims.baked, reused: sims.reused, skipped: sims.skipped, report: sims.report } } : {}) });
  }
  if ((mm = /^\/api\/edit\/([^/]+)$/.exec(p))) {
    // Edit stage: GET = clip per beat for the Real lane; POST {action: build|pull|export} runs it (trims come in through the normal project save).
    const name = mm[1]; const dir = projectDir(name); const file = path.join(dir, 'project.json');
    const { editStatus, buildEdit, pullEdit, exportEdit } = await import('./edit.mjs');
    if (m === 'GET') { const st = editStatus({ dir, name }); return st ? json(res, 200, st) : json(res, 404, { error: 'Save the project first' }); }
    if (m !== 'POST') return json(res, 405, { error: 'GET or POST' });
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Save the project first' });
    const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    if (editJobs.has(name)) return json(res, 409, { error: 'An edit job is already running for this project' });
    editJobs.add(name);
    try {
      const log = []; const note = (x) => log.push(x);
      let out;
      if (b.action === 'pull') { const r = pullEdit({ projectFile: file }); out = { changes: r.changes, beats: r.project.beats }; }
      else if (b.action === 'export') { const r = exportEdit({ projectFile: file, engine: b.fast ? 'ffmpeg' : 'blender', log: note }); out = { ...r, out: path.relative(ROOT, r.out), url: `/files/${name}/edit/final.mp4` }; }
      else if (!b.action || b.action === 'build') {
        const music = b.music && typeof b.music === 'string' ? safeJoin(dir, b.music) : undefined;
        const r = await buildEdit({ projectFile: file, music: music || undefined, bpm: b.bpm, render: b.render !== false, pull: b.pull !== false, log: note });
        out = { blend: path.relative(ROOT, r.blend), blender: r.blender, pulled: r.pulled, beats: r.project.beats, edit: r.project.edit, seconds: r.plan.seconds };
      } else return json(res, 400, { error: 'action must be build, pull or export' });
      return json(res, 200, { ok: true, log, ...out, status: editStatus({ dir, name }) });
    } catch (e) { return json(res, 500, { error: e.message }); } finally { editJobs.delete(name); }
  }
  if (p === '/api/addons' && m === 'GET') {
    const pack = readJson(path.join(ADDONS, 'pack.json')); if (!pack) return json(res, 500, { error: 'blender/addons/pack.json missing' });
    const status = readJson(ADDON_STATUS);
    return json(res, 200, { summary: packSummary(pack, status), stages: addonsByStage(pack, status), paid: pack.paid_flagged || [], skipped: pack.skipped || [], status: status ? { blender: status.blender, enabled: status.enabled, total: status.total, ok: status.ok, checked: status.checked } : null, install: installCommand({ script: path.join(ADDONS, 'install_pack.py') }), blender: !!findBlender() });
  }
  if (p === '/api/addons/check' && m === 'POST') {
    const st = await runAddonCheck();
    return json(res, st.error ? 500 : 200, st.error ? st : { ok: st.ok, enabled: st.enabled, total: st.total, blender: st.blender, checked: st.checked });
  }
  if (p === '/api/generate/estimate') {
    const q = Object.fromEntries(u.searchParams); return json(res, 200, estimateCost({ model: q.model, resolution: q.resolution || '480P', seconds: +q.seconds || 10, refSeconds: +(q.refSeconds ?? q.seconds) || 0 }));
  }
  if (p === '/api/generate' && m === 'POST') {
    const b = JSON.parse((await readBody(req)).toString('utf8'));
    const est = estimateCost({ model: b.model, resolution: b.resolution || '480P', seconds: b.seconds || 10, refSeconds: b.seconds || 10 });
    const request = kieRequest({ ...b });
    if (b.dryRun || !sendEnabled()) return json(res, 200, { dryRun: true, reason: sendEnabled() ? 'dry run requested' : 'BLENDIT_SEND is not 1, so no paid call was made', estimate: est, request });
    const key = kieKey(); if (!key) return json(res, 400, { error: 'No Kie key: set KIE_API_KEY or add Keychain item blendit-kie' });
    if (!b.video || !fs.existsSync(b.video) || !path.resolve(b.video).startsWith(PROJECTS)) return json(res, 400, { error: 'Render the blockout MP4 first' });
    let videoUrl;
    // Kie overwrites same-name files under one upload path, so every upload gets a unique name.
    const upName = `${NAME_OK.test(b.name || '') ? b.name : 'blockout'}-${crypto.randomBytes(4).toString('hex')}.mp4`;
    try { videoUrl = await kieUpload(fetch, { bytes: fs.readFileSync(b.video), name: upName, key }); } catch (e) { return json(res, 502, { dryRun: false, estimate: est, error: e.message }); }
    const out = await kieCreate(fetch, { request: kieRequest({ ...b, videoUrl }), key });
    return json(res, out.ok ? 200 : 502, { dryRun: false, estimate: est, status: out.status, taskId: out.taskId, error: out.error, response: out.response });
  }
  if ((mm = /^\/api\/generate\/([A-Za-z0-9_-]+)$/.exec(p)) && m === 'GET') {
    if (!sendEnabled()) return json(res, 200, { dryRun: true, note: 'Polling is off in dry-run mode.' });
    const key = kieKey(); if (!key) return json(res, 400, { error: 'No Kie key' });
    const r = await fetch(`${KIE}/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(mm[1])}`, { headers: { authorization: `Bearer ${key}` } });
    const j = await r.json().catch(() => ({}));
    return json(res, r.status, { ...parseRecord(j), response: j });
  }
  if (p.startsWith('/api/')) return json(res, 404, { error: 'Unknown route' });

  // static
  if (p.startsWith('/files/')) { const f = safeJoin(PROJECTS, p.slice(7)); return f ? serveFile(res, f, req) : json(res, 403, { error: 'no' }); }
  if (p.startsWith('/examples/')) { const f = safeJoin(EXAMPLES, p.slice(10)); return f ? serveFile(res, f, req) : json(res, 403, { error: 'no' }); }
  if (opts.dev) { res.writeHead(302, { location: `http://127.0.0.1:5831${req.url}` }); return res.end(); }
  if (!fs.existsSync(path.join(WEB, 'index.html'))) { res.writeHead(503, { 'content-type': 'text/plain' }); return res.end('Editor not built yet. Run: npm start (it builds first) or npm run build.'); }
  const f = safeJoin(WEB, p === '/' ? 'index.html' : p.slice(1));
  if (f && fs.existsSync(f) && fs.statSync(f).isFile()) return serveFile(res, f, req);
  return serveFile(res, path.join(WEB, 'index.html'), req);
}

export function startServer({ port = +(process.env.BLENDIT_PORT || 5830), dev = false, quiet = false } = {}) {
  const server = http.createServer(async (req, res) => {
    // DNS-rebinding guard: only answer to loopback host names.
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) { res.writeHead(403); return res.end('Forbidden host'); }
    try { await handle(req, res, { dev }); } catch (e) { if (!res.headersSent) json(res, e.code && e.code >= 400 && e.code < 600 ? e.code : 500, { error: e.message }); else res.end(); }
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      if (!quiet) {
        console.log(`\n  BlendIt ${VERSION}  ->  http://127.0.0.1:${actual}/${dev ? '  (dev: editor on :5831)' : ''}`);
        console.log(`  projects: ${PROJECTS}`);
        console.log(`  ffmpeg: ${findFfmpeg() ? 'yes' : 'no'} · blender: ${findBlender() ? 'yes' : 'no'} · chrome: ${findChrome() ? 'yes' : 'no'} · generate: ${sendEnabled() ? 'PAID SENDING ON' : 'dry run'}\n`);
      }
      resolve({ server, port: actual });
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const dev = process.argv.includes('--dev');
  if (dev) {
    const vite = spawn(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js')], { cwd: ROOT, stdio: 'inherit' });
    process.on('exit', () => vite.kill());
  }
  startServer({ dev }).catch((e) => { console.error(e.code === 'EADDRINUSE' ? `Port in use. Try: BLENDIT_PORT=5840 npm start` : e.message); process.exit(1); });
}
