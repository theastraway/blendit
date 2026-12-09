#!/usr/bin/env node
// MIND Previs command line. Lets people and agents build, check and export shot sheets headlessly.
//
//   node tools/previs.mjs build   <story.sheet.json> [--name n] [--out dir]   story sheet -> project folder
//   node tools/previs.mjs check   <project.json|story.sheet.json>             conflict + pacing check (exit 1 on errors)
//   node tools/previs.mjs prompt  <project.json>                              timed prompt text
//   node tools/previs.mjs sheet   <project.json>                              full shot sheet JSON
//   node tools/previs.mjs describe <project.json>                             one camera sentence per shot
//   node tools/previs.mjs apply   <project.json> --shot 2 --preset dive [--subject id] [--speed hang-time]
//   node tools/previs.mjs note    <project.json> --from 4 --to 9 [--what "..."] [--fix "..."]
//   node tools/previs.mjs blender <project.json> [--blend out.blend]          Blender .py (and .blend if Blender is found)
//   node tools/previs.mjs render  <project.json> [--out f.mp4] [--frames|--stills] [--width 1280]   MP4, key-frame sheet, or one still per shot (needs Chrome)
//   node tools/previs.mjs cost    <seconds> [--res 480P|720P|1080P] [--prime] [--ref seconds]
//   node tools/previs.mjs presets                                             list camera templates and speed ramps
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildFromSheet, validateSheet, slug } from '../src/core/sheet.js';
import { normalizeProject } from '../src/core/model.js';
import { buildPrompt, checkProject, pacing, exportSheet, shotLines, estimateCost } from '../src/core/describe.js';
import { CAMERA_PRESETS, SPEED_PRESETS, applyCameraPreset, applySpeedPreset } from '../src/core/presets.js';
import { blenderScript } from '../src/core/blender.js';
import { findBlender } from '../server/paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : def; };
const pos = args.filter((a, i) => i > 0 && !a.startsWith('--') && !(args[i - 1] || '').startsWith('--'));

function load(file) {
  if (!file) die('Give a file.');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (j.app === 'mind-previs' && j.objects) return { project: normalizeProject(j), kind: 'project' };
  if (Array.isArray(j.shots) && j.shots[0] && 'len' in j.shots[0]) return { project: buildFromSheet(j, slug(j.title || path.basename(file, '.json').replace('.sheet', ''))), kind: 'sheet', sheet: j };
  if (j.objects) return { project: normalizeProject(j), kind: 'project' };
  die('Not a MIND Previs project or story sheet.');
}
function die(msg) { console.error(msg); process.exit(2); }
function save(file, p) { fs.writeFileSync(file, JSON.stringify(p, null, 1)); }

function printIssues(p) {
  const issues = checkProject(p);
  const pc = pacing(p);
  if (!issues.length) console.log('No conflicts found.');
  for (const i of issues) console.log(`${i.level.toUpperCase().padEnd(5)} ${i.where}: ${i.msg}${i.fix ? `  -> ${i.fix}` : ''}`);
  console.log(`\nPacing: ${pc.shots} shot(s), ${pc.cutsPerMinute} cuts/min, average ${pc.averageShot} s (shortest ${pc.shortest} s, longest ${pc.longest} s).`);
  for (const n of pc.notes) console.log(`  - ${n}`);
  return issues;
}

