// Per-beat video-to-video ("render --real") helpers that run anywhere (browser or Node): the prompt for
// one beat, what a beat costs, and the plan of which beats need a paid pass. No network, no files.
import { estimateCost, ref } from './describe.js';
import { beatFingerprint } from './beats.js';
import { beatFrameHash } from './reedit.js';

/** HappyWan rejects reference videos shorter than this, so short beats are padded and trimmed back. */
export const MIN_REF_SECONDS = 2;
export const MAX_REF_SECONDS = 45;
export const REAL_MODELS = ['happywan/video', 'happywan/video-prime'];
export const REAL_RESOLUTIONS = ['480P', '720P', '1080P'];

const endDot = (s) => { const t = String(s || '').trim(); return !t ? '' : /[.!?]$/.test(t) ? t : `${t}.`; };

/**
 * The edit prompt for one beat. Video1 is the beat's blockout clip; Image1 (when `continuity` is on) is
 * the last frame of the previous beat's real clip, so beats cut together.
 */
// Shaped like Kie's official edit example (happy-wan skill, off-15): what changes, what stays, one
// exclusions line, about 100 words. Video1 already carries the shots, so no shot-by-shot list.
export function beatPrompt(p, beat, { continuity = false } = {}) {
  const out = [];
  const cast = p.objects.filter((o) => o.desc);
  let change = 'Edit Video1. Turn the grey 3D blockout into photoreal live-action footage';
  change += cast.length ? `: ${cast.map((o) => `${ref(o)} becomes ${String(o.desc).trim().replace(/\.$/, '')}`).join('; ')}.` : '.';
  out.push(change);
  if (p.style) out.push(endDot(p.style));
  if (beat.what) out.push(endDot(beat.what));
  const notes = (beat.notes || []).map((n) => (typeof n === 'string' ? n : n.text)).filter(Boolean);
  if (notes.length) out.push(notes.map(endDot).join(' '));
  out.push(`Keep the camera move, framing, timing and every subject's position and motion exactly as in Video1${continuity ? '' : '.'}`);
  if (continuity) out[out.length - 1] += ', and match the people, vehicles, location, light and colour grade of Image1, the last frame of the previous shot.';
  out.push('No grey placeholder look, no text, no logos, no added shake.');
  return out.join(' ');
}

/** Seconds of reference video actually sent for a beat (short beats are padded up to the minimum). */
export function refSeconds(beat) { return Math.max(MIN_REF_SECONDS, Math.round((beat.end - beat.start) * 100) / 100); }

/** Credits for one beat in edit mode: the output is as long as the input, and Kie bills both. */
export function beatCost(beat, { model = 'happywan/video', resolution = '480P' } = {}) {
  const s = refSeconds(beat);
  return estimateCost({ model, resolution, seconds: s, refSeconds: s });
}

/**
 * The material a beat's real clip depends on. Two runs with the same material reuse the clip. The
 * continuity frame is deliberately NOT part of it: re-doing one beat must not re-bill its neighbours.
 */
export function realMaterial(p, beat, { model, resolution, prompt, width, look }) {
  // v2: the beat's exact frame hash (every frame it owns: camera, lens, focus, every object), so a change
  // in one beat never changes a neighbour's key. v1 used a fingerprint of nearby camera keys (+-0.5 s),
  // which also invalidated the beats on either side of an edit.
  return JSON.stringify({ v: 2, beat: beatFrameHash(p, beat, `${width}|${look}`), prompt, model, resolution });
}

/** The v1 material, so clips made before v2 still count as cached (realPlan `legacyKeys`). */
export function realMaterialV1(p, beat, { model, resolution, prompt, width, look }) {
  return JSON.stringify({ v: 1, beat: beatFingerprint(p, beat, `${width}|${look}`), prompt, model, resolution });
}

/**
 * Which beats need a paid pass. `manifest` is real/manifest.json; `keys` maps beat id -> cache key
 * (`legacyKeys`: the v1 key, still accepted for clips made before v2);
 * `exists(file)` says whether a clip is on disk.
 */
export function realPlan(p, { manifest = {}, keys, legacyKeys = {}, only = null, force = false, model, resolution, exists = () => true, fileFor }) {
  const rows = (p.beats || []).filter((b) => b.end - b.start > 1e-3).map((b) => {
    const key = keys[b.id];
    const m = manifest[b.id];
    const same = m && (m.key === key || (legacyKeys[b.id] && m.key === legacyKeys[b.id]));
    const cached = !force && same && m?.status === 'done' && exists(fileFor(b));
    const pending = !force && same && m?.status === 'pending' && !!m.taskId;
    const wanted = !only || only.includes(b.id);
    const cost = beatCost(b, { model, resolution });
    const action = cached ? 'cached' : !wanted ? 'skip' : pending ? 'resume' : 'send';
    return { id: b.id, beat: b, key, action, credits: action === 'send' ? cost.credits : 0, usd: action === 'send' ? cost.usd : 0, seconds: refSeconds(b), padded: b.end - b.start < MIN_REF_SECONDS, tooLong: b.end - b.start > MAX_REF_SECONDS };
  });
  const credits = Math.round(rows.reduce((a, r) => a + r.credits, 0) * 100) / 100;
  return { rows, credits, usd: Math.round(credits * 0.005 * 100) / 100, send: rows.filter((r) => r.action === 'send').length, resume: rows.filter((r) => r.action === 'resume').length, cached: rows.filter((r) => r.action === 'cached').length };
}
