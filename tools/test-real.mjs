#!/usr/bin/env node
// render --real tests. A fake Kie client stands in for the network, so nothing is ever billed.
// Needs ffmpeg (clips are made with its test pattern). Run with `npm test`.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderReal, frameSize } from '../server/real.mjs';
import { editTaskBody, kieClient, waitTask } from '../server/kie.mjs';
import { beatPrompt, beatCost, refSeconds } from '../src/core/real.js';
import { findFfmpeg } from '../server/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.stack?.split('\n').slice(0, 3).join('\n     ')}`); }
}
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), `${msg || 'not equal'}: ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);

const FF = findFfmpeg();
const decode = (f) => spawnSync(FF, ['-hide_banner', '-i', f, '-map', '0:v:0', '-f', 'null', '-'], { encoding: 'utf8' }).stderr || '';
function frames(f) { const m = [...decode(f).matchAll(/frame=\s*(\d+)/g)].pop(); return m ? Number(m[1]) : 0; }
function dims(f) { const m = /, (\d{2,5})x(\d{2,5})[, ]/.exec(decode(f)); return m ? `${m[1]}x${m[2]}` : '?'; }

function testClip(out, seconds, { size = '1280x720', color = 'testsrc2' } = {}) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  execFileSync(FF, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `${color}=size=${size}:rate=24:duration=${seconds}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', out]);
  return out;
}

function project() {
  const p = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/snowy-pass/project.json'), 'utf8'));
  p.beats = [
    { id: 'b01', start: 0, end: 3, intent: 'hook', energy: 'high', text: 'Snow on the pass.' },
    { id: 'b02', start: 3, end: 4.5, intent: 'turn', energy: 'mid', text: 'The car slides.' },
    { id: 'b03', start: 4.5, end: 8, intent: 'payoff', energy: 'high', text: 'It holds the line.', what: 'The car powers out of the corner.' },
  ];
  return p;
}

/** Fake Kie: records every call; "renders" by handing back a 640x360 clip a bit longer than asked. */
function fakeKie({ failOn = null, states = ['generating', 'success'] } = {}) {
  const calls = { upload: [], createTask: [], status: [], download: [], credit: 0 };
  let n = 0; const tasks = {};
  return {
    calls,
    async credit() { calls.credit++; return 100000; },
    async upload(file) { ok(fs.existsSync(file), `upload of missing file ${file}`); calls.upload.push(file); return `https://files.example/${path.basename(file)}`; },
    async createTask(body) { calls.createTask.push(body); const id = `task${++n}`; tasks[id] = { body, i: 0 }; return id; },
    async status(id) {
      calls.status.push(id); const tk = tasks[id] || (tasks[id] = { i: 0, body: null });
      const s = states[Math.min(tk.i++, states.length - 1)];
      if (failOn && failOn === id) return { state: 'fail', error: 'content policy' };
      return s === 'success' ? { state: 'success', url: `https://cdn.example/${id}.mp4`, credits: 123 } : { state: s };
    },
    async download(url, file) { calls.download.push(url); testClip(file, 3.4, { size: '640x360', color: 'smptebars' }); return file; },
  };
}

const blockout = async ({ p, outDir }) => { for (const b of p.beats) { const f = path.join(outDir, 'beats', `${b.id}.mp4`); if (!fs.existsSync(f)) testClip(f, +(b.end - b.start).toFixed(3)); } };
const fastPoll = { every: 1, sleep: async () => {} };

if (!FF) { console.log('SKIP render --real tests: ffmpeg not found'); process.exit(0); }

await t('edit task body matches the HappyWan edit contract', async () => {
  const b = editTaskBody({ model: 'happywan/video-prime', prompt: 'x', videoUrl: 'https://v', imageUrls: ['https://i'], resolution: '1080p' });
  eq(b, { model: 'happywan/video-prime', input: { prompt: 'x', reference_video_urls: ['https://v'], reference_task_type: 'edit', resolution: '1080P', aspect_ratio: 'adaptive', duration: -1, audio: false, reference_image_urls: ['https://i'] } });
  ok(!('reference_image_urls' in editTaskBody({ prompt: 'x', videoUrl: 'v' }).input), 'no images key without images');
});

