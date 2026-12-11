// blendit track: match-move a real clip and pin an overlay to a surface in it (tools/track.py), then hand
// the tracks to Blender as a Movie Clip (blender/reedit/clip_tracks.py). No v2v pass, no spend.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findFfmpeg } from './paths.mjs';
import { runBlender } from './reedit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TRACK_VENV = process.env.BLENDIT_TRACK_VENV || path.join(os.homedir(), '.cache', 'blendit', 'track-venv');

/** Python with OpenCV: $BLENDIT_PYTHON, else a private venv made on first use (free, from PyPI). */
export function trackPython({ install = true, log = () => {} } = {}) {
  if (process.env.BLENDIT_PYTHON) return process.env.BLENDIT_PYTHON;
  const py = path.join(TRACK_VENV, 'bin', 'python');
  const has = () => { try { execFileSync(py, ['-c', 'import cv2, numpy'], { stdio: 'ignore' }); return true; } catch { return false; } };
  if (fs.existsSync(py) && has()) return py;
  if (!install) throw new Error(`OpenCV not found. Run: python3 -m venv ${TRACK_VENV} && ${py} -m pip install opencv-python-headless numpy`);
  log(`Installing OpenCV for tracking into ${TRACK_VENV} (one time) ...`);
  fs.mkdirSync(path.dirname(TRACK_VENV), { recursive: true });
  if (!fs.existsSync(py)) execFileSync('python3', ['-m', 'venv', TRACK_VENV], { stdio: 'inherit' });
  execFileSync(py, ['-m', 'pip', 'install', '-q', 'opencv-python-headless', 'numpy'], { stdio: 'inherit' });
  return py;
}

/**
 * Track `clip` and pin an overlay. Returns the tracker's summary plus { out, json, blend }.
 * region: "x,y,w,h" (0-1, on the first tracked frame). blend: write tracks into this .blend too.
 */
export function track({ clip, out, text, image, region, start = 0, end = 0, grow, blend = null, log = () => {} }) {
  if (!clip || !fs.existsSync(clip)) throw new Error(`No clip: ${clip}`);
  out = out || clip.replace(/\.[^.]+$/, '') + '.tracked.mp4';
  const json = out.replace(/\.mp4$/, '') + '.track.json';
  const args = [path.join(ROOT, 'tools', 'track.py'), '--clip', clip, '--out', out, '--json', json, '--ffmpeg', findFfmpeg() || 'ffmpeg', '--start', String(start), '--end', String(end)];
  if (region) args.push('--region', region);
  if (text) args.push('--text', text);
  if (image) args.push('--image', image);
  if (grow) args.push('--grow', String(grow));
  const py = trackPython({ log });
  const stdout = execFileSync(py, ['-I', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const line = stdout.split('\n').find((l) => l.startsWith('BLENDIT_TRACK '));
  if (!line) throw new Error(`Tracker printed no result:\n${stdout.slice(-600)}`);
  const summary = JSON.parse(line.slice('BLENDIT_TRACK '.length));
  let blendInfo = null;
  if (blend) blendInfo = runBlender('clip_tracks.py', { args: [json, path.resolve(blend)], tag: 'BLENDIT_CLIP' });
  return { ...summary, out, json, blend: blendInfo };
}
