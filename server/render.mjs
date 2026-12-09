// Headless blockout render: starts the helper on a free port, opens the editor in render mode with
// system Chrome (puppeteer-core) and pipes JPEG frames into ffmpeg. Also makes the 12-frame sheet.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findChrome, findFfmpeg } from './paths.mjs';
import { startServer, registerTemp } from './helper.mjs';
import { normalizeProject } from '../src/core/model.js';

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
  const close = async () => { await browser.close(); server.close(); };
  return { page, close, port };
}

export async function renderProject({ projectFile, project, out, frames = false, stills = false, width = 1280, look = 'grey', onProgress } = {}) {
  const p = normalizeProject(project || JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  const { page, close } = await openRenderPage({ project: p, look });
  try {
    if (frames || stills) {
      const url = await page.evaluate((st) => (st ? window.__blendit.stills() : window.__blendit.contactSheet()), stills);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
      return { out, frames: stills ? p.shots.length : 12 };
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
