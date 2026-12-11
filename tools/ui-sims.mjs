#!/usr/bin/env node
// Headless check of Sim objects in the editor with system Chrome. Needs the helper running (npm start).
//   node tools/ui-sims.mjs [--url http://127.0.0.1:5830] [--screens docs/screens] [--blend]
// Adds a Sim from the palette, checks the inspector and the 3D proxy, switches presets (pour, shatter, drape),
// and with --blend builds the .blend through /api/blender and checks every sim baked.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findChrome } from '../server/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const URL0 = flag('url', 'http://127.0.0.1:5830');
const SCREENS = path.resolve(ROOT, flag('screens', 'docs/screens'));
fs.mkdirSync(SCREENS, { recursive: true });
let fail = 0;
const ok = (name, pass, info = '') => { if (!pass) fail++; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`); };

const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--window-size=1600,960'], defaultViewport: { width: 1600, height: 960, deviceScaleFactor: 1 } });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const objects = () => page.evaluate(() => JSON.parse(window.__blenditApi.exportProject()).objects.filter((o) => o.type === 'sim'));
try {
  await page.goto(`${URL0}/?nostart=1`, { waitUntil: 'load' });
  await page.waitForFunction('window.__blenditReady === true', { timeout: 30000 });
  ok('palette has + Sim', await page.$('button[data-add="sim"]') !== null);
  const add = async (x) => { await page.evaluate((x) => window.__blenditApi.setTarget(x, 0), x); await page.click('button[data-add="sim"]'); await wait(300); };
  await add(-4);
  let sims = await objects();
  ok('Sim added with the sand pour preset', sims.length === 1 && sims[0].sim.preset === 'pour' && sims[0].sim.kind === 'grains', JSON.stringify(sims[0]?.sim));
  ok('inspector shows sim fields', await page.$('select[data-sim="preset"]') !== null && await page.$('select[data-sim="material"]') !== null);
  const parts = await page.evaluate(() => window.__blenditApi.proxyMeshes());
  ok('3D proxy built from sim parts', parts >= 3, `${parts} meshes`);
  await page.select('select[data-sim="material"]', 'snow'); await wait(200);
  sims = await objects();
  ok('material change sticks', sims[0].sim.material === 'snow');
  await add(0);
  await page.select('select[data-sim="preset"]', 'shatter'); await wait(300);
  sims = await objects();
  ok('preset switch to fracture', sims[1].sim.kind === 'fracture' && sims[1].name.startsWith('Fracture drop'), `${sims[1].name} ${sims[1].sim.kind}`);
  ok('fracture shows pieces field', await page.$('input[data-sim="pieces"]') !== null && await page.$('select[data-sim="material"]') === null);
  await add(4);
  await page.select('select[data-sim="preset"]', 'drape'); await wait(300);
  sims = await objects();
  ok('preset switch to cloth', sims[2].sim.kind === 'cloth');
  await page.evaluate(() => { window.__blenditApi.select(null); window.__blenditApi.frameAll(); }); await wait(1200);
  await page.screenshot({ path: path.join(SCREENS, 'sims.png') });
  ok('screenshot saved', fs.existsSync(path.join(SCREENS, 'sims.png')), 'docs/screens/sims.png');
  if (args.includes('--blend')) {
    const p = JSON.parse(await page.evaluate(() => window.__blenditApi.exportProject())); p.name = 'ui-sims'; p.duration = 3; p.objects.forEach((o) => { if (o.sim) o.sim.dur = Math.min(o.sim.dur, 1.5); });
    const r = await (await fetch(`${URL0}/api/blender`, { method: 'POST', body: JSON.stringify({ project: p }), signal: AbortSignal.timeout(900000) })).json();
    ok('/api/blender wrote a .blend', !!r.blend, r.blend || r.error || r.note);
    const rep = r.sims?.report || [];
    ok('every sim baked in the .blend', rep.length === 3 && rep.every((l) => / baked /.test(l) && !/FAILED|NOT BAKED/.test(l)), rep.join(' | '));
  }
  ok('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) { ok('run', false, e.message); } finally { await browser.close(); }
process.exit(fail ? 1 : 0);