await t('beat prompt: Video1 guide, Image1 only with continuity, beat notes', async () => {
  const p = project(); p.beats[2].notes = [{ text: 'tighter on the wheel' }];
  const a = beatPrompt(p, p.beats[0]); const c = beatPrompt(p, p.beats[2], { continuity: true });
  ok(/Video1/.test(a) && !/Image1/.test(a), 'first beat has no Image1');
  ok(/^Edit Video1\./.test(a), 'starts like the official edit example');
  ok(/Image1, the last frame of the previous shot/.test(c), 'continuity line');
  ok(/The car powers out of the corner\./.test(c) && /tighter on the wheel/.test(c), 'beat what + notes');
  ok(c.split(/\s+/).length <= 130, `short prompt (~100 words), got ${c.split(/\s+/).length}`);
});

await t('cost: short beats bill the 2 s minimum, input + output seconds', async () => {
  eq(refSeconds({ start: 3, end: 4.5 }), 2);
  const c = beatCost({ start: 0, end: 3 }, { model: 'happywan/video', resolution: '1080P' });
  eq(c.credits, 40 * 3 + 40 * 3, 'standard 1080P = 40/s out + 40/s in');
});

await t('frame size follows resolution and aspect', async () => {
  eq(frameSize('1080P', '16:9'), { w: 1920, h: 1080 });
  eq(frameSize('720P', '9:16'), { w: 720, h: 1280 });
});

await t('plan without sending makes no calls and bills nothing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-real-'));
  const k = fakeKie();
  const r = await renderReal({ project: project(), outDir: dir, client: k, send: false, renderBlockout: blockout });
  eq([r.plan.send, r.plan.cached], [3, 0]);
  ok(r.plan.credits > 0, 'shows a cost');
  eq([k.calls.upload.length, k.calls.createTask.length], [0, 0], 'no calls');
  ok(!fs.existsSync(path.join(dir, 'real')), 'nothing written');
});

let shared;
await t('first run: one task and one real clip per beat, joined to real.mp4', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-real-'));
  const k = fakeKie();
  const r = await renderReal({ project: project(), outDir: dir, client: k, send: true, renderBlockout: blockout, poll: fastPoll, resolution: '720P' });
  eq(r.sent, ['b01', 'b02', 'b03']);
  eq(k.calls.createTask.length, 3);
  for (const id of ['b01', 'b02', 'b03']) ok(fs.existsSync(path.join(dir, 'real', `real_${id}.mp4`)), `real_${id}.mp4`);
  // short beat was padded to 2 s before upload
  ok(k.calls.upload.some((f) => f.endsWith(path.join('ref', 'b02.mp4'))), 'b02 padded ref uploaded');
  // continuity: beats 2 and 3 carry the previous beat's last frame as Image1, beat 1 does not
  ok(!k.calls.createTask[0].input.reference_image_urls, 'b01 has no image');
  ok(/b01_last\.png$/.test(k.calls.createTask[1].input.reference_image_urls[0]), 'b02 gets b01 last frame');
  ok(/b02_last\.png$/.test(k.calls.createTask[2].input.reference_image_urls[0]), 'b03 gets b02 last frame');
  ok(k.calls.createTask.every((b) => b.input.reference_task_type === 'edit' && b.input.duration === -1 && b.input.resolution === '720P'));
  // every real clip is trimmed to its beat and sized the same
  eq(frames(path.join(dir, 'real', 'real_b02.mp4')), 36, 'b02 = 1.5 s at 24 fps');
  eq(dims(path.join(dir, 'real', 'real_b01.mp4')), '1280x720');
  eq(frames(r.out), 8 * 24, 'real.mp4 covers all beats');
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'real', 'manifest.json'), 'utf8'));
  ok(Object.values(man.beats).every((m) => m.status === 'done' && m.taskId && m.key), 'manifest done');
  shared = { dir };
});

