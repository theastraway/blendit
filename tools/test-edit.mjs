#!/usr/bin/env node
// Edit-stage integration test: real Blender + ffmpeg, no browser, no network, no paid calls.
// Builds edit.blend from a small project (two blockout clips, one 30 fps "real" clip, a 120 BPM click track),
// checks the VSE inside Blender, trims a strip in Blender and pulls it back into project.json, trims a beat
// in project.json and rebuilds, then exports H.264 + fast start both ways.
// Run: node tools/test-edit.mjs   (skips with exit 0 when Blender or ffmpeg is missing)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { findBlender, findFfmpeg } from '../server/paths.mjs';
import { buildEdit, pullEdit, exportEdit, probeVideo, isFastStart, editStatus } from '../server/edit.mjs';
import { normalizeProject, newProject } from '../src/core/model.js';
import { setBeatTrim } from '../src/core/edit.js';

const bl = findBlender(), ff = findFfmpeg();
if (!bl || !ff) { console.log(`skip: ${!bl ? 'Blender' : 'ffmpeg'} not found`); process.exit(0); }

let pass = 0, fail = 0;
async function t(name, fn) { try { await fn(); pass++; console.log(`ok   ${name}`); } catch (e) { fail++; console.log(`FAIL ${name}\n     ${e.message}`); } }
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const run = (bin, args) => { const r = spawnSync(bin, args, { encoding: 'utf8', maxBuffer: 64 << 20 }); if (r.status !== 0) throw new Error(`${path.basename(bin)} ${args.slice(0, 3).join(' ')}: ${(r.stderr || '').slice(-300)}`); return r.stdout; };
const blendPy = (blend, script, tag) => {
  const f = path.join(dir, `_${tag}.py`); fs.writeFileSync(f, script);
  const out = run(bl, ['-b', blend, '--python', f]);
  const line = out.split('\n').find((l) => l.startsWith(tag + ' ')); if (!line) throw new Error(`no ${tag} from Blender`);
  return JSON.parse(line.slice(tag.length + 1));
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-edit-'));
const projectFile = path.join(dir, 'project.json');
const clip = (rel, sec, fps, color) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); run(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=640x360:rate=${fps}:duration=${sec}`, '-vf', `drawbox=c=${color}@0.5:t=fill`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, rel)]); };
clip('beats/b01.mp4', 2, 24, 'red');
clip('real/real_b02.mp4', 4, 30, 'green');
clip('beats/b03.mp4', 1.5, 24, 'blue');
run(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='0.8*sin(2*PI*880*t)*exp(-40*mod(t\\,0.5))':s=44100:d=10", '-c:a', 'pcm_s16le', path.join(dir, 'music.wav')]);
const p0 = normalizeProject({ ...newProject('edit-test'), fps: 24, aspect: '16:9', duration: 6.5, beats: [
  { id: 'b01', start: 0, end: 2, text: 'Open on the car', intent: 'hook' },
  { id: 'b02', start: 2, end: 5, text: 'The real shot', intent: 'reveal' },
  { id: 'b03', start: 5, end: 6.5, text: '', intent: 'payoff' },
] });
fs.writeFileSync(projectFile, JSON.stringify(p0, null, 1));

const VERIFY = `import bpy, json
sc = bpy.context.scene; se = sc.sequence_editor
st = sorted(se.strips_all, key=lambda s: (s.channel, s.frame_final_start))
print('VERIFY ' + json.dumps({'fps': sc.render.fps, 'end': sc.frame_end, 'codec': sc.render.ffmpeg.codec, 'format': sc.render.ffmpeg.format,
  'movies': [{'name': s.name, 'beat': s.get('blendit_beat'), 'kind': s.get('blendit_kind'), 'start': s.frame_final_start, 'end': s.frame_final_end, 'off': s.frame_offset_start, 'dur': s.frame_duration} for s in st if s.type == 'MOVIE'],
  'colors': [s.name for s in st if s.type == 'COLOR'],
  'texts': [{'text': s.text, 'start': s.frame_final_start, 'end': s.frame_final_end, 'ch': s.channel} for s in st if s.type == 'TEXT'],
  'sounds': [s.name for s in st if s.type == 'SOUND'],
  'markers': [m.name for m in sc.timeline_markers],
  'faststart': bool(getattr(getattr(sc, 'fast_start_settings_prop', None), 'use_faststart_prop', False))}))
`;
const TRIM_IN_BLENDER = `import bpy, json
se = bpy.context.scene.sequence_editor
s = [x for x in se.strips_all if x.get('blendit_beat') == 'b02'][0]
end = s.frame_final_end
s.frame_offset_start += 12      # cut 0.5 s off the head, keep the tail where it was
s.frame_start -= 0
s.frame_offset_end += 6         # and 0.25 s off the tail
bpy.ops.wm.save_mainfile()
print('TRIMMED ' + json.dumps({'off': s.frame_offset_start, 'offEnd': s.frame_offset_end}))
`;

let built;
await t('build: edit.blend with one strip per beat, captions, music, BPM markers, H.264 + fast start', async () => {
  built = await buildEdit({ projectFile, music: path.join(dir, 'music.wav'), render: false });
  const b = built.blender;
  ok(fs.existsSync(path.join(dir, 'edit.blend')), 'no edit.blend');
  ok(b.strips.length === 3 && b.strips.map((s) => s.kind).join() === 'blockout,real,blockout', JSON.stringify(b.strips));
  ok(b.captionCount === 3, `captions ${b.captionCount}`);
  // The SRT Importer add-on's import is broken on Blender 5.3 (it passes move_strips to effect_strip_add);
  // BlendIt then builds the same captions as native text strips from edit.srt.
  ok(b.captions === 'srt_importer' || (b.captions === 'native' && b.captionNote), `captions via ${b.captions}`);
  console.log(`     captions via ${b.captions}${b.captionNote ? ` (${b.captionNote})` : ''}; BPM grid via ${b.bpmMode}`);
  ok(fs.readFileSync(path.join(dir, 'edit', 'edit.srt'), 'utf8').includes('00:00:02,000 --> 00:00:06,000\nThe real shot'), 'edit.srt missing or wrong');
  ok(b.music, 'no music strip');
  ok(Math.abs(built.project.edit.bpm - 120) < 2, `bpm ${built.project.edit.bpm}`);
  ok(b.bpmMarkers >= 12, `bpm markers ${b.bpmMarkers} via ${b.bpmMode}`);
  ok(b.faststart || !b.addons.BL_FastStart, 'BL_FastStart is installed but was not switched on');
  ok(b.frames === 48 + 96 + 36, `frames ${b.frames}`);
  ok(fs.existsSync(path.join(dir, 'edit', 'conform', 'b02.mp4')), '30 fps clip was not conformed');
});

await t('open: edit.blend opens in Blender with beat strips, captions and markers in place', async () => {
  const v = blendPy(path.join(dir, 'edit.blend'), VERIFY, 'VERIFY');
  ok(v.fps === 24 && v.end === 180, `fps ${v.fps} end ${v.end}`);
  ok(v.codec === 'H264' && v.format === 'MPEG4', `${v.format}/${v.codec}`);
  ok(v.movies.map((m) => m.beat).join() === 'b01,b02,b03', JSON.stringify(v.movies));
  ok(v.movies[0].start === 1 && v.movies[0].end === 49 && v.movies[1].start === 49 && v.movies[1].end === 145 && v.movies[2].end === 181, JSON.stringify(v.movies));
  ok(v.texts.length === 3 && v.texts[0].text === 'Open on the car' && v.texts[2].text === 'B03 payoff', JSON.stringify(v.texts));
  ok(v.texts.every((x, i) => x.start === v.movies[i].start && x.end === v.movies[i].end), 'captions do not line up with the beats');
  ok(v.sounds.includes('music'), 'music strip missing');
  ok(v.markers.some((m) => m.startsWith('B01')) && v.markers.filter((m) => m.startsWith('AT:')).length >= 12, JSON.stringify(v.markers.slice(0, 6)));
  ok(v.faststart === built.blender.faststart, 'fast start setting lost in the saved file');
});

await t('round trip 1: a trim made in Blender pulls back into project.json', async () => {
  blendPy(path.join(dir, 'edit.blend'), TRIM_IN_BLENDER, 'TRIMMED');
  const r = pullEdit({ projectFile });
  ok(r.changes.length === 1 && r.changes[0].id === 'b02', JSON.stringify(r.changes));
  const p = normalizeProject(JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  const b = p.beats[1];
  ok(b.clip === 'real/real_b02.mp4' && b.in === 0.5 && b.out === 3.75 && b.clipDur === 4, JSON.stringify(b));
  ok(pullEdit({ projectFile }).changes.length === 0, 'a second pull should change nothing');
});

await t('round trip 2: a trim set in BlendIt rebuilds into Blender (and keeps the Blender trim)', async () => {
  const p = normalizeProject(JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  setBeatTrim(p, 'b01', { in: 0.25, out: 1.5 });
  fs.writeFileSync(projectFile, JSON.stringify(p, null, 1));
  const r = await buildEdit({ projectFile, render: false });
  const v = blendPy(path.join(dir, 'edit.blend'), VERIFY, 'VERIFY');
  const [m1, m2, m3] = v.movies;
  ok(m1.off === 6 && m1.end - m1.start === 30, `b01 ${JSON.stringify(m1)}`);
  ok(m2.off === 12 && m2.end - m2.start === 78 && m2.start === m1.end, `b02 ${JSON.stringify(m2)}`);
  ok(m3.start === m2.end && v.end === 30 + 78 + 36, `b03 ${JSON.stringify(m3)} end ${v.end}`);
  ok(r.blender.frames === 144 && v.texts[1].start === m2.start, 'captions did not follow the new cut');
  ok(v.sounds.includes('music') && r.project.edit.music === 'music.wav', 'music lost on rebuild');
});

await t('status: Real lane sees the real clip and the edit.blend', async () => {
  const st = editStatus({ dir, name: 'edit-test' });
  ok(st.beats.b02.kind === 'real' && st.beats.b01.kind === 'blockout' && st.beats.b02.url === '/files/edit-test/real/real_b02.mp4', JSON.stringify(st.beats));
  ok(st.blend && st.seconds === 6, JSON.stringify(st));
});

await t('export (ffmpeg): H.264, fast start, the cut length', async () => {
  const r = exportEdit({ projectFile, engine: 'ffmpeg' });
  ok(r.faststart && isFastStart(r.out), 'not fast start');
  ok(Math.abs(r.duration - 6) < 0.1, `duration ${r.duration}`);
  const codec = run(path.join(path.dirname(ff), 'ffprobe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', r.out]).trim();
  ok(codec === 'h264', codec);
});

await t('export (Blender): renders the VSE as cut, H.264 + BL_FastStart', async () => {
  const r = exportEdit({ projectFile, engine: 'blender' });
  const info = probeVideo(r.out);
  ok(r.faststart, 'not fast start');
  ok(Math.abs(info.duration - 6) < 0.1 && Math.abs(info.fps - 24) < 0.01, JSON.stringify(info));
  const codec = run(path.join(path.dirname(ff), 'ffprobe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', r.out]).trim();
  ok(codec === 'h264', codec);
});

console.log(`\n${pass} passed, ${fail} failed.  (${dir})`);
if (!fail && !process.env.KEEP) fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
