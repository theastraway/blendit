// Headless blockout render: starts the helper on a free port, opens the editor in render mode with
// system Chrome (puppeteer-core) and pipes JPEG frames into ffmpeg. Also makes the 12-frame sheet.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findChrome, findFfmpeg } from './paths.mjs';
import { startServer, registerTemp } from './helper.mjs';
import { normalizeProject } from '../src/core/model.js';
import { beatFrames, beatFrameHash } from '../src/core/reedit.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function openRenderPage({ project, look = 'grey' }) {
  if (!fs.existsSync(path.join(ROOT, 'web-dist', 'index.html'))) execFileSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { cwd: ROOT, stdio: 'inherit' });
  const chrome = findChrome();
  if (!chrome) throw new Error('Chrome/Chromium not found. Install Google Chrome or set CHROME_PATH.');
  const { default: puppeteer } = await import('puppeteer-core');
  const { server, port } = await startServer({ port: 0, quiet: true });
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--no-first-run', '--no-default-browser-check'] });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  const src = registerTemp(project);
  await page.goto(`http://127.0.0.1:${port}/?render=${encodeURIComponent(src)}&look=${look}`, { waitUntil: 'load' });
  await page.waitForFunction('window.__blenditReady === true && !!window.__blendit', { timeout: 30000 });
  // browser.close() can hang when the machine is very busy (seen at load 180, Dec 11 2026): give it 10 s,
  // then kill Chrome, so a finished render never stalls before the join.
  const close = async () => {
    const proc = browser.process();
    const done = await Promise.race([browser.close().then(() => true, () => false), new Promise((r) => setTimeout(() => r(false), 10000))]);
    if (!done && proc && proc.exitCode === null) { try { proc.kill('SIGKILL'); } catch {} }
    server.closeAllConnections?.();
    server.close();
  };
  return { page, close, port };
}

