# Sim objects: sand pour, snow, jello, mud, water, fracture and cloth

A **Sim** is a BlendIt object (`type: "sim"`) that stands for a physics effect in the shot. In the editor it is a
proxy (emitter, collider and result shapes tinted by material) that you place, time and frame like any prop.
On Blender export it is **baked for real** into the `.blend`, so the file opens with the sim already animated.

It is the free stand-in for Grain Operator's one-click presets (paid, flagged in `blendit addons paid`).

![Sims in the editor](screens/sims.png)

## Presets

| Preset | Kind | Material | Like Grain Operator | Baked by |
|---|---|---|---|---|
| `pour` | grains | sand | Pour | `blender/addons/mpm_grains.py` (Taichi MLS-MPM, Metal/CUDA) |
| `crumble` | grains | snow | Crumble | mpm_grains `collapse` |
| `drop` | grains | jello | Drop | mpm_grains `drop` + sphere collider |
| `slump` | grains | mud | Goo | mpm_grains `collapse` |
| `splash` | grains | water | Fluid | mpm_grains `drop` + box collider |
| `shatter` | fracture | concrete | Rigid | Cell Fracture add-on (built-in Voronoi fallback) + rigid body |
| `drape` | cloth | cloth | Soft | Blender cloth solver over a block |

Fields (inspector or `project.json` `objects[].sim`): `preset`, `size` (m), `start` (scene s), `dur` (s);
grains add `material`, `collider` (none/sphere/box), `grid` (24-128); fracture adds `pieces` (2-100) and `height`
(drop height, m); cloth adds `height` and `res`. Everything is clamped by `normalizeSim()` in `src/core/sims.js`.

## What lands in the .blend

- **Grains**: the mpm_grains cache is imported as one point mesh per frame (Geometry Nodes points with a
  material), shown one frame at a time with keyed visibility. The first state holds until `start`; the last holds
  to the end. Caches live in `<project>/sims/<fingerprint>/` and are reused while the physics is unchanged
  (moving `start` does not re-bake).
- **Fracture**: the block is split into `pieces` cells (Cell Fracture seeded by a volume particle system; a
  bmesh Voronoi split when the add-on is missing), simulated with rigid body, then **baked to keyframes**. No
  rigid body world is left in the file.
- **Cloth**: a grid drops from `height` onto the collider block and the ground, simulated with Blender cloth,
  then **baked to one shape key per frame**. For garments on a moving body, NeDO (GPU) is the route
  (see the `nedo` sub-skill of the Blender skill); its OBJ cache imports with `stop_motion_obj2` from the pack.
- A text block `blendit_sims.txt` lists what each sim baked (or why it did not).

## Use it

Editor: **+ Sim** in the Add palette, pick a preset in the inspector, then **Export > Blender file, sims baked
(.blend)** (needs `npm start`, runs Blender for you and shows a per-sim report).

CLI:
```
node tools/blendit.mjs sim presets
node tools/blendit.mjs sim add  projects/x/project.json --preset pour --at 0,0 --start 1.5 --dur 3
node tools/blendit.mjs sim list projects/x/project.json
node tools/blendit.mjs sim bake projects/x/project.json            # grains caches only, optional
node tools/blendit.mjs blender  projects/x/project.json --blend    # bakes every sim into the .blend
```

## Setup for grains (once)

Fracture and cloth need only Blender. Grains need Taichi:
```
uv venv -p 3.12 ~/.cache/mind-mpm && uv pip install -p ~/.cache/mind-mpm/bin/python taichi numpy
```
or point `MIND_MPM_PYTHON` at any Python with `taichi` and `numpy`. `MIND_MPM_ARCH` picks the backend
(default `gpu`). Without it, grains sims export as their proxy and the report says `NOT BAKED`.
A 2 m sand pour, 36 frames at grid 48, bakes in about 40 s on an M5 Max.

## Tests

- `npm test`: presets, clamping, mpm_grains flags, cache fingerprint, project round-trip, Blender script data.
- `npm run test:sims`: real Blender. Adds a fracture, a cloth drape and a sand pour through the CLI, exports
  the `.blend`, opens it and checks 12 pieces fell, 48 cloth shape keys, 24 grain frames, and cache reuse.
- `node tools/ui-sims.mjs --url http://127.0.0.1:5830 --blend`: the editor in headless Chrome (palette,
  inspector, proxy, preset switch, `/api/blender` bake report).
