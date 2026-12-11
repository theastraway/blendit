#!/usr/bin/env python3
"""mpm_grains: free GPU MPM for Blender shots. Sand, snow, jello, mud and water on Apple Metal
(or CUDA/Vulkan/CPU). It is our free stand-in for Grain Operator's PBD/MPM.

MLS-MPM (Hu et al. 2018) with APIC transfer. Sand uses Drucker-Prager plasticity (Klar et al. 2016),
snow uses Stomakhin et al. 2013, jello is elastic, water is weakly compressible. Pattern from the
Apache-2.0 Taichi examples (mpm88 / mpm128 / taichi_elements); written fresh here.

Setup once (Python 3.12 venv with Taichi):
    uv venv -p 3.12 ~/.cache/mind-mpm && uv pip install -p ~/.cache/mind-mpm/bin/python taichi numpy

Run:
    ~/.cache/mind-mpm/bin/python mpm_grains.py --preset pour --material sand --frames 96 --out /tmp/sand
    ~/.cache/mind-mpm/bin/python mpm_grains.py --preset drop --material jello --collider sphere --out /tmp/jello
    ~/.cache/mind-mpm/bin/python mpm_grains.py --preset mix --out /tmp/mix     # sand block + water block

Writes <out>/frame_0001.npz ... (positions in metres, Blender Z-up) and <out>/meta.json.
Import with:  blender -b scene.blend --python mpm_to_blender.py -- --cache <out>
"""
import argparse, json, math, os, time
import numpy as np
import taichi as ti

MATERIALS = {'water': 0, 'jello': 1, 'snow': 2, 'sand': 3, 'mud': 4}

ap = argparse.ArgumentParser()
ap.add_argument('--preset', default='pour', choices=['pour', 'drop', 'mix', 'collapse'])
ap.add_argument('--material', default='sand', choices=list(MATERIALS))
ap.add_argument('--collider', default='none', choices=['none', 'sphere', 'box'])
ap.add_argument('--grid', type=int, default=64, help='Grid cells per side (64 fast, 96-128 finer).')
ap.add_argument('--ppc', type=int, default=8, help='Particles per cell inside the emitter volume.')
ap.add_argument('--frames', type=int, default=96)
ap.add_argument('--fps', type=int, default=24)
ap.add_argument('--size', type=float, default=2.0, help='Domain edge in metres in Blender.')
ap.add_argument('--E', type=float, default=None, help="Young's modulus override (stiffness).")
ap.add_argument('--arch', default='gpu', choices=['gpu', 'cpu', 'metal', 'cuda', 'vulkan'])
ap.add_argument('--out', required=True)
ap.add_argument('--seed', type=int, default=7)
a = ap.parse_args()

ti.init(arch=getattr(ti, a.arch), default_fp=ti.f32, random_seed=a.seed)
np.random.seed(a.seed)

n_grid = a.grid
dx = 1.0 / n_grid
inv_dx = float(n_grid)
dt = 1e-4 * (64.0 / n_grid)
p_vol = (dx * 0.5) ** 3
p_rho = 1.0
p_mass = p_vol * p_rho
E = a.E if a.E else {'water': 4e3, 'jello': 2e3, 'snow': 1.4e4, 'sand': 4e4, 'mud': 6e3}[a.material]
nu = 0.3 if a.material != 'sand' else 0.2
mu_0 = E / (2 * (1 + nu))
la_0 = E * nu / ((1 + nu) * (1 - 2 * nu))
phi = math.radians(40.0)  # sand friction angle
alpha = math.sqrt(2 / 3) * 2 * math.sin(phi) / (3 - math.sin(phi))
gravity = 9.8 / a.size * 1.0  # domain units: 1 unit = a.size metres
bound = 3


# ---- emitters ---------------------------------------------------------------------------------
def box(lo, hi, mat):
    vol = np.prod(np.array(hi) - np.array(lo))
    n = int(vol / dx ** 3 * a.ppc)
    pts = np.random.rand(n, 3) * (np.array(hi) - np.array(lo)) + np.array(lo)
    return pts, np.full(n, MATERIALS[mat], np.int32)


def cylinder(c, r, y0, y1, mat):
    vol = math.pi * r * r * (y1 - y0)
    n = int(vol / dx ** 3 * a.ppc)
    ang = np.random.rand(n) * 2 * math.pi
    rr = r * np.sqrt(np.random.rand(n))
    pts = np.stack([c[0] + rr * np.cos(ang), np.random.rand(n) * (y1 - y0) + y0, c[1] + rr * np.sin(ang)], 1)
    return pts, np.full(n, MATERIALS[mat], np.int32)


m = a.material
if a.preset == 'pour':        # tall column released high up: pours and piles
    parts = [cylinder((0.5, 0.5), 0.07, 0.45, 0.92, m)]
elif a.preset == 'drop':      # a block falls and hits the floor (or the collider)
    parts = [box((0.38, 0.55, 0.38), (0.62, 0.79, 0.62), m)]
