# Checks an exported BlendIt .blend for baked sims. Run by tools/sim-e2e.mjs:
#   blender -b out.blend --python tools/sim_check.py -- result.json
# Writes counts as JSON so the Node side can assert on them.
import bpy, json, sys

sc = bpy.context.scene
out = {'pieces': 0, 'pieces_moved': 0, 'grain_frames': 0, 'grain_points': 0, 'cloth_keys': 0,
       'cloth_drop': 0.0, 'rigidbody_world': sc.rigidbody_world is not None, 'report': ''}
pieces = [o for o in bpy.data.objects if ' piece ' in o.name]
out['pieces'] = len(pieces)
for o in pieces:
    sc.frame_set(1); z0 = o.matrix_world.translation.z
    sc.frame_set(sc.frame_end); z1 = o.matrix_world.translation.z
    if abs(z1 - z0) > 0.05:
        out['pieces_moved'] += 1
grains = [o for o in bpy.data.objects if 'blendit_sim_frame' in o]
out['grain_frames'] = len(grains)
out['grain_points'] = max([len(o.data.vertices) for o in grains] or [0])
cloth = [o for o in bpy.data.objects if o.name.endswith(' cloth')]
if cloth and cloth[0].data.shape_keys:
    kb = cloth[0].data.shape_keys.key_blocks
    out['cloth_keys'] = len(kb) - 1
    zs = lambda k: sum(v.co.z for v in k.data) / len(k.data)
    out['cloth_drop'] = zs(kb[1]) - zs(kb[len(kb) - 1])
t = bpy.data.texts.get('blendit_sims.txt')
out['report'] = t.as_string() if t else ''
json.dump(out, open(sys.argv[-1], 'w'))
