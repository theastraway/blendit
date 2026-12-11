"""Import an mpm_grains cache into Blender as an animated point cloud (renders in Cycles and EEVEE).

    blender -b [scene.blend] --python mpm_to_blender.py -- --cache /tmp/sand [--save out.blend]
        [--render out.mp4] [--surface] [--color 0.76,0.62,0.4] [--start 1] [--collider]

One mesh object per frame in collection "MPM <material>", each shown only on its frame, sharing one
Geometry Nodes group (Mesh to Points + material). --surface swaps points for a meshed surface
(Points to Volume -> Volume to Mesh): good for water, mud and goo. --collider adds the sim's sphere.
--render renders a quick EEVEE MP4 preview with a camera and light (for checks; real shots use your scene).
"""
import glob, json, os, sys
import bpy
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def opt(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default

cache = opt('--cache')
if not cache:
    raise SystemExit('--cache <dir> is required')
meta = json.load(open(os.path.join(cache, 'meta.json')))
files = sorted(glob.glob(os.path.join(cache, 'frame_*.npz')))
start = int(opt('--start', 1))
surface = '--surface' in argv
default_color = {'sand': (0.76, 0.62, 0.40), 'snow': (0.95, 0.96, 1.0), 'jello': (0.9, 0.1, 0.2),
                 'water': (0.25, 0.5, 0.9), 'mud': (0.25, 0.17, 0.1)}.get(meta['material'], (0.7, 0.7, 0.7))
color = tuple(float(c) for c in opt('--color').split(',')) if opt('--color') else default_color
radius = float(meta['particle_radius_m'])

# Material
mat = bpy.data.materials.new(f"MPM {meta['material']}")
mat.use_nodes = True
bsdf = mat.node_tree.nodes.get('Principled BSDF')
bsdf.inputs['Base Color'].default_value = (*color, 1.0)
bsdf.inputs['Roughness'].default_value = 0.15 if meta['material'] in ('water', 'jello') else 0.85
if meta['material'] in ('water', 'jello'):
    bsdf.inputs['Transmission Weight'].default_value = 0.6

# Geometry Nodes: points (or surface) + material
ng = bpy.data.node_groups.new('MPM points', 'GeometryNodeTree')
ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
N, L = ng.nodes, ng.links
gi, go = N.new('NodeGroupInput'), N.new('NodeGroupOutput')
m2p = N.new('GeometryNodeMeshToPoints')
m2p.inputs['Radius'].default_value = radius
last = m2p.outputs['Points']
L.new(gi.outputs[0], m2p.inputs['Mesh'])
if surface:
    p2v = N.new('GeometryNodePointsToVolume')
    p2v.inputs['Radius'].default_value = radius * 2.2
    p2v.inputs['Density'].default_value = 1.0
    v2m = N.new('GeometryNodeVolumeToMesh')
    L.new(last, p2v.inputs['Points'])
    L.new(p2v.outputs['Volume'], v2m.inputs['Volume'])
    smooth = N.new('GeometryNodeSetShadeSmooth')
    L.new(v2m.outputs['Mesh'], smooth.inputs['Geometry'])
    last = smooth.outputs['Geometry']
sm = N.new('GeometryNodeSetMaterial')
sm.inputs['Material'].default_value = mat
L.new(last, sm.inputs['Geometry'])
L.new(sm.outputs['Geometry'], go.inputs[0])

coll = bpy.data.collections.new(f"MPM {meta['material']}")
bpy.context.scene.collection.children.link(coll)
for i, fpath in enumerate(files):
    f = start + i
    P = np.load(fpath)['p']
    me = bpy.data.meshes.new(f'mpm_{f:04d}')
    me.vertices.add(len(P))
    me.vertices.foreach_set('co', P.ravel())
    me.update()
    ob = bpy.data.objects.new(f'mpm_{f:04d}', me)
    coll.objects.link(ob)
    mod = ob.modifiers.new('MPM', 'NODES')
    mod.node_group = ng
    for fr, hidden in ((f - 1, True), (f, False), (f + 1, True)):
        ob.hide_viewport = ob.hide_render = hidden
        ob.keyframe_insert('hide_viewport', frame=fr)
        ob.keyframe_insert('hide_render', frame=fr)

sc = bpy.context.scene
sc.frame_start, sc.frame_end = start, start + len(files) - 1
sc.render.fps = meta['fps']

if '--collider' in argv and meta.get('collider') == 'sphere':
    bpy.ops.mesh.primitive_uv_sphere_add(radius=meta['collider_radius_m'] * 0.97, location=meta['collider_center_m'])
    bpy.ops.object.shade_smooth()
    bpy.context.object.name = 'MPM collider'

if opt('--render'):
    out = opt('--render')
    cube = bpy.data.objects.get('Cube')  # factory-startup default cube would hide the sim
    if cube is not None and len(cube.data.vertices) == 8:
        bpy.data.objects.remove(cube)
    if not sc.camera:
        bpy.ops.object.camera_add(location=(2.6, -2.6, 1.6))
        cam = bpy.context.object
        tgt = bpy.data.objects.new('target', None)
        sc.collection.objects.link(tgt)
        tgt.location = (0, 0, 0.35)
        c = cam.constraints.new('TRACK_TO')
        c.target = tgt
        sc.camera = cam
        bpy.ops.object.light_add(type='SUN', location=(2, -1, 4))
        bpy.context.object.data.energy = 4
        bpy.ops.mesh.primitive_plane_add(size=6)
        if sc.world is None:
            sc.world = bpy.data.worlds.new('World')
        sc.world.use_nodes = True
        sc.world.node_tree.nodes['Background'].inputs[1].default_value = 0.6
    sc.render.engine = 'BLENDER_EEVEE' if 'BLENDER_EEVEE' in {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items} else 'BLENDER_EEVEE_NEXT'
    sc.render.resolution_x, sc.render.resolution_y, sc.render.resolution_percentage = 960, 540, 100
    sc.render.image_settings.media_type = 'VIDEO' if hasattr(sc.render.image_settings, 'media_type') else None
    sc.render.image_settings.file_format = 'FFMPEG'
    sc.render.ffmpeg.format, sc.render.ffmpeg.codec = 'MPEG4', 'H264'
    sc.render.filepath = out
    bpy.ops.render.render(animation=True)
    print('RENDERED', out)

if opt('--save'):
    bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath(opt('--save')))
    print('SAVED', opt('--save'))
print(f"MPM import: {len(files)} frames, {meta['particles']} particles, material {meta['material']}")
