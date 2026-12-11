#!/usr/bin/env node
// Headless end-to-end check of the editor with system Chrome. Needs the helper running (npm start).
//   node tools/ui-check.mjs [--url http://127.0.0.1:5830] [--screens docs/screens] [--timeout 30000]  (raise it on a busy machine)
// Verifies: the 3D view renders (non-blank pixels), a template applies, a shot sheet exports,
// the 12-frame sheet renders, and the in-browser MP4 render works. Saves screenshots.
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
const results = [];
const ok = (name, pass, info = '') => { results.push({ name, pass, info }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`); };

const browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, protocolTimeout: Math.max(180000, +flag('timeout', 30000) * 2), args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--use-angle=swiftshader', '--window-size=1600,960'], defaultViewport: { width: 1600, height: 960, deviceScaleFactor: 1 } });
const page = await browser.newPage();
const TIMEOUT = +flag('timeout', 30000);
page.setDefaultTimeout(TIMEOUT); page.setDefaultNavigationTimeout(TIMEOUT);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
try {
  await page.goto(`${URL0}/?example=snowy-pass&nostart=1`, { waitUntil: 'load' });
  await page.waitForFunction('window.__blenditReady === true', { timeout: TIMEOUT });
  await page.evaluate(() => { window.__blenditApi.setTime(5.2); });
  await new Promise((r) => setTimeout(r, 1200));

  // 1) 3D view renders: sample pixels from the orbit canvas
  const px = await page.evaluate(() => {
    const c = document.querySelector('#vOrbit canvas');
    const tmp = document.createElement('canvas'); tmp.width = 64; tmp.height = 40; const g = tmp.getContext('2d');
    g.drawImage(c, 0, 0, 64, 40); const d = g.getImageData(0, 0, 64, 40).data;
    const vals = new Set(); let nonBg = 0; for (let i = 0; i < d.length; i += 4) { vals.add(`${d[i] >> 3},${d[i + 1] >> 3},${d[i + 2] >> 3}`); if (Math.abs(d[i] - 26) > 8) nonBg++; }
    return { colors: vals.size, nonBg, w: c.width, h: c.height };
  });
  ok('3D view renders', px.colors > 12 && px.nonBg > 100, `${px.w}x${px.h}, ${px.colors} colour buckets`);
  await page.screenshot({ path: path.join(SCREENS, '01-editor-snowy-pass.png') });

  // 2) template applies
  const tpl = await page.evaluate(() => {
    const a = window.__app; const before = JSON.stringify(a.p.camera.keys.filter((k) => k.t >= a.p.shots[1].start && k.t < a.p.shots[1].end));
    window.__blenditApi.applyCameraPreset(1, 'hero-arc');
    const sh = a.p.shots[1]; const after = a.p.camera.keys.filter((k) => k.t >= sh.start && k.t < sh.end);
    window.__blenditApi.select({ kind: 'shot', id: sh.id }); window.__blenditApi.showTab('templates'); window.__blenditApi.setTime(sh.start + (sh.end - sh.start) * 0.6);
    return { preset: sh.preset, keys: after.length, changed: before !== JSON.stringify(after) };
  });
  ok('Template applies (hero arc on shot 2)', tpl.preset === 'hero-arc' && tpl.keys >= 2 && tpl.changed, `${tpl.keys} keys`);
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: path.join(SCREENS, '02-templates-hero-arc.png') });

  // 3) shot sheet export (and prompt)
  const sheet = await page.evaluate(async () => { const s = window.__blenditApi.exportSheet(); await window.__blenditApi.doExport('sheet'); await window.__blenditApi.doExport('prompt'); return { shots: s.shots.length, first: s.shots[1]?.camera, prompt: window.__blenditApi.buildPrompt().slice(0, 400) }; });
  const name = await page.evaluate(() => window.__app.p.name);
  const sheetFile = path.join(ROOT, 'projects', name, 'sheet.json');
  const onDisk = fs.existsSync(sheetFile) && JSON.parse(fs.readFileSync(sheetFile, 'utf8')).shots.length === sheet.shots;
  ok('Shot sheet exports', sheet.shots > 0 && onDisk, `${sheet.shots} shots -> projects/${name}/sheet.json`);
  console.log(`      shot 2: ${sheet.first}`);

  // prompt tab screenshot with the depth look in the shot view
  await page.evaluate(() => { window.__blenditApi.showTab('prompt'); window.__blenditApi.setLook('sketch'); });
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: path.join(SCREENS, '03-prompt-and-checks-sketch-look.png') });

  // 4) frames sheet
  const fr = await page.evaluate(async () => { window.__blenditApi.setLook('grey'); await window.__blenditApi.doExport('frames'); return true; });
  const framesFile = path.join(ROOT, 'projects', name, 'frames.png');
  ok('12-frame contact sheet exports', fr && fs.existsSync(framesFile) && fs.statSync(framesFile).size > 50000, framesFile);

  // 5) MP4 via the browser + helper
  const mp4 = await page.evaluate(async () => { const r = await window.__blenditApi.renderMp4({ width: 640 }); window.__blenditApi.closeModal(); return r; });
  ok('MP4 render (browser frames -> ffmpeg)', !!mp4 && fs.existsSync(mp4.file) && fs.statSync(mp4.file).size > 20000, mp4 && `${mp4.frames} frames, ${mp4.path}`);

  // 6) dialogue example in depth look for a 4th screenshot
  await page.evaluate(async () => { await window.__blenditApi.loadExample('two-person-dialogue'); window.__blenditApi.setLook('depth'); window.__blenditApi.setTime(6); window.__blenditApi.showTab('notes'); });
  await new Promise((r) => setTimeout(r, 1000));
  await page.screenshot({ path: path.join(SCREENS, '04-dialogue-depth-look-notes.png') });
  // 7) beats: import a transcript, beats tab lists them, shots are re-designed on beats, storyboard draws
  const srt = fs.readFileSync(path.join(ROOT, 'tools/fixtures/talk.srt'), 'utf8');
  const bt = await page.evaluate((text) => {
    window.__blenditApi.importTranscript(text, 'talk.srt');
    const a = window.__app; const rows = document.querySelectorAll('#tab-beats [data-beat]').length;
    const starts = new Set(a.p.beats.map((b) => b.start.toFixed(2)));
    const onBeats = a.p.shots.every((s) => starts.has(s.start.toFixed(2)) || a.p.beats.some((b) => s.start > b.start && s.start < b.end));
    window.__blenditApi.setTime(a.p.beats[2].start + 0.5);
    const sb = window.__blenditApi.storyboard();
    return { beats: a.p.beats.length, rows, shots: a.p.shots.length, onBeats, tabVisible: !document.querySelector('#tab-beats').hidden, sb: sb.length };
  }, srt);
  ok('Beats tab: transcript cut into beats, shots on beats', bt.beats >= 4 && bt.rows === bt.beats && bt.onBeats && bt.tabVisible && bt.sb > 20000, JSON.stringify(bt));
  await page.evaluate(() => { const ta = document.querySelector('#tab-beats [data-beat] textarea[data-bf="notes"]'); ta.value = 'tighter on the host'; ta.dispatchEvent(new Event('change', { bubbles: true })); const cb = document.querySelector('#tab-beats [data-beat] input[data-bf="approved"]'); cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); });
  const edited = await page.evaluate(() => ({ notes: window.__app.p.beats[0].notes, approved: window.__app.p.beats[0].approved }));
  ok('Beats tab: notes and approve save to the beat', edited.approved && edited.notes[0]?.text === 'tighter on the host', JSON.stringify(edited));
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: path.join(SCREENS, '08-beats-tab.png') });
  // 8) Add-ons tab: the free Blender add-on pack by stage, with live status from the helper
  await page.click('#tabs button[data-tab="addons"]');
  await page.waitForFunction(() => document.querySelectorAll('#tab-addons .addon').length > 30, { timeout: TIMEOUT });
  await new Promise((r) => setTimeout(r, 800));
  const ad = await page.evaluate(() => ({
    visible: !document.querySelector('#tab-addons').hidden,
    addons: document.querySelectorAll('#tab-addons .addon').length,
    stages: [...document.querySelectorAll('#tab-addons .ahead b')].map((b) => b.textContent),
    paid: document.querySelector('#tab-addons .issue.warn')?.textContent || '',
    status: document.querySelector('#addonsStatus')?.textContent || '',
  }));
  ok('Add-ons tab: free pack listed by stage, paid one flagged', ad.visible && ad.addons >= 40 && ad.stages.length === 7 && ad.paid.includes('Grain Operator'), JSON.stringify({ ...ad, paid: ad.paid.slice(0, 40) }));
  await page.evaluate(() => { document.querySelector('#tab-addons').scrollTop = 0; });
  await page.screenshot({ path: path.join(SCREENS, '09-addons-tab.png') });
  ok('No page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  ok('UI check ran', false, e.stack || e.message);
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screens in ${path.relative(ROOT, SCREENS)}/`);
process.exit(failed ? 1 : 0);
