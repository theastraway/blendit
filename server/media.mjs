// Media helpers for beats: scene cuts and pauses from a reference video (ffmpeg), and local speech-to-text
// with word timings (faster-whisper or whisper.cpp, whichever is installed). Nothing here uses the network
// except the first faster-whisper run, which downloads the speech model.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { findFfmpeg } from './paths.mjs';

export const MEDIA_EXT = /\.(mp4|mov|m4v|mkv|webm|avi|mp3|m4a|wav|aac|flac|ogg)$/i;

function ffmpegOrDie() {
  const ff = findFfmpeg();
  if (!ff) throw new Error('ffmpeg not found (brew install ffmpeg or set FFMPEG_PATH).');
  return ff;
}

/** Duration in seconds (ffprobe next to ffmpeg, or ffmpeg's own banner). */
export function mediaDuration(file) {
  const ff = ffmpegOrDie();
  const probe = path.join(path.dirname(ff), 'ffprobe');
  if (fs.existsSync(probe)) {
    const out = spawnSync(probe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' });
    const d = parseFloat(out.stdout); if (Number.isFinite(d)) return d;
  }
  const r = spawnSync(ff, ['-i', file], { encoding: 'utf8' });
  const m = (r.stderr || '').match(/Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
}

/**
 * Hard cuts (scene changes) and pauses (silences) in a video. Cuts help beats land where the reference
 * already cuts; pauses help when there is no transcript.
 */
export function detectCuts(file, { threshold = 0.32, noise = -35, minSilence = 0.35 } = {}) {
  const ff = ffmpegOrDie();
  const hasVideo = !/\.(mp3|m4a|wav|aac|flac|ogg)$/i.test(file);
  const cuts = [];
  if (hasVideo) {
    const r = spawnSync(ff, ['-hide_banner', '-nostats', '-i', file, '-an', '-vf', `select='gt(scene,${threshold})',showinfo`, '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
    for (const m of (r.stderr || '').matchAll(/pts_time:([\d.]+)/g)) cuts.push(Math.round(Number(m[1]) * 100) / 100);
  }
  const s = spawnSync(ff, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', `silencedetect=noise=${noise}dB:d=${minSilence}`, '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const pauses = []; let open = null;
  for (const line of (s.stderr || '').split('\n')) {
    const a = line.match(/silence_start: ([\d.]+)/); if (a) open = Number(a[1]);
    const b = line.match(/silence_end: ([\d.]+)/); if (b && open != null) { pauses.push({ start: Math.round(open * 100) / 100, end: Math.round(Number(b[1]) * 100) / 100 }); open = null; }
  }
  return { duration: Math.round(mediaDuration(file) * 100) / 100, cuts, pauses };
}

/**
 * Beats without words (music, b-roll, no speech-to-text): break at scene cuts and at the middle of each
 * pause. A pause within 0.6 s of a cut uses the cut. Returns pseudo-words, one per part.
 */
export function wordsFromPauses({ duration, pauses = [], cuts = [] }) {
  const r = (x) => Math.round(x * 100) / 100;
  const marks = [...cuts.map((t) => ({ t, cut: true })), ...pauses.map((p) => ({ t: (p.start + p.end) / 2 }))].sort((a, b) => a.t - b.t);
  const edges = [];
  for (const m of marks) {
    if (m.t < 0.8 || m.t > duration - 0.8) continue;
    const last = edges[edges.length - 1];
    if (last && m.t - last.t < 0.6) { if (m.cut && !last.cut) edges[edges.length - 1] = m; continue; }
    edges.push(m);
  }
  const ts = [0, ...edges.map((e) => e.t), duration];
  return ts.slice(0, -1).map((t, i) => ({ w: `[part ${i + 1}].`, start: r(t), end: r(ts[i + 1]) }));
}

function pythonWith(mod) {
  const cands = [process.env.BLENDIT_PYTHON, path.join(os.homedir(), '.blendit', 'venv', 'bin', 'python'), 'python3'].filter(Boolean);
  for (const py of cands) {
    const r = spawnSync(py, ['-c', `import ${mod}`], { encoding: 'utf8' });
    if (r.status === 0) return py;
  }
  return null;
}
function which(cmd) {
  const r = spawnSync('/bin/sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** What can transcribe on this machine. */
export function transcriberStatus() {
  const fw = pythonWith('faster_whisper');
  const cpp = which('whisper-cli') || which('whisper-cpp');
  return { fasterWhisper: fw, whisperCpp: cpp, model: process.env.BLENDIT_WHISPER_MODEL || null };
}

const FW_SCRIPT = `
import sys, json
from faster_whisper import WhisperModel
audio, model = sys.argv[1], sys.argv[2]
m = WhisperModel(model, device="cpu", compute_type="int8")
segs, info = m.transcribe(audio, word_timestamps=True, vad_filter=True)
out = {"language": info.language, "segments": []}
for s in segs:
    out["segments"].append({"start": s.start, "end": s.end, "text": s.text, "words": [{"word": w.word, "start": w.start, "end": w.end} for w in (s.words or [])]})
print(json.dumps(out))
`;

/**
 * Speech to text with word timings. Uses faster-whisper (pip install faster-whisper) when present,
 * else whisper.cpp (whisper-cli, needs BLENDIT_WHISPER_MODEL=/path/ggml-model.bin).
 * Returns Whisper-style JSON ({ segments: [{ words: [...] }] }).
 */
export function transcribe(file, { model = process.env.BLENDIT_WHISPER_MODEL || 'base.en' } = {}) {
  const ff = ffmpegOrDie();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'blendit-stt-'));
  const wav = path.join(tmp, 'audio.wav');
  try {
    execFileSync(ff, ['-y', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '16000', wav]);
    const st = transcriberStatus();
    if (st.fasterWhisper) {
      const r = spawnSync(st.fasterWhisper, ['-c', FW_SCRIPT, wav, model], { encoding: 'utf8', maxBuffer: 256 << 20 });
      if (r.status !== 0) throw new Error(`faster-whisper failed: ${(r.stderr || '').slice(-400)}`);
      return JSON.parse(r.stdout.trim().split('\n').pop());
    }
    if (st.whisperCpp && fs.existsSync(String(model))) {
      const base = path.join(tmp, 'out');
      const r = spawnSync(st.whisperCpp, ['-m', model, '-f', wav, '-ojf', '-of', base, '-ml', '1'], { encoding: 'utf8', maxBuffer: 256 << 20 });
      if (r.status !== 0) throw new Error(`whisper.cpp failed: ${(r.stderr || '').slice(-400)}`);
      const j = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
      const words = (j.transcription || []).map((x) => ({ word: x.text, start: x.offsets.from / 1000, end: x.offsets.to / 1000 })).filter((x) => x.word.trim());
      return { segments: [{ words }] };
    }
    throw new Error('No speech-to-text found. Install one:\n  python3 -m venv ~/.blendit/venv && ~/.blendit/venv/bin/pip install faster-whisper\nor brew install whisper-cpp and set BLENDIT_WHISPER_MODEL to a ggml model file.\nOr pass a transcript instead (SRT, VTT, Whisper JSON or text).');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
