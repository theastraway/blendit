#!/usr/bin/env node
// BlendIt command line. Lets people and agents build, check and export shot sheets headlessly.
//
//   node tools/blendit.mjs build   <story.sheet.json> [--name n] [--out dir]   story sheet -> project folder
//   node tools/blendit.mjs check   <project.json|story.sheet.json>             conflict + pacing check (exit 1 on errors)
//   node tools/blendit.mjs prompt  <project.json>                              timed prompt text
//   node tools/blendit.mjs sheet   <project.json>                              full shot sheet JSON
//   node tools/blendit.mjs describe <project.json>                             one camera sentence per shot
//   node tools/blendit.mjs apply   <project.json> --shot 2 --preset dive [--subject id] [--speed hang-time]
//   node tools/blendit.mjs note    <project.json> --from 4 --to 9 [--what "..."] [--fix "..."]
//   node tools/blendit.mjs blender <project.json> [--blend out.blend]          Blender .py (and .blend if Blender is found)
//   node tools/blendit.mjs render  <project.json> [--out f.mp4] [--frames|--stills] [--width 1280]   MP4, key-frame sheet, or one still per shot (needs Chrome)
//   node tools/blendit.mjs cost    <seconds> [--res 480P|720P|1080P] [--prime] [--ref seconds]
//   node tools/blendit.mjs presets                                             list camera templates and speed ramps
//
// Beats (cut a talk or a reference video into story beats, then design the shots from them):
//   node tools/blendit.mjs beats   <transcript.srt|.vtt|.json|.txt | video.mp4> [--video ref.mp4] [--sheet base.sheet.json]
//                                  [--out story.sheet.json] [--build dir] [--title t] [--min 1.6] [--target 3.6] [--max 7]
//   node tools/blendit.mjs cuts    <video>                                     scene cuts and pauses (ffmpeg)
//   node tools/blendit.mjs transcribe <video|audio> [--out words.json]        local speech-to-text with word timings
//   node tools/blendit.mjs beat    <project.json> --id b03 [--intent reveal] [--what "..."] [--note "..."] [--approve|--unapprove]
//   node tools/blendit.mjs redesign <project.json>                            re-design every shot from the beats
//   node tools/blendit.mjs render  <project.json> --beats [--only b02,b05] [--force]   one clip per beat, reused when unchanged
//   node tools/blendit.mjs render  <project.json> --storyboard                 two stills per beat with words and notes
//   node tools/blendit.mjs render  <project.json> --real [--prime] [--res 1080P|720P] [--only b02] [--force]
//                                  [--no-continuity] [--yes] [--max-usd 5]   real footage per beat (HappyWan edit via Kie);
//                                  shows the cost first, sends only with BLENDIT_SEND=1 and --yes, never re-bills an unchanged beat
//
// Edit (cut the beats' real clips, or their blockouts, in Blender's sequencer; trims round-trip via project.json):
//   node tools/blendit.mjs edit    <project.json|dir> [--music song.mp3] [--bpm 120|auto] [--no-render] [--fresh]   write edit.blend
//   node tools/blendit.mjs edit    <project.json|dir> --pull                  read trims made in Blender back into project.json
//   node tools/blendit.mjs edit    <project.json|dir> --trim b02 --in 0.4 --out 2.9   set one beat's trim (seconds in its clip)
//   node tools/blendit.mjs edit    <project.json|dir> --export [--fast]       final MP4 (H.264 + fast start) in edit/final.mp4
//
// Blender add-ons (the free MIND Builder Pack, see blender/addons/pack.json):
//   node tools/blendit.mjs addons  [list]  [--stage camera]                     what each add-on does and when to use it
//   node tools/blendit.mjs addons  install [--only camera,edit] [--profile dir] install + enable them in Blender (free only)
//   node tools/blendit.mjs addons  check   [--profile dir] [--smoke]           which are enabled in Blender (exit 1 if any missing)
//   node tools/blendit.mjs addons  paid                                         paid add-ons we flagged instead of buying
//
// Re-edit (a note on one beat re-does only that beat, see docs/REEDIT.md):
//   node tools/blendit.mjs reedit  <project dir|project.json> (--beat b03 | --t 9.2 | --frame 220) --note "tighter" [--preset close-up]
//                                  [--vse] [--prime] [--res 1080P] [--no-continuity] [--yes] [--max-usd 5] [--no-edit]
//                                  redesign -> re-render that blockout -> render --real for that beat only (cache;
//                                  sends only with BLENDIT_SEND=1 and --yes) -> swap its strip in edit.blend -> sha256 report
//   node tools/blendit.mjs reedit  <dir> [--vse]                               apply notes typed in the Beats tab since the last
//                                                                              re-edit (and "note: ..." markers left in edit.blend)
//   node tools/blendit.mjs reedit  <dir> --undo                                put the last re-edit back (real clips from the cache, free)
//   node tools/blendit.mjs track   <real.mp4> --region x,y,w,h [--text MIND | --image logo.png] [--start s --end s]
//                                  [--out f.mp4] [--blend tracks.blend]       pin an overlay to a surface (match-move)
// Sims (sand pour, snow crumble, jello drop, mud slump, water splash, fracture, cloth drape; see docs/SIMS.md):
//   node tools/blendit.mjs sim add  <project.json> --preset pour [--at x,z] [--start 1.5] [--size 2] [--dur 3] [--name n]
//   node tools/blendit.mjs sim list <project.json>                             sims in the project and their bake status
//   node tools/blendit.mjs sim bake <project.json> [--force]                   bake grains caches now (fracture/cloth bake in Blender)
//   node tools/blendit.mjs blender  <project.json> --blend [out.blend] [--no-bake]   bakes every sim into the .blend
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildFromSheet, validateSheet, slug, applySheetShots, setBeats } from '../src/core/sheet.js';
import { parseTranscript, splitBeats, tagBeats, beatSheet, designShots, roughCut, beatLines, INTENTS } from '../src/core/beats.js';
import { normalizeProject } from '../src/core/model.js';
import { buildPrompt, checkProject, pacing, exportSheet, shotLines, estimateCost } from '../src/core/describe.js';
import { CAMERA_PRESETS, SPEED_PRESETS, applyCameraPreset, applySpeedPreset } from '../src/core/presets.js';
import { blenderScript } from '../src/core/blender.js';
import { findBlender } from '../server/paths.mjs';
import { validatePack, addonsByStage, installCommand, parseCheckOutput, packSummary } from '../src/core/addons.js';
import { SIM_PRESETS, SIM_PRESET_IDS, applySimPreset, normalizeSim, simObjects, simLabel, simFrames } from '../src/core/sims.js';
import { newObject } from '../src/core/model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : def; };
const pos = args.filter((a, i) => i > 0 && !a.startsWith('--') && !(args[i - 1] || '').startsWith('--'));

