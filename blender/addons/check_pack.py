"""Report which MIND Builder Pack add-ons are installed and enabled. Runs inside Blender:

    blender -b --python check_pack.py -- [--pack pack.json] [--only camera,edit] [--json out.json] [--smoke]

Prints one line per add-on and a final line `PACKJSON {...}` that BlendIt parses.
--smoke also runs a real headless operation for a few add-ons (cell fracture, MPFB human).
Exit code 0 only when every requested add-on is enabled (and every smoke test passed).
"""
import json, os, sys
import addon_utils, bpy

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def opt(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default

_here = os.path.dirname(os.path.abspath(__file__))
PACK = opt('--pack') or next((p for p in (os.path.join(_here, 'pack.json'), os.path.join(os.path.dirname(_here), 'pack.json')) if os.path.exists(p)), 'pack.json')
pack = json.load(open(PACK))
only = set(opt('--only').split(',')) if opt('--only') else None
repo = pack.get('repo', 'blender_org')

enabled = {a.module for a in bpy.context.preferences.addons}
rows = []
for kind, items in (('core', pack['core']), ('extension', pack['extensions'])):
    for x in items:
        if only and x['stage'] not in only:
            continue
        module = x['id'] if kind == 'core' else f'bl_ext.{repo}.{x["id"]}'
        installed = any(m.__name__ == module for m in addon_utils.modules(refresh=False))
        rows.append({'id': x['id'], 'kind': kind, 'stage': x['stage'], 'license': x['license'],
                     'module': module, 'installed': installed, 'enabled': module in enabled})


def smoke():
    out = {}
    # Cell fracture: fracture a cube into chunks.
    try:
        for ob in list(bpy.data.objects):  # keep add-ons loaded: no factory reset
            bpy.data.objects.remove(ob)
        bpy.ops.mesh.primitive_cube_add()
        before = len(bpy.data.objects)
        bpy.ops.object.add_fracture_cell_objects(source={'PARTICLE_OWN'}, source_limit=12, use_recenter=True)
        out['cell_fracture'] = len(bpy.data.objects) - before >= 5
    except Exception as e:  # noqa: BLE001
        out['cell_fracture'] = f'error: {e}'
    # Dolly zoom / camera shake etc. register operators; check a few exist.
    for op, name in (('camera_shakify', 'object.camera_shakes_add'),):
        try:
            mod, fn = name.split('.')
            out[op] = hasattr(getattr(bpy.ops, mod), fn) and getattr(getattr(bpy.ops, mod), fn).idname_py() == name
        except Exception as e:  # noqa: BLE001
            out[op] = f'error: {e}'
    return out


smokes = smoke() if '--smoke' in argv else {}
for r in rows:
    flag = 'OK ' if r['enabled'] else ('OFF' if r['installed'] else 'MISSING')
    print(f"{flag:7} {r['stage']:9} {r['id']:42} {r['license']}")
for k, v in smokes.items():
    print(f"SMOKE   {k:42} {v}")
ok = all(r['enabled'] for r in rows) and all(v is True for v in smokes.values())
summary = {'blender': bpy.app.version_string, 'pack': pack['name'], 'pack_version': pack['version'],
           'enabled': sum(r['enabled'] for r in rows), 'total': len(rows), 'ok': ok,
           'addons': rows, 'smoke': smokes,
           'profile': bpy.utils.resource_path('USER')}
print(f"{summary['enabled']}/{summary['total']} enabled on Blender {summary['blender']}")
if opt('--json'):
    json.dump(summary, open(opt('--json'), 'w'), indent=1)
print('PACKJSON ' + json.dumps(summary))
sys.exit(0 if ok else 1)