await t('re-run with no changes bills nothing', async () => {
  const k = fakeKie();
  const r = await renderReal({ project: project(), outDir: shared.dir, client: k, send: true, renderBlockout: blockout, poll: fastPoll, resolution: '720P' });
  eq(r.plan.send, 0); eq(r.plan.credits, 0); eq(r.cached, ['b01', 'b02', 'b03']);
  eq([k.calls.upload.length, k.calls.createTask.length, k.calls.credit], [0, 0, 0], 'no Kie calls at all');
  ok(fs.existsSync(r.out));
});

await t('changing one beat re-bills only that beat', async () => {
  const p = project(); p.beats[1].notes = [{ text: 'more snow spray' }];
  const k = fakeKie();
  const r = await renderReal({ project: p, outDir: shared.dir, client: k, send: true, renderBlockout: blockout, poll: fastPoll, resolution: '720P' });
  eq(r.sent, ['b02']); eq(r.cached, ['b01', 'b03']);
  eq(k.calls.createTask.length, 1);
});

await t('model or resolution change re-bills every beat', async () => {
  const r1 = await renderReal({ project: project(), outDir: shared.dir, send: false, resolution: '1080P' });
  eq(r1.plan.send, 3);
  const r2 = await renderReal({ project: project(), outDir: shared.dir, send: false, resolution: '720P', model: 'happywan/video-prime' });
  eq(r2.plan.send, 3);
});

await t('--only sends just those beats and fills the rest with blockout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-real-'));
  const k = fakeKie();
  const r = await renderReal({ project: project(), outDir: dir, client: k, send: true, renderBlockout: blockout, poll: fastPoll, only: ['b03'], resolution: '720P' });
  eq(r.sent, ['b03']); eq(k.calls.createTask.length, 1);
  eq(r.fill, ['b01 (blockout)', 'b02 (blockout)']);
  eq(frames(r.out), 8 * 24);
});

await t('a task created before a crash is resumed, never re-created', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-real-'));
  const k1 = fakeKie({ states: ['generating'] });
  let threw = false;
  try { await renderReal({ project: project(), outDir: dir, client: k1, send: true, renderBlockout: blockout, poll: { every: 1, timeout: 0, sleep: async () => {} }, only: ['b01'], resolution: '720P' }); } catch { threw = true; }
  ok(threw, 'first run timed out');
  eq(k1.calls.createTask.length, 1);
  const k2 = fakeKie();
  const plan = await renderReal({ project: project(), outDir: dir, send: false, only: ['b01'], resolution: '720P' });
  eq(plan.plan.rows[0].action, 'resume'); eq(plan.plan.credits, 0, 'resume costs nothing');
  const r = await renderReal({ project: project(), outDir: dir, client: k2, send: true, renderBlockout: blockout, poll: fastPoll, only: ['b01'], resolution: '720P' });
  eq(r.resumed, ['b01']); eq(k2.calls.createTask.length, 0, 'no new task'); eq(k2.calls.status[0], 'task1');
});

await t('failed task is recorded and the next run sends it again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-real-'));
  const k = fakeKie({ failOn: 'task1' });
  let msg = '';
  try { await renderReal({ project: project(), outDir: dir, client: k, send: true, renderBlockout: blockout, poll: fastPoll, only: ['b01'], resolution: '720P' }); } catch (e) { msg = e.message; }
  ok(/content policy/.test(msg), msg);
  const plan = await renderReal({ project: project(), outDir: dir, send: false, only: ['b01'], resolution: '720P' });
  eq(plan.plan.rows[0].action, 'send', 'Kie does not bill failed tasks, so it is sent again');
});

