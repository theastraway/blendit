// Edit stage runner: probes the beats' clips, builds edit.blend in Blender (VSE), reads trims back, and
// exports the final MP4 (Blender render, or a fast ffmpeg cut). Used by `blendit edit` and /api/edit.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { findBlender, findFfmpeg } from './paths.mjs';
import { normalizeProject } from '../src/core/model.js';
import { INTENTS } from '../src/core/beats.js';
import { EDIT_BLEND, EDIT_DIR, editPlan, stampPlan, editScript, pullScript, applyTrims, estimateBpm, planSrt } from '../src/core/edit.js';

const ffprobe = () => { const ff = findFfmpeg(); if (!ff) return null; const p = path.join(path.dirname(ff), 'ffprobe'); return fs.existsSync(p) ? p : null; };

/** { duration, fps, frames } of a video file via ffprobe. */
export function probeVideo(file) {
  const pr = ffprobe(); if (!pr) throw new Error('ffprobe not found (brew install ffmpeg).');
  const r = spawnSync(pr, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate,nb_frames,duration:format=duration', '-of', 'json', file], { encoding: 'utf8' });
  const j = JSON.parse(r.stdout || '{}'); const s = j.streams?.[0] || {};
  const [a, b] = String(s.r_frame_rate || '0/1').split('/').map(Number); const fps = b ? a / b : 0;
  const duration = parseFloat(s.duration) || parseFloat(j.format?.duration) || 0;
  return { duration, fps, frames: parseInt(s.nb_frames, 10) || Math.round(duration * fps) };
}

/** Mono 11025 Hz samples of an audio/video file (ffmpeg), for BPM detection. */
export function decodeMono(file, rate = 11025, maxSeconds = 120) {
  const ff = findFfmpeg(); if (!ff) throw new Error('ffmpeg not found.');
  const r = spawnSync(ff, ['-v', 'error', '-t', String(maxSeconds), '-i', file, '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'], { maxBuffer: 512 << 20 });
  if (r.status !== 0) throw new Error(`ffmpeg could not decode ${file}`);
  const buf = r.stdout; return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4));
}

function runBlender(args, tag) {
  const bl = findBlender(); if (!bl) throw new Error('Blender not found. Set BLENDER_PATH.');
  const r = spawnSync(bl, args, { encoding: 'utf8', maxBuffer: 256 << 20 });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith(tag + ' '));
  if (!line) throw new Error(`Blender did not finish (${tag}). ${(r.stderr || r.stdout || '').split('\n').filter((l) => /Error|Traceback|BlendIt/.test(l)).slice(-6).join(' | ')}`);
  return JSON.parse(line.slice(tag.length + 1));
}

const rel = (dir, f) => path.relative(dir, f).split(path.sep).join('/');

/** Read trims from <dir>/edit.blend. Returns { strips, fps } (strips in frames) or null when there is no edit.blend. */
export function readBlendTrims(dir) {
  const blend = path.join(dir, EDIT_BLEND); if (!fs.existsSync(blend)) return null;
  const pyFile = path.join(dir, EDIT_DIR, 'edit_pull.py'); fs.mkdirSync(path.dirname(pyFile), { recursive: true });
  fs.writeFileSync(pyFile, pullScript());
  return runBlender(['-b', blend, '--python', pyFile], 'BLENDIT_PULL');
}