// Encode frames [f0, f1) of an open render page to an MP4.
async function encodeRange(page, { out, f0, f1, fps, width, onProgress }) {
  const ff = findFfmpeg(); if (!ff) throw new Error('ffmpeg not found (brew install ffmpeg or set FFMPEG_PATH).');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const proc = spawn(ff, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = ''; proc.stderr.on('data', (d) => { err += d; });
  const done = new Promise((res, rej) => proc.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg failed: ${err.slice(-300)}`)))));
  for (let i = f0; i < f1; i++) {
    const url = await page.evaluate((t, w) => window.__blendit.frame(t, w), i / fps, width);
    const buf = Buffer.from(url.split(',')[1], 'base64');
    if (!proc.stdin.write(buf)) await new Promise((r) => proc.stdin.once('drain', r));
    if (onProgress && (i - f0) % 24 === 0) onProgress(i - f0, f1 - f0);
  }
  proc.stdin.end(); await done;
  return f1 - f0;
}

/**
 * Render every beat as its own clip in <outDir>/beats/, reusing clips whose beat did not change
 * (fingerprint in beats/manifest.json), then join them into <outDir>/blockout.mp4.
 * `only` limits the render to some beat ids (the others are reused as they are).
 */
export async function renderBeats({ projectFile, project, outDir, only = null, width = 1280, look = 'grey', force = false, onBeat } = {}) {
  const p = normalizeProject(project || JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  const beats = p.beats || [];
  if (!beats.length) throw new Error('This project has no beats. Run "blendit beats" on a transcript first.');
  const dir = path.join(outDir, 'beats'); fs.mkdirSync(dir, { recursive: true });
  const manFile = path.join(dir, 'manifest.json');
  const man = fs.existsSync(manFile) ? JSON.parse(fs.readFileSync(manFile, 'utf8')) : {};
  const fps = p.fps; const extra = `${width}|${look}`;
  // Frame ranges tile the clip exactly: each beat owns the frames whose time falls inside it.
  const plan = beats.map((b) => {
    const { f0, f1 } = beatFrames(p, b);
    const file = path.join(dir, `${b.id}.mp4`); const hash = beatFrameHash(p, b, extra); // exact: neighbours of an edit are reused
    const fresh = !force && man[b.id]?.hash === hash && man[b.id]?.f0 === f0 && man[b.id]?.f1 === f1 && fs.existsSync(file);
    const wanted = !only || only.includes(b.id);
    return { b, f0, f1, file, hash, render: f1 > f0 && wanted && !fresh, missing: !fs.existsSync(file) };
  });
  const todo = plan.filter((x) => x.render);
  const missing = plan.filter((x) => !x.render && x.missing && x.f1 > x.f0);
  if (missing.length) throw new Error(`No clip yet for ${missing.map((x) => x.b.id).join(', ')}. Render without --only first.`);
  const result = { rendered: [], reused: plan.filter((x) => !x.render).map((x) => x.b.id), out: path.join(outDir, 'blockout.mp4') };
  if (todo.length) {
    const { page, close } = await openRenderPage({ project: p, look });
    try {
      for (const x of todo) {
        const t0 = Date.now();
        await encodeRange(page, { out: x.file, f0: x.f0, f1: x.f1, fps, width });
        man[x.b.id] = { hash: x.hash, f0: x.f0, f1: x.f1, frames: x.f1 - x.f0, at: new Date().toISOString() };
        fs.writeFileSync(manFile, JSON.stringify(man, null, 1));
        result.rendered.push(x.b.id);
        if (onBeat) onBeat(x.b, x.f1 - x.f0, Date.now() - t0);
      }
    } finally { await close(); }
  }
  // Join (stream copy: every clip has the same encoder settings).
  const ff = findFfmpeg(); if (!ff) throw new Error('ffmpeg not found.');
  const list = path.join(dir, 'concat.txt');
  fs.writeFileSync(list, plan.filter((x) => x.f1 > x.f0).map((x) => `file '${x.file.replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  execFileSync(ff, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', result.out]);
  result.frames = plan.reduce((a, x) => a + Math.max(0, x.f1 - x.f0), 0);
  return result;
}

export async function renderProject({ projectFile, project, out, frames = false, stills = false, storyboard = false, width = 1280, look = 'grey', onProgress } = {}) {
  const p = normalizeProject(project || JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  const { page, close } = await openRenderPage({ project: p, look });
  try {
    if (frames || stills || storyboard) {
      const url = await page.evaluate((mode) => (mode === 'storyboard' ? window.__blendit.storyboard() : mode === 'stills' ? window.__blendit.stills() : window.__blendit.contactSheet()), storyboard ? 'storyboard' : stills ? 'stills' : 'frames');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
      return { out, frames: storyboard ? (p.beats?.length || p.shots.length) * 2 : stills ? p.shots.length : 12 };
    }
    const ff = findFfmpeg(); if (!ff) throw new Error('ffmpeg not found (brew install ffmpeg or set FFMPEG_PATH).');
    const info = await page.evaluate(() => window.__blendit.info);
    const n = Math.round(info.duration * info.fps);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const proc = spawn(ff, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(info.fps), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-movflags', '+faststart', out], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = ''; proc.stderr.on('data', (d) => { err += d; });
    const done = new Promise((res, rej) => proc.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg failed: ${err.slice(-300)}`)))));
    for (let i = 0; i < n; i++) {
      const url = await page.evaluate((t, w) => window.__blendit.frame(t, w), i / info.fps, width);
      const buf = Buffer.from(url.split(',')[1], 'base64');
      if (!proc.stdin.write(buf)) await new Promise((r) => proc.stdin.once('drain', r));
      if (onProgress && i % 24 === 0) onProgress(i, n);
    }
    proc.stdin.end(); await done;
    return { out, frames: n, fps: info.fps, duration: info.duration };
  } finally { await close(); }
}