await t('balance check stops before any upload when credits are short', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-real-'));
  const k = fakeKie(); k.credit = async () => 5;
  let msg = '';
  try { await renderReal({ project: project(), outDir: dir, client: k, send: true, renderBlockout: blockout, poll: fastPoll }); } catch (e) { msg = e.message; }
  ok(/balance is 5 credits/.test(msg), msg); eq(k.calls.upload.length, 0);
});

await t('kie client checks the JSON code even on HTTP 200', async () => {
  const fetchImpl = async (url) => ({ ok: true, status: 200, json: async () => (url.includes('createTask') ? { code: 402, msg: 'Credits insufficient' } : url.includes('recordInfo') ? { code: 200, data: { state: 'success', resultJson: '{"resultUrls":["https://r/x.mp4"]}', creditsConsumed: 80 } } : { code: 200, data: { downloadUrl: 'https://u/f.mp4' } }) });
  const c = kieClient({ key: 'k', fetchImpl });
  let msg = ''; try { await c.createTask({}); } catch (e) { msg = e.message; }
  ok(/402, not enough credits/.test(msg), msg);
  const s = await waitTask(c, 't', { sleep: async () => {} });
  eq([s.url, s.credits], ['https://r/x.mp4', 80]);
  const tmp = path.join(os.tmpdir(), `blendit-up-${process.pid}.mp4`); fs.writeFileSync(tmp, 'x');
  eq(await c.upload(tmp), 'https://u/f.mp4');
});

await t('every upload gets a unique name (Kie overwrites same-name files)', async () => {
  const names = [];
  const fetchImpl = async (url, init) => { names.push(init.body.get('fileName')); return { ok: true, status: 200, json: async () => ({ code: 200, data: { downloadUrl: 'https://u/f' } }) }; };
  const c = kieClient({ key: 'k', fetchImpl });
  const tmp = path.join(os.tmpdir(), 'b01.mp4'); fs.writeFileSync(tmp, 'x');
  await c.upload(tmp); await c.upload(tmp);
  ok(names[0] !== names[1] && names.every((n) => /^b01-[0-9a-f]{8}\.mp4$/.test(n)), names.join(','));
  const png = path.join(os.tmpdir(), 'b01_last.png'); fs.writeFileSync(png, 'x');
  let type = ''; await kieClient({ key: 'k', fetchImpl: async (u, init) => { type = init.body.get('file').type; return { ok: true, status: 200, json: async () => ({ code: 200, data: { downloadUrl: 'https://u/f' } }) }; } }).upload(png);
  eq(type, 'image/png', 'continuity frame uploads as PNG');
});

await t('CLI gate: no BLENDIT_SEND means nothing is sent (exit 3)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-cli-'));
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify(project()));
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools/blendit.mjs'), 'render', path.join(dir, 'project.json'), '--real', '--yes'], { encoding: 'utf8', env: { ...process.env, BLENDIT_SEND: '', KIE_API_KEY: 'unused' } });
  eq(r.status, 3, r.stdout + r.stderr);
  ok(/To send: 3 beat\(s\), about \d+/.test(r.stdout) && /Not sent: BLENDIT_SEND is not 1/.test(r.stdout), r.stdout);
  const r2 = spawnSync(process.execPath, [path.join(ROOT, 'tools/blendit.mjs'), 'render', path.join(dir, 'project.json'), '--real', '--max-usd', '0.01', '--yes'], { encoding: 'utf8', env: { ...process.env, BLENDIT_SEND: '1', KIE_API_KEY: 'unused' } });
  eq(r2.status, 3); ok(/over --max-usd/.test(r2.stdout), r2.stdout);
  const r3 = spawnSync(process.execPath, [path.join(ROOT, 'tools/blendit.mjs'), 'render', path.join(dir, 'project.json'), '--real'], { encoding: 'utf8', env: { ...process.env, BLENDIT_SEND: '1', KIE_API_KEY: 'unused' } });
  eq(r3.status, 3); ok(/add --yes/.test(r3.stdout), r3.stdout);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
