#!/usr/bin/env node
// Headless check of the edit stage in the editor: Real lane, trim handles, Build edit.blend / Pull trims buttons.
// Starts its own helper on a spare port over a throwaway projects folder; needs Chrome, Blender and ffmpeg.
//   node tools/ui-edit-check.mjs [--screens docs/screens]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findChrome, findFfmpeg, findBlender } from '../server/paths.mjs';
import { normalizeProject, newProject } from '../src/core/model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const SCREENS = path.resolve(ROOT, args[args.indexOf('--screens') + 1] && args.includes('--screens') ? args[args.indexOf('--screens') + 1] : 'docs/screens');
const ff = findFfmpeg();
if (!findChrome() || !ff || !findBlender()) { console.log('skip: needs Chrome, ffmpeg and Blender'); process.exit(0); }

const projects = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-ui-edit-'));
const dir = path.join(projects, 'edit-ui'); fs.mkdirSync(dir);
const clip = (rel, sec, color) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=24:duration=${sec}`, '-vf', `drawbox=c=${color}@0.5:t=fill`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, rel)]); };
clip('beats/b01.mp4', 2, 'red'); clip('real/real_b02.mp4', 4, 'green'); clip('beats/b03.mp4', 2, 'blue');
fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(normalizeProject({ ...newProject('edit-ui'), title: 'Edit UI check', fps: 24, duration: 7, beats: [
  { id: 'b01', start: 0, end: 2, text: 'Open on the car', intent: 'hook' },
  { id: 'b02', start: 2, end: 5, text: 'The real shot', intent: 'reveal' },
  { id: 'b03', start: 5, end: 7, text: 'Land it', intent: 'payoff' },
] }), null, 1));

process.env.BLENDIT_PROJECTS = projects; process.env.BLENDIT_PORT = '5871';
const { startServer } = await import('../server/helper.mjs');
const server = await startServer({ quiet: true });
const URL0 = 'http://127.0.0.1:5871';
const results = [];
const ok = (name, pass, info = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`); };
const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--window-size=1600,960'], defaultViewport: { width: 1600, height: 960 } });
const page = await browser.newPage(); const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
try {
  await page.goto(`${URL0}/?project=edit-ui&nostart=1`, { waitUntil: 'load', timeout: 90000 });
  await page.waitForFunction('window.__blenditReady === true', { timeout: 30000 });
  await page.waitForFunction(() => window.__app?.edit?.beats?.b02, { timeout: 10000 });
  const st = await page.evaluate(() => Object.fromEntries(Object.entries(window.__app.edit.beats).map(([k, v]) => [k, v.kind])));
  ok('Real lane status from /api/edit', st.b01 === 'blockout' && st.b02 === 'real' && st.b03 === 'blockout', JSON.stringify(st));
  await page.evaluate(() => document.querySelector('#tabs button[data-tab="beats"]').click());
  await page.waitForSelector('[data-act="editBuild"]');
  await page.click('[data-act="editBuild"]');
  await page.waitForFunction(() => !window.__app.editBusy && window.__app.edit?.blend, { timeout: 180000 });
  const after = await page.evaluate(() => window.__app.p.beats.map((b) => ({ id: b.id, clip: b.clip, in: b.in, out: b.out, clipDur: b.clipDur })));
  ok('Build edit.blend from the Beats tab', fs.existsSync(path.join(dir, 'edit.blend')) && after[1].clip === 'real/real_b02.mp4' && after[1].clipDur === 4, JSON.stringify(after[1]));
  // Drag b02's in-handle on the REAL lane to about a quarter of its clip.
  const box = await page.$eval('#timeline', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width }; });
  const lx = (t) => box.x + 86 + (t / 7) * (box.w - 86 - 10);
  const x0 = lx(2), x1 = lx(5), y = box.y + 102;
  await page.mouse.move(x0 + 1.5, y); await page.mouse.down(); await page.mouse.move(x0 + 1 + (x1 - x0 - 2) * 0.25, y, { steps: 6 }); await page.mouse.up();
  await new Promise((r) => setTimeout(r, 300));
  const b2 = await page.evaluate(() => window.__app.p.beats[1]);
  ok('Drag the trim handle on the REAL lane', b2.in > 0.8 && b2.in < 1.2 && b2.out === 4, `in ${b2.in} out ${b2.out}`);
  await new Promise((r) => setTimeout(r, 1500)); // autosave to project.json
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8')).beats[1];
  ok('Trim saved to project.json beats[].in/out', saved.in === b2.in && saved.clip === 'real/real_b02.mp4', JSON.stringify(saved));
  fs.mkdirSync(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, 'edit-real-lane.png') });
  // Rebuild so Blender gets the trim, then check Blender reports it.
  await page.click('[data-act="editBuild"]');
  await page.waitForFunction(() => !window.__app.editBusy, { timeout: 180000 });
  const ej = JSON.parse(fs.readFileSync(path.join(dir, 'edit', 'edit.json'), 'utf8'));
  const s2 = ej.blender.strips.find((s) => s.beat === 'b02');
  ok('Rebuilt edit.blend carries the editor trim', s2.inF === Math.round(b2.in * 24), JSON.stringify(s2));
  ok('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { ok('edit UI check ran', false, e.message); }
await browser.close(); server.close?.();
console.log(`\n${results.filter(Boolean).length}/${results.length} passed  screenshot: ${path.relative(ROOT, path.join(SCREENS, 'edit-real-lane.png'))}`);
fs.rmSync(projects, { recursive: true, force: true });
process.exit(results.every(Boolean) ? 0 : 1);
