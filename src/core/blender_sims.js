// Blender-side Sim builders, inlined into the generated export_scene.py (see blender.js).
// Each builder bakes the sim INTO the .blend so the file is self-contained:
//   grains   -> imports the mpm_grains cache (one point-cloud mesh per frame, Geometry Nodes points)
//   fracture -> Cell Fracture add-on if it is enabled, else a built-in Voronoi split; rigid body sim
//               baked to keyframes (no rigid body world left behind)
//   cloth    -> Blender cloth solver over the collider, baked to one shape key per frame
// Python only; keep it free of backticks and dollar-brace (it sits inside a JS template literal).
export const SIM_PY = String.raw`
SIM_COLORS = {'sand': (0.76, 0.62, 0.40), 'snow': (0.95, 0.96, 1.0), 'jello': (0.9, 0.1, 0.2),
              'water': (0.25, 0.5, 0.9), 'mud': (0.25, 0.17, 0.1), 'concrete': (0.62, 0.6, 0.57), 'cloth': (0.55, 0.12, 0.14)}

def sim_mat(name, rgb, rough=0.8, trans=0.0):
    m = material(name, (rgb[0], rgb[1], rgb[2], 1.0))
    try:
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        bsdf.inputs['Roughness'].default_value = rough
        if trans: bsdf.inputs['Transmission Weight'].default_value = trans
    except Exception:
        pass
    return m

def key_visible(o, frame, visible):
    o.hide_viewport = o.hide_render = not visible
    o.keyframe_insert('hide_viewport', frame=frame); o.keyframe_insert('hide_render', frame=frame)

def hide_proxies(root, roles):
    for c in root.children:
        if c.get('blendit_sim_role') in roles:
            c.hide_render = True; c.display_type = 'WIRE'

def sim_coll(parent, name):
    c = bpy.data.collections.new('Sim ' + name); parent.children.link(c); return c

def link_to(o, coll):
    for c in list(o.users_collection): c.objects.unlink(o)
    coll.objects.link(o)

def build_grains(ob, root, coll):
    s = ob['sim']; cache = s.get('cache')
    if not cache or not os.path.exists(os.path.join(cache, 'meta.json')):
        return 'NOT BAKED (no grains cache; install the MPM venv, see docs/SIMS.md)'
    import numpy as np
    meta = json.load(open(os.path.join(cache, 'meta.json')))
    files = sorted(glob.glob(os.path.join(cache, 'frame_*.npz')))
    if not files:
        return 'NOT BAKED (empty cache ' + cache + ')'
    mname = meta.get('material', s.get('material', 'sand'))
    wet = mname in ('water', 'jello')
    mat = sim_mat('Sim ' + mname, SIM_COLORS.get(mname, (0.7, 0.7, 0.7)), 0.15 if wet else 0.85, 0.6 if wet else 0.0)
    ng = bpy.data.node_groups.new('BlendIt sim points', 'GeometryNodeTree')
    ng.interface.new_socket('Geometry', in_out='INPUT', socket_type='NodeSocketGeometry')
    ng.interface.new_socket('Geometry', in_out='OUTPUT', socket_type='NodeSocketGeometry')
    gi, go = ng.nodes.new('NodeGroupInput'), ng.nodes.new('NodeGroupOutput')
    m2p = ng.nodes.new('GeometryNodeMeshToPoints'); m2p.inputs['Radius'].default_value = float(meta['particle_radius_m'])
    smat = ng.nodes.new('GeometryNodeSetMaterial'); smat.inputs['Material'].default_value = mat
    ng.links.new(gi.outputs[0], m2p.inputs['Mesh']); ng.links.new(m2p.outputs['Points'], smat.inputs['Geometry']); ng.links.new(smat.outputs['Geometry'], go.inputs[0])
    sc_ = sim_coll(coll, ob['name'])
    start = int(s['start_frame']); n = len(files)
    for i, fpath in enumerate(files):
        f = start + i
        P = np.load(fpath)['p']
        me = bpy.data.meshes.new('%s_%04d' % (ob['name'], f))
        me.vertices.add(len(P)); me.vertices.foreach_set('co', P.ravel()); me.update()
        o = bpy.data.objects.new(me.name, me); sc_.objects.link(o)
        o.parent = root
        o['blendit_sim_frame'] = f
        mod = o.modifiers.new('Sim points', 'NODES'); mod.node_group = ng
        if i == 0:   # hold the first state until the sim starts
            key_visible(o, 1, True)
            if f > 1: key_visible(o, f, True)
        else:
            key_visible(o, f - 1, False); key_visible(o, f, True)
        if i < n - 1:
            key_visible(o, f + 1, False)   # the last frame holds to the end
    hide_proxies(root, ('emitter', 'result', 'domain'))
    return 'baked grains: %s %s, %d frames from frame %d, %d particles, cache %s' % (mname, meta.get('preset'), n, start, meta['particles'], cache)

def fracture_cell_addon(src, n):
    import addon_utils
    for mod in ('bl_ext.blender_org.cell_fracture', 'object_fracture_cell'):
        try:
            addon_utils.enable(mod, default_set=False)
        except Exception:
            pass
    if not hasattr(bpy.ops.object, 'add_fracture_cell_objects'):
        return None
    # PARTICLE_OWN needs a particle system: n points scattered through the volume, else it falls back to verts
    psm = src.modifiers.new('BlendIt seeds', 'PARTICLE_SYSTEM'); pss = psm.particle_system.settings
    pss.count = n; pss.emit_from = 'VOLUME'; pss.distribution = 'RAND'; pss.frame_start = pss.frame_end = 1
    psm.particle_system.seed = 7
    bpy.context.view_layer.update()
    before = set(bpy.data.objects)
    try:
        with bpy.context.temp_override(active_object=src, object=src, selected_objects=[src], selected_editable_objects=[src]):
            bpy.ops.object.add_fracture_cell_objects(source={'PARTICLE_OWN'}, source_limit=n, source_noise=0.0, use_recenter=True, use_remove_original=False)
    except Exception as e:
        print('BlendIt: cell fracture failed, using Voronoi fallback:', e)
        return None
    made = [o for o in bpy.data.objects if o not in before and o.type == 'MESH']
    return made or None

def fracture_voronoi(src, n, seed=7):
    import bmesh, random
    from mathutils import Vector
    rnd = random.Random(seed)
    mw = src.matrix_world
    world = [mw @ v.co for v in src.data.vertices]
    lo = Vector([min(p[i] for p in world) for i in range(3)]); hi = Vector([max(p[i] for p in world) for i in range(3)])
    seeds = [Vector([rnd.uniform(lo[i], hi[i]) for i in range(3)]) for _ in range(n)]
    out = []
    for i, p in enumerate(seeds):
        bm = bmesh.new(); bm.from_mesh(src.data); bm.transform(mw)
        for j, q in enumerate(seeds):
            if i == j or (q - p).length < 1e-6: continue
            geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
            bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(p + q) / 2, plane_no=(q - p).normalized(), clear_outer=True)
        pts = [v.co.copy() for v in bm.verts]; bm.free()
        if len(pts) < 4: continue
        h = bmesh.new()
        for c in pts: h.verts.new(c)
        res = bmesh.ops.convex_hull(h, input=h.verts[:])
        bmesh.ops.delete(h, geom=[g for g in res['geom_interior'] + res['geom_unused'] if g.is_valid], context='VERTS')
        if not h.faces: h.free(); continue
        ctr = sum((v.co for v in h.verts), Vector()) / len(h.verts)
        for v in h.verts: v.co -= ctr
        me = bpy.data.meshes.new('%s_cell' % src.name); h.to_mesh(me); h.free()
        o = bpy.data.objects.new(me.name, me); o.location = ctr
        bpy.context.scene.collection.objects.link(o)
        out.append(o)
    return out

def build_fracture(ob, root, coll):
    s = ob['sim']; k = float(s['size']); n = int(s['pieces'])
    sc = bpy.context.scene
    me = bpy.data.meshes.new(ob['name'] + ' block')
    import bmesh
    from mathutils import Matrix
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=k); bm.to_mesh(me); bm.free()
    src = bpy.data.objects.new(ob['name'] + ' block', me); sc.collection.objects.link(src)
    src.matrix_world = root.matrix_world @ Matrix.Translation((0, 0, float(s['height']) + k / 2))
    bpy.context.view_layer.update()
    # bake the root transform into the mesh so cells live in world space
    me.transform(src.matrix_world); src.matrix_world = Matrix.Identity(4)
    pieces = fracture_cell_addon(src, n); method = 'cell_fracture'
    if not pieces:
        pieces = fracture_voronoi(src, n); method = 'voronoi'
    bpy.data.objects.remove(src)
    sc_ = sim_coll(coll, ob['name'])
    mat = sim_mat('Sim concrete', SIM_COLORS['concrete'])
    for i, o in enumerate(pieces):
        link_to(o, sc_); o.name = '%s piece %02d' % (ob['name'], i + 1)
        o.data.materials.clear(); o.data.materials.append(mat)
        o.rotation_mode = 'QUATERNION'
    start = int(s['start_frame']); end = start + int(s['frames']) - 1
    if sc.rigidbody_world is None:
        with bpy.context.temp_override(scene=sc):
            bpy.ops.rigidbody.world_add()
    rbw = sc.rigidbody_world
    rbw.collection = bpy.data.collections.get('RigidBodyWorld') or bpy.data.collections.new('RigidBodyWorld')
    rbw.point_cache.frame_start = start; rbw.point_cache.frame_end = end
    ground = bpy.data.objects.get('Ground')
    bodies = list(pieces) + ([ground] if ground else [])
    for o in bodies:
        with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o]):
            bpy.ops.rigidbody.object_add(type='PASSIVE' if o == ground else 'ACTIVE')
        o.rigid_body.collision_shape = 'MESH' if o == ground else 'CONVEX_HULL'
        o.rigid_body.friction = 0.6; o.rigid_body.restitution = 0.1
        if o != ground: o.rigid_body.mass = max(0.05, k ** 3 * 2400.0 / max(1, len(pieces)) / 1000.0)
    track = {o.name: [] for o in pieces}
    for f in range(start, end + 1):
        sc.frame_set(f)
        for o in pieces: track[o.name].append(o.matrix_world.copy())
    sc.frame_set(1)
    for o in bodies:
        with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o]):
            bpy.ops.rigidbody.object_remove()
    with bpy.context.temp_override(scene=sc):
        bpy.ops.rigidbody.world_remove()
    moved = 0.0
    for o in pieces:
        mats = track[o.name]
        moved = max(moved, (mats[-1].translation - mats[0].translation).length)
        o.matrix_world = mats[0]; o.keyframe_insert('location', frame=1); o.keyframe_insert('rotation_quaternion', frame=1)
        for i, m in enumerate(mats):
            o.matrix_world = m
            o.keyframe_insert('location', frame=start + i); o.keyframe_insert('rotation_quaternion', frame=start + i)
    hide_proxies(root, ('emitter',))
    return 'baked fracture (%s): %d pieces, rigid body keyframed frames %d-%d, max travel %.2f m' % (method, len(pieces), start, end, moved)

def build_cloth(ob, root, coll):
    s = ob['sim']; k = float(s['size']); h = float(s['height']); res = int(s['res'])
    sc = bpy.context.scene
    import bmesh
    import numpy as np
    from mathutils import Matrix
    me = bpy.data.meshes.new(ob['name'] + ' cloth')
    bm = bmesh.new(); bmesh.ops.create_grid(bm, x_segments=res, y_segments=res, size=0.45 * k); bm.to_mesh(me); bm.free()
    cl = bpy.data.objects.new(ob['name'] + ' cloth', me)
    sc_ = sim_coll(coll, ob['name']); sc_.objects.link(cl)
    cl.matrix_world = root.matrix_world @ Matrix.Translation((0, 0, h))
    bpy.context.view_layer.update()
    me.transform(cl.matrix_world); cl.matrix_world = Matrix.Identity(4)
    me.materials.append(sim_mat('Sim cloth', SIM_COLORS['cloth'], 0.9))
    colliders = [c for c in root.children if c.get('blendit_sim_role') == 'collider']
    ground = bpy.data.objects.get('Ground')
    for c in colliders + ([ground] if ground else []):
        if not any(m.type == 'COLLISION' for m in c.modifiers): c.modifiers.new('Collision', 'COLLISION')
        c.collision.thickness_outer = 0.01
    mod = cl.modifiers.new('Cloth', 'CLOTH')
    mod.settings.quality = 6; mod.settings.mass = 0.25
    mod.collision_settings.distance_min = 0.008
    start = int(s['start_frame']); end = start + int(s['frames']) - 1
    mod.point_cache.frame_start = start; mod.point_cache.frame_end = end
    nv = len(me.vertices); frames = []
    for f in range(start, end + 1):
        sc.frame_set(f)
        ev = cl.evaluated_get(bpy.context.evaluated_depsgraph_get())
        co = np.empty(nv * 3, dtype=np.float32); ev.data.vertices.foreach_get('co', co); frames.append(co)
    sc.frame_set(1)
    cl.modifiers.remove(mod)
    for c in colliders + ([ground] if ground else []):
        for m in [m for m in c.modifiers if m.type == 'COLLISION']: c.modifiers.remove(m)
    cl.shape_key_add(name='Basis', from_mix=False)
    n = len(frames)
    for i, co in enumerate(frames):
        kb = cl.shape_key_add(name='f%04d' % (start + i), from_mix=False)
        kb.data.foreach_set('co', co)
        f = start + i
        if i > 0: kb.value = 0.0; kb.keyframe_insert('value', frame=f - 1)
        kb.value = 1.0; kb.keyframe_insert('value', frame=f)
        if i < n - 1: kb.value = 0.0; kb.keyframe_insert('value', frame=f + 1)
    for p in me.polygons: p.use_smooth = True
    cl.modifiers.new('Smooth', 'SUBSURF').levels = 1
    drop = float(frames[0].reshape(-1, 3)[:, 2].mean() - frames[-1].reshape(-1, 3)[:, 2].mean())
    hide_proxies(root, ('emitter',))
    return 'baked cloth (blender cloth): %d verts, %d shape keys frames %d-%d, mean drop %.2f m' % (nv, n, start, end, drop)

def build_sim(ob, root, coll):
    kind = ob['sim']['kind']
    try:
        msg = {'grains': build_grains, 'fracture': build_fracture, 'cloth': build_cloth}[kind](ob, root, coll)
    except Exception as e:
        import traceback; traceback.print_exc()
        msg = 'FAILED (%s)' % e
    line = '%s [%s %s]: %s' % (ob['name'], kind, ob['sim']['preset'], msg)
    root['blendit_sim'] = line
    print('BlendIt: sim ' + line)
    return line
`;
