// Blender exporter: bakes the project (camera, lens, focus, grey-box objects) into a standalone
// Python script for Blender 4.x / 5.x. Run: blender -b --python export_scene.py -- out.blend
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { GROUNDS, objectParts } from './model.js';
import { normalizeSim, simFrames } from './sims.js';
import { SIM_PY } from './blender_sims.js';
import { evaluate } from './evaluate.js';
import { buildPrompt, presetLabel } from './describe.js';
import { roadMeshes } from './roads.js';

const yUpToZUp = (v) => [r4(v[0]), r4(-v[2]), r4(v[1])];

// extruded side profile as a closed prism, in Blender coordinates
function profileMesh(pt) {
  const n = pt.pts.length, w = pt.width / 2;
  const verts = [];
  for (const x of [-w, w]) for (const [z, y] of pt.pts) verts.push(yUpToZUp([x, y, z]));
  const faces = [[...Array(n).keys()], [...Array(n).keys()].map((i) => n + i).reverse()];
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push([i, j, n + j, n + i]); }
  return { verts, faces };
}

const C = new Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1); // three (Y-up) -> blender (Z-up)
const Ci = C.clone().invert();
const r4 = (x) => Math.round(x * 10000) / 10000;

function toBlender(m, isCamera) {
  const mb = isCamera ? C.clone().multiply(m) : C.clone().multiply(m).multiply(Ci);
  const p = new Vector3(), q = new Quaternion(), s = new Vector3();
  mb.decompose(p, q, s);
  return { loc: [r4(p.x), r4(p.y), r4(p.z)], quat: [r4(q.w), r4(q.x), r4(q.y), r4(q.z)] };
}

function partsFor(o) {
  return objectParts(o).map((pt) => {
    const rot = pt.rot || [0, 0, 0];
    const m = new Matrix4().compose(new Vector3(...pt.at), new Quaternion().setFromEuler(new Euler(rot[0] * Math.PI / 180, rot[1] * Math.PI / 180, rot[2] * Math.PI / 180)), new Vector3(1, 1, 1));
    const b = toBlender(m, false);
    const sc = pt.scale || [1, 1, 1];
    let dims;
    const role = pt.sim ? { role: pt.sim } : {};
    if (pt.shape === 'profile') return { shape: 'mesh', ...profileMesh(pt), dims: [], loc: b.loc, quat: b.quat, scale: [sc[0], sc[2], sc[1]], tone: pt.tone || 0 };
    if (pt.shape === 'box') dims = [pt.size[0], pt.size[2], pt.size[1]];
    else if (pt.shape === 'cyl' || pt.shape === 'cone') dims = [pt.size[0], pt.size[1]];
    else dims = [pt.size[0]];
    return { shape: pt.shape, dims, loc: b.loc, quat: b.quat, scale: [sc[0], sc[2], sc[1]], tone: pt.tone || 0, seg: pt.seg || 24, ...role };
  });
}

export function bakeForBlender(p, opts = {}) {
  const fps = p.fps || 24;
  const frames = Math.max(1, Math.round(p.duration * fps));
  const res = opts.resolution || [1280, 720];
  const cam = [];
  const caches = opts.simCaches || {};
  const objs = p.objects.map((o) => {
    const ob = { id: o.id, name: o.name, type: o.type, scale: [o.scale[0], o.scale[2], o.scale[1]], parts: partsFor(o), frames: [] };
    if (o.type === 'sim') {
      const s = normalizeSim(o.sim);
      ob.sim = { ...s, fps, frames: simFrames(s, fps), start_frame: Math.max(1, Math.round(s.start * fps) + 1), cache: caches[o.id] || null };
    }
    return ob;
  });
  const moving = new Set(p.objects.filter((o) => o.keys.length > 1).map((o) => o.id));
  for (let f = 0; f < frames; f++) {
    const t = Math.min(p.duration, f / fps);
    const ev = evaluate(p, t);
    const c = ev.camera;
    const cm = new Matrix4().compose(new Vector3(...c.pos), new Quaternion(...c.quat), new Vector3(1, 1, 1));
    const b = toBlender(cm, true);
    cam.push([...b.loc, ...b.quat, r4(c.lens), r4(c.focus)]);
    p.objects.forEach((o, i) => {
      if (f > 0 && !moving.has(o.id)) return;
      const st = ev.objects[o.id];
      const m = new Matrix4().compose(new Vector3(...st.pos), new Quaternion().setFromEuler(new Euler(0, st.rotY * Math.PI / 180, 0)), new Vector3(1, 1, 1));
      const bo = toBlender(m, false);
      objs[i].frames.push([...bo.loc, ...bo.quat]);
    });
  }
  const markers = p.shots.map((sh, i) => ({ name: `${i + 1} ${presetLabel(sh)}${sh.cut || i === 0 ? '' : ' (cont.)'}`, frame: Math.round(sh.start * fps) + 1 }));
  // Beats: their own markers (B03 Reveal: "first words…") and frame ranges, so Blender can render one beat.
  // same tiling as render --beats (reedit.js beatFrames): a beat owns the frames whose time falls inside it
  const fr = (t) => Math.max(0, Math.ceil(t * fps - 1e-6));
  const beats = (p.beats || []).map((b) => ({ id: b.id, intent: b.intent, text: b.text || '', what: b.what || '', start: fr(b.start) + 1, end: Math.max(fr(b.start) + 1, fr(b.end)) }));
  for (const b of beats) markers.push({ name: `${b.id.toUpperCase()} ${b.intent}${b.text ? `: ${b.text.split(/\s+/).slice(0, 5).join(' ')}` : ''}`.slice(0, 63), frame: b.start, beat: true });
  return {
    title: p.title || p.name, fps, frames, resolution: res,
    ground: { color: GROUNDS[p.world?.ground]?.color || '#999999', size: p.world?.size || 400 },
    dof: p.dof || { enabled: false, fstop: 2.8 },
    camera: cam, objects: objs, markers, beats, prompt: buildPrompt(p),
    roads: roadMeshes(p).map((m) => ({ name: m.name, color: m.color, verts: m.verts.map(yUpToZUp), faces: m.faces })),
  };
}