/** Pull trims made in Blender's VSE into project.json. Returns { changes, file }. */
export function pullEdit({ projectFile }) {
  const dir = path.dirname(projectFile);
  const p = normalizeProject(JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  const got = readBlendTrims(dir); if (!got) throw new Error(`No ${EDIT_BLEND} in ${dir}. Run "blendit edit" first.`);
  const strips = got.strips.filter((s) => s.clip && s.kind !== 'none');
  const changes = applyTrims(p, strips, p.fps);
  if (changes.length) fs.writeFileSync(projectFile, JSON.stringify(p, null, 1));
  return { changes, file: projectFile, project: p, strips: got.strips };
}

/**
 * Build <dir>/edit.blend from project.json.
 * opts: music (path), bpm (number | 'auto'), render (bool: render missing blockout clips), pull (bool: first pull
 * trims from an existing edit.blend that is newer than project.json), log (fn).
 */
export async function buildEdit({ projectFile, music, bpm, render = true, pull = true, log = () => {} } = {}) {
  const dir = path.dirname(path.resolve(projectFile));
  let p = normalizeProject(JSON.parse(fs.readFileSync(projectFile, 'utf8')));
  if (!p.beats?.length) throw new Error('This project has no beats. Run "blendit beats" on a transcript first.');
  const blend = path.join(dir, EDIT_BLEND);
  let pulled = [];
  if (pull && fs.existsSync(blend) && fs.statSync(blend).mtimeMs > fs.statSync(projectFile).mtimeMs) {
    const r = pullEdit({ projectFile }); pulled = r.changes; p = r.project;
    if (pulled.length) log(`Pulled ${pulled.length} trim(s) from ${EDIT_BLEND}: ${pulled.map((c) => c.id).join(', ')}`);
  }
  const exists = (r) => fs.existsSync(path.join(dir, r));
  let plan = editPlan(p, { exists });
  const missing = plan.strips.filter((s) => s.kind === 'none').map((s) => s.id);
  if (missing.length && render) {
    log(`Rendering blockout clips for ${missing.join(', ')} (unchanged beats are reused)…`);
    const { renderBeats } = await import('./render.mjs');
    await renderBeats({ projectFile, project: p, outDir: dir });
    plan = editPlan(p, { exists });
  }
  // Probe every clip; conform real clips whose frame rate differs from the project's (Blender plays
  // movie strips frame for frame, so a 30 fps clip would run slow on a 24 fps timeline).
  const durations = {}; const paths = {};
  for (const s of plan.strips) {
    if (!s.clip) continue;
    const abs = path.join(dir, s.clip); const info = probeVideo(abs);
    durations[s.clip] = info.duration; paths[s.clip] = abs;
    if (info.fps && Math.abs(info.fps - p.fps) > 0.01) {
      const conf = path.join(dir, EDIT_DIR, 'conform', `${s.id}.mp4`);
      if (!fs.existsSync(conf) || fs.statSync(conf).mtimeMs < fs.statSync(abs).mtimeMs) {
        fs.mkdirSync(path.dirname(conf), { recursive: true });
        const r = spawnSync(findFfmpeg(), ['-y', '-v', 'error', '-i', abs, '-vf', `fps=${p.fps}`, '-fps_mode', 'cfr', '-t', String(info.duration), '-c:v', 'libx264', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', conf]);
        if (r.status !== 0) throw new Error(`Could not conform ${s.clip} to ${p.fps} fps.`);
        log(`Conformed ${s.clip} from ${info.fps.toFixed(2)} to ${p.fps} fps`);
      }
      paths[s.clip] = conf;
      durations[s.clip] = probeVideo(conf).duration; // Blender cuts the conformed file, so trims use its length
    }
  }
  plan = editPlan(p, { exists, durations });
  stampPlan(p, plan);
  // music + tempo
  p.edit = { ...(p.edit || {}) };
  if (music) p.edit.music = rel(dir, path.resolve(music));
  const musicAbs = p.edit.music ? path.resolve(dir, p.edit.music) : null;
  if (musicAbs && !fs.existsSync(musicAbs)) throw new Error(`Music file not found: ${musicAbs}`);
  if (bpm && bpm !== 'auto') p.edit.bpm = Number(bpm);
  if ((bpm === 'auto' || (!p.edit.bpm && musicAbs)) && musicAbs) {
    const est = estimateBpm(decodeMono(musicAbs), 11025);
    if (est) { p.edit.bpm = est.bpm; log(`Music tempo ${est.bpm} BPM (confidence ${est.confidence})`); }
  }
  fs.mkdirSync(path.join(dir, EDIT_DIR), { recursive: true });
  const [w, h] = p.aspect === '9:16' ? [1080, 1920] : p.aspect === '1:1' ? [1080, 1080] : p.aspect === '2.39:1' ? [1920, 804] : [1920, 1080];
  const data = {
    fps: p.fps, resolution: [w, h],
    strips: plan.strips.map((s) => ({ id: s.id, kind: s.kind, clip: s.clip, path: s.clip ? paths[s.clip] : null, inF: s.inF, outF: s.outF, intent: s.intent, text: s.text, color: INTENTS[s.intent]?.color })),
    srt: path.join(dir, EDIT_DIR, 'edit.srt'), music: musicAbs, bpm: p.edit.bpm || null, bpmOffset: p.edit.offset || 0,
    out: blend, render: '//edit/final_',
  };
  const pyFile = path.join(dir, EDIT_DIR, 'edit_build.py'); fs.writeFileSync(pyFile, editScript(data));
  const res = runBlender(['-b', '--python', pyFile], 'BLENDIT_EDIT');
  // project.json gets the resolved clips and trims; edit.json records what Blender built.
  fs.writeFileSync(projectFile, JSON.stringify(p, null, 1));
  fs.writeFileSync(path.join(dir, EDIT_DIR, 'edit.json'), JSON.stringify({ built: new Date().toISOString(), plan, blender: res }, null, 1));
  return { blend, plan, blender: res, pulled, project: p, srt: data.srt };
}

/** Clip status per beat for the editor's Real lane: { b01: { kind, clip, url, in, out, clipDur } }. */
export function editStatus({ dir, name }) {
  const f = path.join(dir, 'project.json'); if (!fs.existsSync(f)) return null;
  const p = normalizeProject(JSON.parse(fs.readFileSync(f, 'utf8')));
  const plan = editPlan(p, { exists: (r) => fs.existsSync(path.join(dir, r)) });
  const beats = {};
  for (const s of plan.strips) beats[s.id] = { kind: s.kind, clip: s.clip, url: s.clip ? `/files/${name}/${s.clip}` : null };
  const blend = path.join(dir, EDIT_BLEND);
  return { beats, blend: fs.existsSync(blend) ? { path: EDIT_BLEND, modified: fs.statSync(blend).mtimeMs } : null, final: fs.existsSync(path.join(dir, EDIT_DIR, 'final.mp4')) ? `/files/${name}/${EDIT_DIR}/final.mp4` : null, seconds: plan.seconds };
}

/** moov atom position: true when 'moov' comes before 'mdat' (fast start). */
export function isFastStart(file) {
  const fd = fs.openSync(file, 'r'); const head = Buffer.alloc(8); let off = 0; const size = fs.statSync(file).size;
  try {
    while (off + 8 <= size) {
      fs.readSync(fd, head, 0, 8, off);
      let len = head.readUInt32BE(0); const type = head.toString('latin1', 4, 8);
      if (type === 'moov') return true;
      if (type === 'mdat') return false;
      if (len === 1) { const big = Buffer.alloc(8); fs.readSync(fd, big, 0, 8, off + 8); len = Number(big.readBigUInt64BE(0)); }
      if (len < 8) return false;
      off += len;
    }
    return false;
  } finally { fs.closeSync(fd); }
}

/**
 * Final export to <dir>/edit/final.mp4 (H.264, fast start).
 * engine 'blender': blender -b edit.blend -a (the VSE as cut, captions burned in, BL_FastStart copy).
 * engine 'ffmpeg': cut each beat's trim and join (fast, no captions), music mixed under it.
 */
export function exportEdit({ projectFile, engine = 'blender', log = () => {} }) {
  const dir = path.dirname(path.resolve(projectFile));
  const out = path.join(dir, EDIT_DIR, 'final.mp4');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (engine === 'blender') {
    const blend = path.join(dir, EDIT_BLEND); if (!fs.existsSync(blend)) throw new Error(`No ${EDIT_BLEND}. Run "blendit edit" first.`);
    const bl = findBlender(); if (!bl) throw new Error('Blender not found.');
    for (const f of fs.readdirSync(path.join(dir, EDIT_DIR))) if (/^final_\d+-\d+(-faststart)?\.mp4$/.test(f)) fs.unlinkSync(path.join(dir, EDIT_DIR, f));
    const r = spawnSync(bl, ['-b', blend, '-a'], { encoding: 'utf8', maxBuffer: 256 << 20 });
    if (r.status !== 0) throw new Error(`Blender render failed: ${(r.stderr || '').slice(-400)}`);
    const files = fs.readdirSync(path.join(dir, EDIT_DIR)).filter((f) => /^final_\d+-\d+(-faststart)?\.mp4$/.test(f));
    const fast = files.find((f) => f.endsWith('-faststart.mp4')); const plain = files.find((f) => !f.endsWith('-faststart.mp4'));
    if (!fast && !plain) throw new Error('Blender rendered no MP4.');
    const pick = path.join(dir, EDIT_DIR, fast || plain);
    if (fast) fs.renameSync(pick, out);
    else { // no Fast Start add-on: remux with the moov atom first
      const rr = spawnSync(findFfmpeg(), ['-y', '-v', 'error', '-i', pick, '-c', 'copy', '-movflags', '+faststart', out]);
      if (rr.status !== 0) throw new Error('ffmpeg remux failed.');
    }
    if (plain && fast) fs.unlinkSync(path.join(dir, EDIT_DIR, plain));
    if (!fast && plain) fs.unlinkSync(pick);
    log(`Rendered ${EDIT_BLEND} with Blender${fast ? ' (BL_FastStart)' : ' (remuxed for fast start)'}`);
  } else {
    const p = normalizeProject(JSON.parse(fs.readFileSync(projectFile, 'utf8')));
    const plan = editPlan(p, { exists: (r) => fs.existsSync(path.join(dir, r)) });
    const parts = plan.strips.filter((s) => s.clip);
    if (parts.length !== plan.strips.length) throw new Error(`No clip for ${plan.strips.filter((s) => !s.clip).map((s) => s.id).join(', ')}. Run "blendit edit" first.`);
    const fps = p.fps; const inputs = []; const filters = [];
    parts.forEach((s, i) => {
      inputs.push('-i', path.join(dir, s.clip));
      filters.push(`[${i}:v]fps=${fps},trim=start_frame=${s.inF}:end_frame=${s.outF},setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}]`);
    });
    let fc = filters.join(';') + `;${parts.map((_, i) => `[v${i}]`).join('')}concat=n=${parts.length}:v=1:a=0[v]`;
    const args = ['-y', '-v', 'error', ...inputs];
    const map = ['-map', '[v]'];
    if (p.edit?.music && fs.existsSync(path.resolve(dir, p.edit.music))) {
      args.push('-i', path.resolve(dir, p.edit.music));
      fc += `;[${parts.length}:a]atrim=0:${plan.seconds},asetpts=PTS-STARTPTS[a]`; map.push('-map', '[a]', '-c:a', 'aac', '-b:a', '192k');
    }
    args.push('-filter_complex', fc, ...map, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', out);
    const r = spawnSync(findFfmpeg(), args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`ffmpeg cut failed: ${(r.stderr || '').slice(-400)}`);
    log('Cut with ffmpeg (no captions)');
  }
  const info = probeVideo(out);
  return { out, ...info, faststart: isFastStart(out) };
}

export { planSrt };
