// BlendIt Sim objects: sand pour, snow crumble, jello drop, mud slump, water splash, fracture, cloth drape.
// Pure JS, shared by the editor (proxy in the 3D view), the CLI and the helper (bake + Blender export).
//
// A Sim is an ordinary project object with type 'sim' and a `sim` block:
//   { preset, kind: 'grains'|'fracture'|'cloth', material, size (m), start (s, scene time), dur (s),
//     collider: 'none'|'sphere'|'box', pieces (fracture), height (m, drop height for fracture / cloth) }
// Blender export bakes it for real:
//   grains   -> blender/addons/mpm_grains.py (free Taichi MLS-MPM on Metal/CUDA), cache imported into the .blend
//   fracture -> Cell Fracture add-on (built-in Voronoi fallback) + rigid body, baked to keyframes
//   cloth    -> Blender cloth solver, baked to shape keys (NeDO is the GPU route, see docs/SIMS.md)
// It is the free stand-in for Grain Operator's one-click presets (Pour, Crumble, Drop, Splash).

export const SIM_MATERIALS = ['sand', 'snow', 'jello', 'mud', 'water'];
export const SIM_KINDS = ['grains', 'fracture', 'cloth'];
export const MPM_PRESETS = ['pour', 'drop', 'collapse', 'mix'];
export const COLLIDERS = ['none', 'sphere', 'box'];

// One-click presets. `mpm` is the mpm_grains --preset for grains.
export const SIM_PRESETS = {
  pour: { label: 'Sand pour', kind: 'grains', material: 'sand', mpm: 'pour', size: 2, dur: 3, collider: 'none', gop: 'Pour' },
  crumble: { label: 'Snow crumble', kind: 'grains', material: 'snow', mpm: 'collapse', size: 2, dur: 3, collider: 'none', gop: 'Crumble' },
  drop: { label: 'Jello drop', kind: 'grains', material: 'jello', mpm: 'drop', size: 2, dur: 3, collider: 'sphere', gop: 'Drop' },
  slump: { label: 'Mud slump', kind: 'grains', material: 'mud', mpm: 'collapse', size: 2, dur: 3, collider: 'none', gop: 'Goo' },
  splash: { label: 'Water splash', kind: 'grains', material: 'water', mpm: 'drop', size: 2, dur: 2.5, collider: 'box', gop: 'Fluid' },
  shatter: { label: 'Fracture drop', kind: 'fracture', material: 'concrete', size: 1, dur: 3, pieces: 16, height: 2.5, gop: 'Rigid' },
  drape: { label: 'Cloth drape', kind: 'cloth', material: 'cloth', size: 2, dur: 3, height: 1.4, gop: 'Soft' },
};
export const SIM_PRESET_IDS = Object.keys(SIM_PRESETS);

