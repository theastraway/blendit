// Blender add-on pack (the MIND Builder Pack): which free add-ons BlendIt sets up in Blender, by stage
// of the build -> simulate -> camera -> render -> edit loop. Pure functions: no fs, no network.
// The pack itself lives in blender/addons/pack.json (same file as the Claude Code blender skill).

export const STAGES = [
  { id: 'build', label: 'Build', hint: 'people, city, terrain, trees, props' },
  { id: 'simulate', label: 'Simulate', hint: 'sand, snow, goo, fluids, destruction, cloth' },
  { id: 'light', label: 'Light', hint: 'sun and sky' },
  { id: 'camera', label: 'Camera', hint: 'real-camera feel that survives video-to-video' },
  { id: 'animate', label: 'Animate', hint: 'rigs, moves, retargeting' },
  { id: 'render', label: 'Render', hint: 'per-shot renders, web MP4' },
  { id: 'edit', label: 'Edit', hint: 'cut the real video in Blender\'s sequencer' },
];

// Licenses we can auto-install without asking anyone: open source, GPL-compatible.
const FREE = /^(GPL-[23]\.0(-or-later|-only)?|MIT|Apache-2\.0|BSD-[23]-Clause|MPL-2\.0|Zlib|CC0-1\.0)/;
export function isFreeLicense(license) { return FREE.test(String(license || '').replace(/^SPDX:/, '')); }

export function validatePack(pack) {
  const errs = [];
  if (!pack || !Array.isArray(pack.extensions) || !Array.isArray(pack.core)) return ['pack needs "core" and "extensions" arrays'];
  const stages = new Set(STAGES.map((s) => s.id));
  const seen = new Set();
  for (const x of [...pack.core, ...pack.extensions, ...(pack.own_tools || [])]) {
    if (!x.id || !/^[A-Za-z0-9_]+$/.test(x.id)) errs.push(`bad id ${JSON.stringify(x.id)}`);
    if (seen.has(x.id)) errs.push(`duplicate ${x.id}`);
    seen.add(x.id);
    if (!stages.has(x.stage)) errs.push(`${x.id}: unknown stage ${x.stage}`);
    if (!x.what || !x.when) errs.push(`${x.id}: needs "what" and "when"`);
    if (!isFreeLicense(x.license)) errs.push(`${x.id}: license ${x.license} is not a free license; move it to paid_flagged`);
  }
  for (const x of pack.paid_flagged || []) if (seen.has(x.id)) errs.push(`${x.id} is both installed and paid_flagged`);
  return errs;
}

export function addonsByStage(pack, status) {
  const st = new Map((status?.addons || []).map((a) => [a.id, a]));
  const all = [
    ...pack.core.map((x) => ({ ...x, kind: 'core' })),
    ...pack.extensions.map((x) => ({ ...x, kind: 'extension' })),
    ...(pack.own_tools || []).map((x) => ({ ...x, kind: 'tool' })),
  ].map((x) => ({ ...x, state: x.kind === 'tool' ? 'tool' : st.has(x.id) ? (st.get(x.id).enabled ? 'on' : st.get(x.id).installed ? 'off' : 'missing') : 'unknown' }));
  return STAGES.map((s) => ({ ...s, addons: all.filter((x) => x.stage === s.id) })).filter((s) => s.addons.length);
}

// Shell commands that install the pack. `script` = path to install_pack.py.
export function installCommand({ script = 'blender/addons/install_pack.py', blender, only, profile } = {}) {
  const q = (s) => (/^[\w./:@=,+-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
  const parts = ['python3', q(script)];
  if (blender) parts.push('--blender', q(blender));
  if (profile) parts.push('--profile', q(profile));
  if (only && only.length) parts.push('--only', q([].concat(only).join(',')));
  return parts.join(' ');
}

// check_pack.py prints `PACKJSON {...}` as its last line.
export function parseCheckOutput(text) {
  const line = String(text || '').split(/\r?\n/).reverse().find((l) => l.startsWith('PACKJSON '));
  if (!line) return null;
  try { return JSON.parse(line.slice(9)); } catch { return null; }
}

export function packSummary(pack, status) {
  const total = pack.core.length + pack.extensions.length;
  return {
    name: pack.name, version: pack.version, total,
    free: total, tools: (pack.own_tools || []).length,
    paidFlagged: (pack.paid_flagged || []).map((p) => p.name || p.id),
    enabled: status ? status.enabled : null,
    blender: status ? status.blender : null,
    ok: status ? !!status.ok : null,
  };
}