switch (cmd) {
  case 'build': {
    const file = pos[0];
    const sheet = JSON.parse(fs.readFileSync(file, 'utf8'));
    const errs = validateSheet(sheet);
    if (errs.length) { console.error('Sheet is not valid:'); errs.forEach((e) => console.error(' - ' + e)); process.exit(1); }
    const name = flag('name') || slug(sheet.title || path.basename(file).replace(/\.sheet\.json$|\.json$/, ''));
    const out = path.resolve(flag('out') || path.join(ROOT, 'projects', name));
    const p = buildFromSheet(sheet, name);
    fs.mkdirSync(out, { recursive: true });
    save(path.join(out, 'project.json'), p);
    fs.writeFileSync(path.join(out, 'prompt.txt'), buildPrompt(p) + '\n');
    fs.writeFileSync(path.join(out, 'sheet.json'), JSON.stringify(exportSheet(p), null, 1));
    console.log(`Built ${p.shots.length} shots, ${p.duration} s -> ${path.relative(process.cwd(), out)}/project.json`);
    printIssues(p);
    break;
  }
  case 'check': {
    if (pos[0]?.endsWith('.json')) {
      const raw = JSON.parse(fs.readFileSync(pos[0], 'utf8'));
      if (raw.shots?.[0] && 'len' in raw.shots[0]) {
        const errs = validateSheet(raw);
        if (errs.length) { errs.forEach((e) => console.log('ERROR sheet: ' + e)); process.exit(1); }
      }
    }
    const { project } = load(pos[0]);
    const issues = printIssues(project);
    process.exit(issues.some((i) => i.level === 'error') ? 1 : 0);
  }
  case 'prompt': console.log(buildPrompt(load(pos[0]).project)); break;
  case 'sheet': console.log(JSON.stringify(exportSheet(load(pos[0]).project), null, 1)); break;
  case 'describe': for (const l of shotLines(load(pos[0]).project)) console.log(`${l.index}. (${l.start.toFixed(1)}-${l.end.toFixed(1)} s) ${l.label}: ${l.camera}`); break;
  case 'apply': {
    const { project: p } = load(pos[0]);
    const si = Number(flag('shot', 1)) - 1;
    if (!p.shots[si]) die(`No shot ${si + 1}.`);
    if (flag('speed')) applySpeedPreset(p, si, flag('speed'));
    if (flag('preset')) applyCameraPreset(p, si, flag('preset'), flag('subject') || undefined);
    save(pos[0], p);
    console.log(`Shot ${si + 1}: ${shotLines(p)[si].camera}`);
    break;
  }
  case 'note': {
    const { project: p } = load(pos[0]);
    p.notes.push({ id: `note_${Date.now().toString(36)}`, t0: Number(flag('from')), t1: Number(flag('to')), what: flag('what', '') === true ? '' : flag('what', ''), fix: flag('fix', '') === true ? '' : flag('fix', '') });
    save(pos[0], p);
    console.log(`Note added ${flag('from')}-${flag('to')} s.`);
    break;
  }
  case 'blender': {
    const { project: p } = load(pos[0]);
    const dir = path.dirname(path.resolve(pos[0]));
    const py = path.join(dir, 'export_scene.py');
    fs.writeFileSync(py, blenderScript(p));
    console.log(`Wrote ${py}`);
    const blend = flag('blend');
    if (blend) {
      const bl = findBlender();
      if (!bl) die('Blender not found. Set BLENDER_PATH, or open the .py in Blender yourself.');
      const out = path.resolve(blend === true ? path.join(dir, `${p.name}.blend`) : blend);
      const log = execFileSync(bl, ['-b', '--python', py, '--', out], { encoding: 'utf8', maxBuffer: 64 << 20 });
      const lines = log.split('\n').filter((l) => /MIND Previs|Error|Traceback/.test(l));
      console.log(lines.join('\n'));
      if (!fs.existsSync(out)) die('Blender did not write the .blend.');
      console.log(`Wrote ${out}`);
    }
    break;
  }
  case 'render': {
    const { renderProject } = await import('../server/render.mjs');
    const file = path.resolve(pos[0]);
    const frames = !!flag('frames'), stills = !!flag('stills');
    const out = path.resolve(flag('out') || path.join(path.dirname(file), stills ? 'stills.png' : frames ? 'frames.png' : 'blockout.mp4'));
    const t0 = Date.now();
    const res = await renderProject({ projectFile: file, out, frames, stills, width: Number(flag('width', 1280)), look: flag('look') || 'grey', onProgress: (i, n) => process.stdout.write(`\r  frame ${i}/${n}`) });
    console.log(`\nWrote ${res.out} (${res.frames} frames, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    process.exit(0);
  }
  case 'cost': {
    const e = estimateCost({ seconds: Number(pos[0] || 10), resolution: flag('res', '480P'), model: flag('prime') ? 'happywan/video-prime' : 'happywan/video', refSeconds: Number(flag('ref', 0)) });
    console.log(`${e.model} ${e.resolution}: ${e.seconds} s output + ${e.refSeconds} s reference = ${e.credits} credits (about $${e.usd}). Estimate only; nothing was sent.`);
    break;
  }
  case 'presets':
    console.log('Camera templates:');
    for (const p of CAMERA_PRESETS) console.log(`  ${p.id.padEnd(22)} ${p.group.padEnd(6)} ${p.hint}`);
    console.log('Speed ramps:');
    for (const s of SPEED_PRESETS) console.log(`  ${s.id.padEnd(22)} ${JSON.stringify(s.profile)}`);
    break;
  default:
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 15).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
}