elif a.preset == 'collapse':  # dam break / column collapse
    parts = [box((0.06, 0.06, 0.06), (0.36, 0.6, 0.94), m)]
else:                         # mix: sand block + water block
    parts = [box((0.1, 0.1, 0.3), (0.4, 0.5, 0.7), 'sand'), box((0.6, 0.1, 0.3), (0.9, 0.5, 0.7), 'water')]
X0 = np.concatenate([p[0] for p in parts]).astype(np.float32)
M0 = np.concatenate([p[1] for p in parts]).astype(np.int32)
n_particles = len(X0)

x = ti.Vector.field(3, ti.f32, n_particles)
v = ti.Vector.field(3, ti.f32, n_particles)
C = ti.Matrix.field(3, 3, ti.f32, n_particles)
F = ti.Matrix.field(3, 3, ti.f32, n_particles)
Jp = ti.field(ti.f32, n_particles)
mat = ti.field(ti.i32, n_particles)
grid_v = ti.Vector.field(3, ti.f32, (n_grid,) * 3)
grid_m = ti.field(ti.f32, (n_grid,) * 3)
col_kind = {'none': 0, 'sphere': 1, 'box': 2}[a.collider]
col_c = ti.Vector([0.5, 0.18, 0.5])
col_r = 0.14


@ti.func
def sand_projection(sig, p):
    out = ti.Matrix.identity(ti.f32, 3)
    eps = ti.Vector([ti.log(ti.max(ti.abs(sig[i, i]), 1e-4)) for i in ti.static(range(3))])
    tr = eps.sum() + Jp[p]
    eh = eps - tr / 3.0
    ehn = eh.norm() + 1e-20
    if tr >= 0.0:
        Jp[p] = tr
    else:
        Jp[p] = 0.0
        dg = ehn + (3.0 * la_0 + 2.0 * mu_0) / (2.0 * mu_0) * tr * alpha
        for i in ti.static(range(3)):
            out[i, i] = ti.exp(eps[i] - ti.max(0.0, dg) / ehn * eh[i])
    return out


@ti.kernel
def substep():
    for I in ti.grouped(grid_m):
        grid_v[I] = ti.Vector.zero(ti.f32, 3)
        grid_m[I] = 0.0
    for p in x:
        base = (x[p] * inv_dx - 0.5).cast(int)
        fx = x[p] * inv_dx - base.cast(float)
        w = [0.5 * (1.5 - fx) ** 2, 0.75 - (fx - 1) ** 2, 0.5 * (fx - 0.5) ** 2]
        F[p] = (ti.Matrix.identity(ti.f32, 3) + dt * C[p]) @ F[p]
        stress = ti.Matrix.zero(ti.f32, 3, 3)
        if mat[p] == 3:  # sand
            U, sig, V = ti.svd(F[p])
            sig = sand_projection(sig, p)
            F[p] = U @ sig @ V.transpose()
            lsum = 0.0
            center = ti.Matrix.zero(ti.f32, 3, 3)
            for i in ti.static(range(3)):
                lsum += ti.log(sig[i, i])
                center[i, i] = 2.0 * mu_0 * ti.log(sig[i, i]) / sig[i, i]
            for i in ti.static(range(3)):
                center[i, i] += la_0 * lsum / sig[i, i]
            stress = U @ center @ V.transpose() @ F[p].transpose()
        else:
            h = 1.0
            if mat[p] == 2:
                h = ti.exp(10 * (1.0 - Jp[p]))
            elif mat[p] == 4:
                h = ti.max(0.1, ti.min(3.0, ti.exp(4 * (1.0 - Jp[p]))))
            elif mat[p] == 1:
                h = 0.3
            mu, la = mu_0 * h, la_0 * h
            if mat[p] == 0:
                mu = 0.0
            U, sig, V = ti.svd(F[p])
            J = 1.0
            for d in ti.static(range(3)):
                new_sig = sig[d, d]
                if mat[p] == 2:
                    new_sig = ti.min(ti.max(sig[d, d], 1 - 2.5e-2), 1 + 4.5e-3)
                elif mat[p] == 4:
                    new_sig = ti.min(ti.max(sig[d, d], 1 - 6e-2), 1 + 1e-2)
                Jp[p] *= sig[d, d] / new_sig
                sig[d, d] = new_sig
                J *= new_sig
            if mat[p] == 0:
                F[p] = ti.Matrix.identity(ti.f32, 3) * ti.pow(J, 1.0 / 3.0)
            elif mat[p] == 2 or mat[p] == 4:
                F[p] = U @ sig @ V.transpose()
            stress = 2 * mu * (F[p] - U @ V.transpose()) @ F[p].transpose() + ti.Matrix.identity(ti.f32, 3) * la * J * (J - 1)
        stress = (-dt * p_vol * 4 * inv_dx * inv_dx) * stress
        affine = stress + p_mass * C[p]
        for i, j, k in ti.static(ti.ndrange(3, 3, 3)):
            off = ti.Vector([i, j, k])
            dpos = (off.cast(float) - fx) * dx
            wt = w[i][0] * w[j][1] * w[k][2]
            grid_v[base + off] += wt * (p_mass * v[p] + affine @ dpos)
            grid_m[base + off] += wt * p_mass
    for I in ti.grouped(grid_m):
        if grid_m[I] > 0:
            grid_v[I] /= grid_m[I]
            grid_v[I][1] -= dt * gravity
            pos = I.cast(float) * dx
            if col_kind == 1:
                d = pos - col_c
                if d.norm() < col_r:
                    n = d.normalized()
                    vn = grid_v[I].dot(n)
                    if vn < 0:
                        grid_v[I] -= vn * n
                        grid_v[I] *= 0.8  # friction
            elif col_kind == 2:
                if ti.abs(pos[0] - 0.5) < 0.12 and ti.abs(pos[2] - 0.5) < 0.12 and pos[1] < 0.24:
                    if grid_v[I][1] < 0:
                        grid_v[I][1] = 0.0
                    grid_v[I] *= 0.8
            for d in ti.static(range(3)):
                if I[d] < bound and grid_v[I][d] < 0:
                    grid_v[I][d] = 0.0
                    if d == 1:  # floor friction
                        grid_v[I][0] *= 0.6
                        grid_v[I][2] *= 0.6
                if I[d] > n_grid - bound and grid_v[I][d] > 0:
                    grid_v[I][d] = 0.0
    for p in x:
        base = (x[p] * inv_dx - 0.5).cast(int)
        fx = x[p] * inv_dx - base.cast(float)
        w = [0.5 * (1.5 - fx) ** 2, 0.75 - (fx - 1.0) ** 2, 0.5 * (fx - 0.5) ** 2]
        new_v = ti.Vector.zero(ti.f32, 3)
        new_C = ti.Matrix.zero(ti.f32, 3, 3)
        for i, j, k in ti.static(ti.ndrange(3, 3, 3)):
            off = ti.Vector([i, j, k])
            dpos = off.cast(float) - fx
            g_v = grid_v[base + off]
            wt = w[i][0] * w[j][1] * w[k][2]
            new_v += wt * g_v
            new_C += 4 * inv_dx * wt * g_v.outer_product(dpos)
        v[p], C[p] = new_v, new_C
        x[p] += dt * v[p]
        x[p] = ti.min(ti.max(x[p], 2.0 * dx), 1.0 - 2.0 * dx)


