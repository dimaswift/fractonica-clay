/** Double-precision mirror of the kernel (kinetic-field.md sections 2-6). The reference the GPU is tested against. */
import type { Kernel, Profile } from './doc.ts';
import { buildLattice, buildR, type V4 } from './lattice.ts';

export const smin = (a: number, b: number, k: number) => { if (k <= 0) return Math.min(a, b); const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * .25; };
export const sabsK = (x: number, k: number) => { const a = Math.abs(x); return k > 0 && a < k ? .5 * (x * x / k + k) : a; };
const smooth = (a: number, b: number, t: number) => { const u = Math.min(1, Math.max(0, (t - a) / (b - a))); return u * u * (3 - 2 * u); };

export function profile(kind: Profile, d: number): number {
  const c = Math.cos(Math.PI * d);
  switch (kind) {
    case 'wave': return c;
    case 'triangle': return Math.asin(.995 * c) / Math.asin(.995);
    case 'square': return Math.tanh(4 * c) / Math.tanh(4);
    case 'pulse': return 2 * Math.pow(.5 + .5 * c, 4) - 1;
    case 'exp': return Math.exp(-d);
    case 'gauss': return Math.exp(-d * d);
    case 'inverse': return 1 / (1 + d);
    case 'linear': return d;
  }
}

export function makeKinetic(k: Kernel) {
  const { V, D, U, m } = buildLattice(k), R = buildR(k), n = V.length;
  const C = [k.cx, k.cy, k.cz, 0], soft = Math.max(k.soften, 1e-4);
  return (p: number[]): number => {
    const q = p.map(v => v * k.scale);
    const P = [0, 1, 2, 3].map(r => C[r] + R[r][0] * q[0] + R[r][1] * q[1] + R[r][2] * q[2]); P[3] += k.w;
    const x = V.map((v, i) => { const s = k.density * profile(k.profile, Math.hypot(P[0] - v[0], P[1] - v[1], P[2] - v[2], P[3] - v[3]) * k.rate); return D[i].map(d => s * (1 + (d - 1) * k.spread)) as V4; });
    const v = U.map(u => [...u] as V4);
    let pot = 0, minR = Infinity;
    const accel = () => {
      const a = V.map(() => [0, 0, 0, 0]); pot = 0;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const r = x[j].map((c, t) => c - x[i][t]); const r2 = r.reduce((s, c) => s + c * c, soft);
        const f = Math.pow(r2, -k.forceK); pot += m[i] * m[j] / Math.sqrt(r2); minR = Math.min(minR, r2);
        for (let t = 0; t < 4; t++) { a[i][t] += m[j] * r[t] * f; a[j][t] -= m[i] * r[t] * f; }
      } return a;
    };
    let a = accel();
    const total = Math.max(k.steps, 0) + 1, ns = Math.floor(total), lw = total - ns, dt = k.dt;
    let acc = 0, alive = 1, esc = -1;
    const sq = (u: number[]) => u.reduce((s, c) => s + c * c, 0);
    for (let s = 0; s < 1024 && s <= ns; s++) {
      const wgt = s < ns ? 1 : lw; if (wgt <= 0) break;
      for (let i = 0; i < n; i++) for (let t = 0; t < 4; t++) {
        if (k.integrator === 'verlet') x[i][t] += v[i][t] * dt + .5 * a[i][t] * dt * dt;
        else if (k.integrator === 'euler') { v[i][t] += a[i][t] * dt; x[i][t] += v[i][t] * dt; }
        else { x[i][t] += v[i][t] * dt; v[i][t] += a[i][t] * dt; }
      }
      const b = accel();
      if (k.integrator === 'verlet') for (let i = 0; i < n; i++) for (let t = 0; t < 4; t++) v[i][t] += .5 * (a[i][t] + b[i][t]) * dt;
      a = b;
      const m2 = Math.max(...x.map(sq));
      let o = 0;
      switch (k.observable) {
        case 'kinetic': for (const u of v) o += sq(u); break;
        case 'kineticM': v.forEach((u, i) => o += m[i] * sq(u)); break;
        case 'potential': o = pot; break;
        case 'accel': for (const u of a) o += sq(u); break;
        case 'angular': v.forEach((u, i) => { const d = u.reduce((s, c, t) => s + c * x[i][t], 0); o += Math.sqrt(Math.max(sq(u) * sq(x[i]) - d * d, 0)); }); break;
      }
      acc += wgt * alive * o;
      if (k.observable === 'escape' && m2 > k.escape) { esc = s + 1 - Math.min(1, Math.max(0, Math.log2(m2 / k.escape))); break; }
      if (k.escSoft > 0) { alive *= 1 - smooth(k.escape, k.escape * (1 + 20 * k.escSoft), m2); if (alive < 1e-3) break; }
      else if (m2 > k.escape) break;
    }
    if (k.observable === 'trap') return -Math.log(Math.sqrt(Math.max(minR - soft, 0)) + 1e-3);
    if (k.observable === 'escape') acc = esc < 0 ? total : esc;
    const val = k.response === 'log' ? Math.sign(acc) * Math.log(1 + Math.abs(acc)) : k.response === 'sqrt' ? Math.sign(acc) * Math.sqrt(Math.abs(acc)) : k.response === 'mean' ? acc / total : acc;
    return Math.min(60000, Math.max(-60000, val));
  };
}

/** Section 6 for ORIGINAL's box, field units. */
export function originalSolid(kin: (p: number[]) => number, p: number[]) {
  const s = [3, 4.8541, 3], r = .2448, d = p.map((c, i) => Math.abs(c) - (s[i] - r));
  const g = r - (Math.hypot(...d.map(c => Math.max(c, 0))) + Math.min(Math.max(...d), 0));
  const field = kin([sabsK(p[0], 0.10413981958762887), p[1], p[2]]);
  return { field, solid: g < -1 ? g : smin(field - 12.99704, g, 1) };
}
export const REFERENCE: [number[], number, number, number][] = [
  [[0, 0, 0], 12.768623, 12.738442, -.258598], [[.5, 0, 0], 12.700626, 12.700626, -.296414], [[-.5, 0, 0], 12.974381, 12.700626, -.296414],
  [[0, 1, 0], 12.642004, 12.651415, -.345625], [[0, 0, 1], 13.228943, 13.221137, .224097], [[1, -2, .5], 12.559960, 12.559960, -.437080],
  [[.3, .7, -1.2], 13.220162, 13.220162, .223122], [[2, 3, -1], 12.902442, 12.902442, -.094598], [[-1.5, -4, 2.5], 12.761511, 13.055038, -.019842],
  [[.05, .02, .01], 12.758908, 12.751992, -.245048]];