export function blenderScript(p, opts = {}) {
  const data = JSON.stringify(bakeForBlender(p, opts));
  return `# BlendIt -> Blender scene builder (generated). Apache-2.0.
# Rebuilds the blockout camera (path, lens, focus) and the grey-box objects.
# Run:  blender -b --python export_scene.py -- /path/to/out.blend
#       add  --beat b03  to set the frame range to one beat (then render with -a for just that beat)
#  or open Blender, Scripting tab, open this file, Run Script.
import bpy, json, sys, math, os, glob

DATA = json.loads(r'''${data.replace(/'''/g, "' ' '")}''')

def hex_rgba(h):
    h = h.lstrip('#'); return (int(h[0:2], 16) / 255, int(h[2:4], 16) / 255, int(h[4:6], 16) / 255, 1.0)

def material(name, rgba):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = rgba
    try:
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        if bsdf: bsdf.inputs['Base Color'].default_value = rgba; bsdf.inputs['Roughness'].default_value = 0.8
    except Exception:
        pass
    return m

def add_part(pt, mat, parent, coll):
    s = pt['shape']; d = pt['dims']
    if s == 'box':
        bpy.ops.mesh.primitive_cube_add(size=1)
        o = bpy.context.active_object; o.scale = (d[0], d[1], d[2])
    elif s == 'cyl':
        bpy.ops.mesh.primitive_cylinder_add(radius=d[0], depth=d[1], vertices=24)
        o = bpy.context.active_object
    elif s == 'mesh':
        me = bpy.data.meshes.new('part'); me.from_pydata([tuple(v) for v in pt['verts']], [], [tuple(f) for f in pt['faces']]); me.update()
        o = bpy.data.objects.new('part', me); bpy.context.scene.collection.objects.link(o)
    elif s == 'cone':
        bpy.ops.mesh.primitive_cone_add(radius1=d[0], depth=d[1], vertices=pt.get('seg', 24))
        o = bpy.context.active_object
    else:
        bpy.ops.mesh.primitive_uv_sphere_add(radius=d[0], segments=24, ring_count=12)
        o = bpy.context.active_object
    if s == 'mesh':
        o.scale = tuple(pt['scale'])
    elif s != 'box':
        o.scale = tuple(pt['scale'])
    else:
        o.scale = (o.scale[0] * pt['scale'][0], o.scale[1] * pt['scale'][1], o.scale[2] * pt['scale'][2])
    o.rotation_mode = 'QUATERNION'
    o.rotation_quaternion = tuple(pt['quat'])
    o.location = tuple(pt['loc'])
    o.data.materials.append(mat)
    for c in list(o.users_collection): c.objects.unlink(o)
    coll.objects.link(o)
    o.parent = parent
    return o

${SIM_PY}
def main():
    argv = sys.argv
    rest = argv[argv.index('--') + 1:] if '--' in argv else []
    beat = None
    if '--beat' in rest:
        i = rest.index('--beat'); beat = rest[i + 1] if i + 1 < len(rest) else None; rest = rest[:i] + rest[i + 2:]
    out = rest[0] if rest else None
    bpy.ops.wm.read_homefile(use_empty=True)
    sc = bpy.context.scene
    sc.name = 'BlendIt'
    sc.render.fps = DATA['fps']
    sc.frame_start = 1
    sc.frame_end = DATA['frames']
    sc.render.resolution_x, sc.render.resolution_y = DATA['resolution']
    for eng in ('BLENDER_EEVEE', 'BLENDER_EEVEE_NEXT', 'BLENDER_WORKBENCH'):
        try:
            sc.render.engine = eng; break
        except Exception:
            pass
    if sc.world is None:
        sc.world = bpy.data.worlds.new('World')
    sc.world.color = (0.8, 0.8, 0.8)
    coll = bpy.data.collections.new('Blockout'); sc.collection.children.link(coll)
    grey = material('Blockout Grey', (0.6, 0.6, 0.6, 1))
    ground_mat = material('Ground', hex_rgba(DATA['ground']['color']))
    bpy.ops.mesh.primitive_plane_add(size=DATA['ground']['size'])
    g = bpy.context.active_object; g.name = 'Ground'; g.data.materials.append(ground_mat)
    for c in list(g.users_collection): c.objects.unlink(g)
    coll.objects.link(g)
    dark = material('Blockout Glass', (0.33, 0.33, 0.33, 1))
    for rd in DATA.get('roads', []):
        me = bpy.data.meshes.new(rd['name']); me.from_pydata([tuple(v) for v in rd['verts']], [], [tuple(f) for f in rd['faces']]); me.update()
        ro = bpy.data.objects.new(rd['name'], me); ro.data.materials.append(material(rd['name'], hex_rgba(rd['color']))); coll.objects.link(ro)
    # sun
    sun = bpy.data.lights.new('Sun', 'SUN'); sun.energy = 3
    so = bpy.data.objects.new('Sun', sun); so.rotation_euler = (math.radians(50), math.radians(10), math.radians(30)); coll.objects.link(so)
    # objects
    roots = {}
    for ob in DATA['objects']:
        root = bpy.data.objects.new(ob['name'], None)
        roots[ob['id']] = root
        root.empty_display_type = 'ARROWS'; root.empty_display_size = 0.5
        coll.objects.link(root)
        root.rotation_mode = 'QUATERNION'
        root.scale = tuple(ob['scale'])
        root['blendit_type'] = ob['type']
        for pt in ob['parts']:
            part = add_part(pt, dark if pt.get('tone') else grey, root, coll)
            if pt.get('role'):
                part.name = '%s %s' % (ob['name'], pt['role']); part['blendit_sim_role'] = pt['role']
        for i, fr in enumerate(ob['frames']):
            root.location = fr[0:3]; root.rotation_quaternion = fr[3:7]
            if len(ob['frames']) > 1:
                root.keyframe_insert('location', frame=i + 1); root.keyframe_insert('rotation_quaternion', frame=i + 1)
    # sims: bake for real (grains cache, fracture, cloth) after every object is placed
    bpy.context.view_layer.update()
    sim_report = []
    for ob in DATA['objects']:
        if ob.get('sim'):
            sim_report.append(build_sim(ob, roots[ob['id']], coll))
    if sim_report:
        st = bpy.data.texts.new('blendit_sims.txt'); st.write(chr(10).join(sim_report))
    # camera
    cd = bpy.data.cameras.new('BlendIt Camera')
    cd.sensor_fit = 'HORIZONTAL'; cd.sensor_width = 36.0; cd.clip_start = 0.05; cd.clip_end = 2000
    cam = bpy.data.objects.new('BlendIt Camera', cd); coll.objects.link(cam)
    cam.rotation_mode = 'QUATERNION'
    cd.dof.use_dof = bool(DATA['dof'].get('enabled'))
    cd.dof.aperture_fstop = float(DATA['dof'].get('fstop', 2.8))
    for i, fr in enumerate(DATA['camera']):
        f = i + 1
        cam.location = fr[0:3]; cam.rotation_quaternion = fr[3:7]
        cd.lens = fr[7]; cd.dof.focus_distance = fr[8]
        cam.keyframe_insert('location', frame=f); cam.keyframe_insert('rotation_quaternion', frame=f)
        cd.keyframe_insert('lens', frame=f); cd.dof.keyframe_insert('focus_distance', frame=f)
    sc.camera = cam
    for m in DATA['markers']:
        mk = sc.timeline_markers.new(m['name'], frame=m['frame'])
        if not m.get('beat'): mk.camera = cam
    if DATA.get('beats'):
        bt = bpy.data.texts.new('blendit_beats.txt')
        bt.write('\\n'.join('%s  %s  frames %d-%d  %s%s' % (b['id'].upper(), b['intent'], b['start'], b['end'], b['text'], ('  | ' + b['what']) if b['what'] else '') for b in DATA['beats']))
        if beat:
            hit = [b for b in DATA['beats'] if b['id'] == beat]
            if not hit: raise SystemExit('BlendIt: no beat ' + beat)
            sc.frame_start, sc.frame_end = hit[0]['start'], hit[0]['end']
            print('BlendIt: frame range set to beat', beat, sc.frame_start, sc.frame_end)
    txt = bpy.data.texts.new('blendit_prompt.txt'); txt.write(DATA['prompt'])
    sc.frame_set(1)
    if out:
        bpy.ops.wm.save_as_mainfile(filepath=out)
        print('BlendIt: saved', out)
    print('BlendIt: built', len(DATA['objects']), 'objects,', DATA['frames'], 'frames')

main()
`;
}
