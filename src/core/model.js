// MIND Previs core data model. Pure JS, shared by the editor, the helper and the CLI.
// Units: meters and seconds. World is Y-up; the ground is y = 0. Objects face +Z at rotY = 0.

export const VERSION = 1;

let idCounter = 0;
export function uid(prefix = 'id') {
  idCounter = (idCounter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36).slice(-5)}${Math.random().toString(36).slice(2, 6)}${idCounter.toString(36)}`;
}

// Grey-box catalog. `parts` are simple primitives in the object's local frame (Y-up, +Z forward),
// used by the Blender exporter and by the editor for every type except the articulated person.
// shape: box [w,h,d] | cyl [radius, height] | sphere [radius] | cone [radius, height]
export const CATALOG = {
  person: {
    label: 'Person', height: 1.8, aim: 1.5, eye: 1.65, size: [0.5, 1.8, 0.3], subject: true,
    parts: [
      { shape: 'box', size: [0.34, 0.62, 0.2], at: [0, 1.22, 0] },
      { shape: 'sphere', size: [0.12], at: [0, 1.68, 0] },
      { shape: 'box', size: [0.14, 0.86, 0.14], at: [-0.1, 0.45, 0] },
      { shape: 'box', size: [0.14, 0.86, 0.14], at: [0.1, 0.45, 0] },
      { shape: 'box', size: [0.1, 0.62, 0.1], at: [-0.24, 1.2, 0] },
      { shape: 'box', size: [0.1, 0.62, 0.1], at: [0.24, 1.2, 0] },
      { shape: 'box', size: [0.1, 0.06, 0.06], at: [0, 1.62, 0.13], note: 'nose marks facing' },
    ],
  },
  car: {
    label: 'Car', height: 1.45, aim: 0.8, size: [1.9, 1.45, 4.5], subject: true,
    parts: [
      { shape: 'box', size: [1.85, 0.6, 4.4], at: [0, 0.55, 0] },
      { shape: 'box', size: [1.6, 0.5, 2.2], at: [0, 1.1, -0.25] },
      { shape: 'cyl', size: [0.34, 0.26], at: [-0.88, 0.34, 1.4], rot: [0, 0, 90], wheel: true },
      { shape: 'cyl', size: [0.34, 0.26], at: [0.88, 0.34, 1.4], rot: [0, 0, 90], wheel: true },
      { shape: 'cyl', size: [0.34, 0.26], at: [-0.88, 0.34, -1.4], rot: [0, 0, 90], wheel: true },
      { shape: 'cyl', size: [0.34, 0.26], at: [0.88, 0.34, -1.4], rot: [0, 0, 90], wheel: true },
    ],
  },
  truck: {
    label: 'Truck', height: 3.2, aim: 1.6, size: [2.5, 3.2, 9], subject: true,
    parts: [
      { shape: 'box', size: [2.4, 2.4, 2.2], at: [0, 1.6, 3.3] },
      { shape: 'box', size: [2.5, 2.8, 6.4], at: [0, 1.9, -1.2] },
      { shape: 'cyl', size: [0.5, 0.35], at: [-1.1, 0.5, 3.2], rot: [0, 0, 90], wheel: true },
      { shape: 'cyl', size: [0.5, 0.35], at: [1.1, 0.5, 3.2], rot: [0, 0, 90], wheel: true },
      { shape: 'cyl', size: [0.5, 0.35], at: [-1.1, 0.5, -3], rot: [0, 0, 90], wheel: true },
      { shape: 'cyl', size: [0.5, 0.35], at: [1.1, 0.5, -3], rot: [0, 0, 90], wheel: true },
    ],
  },
  bike: {
    label: 'Motorbike', height: 1.2, aim: 0.9, size: [0.7, 1.2, 2.1], subject: true,
    parts: [
      { shape: 'box', size: [0.4, 0.5, 1.3], at: [0, 0.75, 0] },
      { shape: 'cyl', size: [0.33, 0.14], at: [0, 0.33, 0.75], rot: [0, 0, 90], wheel: true },
      { shape: 'cyl', size: [0.33, 0.14], at: [0, 0.33, -0.75], rot: [0, 0, 90], wheel: true },
    ],
  },
  box: { label: 'Box', height: 1, aim: 0.5, size: [1, 1, 1], parts: [{ shape: 'box', size: [1, 1, 1], at: [0, 0.5, 0] }] },
  crate: { label: 'Crate stack', height: 2, aim: 1, size: [2, 2, 1.2], parts: [
    { shape: 'box', size: [1, 1, 1.2], at: [-0.5, 0.5, 0] }, { shape: 'box', size: [1, 1, 1.2], at: [0.5, 0.5, 0] }, { shape: 'box', size: [1, 1, 1.2], at: [0, 1.5, 0] }] },
  cylinder: { label: 'Cylinder', height: 1.2, aim: 0.6, size: [0.8, 1.2, 0.8], parts: [{ shape: 'cyl', size: [0.4, 1.2], at: [0, 0.6, 0] }] },
  ball: { label: 'Ball', height: 0.5, aim: 0.25, size: [0.5, 0.5, 0.5], subject: true, parts: [{ shape: 'sphere', size: [0.25], at: [0, 0.25, 0] }] },
  wall: { label: 'Wall', height: 3, aim: 1.5, size: [6, 3, 0.3], parts: [{ shape: 'box', size: [6, 3, 0.3], at: [0, 1.5, 0] }] },
  ramp: { label: 'Ramp', height: 1, aim: 0.5, size: [2.5, 1, 4], parts: [{ shape: 'box', size: [2.5, 0.2, 4.2], at: [0, 0.5, 0], rot: [14, 0, 0] }] },
  tree: { label: 'Tree', height: 6, aim: 3, size: [3, 6, 3], parts: [{ shape: 'cyl', size: [0.18, 2], at: [0, 1, 0] }, { shape: 'cone', size: [1.5, 4.2], at: [0, 3.9, 0] }] },
  rock: { label: 'Rock', height: 1.4, aim: 0.7, size: [2, 1.4, 1.6], parts: [{ shape: 'sphere', size: [1], at: [0, 0.4, 0], scale: [1, 0.7, 0.8] }] },
  building: { label: 'Building', height: 18, aim: 9, size: [10, 18, 10], parts: [{ shape: 'box', size: [10, 18, 10], at: [0, 9, 0] }] },
  tower: { label: 'Tower', height: 40, aim: 20, size: [8, 40, 8], parts: [{ shape: 'box', size: [8, 40, 8], at: [0, 20, 0] }] },
  lamp: { label: 'Street lamp', height: 5, aim: 4.5, size: [0.3, 5, 1.2], parts: [{ shape: 'cyl', size: [0.08, 5], at: [0, 2.5, 0] }, { shape: 'box', size: [0.25, 0.15, 1.1], at: [0, 5, 0.5] }] },
  barrier: { label: 'Barrier', height: 0.9, aim: 0.45, size: [3, 0.9, 0.5], parts: [{ shape: 'box', size: [3, 0.9, 0.5], at: [0, 0.45, 0] }] },
  chair: { label: 'Chair', height: 0.9, aim: 0.5, size: [0.5, 0.9, 0.5], parts: [{ shape: 'box', size: [0.5, 0.08, 0.5], at: [0, 0.45, 0] }, { shape: 'box', size: [0.5, 0.5, 0.06], at: [0, 0.7, -0.22] }, { shape: 'box', size: [0.06, 0.45, 0.06], at: [-0.2, 0.22, 0.2] }, { shape: 'box', size: [0.06, 0.45, 0.06], at: [0.2, 0.22, 0.2] }, { shape: 'box', size: [0.06, 0.45, 0.06], at: [-0.2, 0.22, -0.2] }, { shape: 'box', size: [0.06, 0.45, 0.06], at: [0.2, 0.22, -0.2] }] },
  table: { label: 'Table', height: 0.75, aim: 0.75, size: [1.6, 0.75, 0.9], parts: [{ shape: 'box', size: [1.6, 0.06, 0.9], at: [0, 0.73, 0] }, { shape: 'box', size: [0.08, 0.7, 0.08], at: [-0.7, 0.35, 0.35] }, { shape: 'box', size: [0.08, 0.7, 0.08], at: [0.7, 0.35, 0.35] }, { shape: 'box', size: [0.08, 0.7, 0.08], at: [-0.7, 0.35, -0.35] }, { shape: 'box', size: [0.08, 0.7, 0.08], at: [0.7, 0.35, -0.35] }] },
  water: { label: 'Water plane', height: 0, aim: 0, size: [40, 0.02, 40], parts: [{ shape: 'box', size: [40, 0.02, 40], at: [0, 0, 0] }] },
};

export const POSES = ['auto', 'stand', 'walk', 'run', 'sit', 'crouch', 'point', 'arms-up', 'fight', 'fall'];

export const GROUNDS = {
  asphalt: { label: 'Asphalt', word: 'the asphalt', color: '#8d8d8d' },
  snow: { label: 'Snow', word: 'the snow', color: '#e9e9e9' },
  concrete: { label: 'Concrete', word: 'the concrete', color: '#a4a4a4' },
  rooftop: { label: 'Rooftop', word: 'the roof', color: '#9a9a9a' },
  grass: { label: 'Grass', word: 'the grass', color: '#9b9b9b' },
  floor: { label: 'Interior floor', word: 'the floor', color: '#b0b0b0' },
  sand: { label: 'Sand', word: 'the sand', color: '#c8c8c8' },
  water: { label: 'Water', word: 'the water', color: '#7f7f7f' },
};

export function newObject(type, opts = {}) {
  const cat = CATALOG[type] || CATALOG.box;
  return {
    id: opts.id || uid(type),
    type,
    name: opts.name || cat.label,
    scale: opts.scale || [1, 1, 1],
    autoHeading: opts.autoHeading ?? !!cat.subject,
    keys: opts.keys || [{ s: 0, pos: opts.pos || [0, 0, 0], rotY: opts.rotY || 0, pose: opts.pose || 'auto' }],
  };
}

export function newCameraKey(t, pos = [0, 1.6, 8], o = {}) {
  return { id: uid('ck'), t, pos: [...pos], pan: o.pan ?? 0, tilt: o.tilt ?? 0, roll: o.roll ?? 0, lens: o.lens ?? 35, focus: o.focus ?? 5, ease: o.ease || 'smooth' };
}

export function newShot(start, end, o = {}) {
  return { id: uid('shot'), name: o.name || '', start, end, cut: o.cut ?? true, preset: o.preset || null, track: o.track || null, follow: o.follow || null, speed: o.speed || [[0, 1], [1, 1]], sceneOffset: 0, ramp: o.ramp || null };
}

export function newProject(name = 'untitled', o = {}) {
  const duration = o.duration || 10;
  return {
    version: VERSION,
    app: 'mind-previs',
    name,
    title: o.title || name,
    fps: 24,
    duration,
    aspect: '16:9',
    world: { ground: 'asphalt', size: 400, fog: 0 },
    style: o.style || 'Photoreal, cinematic, natural light.',
    sound: o.sound || '',
    look: 'grey',
    dof: { enabled: false, fstop: 2.8 },
    objects: [],
    camera: { keys: [newCameraKey(0, [0, 1.6, 8])] },
    shots: [newShot(0, duration, { cut: true })],
    notes: [],
    reference: { name: '', duration: 0, beats: [] },
  };
}

export function clone(x) { return JSON.parse(JSON.stringify(x)); }

// Bring older or hand-written projects up to the current shape.
export function normalizeProject(p) {
  const d = newProject(p.name || 'untitled');
  const out = { ...d, ...p };
  out.world = { ...d.world, ...(p.world || {}) };
  out.dof = { ...d.dof, ...(p.dof || {}) };
  out.reference = { ...d.reference, ...(p.reference || {}) };
  out.camera = { keys: (p.camera?.keys || d.camera.keys).map((k) => ({ ...newCameraKey(k.t, k.pos), ...k, id: k.id || uid('ck') })) };
  out.objects = (p.objects || []).map((o) => ({ ...newObject(o.type || 'box'), ...o }));
  out.shots = (p.shots && p.shots.length ? p.shots : d.shots).map((s) => ({ ...newShot(s.start, s.end), ...s, id: s.id || uid('shot') }));
  out.notes = (p.notes || []).map((n) => ({ id: n.id || uid('note'), t0: n.t0, t1: n.t1, what: n.what || '', fix: n.fix || '' }));
  sortProject(out);
  return out;
}

export function sortProject(p) {
  p.camera.keys.sort((a, b) => a.t - b.t);
  p.shots.sort((a, b) => a.start - b.start);
  for (const o of p.objects) o.keys.sort((a, b) => a.s - b.s);
  // shots tile [0, duration]
  if (p.shots.length) {
    p.shots[0].start = 0;
    for (let i = 0; i < p.shots.length - 1; i++) p.shots[i].end = p.shots[i + 1].start;
    p.shots[p.shots.length - 1].end = p.duration;
    p.shots[0].cut = true;
  }
  return p;
}

export function objectById(p, id) { return p.objects.find((o) => o.id === id) || null; }
export function shotAt(p, t) {
  for (let i = 0; i < p.shots.length; i++) {
    const s = p.shots[i];
    if (t >= s.start && (t < s.end || i === p.shots.length - 1)) return i;
  }
  return 0;
}