const num = (v, d) => (Number.isFinite(+v) ? +v : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const pick = (v, list, d) => (list.includes(v) ? v : d);

// Fill defaults and clamp every field. Unknown presets fall back to 'pour'.
export function normalizeSim(s = {}) {
  const preset = SIM_PRESETS[s.preset] ? s.preset : 'pour';
  const P = SIM_PRESETS[preset];
  const kind = pick(s.kind, SIM_KINDS, P.kind);
  const out = {
    preset,
    kind,
    size: clamp(num(s.size, P.size), 0.2, 20),
    start: clamp(num(s.start, 0), 0, 3600),
    dur: clamp(num(s.dur, P.dur), 0.25, 20),
  };
  if (kind === 'grains') {
    out.material = pick(s.material, SIM_MATERIALS, P.kind === 'grains' ? P.material : 'sand');
    out.mpm = pick(s.mpm, MPM_PRESETS, P.mpm || 'pour');
    out.collider = pick(s.collider, COLLIDERS, P.collider || 'none');
    out.grid = clamp(Math.round(num(s.grid, 48)), 24, 128);
  } else if (kind === 'fracture') {
    out.pieces = clamp(Math.round(num(s.pieces, P.pieces || 16)), 2, 100);
    out.height = clamp(num(s.height, P.height ?? 2.5), 0, 50);
  } else {
    out.height = clamp(num(s.height, P.height ?? 1.4), 0.1, 50);
    out.res = clamp(Math.round(num(s.res, 32)), 8, 96);
  }
  return out;
}

// Apply a one-click preset, keeping placement and timing the user already set.
export function applySimPreset(sim, preset) {
  const P = SIM_PRESETS[preset];
  if (!P) throw new Error(`unknown sim preset ${preset}`);
  const keep = { start: sim?.start ?? 0 };
  return normalizeSim({ ...keep, preset, kind: P.kind, material: P.material, mpm: P.mpm, size: P.size, dur: P.dur, collider: P.collider, pieces: P.pieces, height: P.height });
}

export const simLabel = (sim) => SIM_PRESETS[sim?.preset]?.label || 'Sim';

// Proxy shown in BlendIt's 3D view and as the (hidden when baked) guide in Blender.
// Local frame: Y-up, +Z forward, ground at y = 0. Mirrors the emitters in mpm_grains.py
// (unit cube -> metres: x = (u - 0.5) * size, y = u * size).
export function simParts(simIn) {
  const s = normalizeSim(simIn);
  const k = s.size;
  const parts = [];
  if (s.kind === 'grains') {
    if (s.mpm === 'pour') {
      parts.push({ shape: 'cyl', size: [0.07 * k, 0.47 * k], at: [0, 0.685 * k, 0], sim: 'emitter' });
      parts.push({ shape: 'cone', size: [0.3 * k, 0.12 * k], at: [0, 0.06 * k, 0], sim: 'result', seg: 20 });
    } else if (s.mpm === 'drop') {
      parts.push({ shape: 'box', size: [0.24 * k, 0.24 * k, 0.24 * k], at: [0, 0.67 * k, 0], sim: 'emitter' });
    } else if (s.mpm === 'collapse') {
      parts.push({ shape: 'box', size: [0.3 * k, 0.54 * k, 0.88 * k], at: [-0.29 * k, 0.27 * k, 0], sim: 'emitter' });
    } else {
      parts.push({ shape: 'box', size: [0.3 * k, 0.4 * k, 0.4 * k], at: [-0.25 * k, 0.2 * k, 0], sim: 'emitter' });
      parts.push({ shape: 'box', size: [0.3 * k, 0.4 * k, 0.4 * k], at: [0.25 * k, 0.2 * k, 0], sim: 'emitter', tone: 0.6 });
    }
    if (s.collider === 'sphere') parts.push({ shape: 'sphere', size: [0.14 * k], at: [0, 0.18 * k, 0], sim: 'collider' });
    if (s.collider === 'box') parts.push({ shape: 'box', size: [0.24 * k, 0.24 * k, 0.24 * k], at: [0, 0.12 * k, 0], sim: 'collider' });
    parts.push({ shape: 'box', size: [k, 0.01, k], at: [0, 0.005, 0], sim: 'domain', tone: 0.3 });
  } else if (s.kind === 'fracture') {
    parts.push({ shape: 'box', size: [k, k, k], at: [0, s.height + k / 2, 0], sim: 'emitter' });
  } else {
    parts.push({ shape: 'box', size: [0.9 * k, 0.01, 0.9 * k], at: [0, s.height, 0], sim: 'emitter' });
    parts.push({ shape: 'box', size: [0.3 * k, s.height * 0.8, 0.3 * k], at: [0, s.height * 0.4, 0], sim: 'collider' });
  }
  return parts;
}

// Footprint [w, h, d] in metres (contact shadow, framing).
export function simSize(simIn) {
  const s = normalizeSim(simIn);
  if (s.kind === 'fracture') return [s.size, s.height + s.size, s.size];
  if (s.kind === 'cloth') return [0.9 * s.size, s.height, 0.9 * s.size];
  return [s.size, s.size, s.size];
}

export function simFrames(simIn, fps = 24) {
  const s = normalizeSim(simIn);
  return Math.max(2, Math.round(s.dur * fps));
}

// Arguments for blender/addons/mpm_grains.py (grains only).
export function mpmArgs(simIn, fps = 24) {
  const s = normalizeSim(simIn);
  if (s.kind !== 'grains') return null;
  return ['--preset', s.mpm, '--material', s.material, '--collider', s.collider, '--grid', String(s.grid), '--frames', String(simFrames(s, fps)), '--fps', String(fps), '--size', String(s.size)];
}

// Stable cache key: same physics in -> same cache out (unchanged sims never re-bake).
export function simFingerprint(simIn, fps = 24) {
  const s = normalizeSim(simIn);
  const phys = { ...s, frames: simFrames(s, fps), fps };
  delete phys.start; // start only shifts the cache in time
  const str = JSON.stringify(phys, Object.keys(phys).sort());
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function simObjects(p) {
  return (p.objects || []).filter((o) => o.type === 'sim');
}

// One-line description for the prompt / shot sheet.
export function describeSim(o) {
  const s = normalizeSim(o.sim);
  if (s.kind === 'grains') return `${s.material} ${s.mpm === 'pour' ? 'pouring into a pile' : s.mpm === 'drop' ? 'dropping and splatting' : s.mpm === 'collapse' ? 'collapsing and spreading' : 'mixing'}`;
  if (s.kind === 'fracture') return `a block falling and shattering into ${s.pieces} pieces`;
  return 'cloth draping over a block';
}