function load(file) {
  if (!file) die('Give a file.');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (j.app === 'blendit' && j.objects) return { project: normalizeProject(j), kind: 'project' };
  if (Array.isArray(j.shots) && j.shots[0] && 'len' in j.shots[0]) return { project: buildFromSheet(j, slug(j.title || path.basename(file, '.json').replace('.sheet', ''))), kind: 'sheet', sheet: j };
  if (j.objects) return { project: normalizeProject(j), kind: 'project' };
  die('Not a BlendIt project or story sheet.');
}
function die(msg) { console.error(msg); process.exit(2); }
function save(file, p) { fs.writeFileSync(file, JSON.stringify(p, null, 1)); }

function printBeats(p, only) {
  for (const l of beatLines(p)) {
    if (only && l.id !== only) continue;
    const notes = (l.notes || []).map((n) => (typeof n === 'string' ? n : n.text)).join(' | ');
    console.log(`${l.id}  ${l.start.toFixed(1)}-${l.end.toFixed(1)} s  ${l.intent}${l.approved ? ' (approved)' : ''}  shot ${l.shots.join(',')}: ${l.text}${l.what ? `  [what: ${l.what}]` : ''}${notes ? `  [notes: ${notes}]` : ''}`);
  }
}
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
  case 'describe': {
    const { project: p } = load(pos[0]);
    for (const l of shotLines(p)) console.log(`${l.index}. (${l.start.toFixed(1)}-${l.end.toFixed(1)} s) ${l.label}: ${l.camera}`);
    if (p.beats?.length) { console.log('\nBeats:'); printBeats(p); }
    break;
  }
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
    const blend = flag('blend');
    let simCaches = {};
    if (blend && simObjects(p).length && !flag('no-bake')) {
      const { bakeSims } = await import('../server/sims.mjs');
      const r = await bakeSims(p, dir, { log: (l) => console.log(l) });
      simCaches = r.caches;
      for (const s of r.skipped) console.log(`WARN  sim ${s.id} not baked: ${s.why}`);
      if (r.baked.length + r.reused.length) console.log(`Grains: baked ${r.baked.length}, reused ${r.reused.length}.`);
    }
    const py = path.join(dir, 'export_scene.py');
    fs.writeFileSync(py, blenderScript(p, { simCaches }));
    console.log(`Wrote ${py}`);
    if (blend) {
      const bl = findBlender();
      if (!bl) die('Blender not found. Set BLENDER_PATH, or open the .py in Blender yourself.');
      const out = path.resolve(blend === true ? path.join(dir, `${p.name}.blend`) : blend);
      const log = execFileSync(bl, ['-b', '--python', py, '--', out], { encoding: 'utf8', maxBuffer: 64 << 20 });
      const lines = log.split('\n').filter((l) => /BlendIt|Error|Traceback/.test(l));
      console.log(lines.join('\n'));
      if (!fs.existsSync(out)) die('Blender did not write the .blend.');
      console.log(`Wrote ${out}`);
    }
    break;
  }
  case 'render': {
    const { renderProject, renderBeats } = await import('../server/render.mjs');
    const file = path.resolve(pos[0]);
    if (flag('real')) {
      const { renderReal } = await import('../server/real.mjs');
      const only = typeof flag('only') === 'string' ? flag('only').split(',').map((x) => x.trim().toLowerCase()) : null;
      const opts = { projectFile: file, outDir: path.resolve(typeof flag('out') === 'string' ? flag('out') : path.dirname(file)), model: flag('prime') ? 'happywan/video-prime' : 'happywan/video', resolution: typeof flag('res') === 'string' ? flag('res').toUpperCase() : '1080P', only, force: !!flag('force'), continuity: !flag('no-continuity'), width: Number(flag('width', 1280)), look: flag('look') || 'grey' };
      const pl = (await renderReal({ ...opts, send: false })).plan;
      console.log(`${opts.model} ${opts.resolution}, edit mode, ${pl.rows.length} beat(s):`);
      for (const r of pl.rows) console.log(`  ${r.id}  ${r.seconds.toFixed(2).padStart(5)} s  ${r.action.padEnd(6)}${r.action === 'send' ? `  ~${r.credits} credits ($${r.usd})` : r.action === 'resume' ? '  already paid, will finish it' : ''}${r.padded ? '  (padded to 2 s, trimmed back)' : ''}`);
      console.log(`To send: ${pl.send} beat(s), about ${pl.credits} credits ($${pl.usd}). Cached: ${pl.cached}. Resume: ${pl.resume}. Estimate; Kie bills input + output seconds.`);
      if (!pl.send && !pl.resume) {
        if (pl.cached === pl.rows.length) { const res = await renderReal({ ...opts, send: true }); console.log(`Nothing to send; every beat is cached. Billed 0. Joined -> ${res.out}`); }
        process.exit(0);
      }
      const max = flag('max-usd') !== undefined ? Number(flag('max-usd')) : null;
      const gate = pl.resume && !pl.send ? null : process.env.BLENDIT_SEND !== '1' ? 'BLENDIT_SEND is not 1' : !flag('yes') ? 'add --yes to approve this cost' : max !== null && pl.usd > max ? `cost $${pl.usd} is over --max-usd ${max}` : null;
      if (gate) { console.log(`Not sent: ${gate}. Nothing was billed.`); process.exit(3); }
      const { kieClient } = await import('../server/kie.mjs');
      const t0 = Date.now();
      const res = await renderReal({ ...opts, send: true, client: kieClient(), log: (m) => console.log('  ' + m) });
      console.log(`Sent ${res.sent.length} (${res.sent.join(', ') || 'none'}), resumed ${res.resumed.length}, cached ${res.cached.length}. Billed about ${res.billed} credits. Joined -> ${res.out}${res.fill?.length ? `  (blockout used for: ${res.fill.join(', ')})` : ''} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
      process.exit(0);
    }
    if (flag('beats')) {
      const t0 = Date.now();
      const only = typeof flag('only') === 'string' ? flag('only').split(',').map((x) => x.trim().toLowerCase()) : null;
      const res = await renderBeats({ projectFile: file, outDir: path.resolve(flag('out') || path.dirname(file)), only, force: !!flag('force'), width: Number(flag('width', 1280)), look: flag('look') || 'grey', onBeat: (b, n, ms) => console.log(`  ${b.id}  ${n} frames  ${(ms / 1000).toFixed(1)} s`) });
      console.log(`Rendered ${res.rendered.length} beat(s)${res.rendered.length ? ` (${res.rendered.join(', ')})` : ''}, reused ${res.reused.length}. Joined ${res.frames} frames -> ${res.out} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      process.exit(0);
    }
    const frames = !!flag('frames'), stills = !!flag('stills'), storyboard = !!flag('storyboard');
    const out = path.resolve(flag('out') || path.join(path.dirname(file), storyboard ? 'storyboard.png' : stills ? 'stills.png' : frames ? 'frames.png' : 'blockout.mp4'));
    const t0 = Date.now();
    const res = await renderProject({ projectFile: file, out, frames, stills, storyboard, width: Number(flag('width', 1280)), look: flag('look') || 'grey', onProgress: (i, n) => process.stdout.write(`\r  frame ${i}/${n}`) });
    console.log(`\nWrote ${res.out} (${res.frames} frames, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    process.exit(0);
  }
  case 'cost': {
    const e = estimateCost({ seconds: Number(pos[0] || 10), resolution: flag('res', '480P'), model: flag('prime') ? 'happywan/video-prime' : 'happywan/video', refSeconds: Number(flag('ref', 0)) });
    console.log(`${e.model} ${e.resolution}: ${e.seconds} s output + ${e.refSeconds} s reference = ${e.credits} credits (about $${e.usd}). Estimate only; nothing was sent.`);
    break;
  }
  case 'beats': {
    const src = pos[0]; if (!src) die('Give a transcript (SRT, VTT, Whisper JSON, text) or a video.');
    const media = await import('../server/media.mjs');
    let transcript, name = path.basename(src), videoFile = flag('video');
    if (media.MEDIA_EXT.test(src)) {
      videoFile = videoFile || src;
      console.log(`Transcribing ${name} locally…`);
      try { transcript = media.transcribe(src); } catch (e) {
        console.log(e.message.split('\n')[0]);
        console.log('Falling back to pauses in the audio (one beat per spoken phrase, no words).');
        transcript = null;
      }
    } else transcript = fs.readFileSync(src, 'utf8');
    let cuts = [], duration;
    if (videoFile && typeof videoFile === 'string') {
      const det = media.detectCuts(videoFile); cuts = det.cuts; duration = det.duration;
      console.log(`Reference: ${path.basename(videoFile)}, ${duration} s, ${cuts.length} scene cut(s), ${det.pauses.length} pause(s).`);
      if (!transcript) transcript = { words: media.wordsFromPauses(det).map((x) => ({ word: x.w, start: x.start, end: x.end })) };
    }
    const { words, source } = parseTranscript(transcript, name);
    if (!words.length) die('No words found in the transcript.');
    const beats = splitBeats(words, { cuts, duration, min: Number(flag('min', 1.6)), target: Number(flag('target', 3.6)), max: Number(flag('max', 7)) });
    const base = typeof flag('sheet') === 'string' ? JSON.parse(fs.readFileSync(flag('sheet'), 'utf8')) : null;
    const sheet = beatSheet(beats, { base, words, title: typeof flag('title') === 'string' ? flag('title') : base?.title || path.basename(src).replace(/\.[^.]+$/, '') });
    const errs = validateSheet(sheet); if (errs.length) die('Beat sheet is not valid:\n - ' + errs.join('\n - '));
    const outFile = path.resolve(typeof flag('out') === 'string' ? flag('out') : src.replace(/(\.[^./]+)?$/, '.beats.sheet.json'));
    fs.writeFileSync(outFile, JSON.stringify(sheet, null, 1));
    const rc = roughCut(words);
    console.log(`${words.length} words (${source}) -> ${sheet.beats.length} beats, ${sheet.shots.length} shots, ${sheet.beats[sheet.beats.length - 1].end} s.`);
    if (rc.fillers.length || rc.gaps.length) console.log(`Rough cut: ${rc.fillers.length} filler word(s) and ${rc.gaps.length} long pause(s), about ${rc.removable} s you could trim.`);
    for (const b of sheet.beats) console.log(`  ${b.id}  ${b.start.toFixed(1).padStart(5)}-${b.end.toFixed(1).padEnd(5)} ${b.intent.padEnd(8)} ${b.energy.padEnd(4)} ${b.text.slice(0, 70)}`);
    const shown = (f) => (path.relative(process.cwd(), f).startsWith('..') ? f : path.relative(process.cwd(), f));
    console.log(`Wrote ${shown(outFile)}`);
    if (flag('build')) {
      const out = path.resolve(typeof flag('build') === 'string' ? flag('build') : path.join(ROOT, 'projects', slug(sheet.title)));
      const p = buildFromSheet(sheet, path.basename(out));
      fs.mkdirSync(out, { recursive: true });
      save(path.join(out, 'project.json'), p);
      fs.writeFileSync(path.join(out, 'prompt.txt'), buildPrompt(p) + '\n');
      console.log(`Built ${p.shots.length} shots -> ${shown(path.join(out, 'project.json'))}`);
      printIssues(p);
    }
    break;
  }
  case 'cuts': {
    const media = await import('../server/media.mjs');
    const r = media.detectCuts(pos[0]);
    console.log(JSON.stringify(r, null, 1));
    break;
  }
  case 'transcribe': {
    const media = await import('../server/media.mjs');
    const j = media.transcribe(pos[0]);
    const out = path.resolve(typeof flag('out') === 'string' ? flag('out') : pos[0].replace(/\.[^.]+$/, '.words.json'));
    fs.writeFileSync(out, JSON.stringify(j, null, 1));
    console.log(`Wrote ${out} (${j.segments.reduce((a, s) => a + (s.words?.length || 0), 0)} words)`);
    break;
  }
  case 'beat': {
    const { project: p } = load(pos[0]);
    const id = String(flag('id', '')).toLowerCase();
    const b = (p.beats || []).find((x) => x.id === id); if (!b) die(`No beat "${id}". Beats: ${(p.beats || []).map((x) => x.id).join(', ') || 'none'}.`);
    if (typeof flag('intent') === 'string') { if (!INTENTS[flag('intent')]) die(`Intents: ${Object.keys(INTENTS).join(', ')}`); b.intent = flag('intent'); }
    if (typeof flag('what') === 'string') b.what = flag('what');
    if (typeof flag('note') === 'string') b.notes = [...(b.notes || []), { text: flag('note') }];
    if (flag('approve')) b.approved = true;
    if (flag('unapprove')) b.approved = false;
    save(pos[0], p);
    printBeats(p, id);
    break;
  }
  case 'redesign': {
    const { project: p } = load(pos[0]);
    if (!p.beats?.length) die('No beats in this project.');
    const tagged = tagBeats(p.beats);
    const cast = p.objects.filter((o) => ['person', 'car', 'truck', 'bike', 'ball'].includes(o.type)).map((o) => ({ id: o.id, type: o.type, name: o.name, ...(o.keys.length > 1 ? { path: true } : {}) }));
    p.notes = p.notes.filter((n) => !n.beat);
    applySheetShots(p, designShots(tagged, cast));
    setBeats(p, tagged);
    save(pos[0], normalizeProject(p));
    console.log(`Re-designed ${p.shots.length} shots from ${p.beats.length} beats.`);
    printIssues(p);
    break;
  }
  case 'edit': {
    const { buildEdit, pullEdit, exportEdit } = await import('../server/edit.mjs');
    const { setBeatTrim } = await import('../src/core/edit.js');
    let file = path.resolve(pos[0] || '.');
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'project.json');
    if (!fs.existsSync(file)) die(`No project at ${file}.`);
    const log = (m) => console.log(m);
    try {
      if (flag('pull')) {
        const r = pullEdit({ projectFile: file });
        if (!r.changes.length) console.log('No trim changes in edit.blend.');
        for (const c of r.changes) console.log(`  ${c.id}  in ${c.from.in ?? '-'} -> ${c.to.in}  out ${c.from.out ?? '-'} -> ${c.to.out}  (${c.to.clip})`);
        if (r.changes.length) console.log(`Pulled ${r.changes.length} trim(s) into ${path.relative(process.cwd(), file)}`);
        process.exit(0);
      }
      if (flag('trim')) {
        const p = normalizeProject(JSON.parse(fs.readFileSync(file, 'utf8')));
        const num = (n) => (flag(n) !== undefined && flag(n) !== true ? Number(flag(n)) : undefined);
        const b = setBeatTrim(p, String(flag('trim')).toLowerCase(), { in: num('in'), out: num('out') });
        if (!b) die(`No beat "${flag('trim')}".`);
        save(file, p);
        console.log(`${b.id}: in ${b.in} s, out ${b.out} s of ${b.clipDur} s (${b.clip}). Run "blendit edit" to rebuild edit.blend.`);
        process.exit(0);
      }
      if (flag('export')) {
        const r = exportEdit({ projectFile: file, engine: flag('fast') ? 'ffmpeg' : 'blender', log });
        console.log(`Wrote ${path.relative(process.cwd(), r.out)}  ${r.duration.toFixed(2)} s, ${r.frames} frames @ ${r.fps.toFixed(2)} fps, H.264, fast start: ${r.faststart ? 'yes' : 'NO'}`);
        process.exit(r.faststart ? 0 : 1);
      }
      const t0 = Date.now();
      const r = await buildEdit({ projectFile: file, music: typeof flag('music') === 'string' ? flag('music') : undefined, bpm: flag('bpm') === true ? 'auto' : flag('bpm'), render: !flag('no-render'), pull: !flag('fresh'), log });
      const b = r.blender;
      for (const s of b.strips) console.log(`  ${s.beat}  ${s.kind.padEnd(8)} frames ${String(s.startF).padStart(4)}-${String(s.endF - 1).padEnd(4)} in ${s.inF}-${s.outF} of ${s.lenF}  ${s.clip || '(colour placeholder)'}`);
      console.log(`Wrote ${path.relative(process.cwd(), r.blend)}: ${b.strips.length} beat strips (${b.strips.filter((s) => s.kind === 'real').length} real), ${b.captionCount} captions (${b.captions}), music ${b.music ? 'yes' : 'no'}, ${b.bpm ? `${b.bpmMarkers} BPM markers at ${b.bpm} (${b.bpmMode})` : 'no BPM grid'}, ${b.frames} frames, fast start ${b.faststart ? 'on' : 'off'} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
      const off = Object.entries(b.addons).filter(([, v]) => !v).map(([k]) => k);
      if (off.length) console.log(`Not enabled in Blender: ${off.join(', ')}. Run "blendit addons install --only edit".`);
    } catch (e) { die(e.message); }
    process.exit(0);
  }
  case 'addons': {
    const dir = path.join(ROOT, 'blender', 'addons');
    const pack = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'));
    const errs = validatePack(pack); if (errs.length) die(`pack.json: ${errs.join('; ')}`);
    const sub = pos[0] || 'list';
    const profile = flag('profile'); const only = flag('only');
    const env = { ...process.env, ...(profile && profile !== true ? { BLENDER_USER_RESOURCES: path.resolve(profile) } : {}) };
    const bl = findBlender();
    if (sub === 'list') {
      const stage = flag('stage');
      for (const s of addonsByStage(pack)) {
        if (stage && stage !== s.id) continue;
        console.log(`\n${s.label.toUpperCase()}  (${s.hint})`);
        for (const a of s.addons) console.log(`  ${a.id.padEnd(40)} ${a.license.padEnd(18)} ${a.what}\n  ${''.padEnd(40)} when: ${a.when}`);
      }
      const sm = packSummary(pack); console.log(`\n${sm.name} ${sm.version}: ${sm.total} free add-ons + ${sm.tools} own tool(s). Paid, not installed: ${sm.paidFlagged.join(', ') || 'none'}.`);
      console.log(`Install: ${installCommand({ only: only && only !== true ? only.split(',') : null })}`);
    } else if (sub === 'paid') {
      for (const p of pack.paid_flagged || []) console.log(`${p.name} (${p.author}): ${p.license}\n  ${p.what}\n  limits: ${p.limits}\n  ${p.decision}\n  ${p.where.join('  ')}`);
    } else if (sub === 'install') {
      const a = [path.join(dir, 'install_pack.py')];
      if (bl) a.push('--blender', bl);
      if (profile && profile !== true) a.push('--profile', path.resolve(profile));
      if (only && only !== true) a.push('--only', only);
      try { execFileSync('python3', a, { stdio: 'inherit' }); } catch (e) { process.exit(e.status || 1); }
    } else if (sub === 'check') {
      if (!bl) die('Blender not found. Set BLENDER=/path/to/blender.');
      const a = ['-b', '--python', path.join(dir, 'check_pack.py'), '--', '--pack', path.join(dir, 'pack.json')];
      if (flag('smoke')) a.push('--smoke');
      let out = '';
      try { out = execFileSync(bl, a, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }); } catch (e) { out = e.stdout || ''; }
      const st = parseCheckOutput(out); if (!st) die('Blender did not report a pack status.');
      for (const s of addonsByStage(pack, st)) for (const x of s.addons) if (x.kind !== 'tool') console.log(`${x.state === 'on' ? 'OK ' : x.state.toUpperCase().padEnd(3)} ${s.id.padEnd(9)} ${x.id}`);
      for (const [k, v] of Object.entries(st.smoke || {})) console.log(`SMOKE ${k}: ${v}`);
      console.log(`${st.enabled}/${st.total} enabled on Blender ${st.blender}`);
      fs.mkdirSync(path.join(ROOT, '.cache'), { recursive: true });
      fs.writeFileSync(path.join(ROOT, '.cache', 'addons-status.json'), JSON.stringify({ ...st, checked: new Date().toISOString() }, null, 1));
      if (!st.ok) process.exit(1);
    } else die('addons: list | install | check | paid');
    break;
  }
  case 'reedit': {
    const target = pos[0] || die('Give a project folder or project.json.');
    const dir = target.endsWith('.json') ? path.dirname(path.resolve(target)) : path.resolve(target);
    const notes = [];
    const num = (v) => (v === undefined || v === true ? undefined : Number(v));
    if (flag('beat') || flag('t') !== undefined || flag('frame') !== undefined) notes.push({ beat: flag('beat') === true ? undefined : flag('beat'), t: num(flag('t')), frame: num(flag('frame')), text: flag('note') === true ? '' : flag('note', ''), preset: flag('preset') === true ? null : flag('preset', null) });
    else if (flag('note')) die('Say which beat the note is on: --beat b03, --t 9.2 (seconds) or --frame 220.');
    const { reedit } = await import('../server/reedit.mjs');
    const approve = !!flag('yes') && process.env.BLENDIT_SEND === '1';
    const client = approve ? (await import('../server/kie.mjs')).kieClient() : null;
    const r = await reedit({ dir, notes, vse: !!flag('vse'), model: flag('prime') ? 'happywan/video-prime' : 'happywan/video', resolution: typeof flag('res') === 'string' ? flag('res').toUpperCase() : '1080P', continuity: !flag('no-continuity'), width: +flag('width', 1280), look: flag('look') || 'grey', edit: !flag('no-edit'), undo: !!flag('undo'), approve, client, maxUsd: flag('max-usd') !== undefined ? Number(flag('max-usd')) : null, log: (m) => console.log(m) });
    console.log('\n' + r.report.markdown);
    console.log(`Report: ${r.reportFile}`);
    if (!r.report.ok) process.exit(1);
    break;
  }
  case 'track': {
    const clip = pos[0] || die('Give a real clip (mp4).');
    const { track } = await import('../server/track.mjs');
    const r = track({ clip, out: flag('out'), text: flag('text'), image: flag('image'), region: flag('region'), start: +flag('start', 0), end: +flag('end', 0), grow: flag('grow'), blend: flag('blend'), log: (m) => console.log(m) });
    console.log(`Tracked ${r.frames} frames -> ${r.out}`);
    console.log(`Drift of held-out points: median ${r.drift_px.median?.toFixed(2)} px, p95 ${r.drift_px.p95?.toFixed(2)} px (${r.drift_pct_of_overlay.p95?.toFixed(2)}% of the overlay). Fit error ${r.fit_err_px.median?.toFixed(2)} px. Overlay moved ${r.overlay_travel_px} px.`);
    if (r.blend) console.log(`Blender: ${r.blend.tracks} tracks, ${r.blend.markers} markers -> ${r.blend.blend} (corner_* tracks make a plane track)`);
    break;
  }
  case 'sim': {
    const sub = pos[0];
    const file = pos[1];
    if (sub === 'add') {
      const { project: p } = load(file);
      const preset = flag('preset', 'pour');
      if (!SIM_PRESETS[preset]) die(`Unknown sim preset ${preset}. Try: ${SIM_PRESET_IDS.join(', ')}`);
      const at = typeof flag('at') === 'string' ? flag('at').split(',').map(Number) : [0, 0];
      let sim = applySimPreset({ start: Number(flag('start', 0)) }, preset);
      sim = normalizeSim({ ...sim, ...(flag('size') ? { size: Number(flag('size')) } : {}), ...(flag('dur') ? { dur: Number(flag('dur')) } : {}), ...(flag('material') ? { material: flag('material') } : {}), ...(flag('collider') ? { collider: flag('collider') } : {}), ...(flag('pieces') ? { pieces: Number(flag('pieces')) } : {}) });
      const o = newObject('sim', { name: typeof flag('name') === 'string' ? flag('name') : simLabel(sim), pos: [at[0] || 0, 0, at[1] || 0], sim });
      p.objects.push(o);
      save(file, p);
      console.log(`Added ${o.name} (${sim.kind}, ${preset}) at ${at[0] || 0}, ${at[1] || 0}, starts ${sim.start} s, ${sim.dur} s long. id ${o.id}`);
    } else if (sub === 'list') {
      const { project: p } = load(file);
      const { cacheDirFor, cacheReady } = await import('../server/sims.mjs');
      const dir = path.dirname(path.resolve(file));
      const sims = simObjects(p);
      if (!sims.length) console.log('No sims. Add one: blendit sim add <project.json> --preset pour');
      for (const o of sims) {
        const s = normalizeSim(o.sim); const fps = p.fps || 24;
        const st = s.kind !== 'grains' ? 'bakes in Blender' : cacheReady(cacheDirFor(dir, s, fps), s, fps) ? `cached ${path.relative(dir, cacheDirFor(dir, s, fps))}` : 'not baked yet';
        console.log(`${o.id}  ${o.name.padEnd(16)} ${s.kind.padEnd(8)} ${s.preset.padEnd(8)} ${s.material || ''}  start ${s.start} s  ${simFrames(s, fps)} frames  ${st}`);
      }
    } else if (sub === 'bake') {
      const { project: p } = load(file);
      const { bakeSims } = await import('../server/sims.mjs');
      const r = await bakeSims(p, path.dirname(path.resolve(file)), { force: !!flag('force'), log: (l) => console.log(l) });
      for (const s of r.skipped) console.log(`WARN  sim ${s.id} not baked: ${s.why}`);
      console.log(`Grains: baked ${r.baked.length}, reused ${r.reused.length}, skipped ${r.skipped.length}.`);
      if (r.skipped.length) process.exit(1);
    } else if (sub === 'presets' || !sub) {
      for (const [id, x] of Object.entries(SIM_PRESETS)) console.log(`${id.padEnd(9)} ${x.label.padEnd(15)} ${x.kind.padEnd(8)} ${x.material.padEnd(9)} like Grain Operator "${x.gop}"`);
    } else die('sim: add | list | bake | presets');
    break;
  }
  case 'presets':
    console.log('Camera templates:');
    for (const p of CAMERA_PRESETS) console.log(`  ${p.id.padEnd(22)} ${p.group.padEnd(6)} ${p.hint}`);
    console.log('Speed ramps:');
    for (const s of SPEED_PRESETS) console.log(`  ${s.id.padEnd(22)} ${JSON.stringify(s.profile)}`);
    break;
  default:
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1).filter((l, i, a) => i < a.findIndex((x) => x.startsWith('import'))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
}
