// Keyframe curves. Time-based cubic Hermite with Catmull-Rom tangents (C1 smooth in time),
// with per-key ease modes:
//   smooth  - spline passes through the key at speed (default)
//   ease    - the move settles to zero velocity at this key (ease in and out of it)
//   linear  - constant-speed segment from this key to the next
//   hold    - value stays until the next key (step)

export const EASES = ['smooth', 'ease', 'linear', 'hold'];

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, u) => a + (b - a) * u;
export const smoothstep = (u) => u * u * (3 - 2 * u);
export const DEG = Math.PI / 180;

function tangent(times, values, eases, i) {
  const n = times.length;
  if (eases[i] === 'ease' || eases[i] === 'hold') return 0;
  if (i === 0 || i === n - 1) return 0; // a take starts and ends settled
  const dt = times[i + 1] - times[i - 1];
  if (dt <= 1e-9) return 0;
  return (values[i + 1] - values[i - 1]) / dt;
}

// Segment index such that times[i] <= t < times[i+1]
export function segmentIndex(times, t) {
  let lo = 0, hi = times.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) lo = mid; else hi = mid;
  }
  return lo;
}

export function interpScalar(times, values, eases, t) {
  const n = times.length;
  if (!n) return undefined;
  if (n === 1 || t <= times[0]) return values[0];
  if (t >= times[n - 1]) return values[n - 1];
  const i = segmentIndex(times, t);
  const dt = times[i + 1] - times[i];
  if (dt <= 1e-9) return values[i + 1];
  const u = (t - times[i]) / dt;
  const e = eases[i];
  if (e === 'hold') return values[i];
  if (e === 'linear') return lerp(values[i], values[i + 1], u);
  const m0 = tangent(times, values, eases, i);
  const m1 = tangent(times, values, eases, i + 1);
  const u2 = u * u, u3 = u2 * u;
  return (2 * u3 - 3 * u2 + 1) * values[i] + (u3 - 2 * u2 + u) * dt * m0 + (-2 * u3 + 3 * u2) * values[i + 1] + (u3 - u2) * dt * m1;
}

// Make an angle series continuous (degrees) so 350 -> 10 goes the short way.
export function unwrapDegrees(values) {
  const out = values.slice();
  for (let i = 1; i < out.length; i++) {
    let d = out[i] - out[i - 1];
    while (d > 180) { out[i] -= 360; d -= 360; }
    while (d < -180) { out[i] += 360; d += 360; }
  }
  return out;
}

export function wrap180(a) {
  let x = ((a + 180) % 360 + 360) % 360 - 180;
  return x === -180 ? 180 : x;
}

// Piecewise-linear speed profile [[u, v], ...] over a shot, u in 0..1. Returns integral of v from 0 to u.
export function speedAt(profile, u) {
  const p = normSpeed(profile);
  if (u <= p[0][0]) return p[0][1];
  for (let i = 0; i < p.length - 1; i++) {
    const [u0, v0] = p[i], [u1, v1] = p[i + 1];
    if (u <= u1) return u1 - u0 < 1e-9 ? v1 : lerp(v0, v1, (u - u0) / (u1 - u0));
  }
  return p[p.length - 1][1];
}

export function speedIntegral(profile, u) {
  const p = normSpeed(profile);
  let acc = 0;
  let prevU = 0, prevV = p[0][1];
  for (let i = 0; i < p.length; i++) {
    const [ui, vi] = p[i];
    if (ui <= prevU) { prevV = vi; continue; }
    if (u <= ui) {
      const vu = lerp(prevV, vi, (u - prevU) / (ui - prevU));
      return acc + (u - prevU) * (prevV + vu) / 2;
    }
    acc += (ui - prevU) * (prevV + vi) / 2;
    prevU = ui; prevV = vi;
  }
  return acc + (u - prevU) * prevV;
}

export function normSpeed(profile) {
  if (typeof profile === 'number') return [[0, profile], [1, profile]];
  if (!Array.isArray(profile) || !profile.length) return [[0, 1], [1, 1]];
  const p = profile.map(([u, v]) => [clamp(+u, 0, 1), Math.max(0, +v)]).sort((a, b) => a[0] - b[0]);
  if (p[0][0] > 0) p.unshift([0, p[0][1]]);
  if (p[p.length - 1][0] < 1) p.push([1, p[p.length - 1][1]]);
  return p;
}

export function averageSpeed(profile) { return speedIntegral(profile, 1); }