def init():
    x.from_numpy(X0)
    v.from_numpy(np.zeros_like(X0))
    F.from_numpy(np.tile(np.eye(3, dtype=np.float32), (n_particles, 1, 1)))
    C.from_numpy(np.zeros((n_particles, 3, 3), np.float32))
    Jp.from_numpy(np.where(M0 == 3, 0.0, 1.0).astype(np.float32))
    mat.from_numpy(M0)


def main():
    os.makedirs(a.out, exist_ok=True)
    init()
    steps = max(1, int(round((1.0 / a.fps) / dt)))
    names = {v_: k for k, v_ in MATERIALS.items()}
    t0 = time.time()
    for f in range(1, a.frames + 1):
        if f > 1:
            for _ in range(steps):
                substep()
        P = x.to_numpy()
        if not np.isfinite(P).all():
            raise SystemExit(f'simulation blew up at frame {f}; lower --E or raise --grid')
        # Taichi Y-up unit cube -> Blender Z-up metres, centred on the origin, floor at z=0.
        B = np.stack([(P[:, 0] - 0.5) * a.size, (P[:, 2] - 0.5) * a.size, (P[:, 1] - 2 * dx) * a.size], 1)
        np.savez_compressed(os.path.join(a.out, f'frame_{f:04d}.npz'), p=B.astype(np.float32), m=M0)
        if f % 12 == 0 or f == a.frames:
            print(f'frame {f}/{a.frames}  {time.time() - t0:.1f}s', flush=True)
    meta = {'tool': 'mind mpm_grains', 'preset': a.preset, 'material': a.material, 'collider': a.collider,
            'collider_center_m': [0.0, 0.0, (0.18 - 2 * dx) * a.size], 'collider_radius_m': col_r * a.size,
            'frames': a.frames, 'fps': a.fps, 'particles': int(n_particles), 'grid': n_grid, 'size_m': a.size,
            'particle_radius_m': dx * 0.5 * a.size * 0.6, 'materials': sorted({names[int(i)] for i in np.unique(M0)}),
            'seconds': round(time.time() - t0, 1), 'arch': a.arch}
    json.dump(meta, open(os.path.join(a.out, 'meta.json'), 'w'), indent=1)
    print(json.dumps(meta))


if __name__ == '__main__':
    main()
