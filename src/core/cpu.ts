/** Double-precision mirror of the kernel (kinetic-field.md sections 2-6). The reference the GPU is tested against. */
import type { Doc, Kernel, Profile } from './doc.ts';
import { boxMode, coralWaves, crystalWaves, emitters, harmonic, nominal, SURFACE_RMS, undamped, type Fields, type Measured, type Source, type Surface } from './fields.ts';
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

// ---------------------------------------------------------------- the other fields, each written out from its definition rather than from its shader
function gather(e: Source[], at: (s: Source) => [phase: number, strength: number], kind: Profile, m: Measured, amp: number) {
  let c = 0, s = 0; for (const q of e) { const [u, g] = at(q); c += g * profile(kind, u); if (m !== 'wave') s += g * profile(kind, u - .5); }
  const n = Math.sqrt(e.reduce((a, q) => a + q.amp ** 2, 0)) || 1; return amp * (m === 'wave' ? c / n : m === 'intensity' ? (c * c + s * s) / n ** 2 : Math.sqrt(c * c + s * s + 1e-4) / n);
}
const surface = (k: Surface, [x, y, z]: number[]) => { const { sin: s, cos: c } = Math; return { gyroid: () => s(x) * c(y) + s(y) * c(z) + s(z) * c(x), primitive: () => c(x) + c(y) + c(z), diamond: () => c(x) * c(y) * c(z) - s(x) * s(y) * s(z), iwp: () => 2 * (c(x) * c(y) + c(y) * c(z) + c(z) * c(x)) - c(2 * x) - c(2 * y) - c(2 * z), neovius: () => 3 * (c(x) + c(y) + c(z)) + 4 * c(x) * c(y) * c(z),
  koch: () => c(2 * x) * s(y) * c(z) + c(x) * c(2 * y) * s(z) + s(x) * c(y) * c(2 * z), lidinoid: () => .5 * (s(2 * x) * c(y) * s(z) + s(2 * y) * c(z) * s(x) + s(2 * z) * c(x) * s(y)) - .5 * (c(2 * x) * c(2 * y) + c(2 * y) * c(2 * z) + c(2 * z) * c(2 * x)) + .15 }[k]() / SURFACE_RMS[k]; };
/** A harmonic of a direction n, which may be shorter than 1: its associated Legendre polynomial in plain, unscaled form times (x + iy)^m, scaled at the end. */
function sphere(l0: number, m0: number, [x, y, z]: number[]): [number, number] {
  const { l, m } = harmonic(l0, m0), fact = (n: number) => { let f = 1; for (let i = 2; i <= n; i++) f *= i; return f; };
  let a = 1; for (let i = 1; i <= m; i++) a *= 2 * i - 1; let b = 0; for (let j = m + 1; j <= l; j++) [a, b] = [((2 * j - 1) * z * a - (j + m - 1) * b) / (j - m), a];
  const k = a * Math.sqrt((m ? 2 : 1) * (2 * l + 1) * fact(l - m) / fact(l + m)), r = Math.hypot(x, y) ** m, t = m * Math.atan2(y, x); return [k * r * Math.cos(t), k * r * Math.sin(t)];
}
const MIRROR: { [K in keyof Fields]: (f: Fields[K]) => (p: number[]) => number } = {
  standing: s => { const e = emitters(s), L = nominal(e, s), L0 = undamped(e), w = ['cell5', 'cell16', 'tesseract', 'custom'].includes(s.solid) ? s.w : 0; return p => gather(e, q => { const r = Math.hypot(p[0] - q.at[0], p[1] - q.at[1], p[2] - q.at[2], w - q.at[3], s.soften); return [2 * s.freq * r + q.phase, q.amp * (L / r) ** s.fall * Math.exp(s.damp * (L0 - r))]; }, s.profile, s.measure, s.amp); },
  crystal: c => { const e = crystalWaves(c); return p => gather(e, q => [2 * q.at.reduce((a, k, i) => a + k * p[i], 0) + q.phase, q.amp], 'wave', c.measure, c.amp); },
  coral: c => { const e = coralWaves(c); return p => gather(e, q => [2 * q.at.reduce((a, k, i) => a + k * p[i], 0) + q.phase, q.amp], 'wave', c.measure, c.amp); },
  minimal: m => p => { const q = p.map(c => 2 * Math.PI * m.freq * c); return m.amp * Math.SQRT1_2 * ((1 - m.mix) * surface(m.a, q) + m.mix * surface(m.b, q)); },
  harmonics: h => p => { const r = Math.hypot(...p, h.soften), n = p.map(c => c / r), u = 2 * Math.PI * h.freq * r + h.phase * Math.PI / 180, a = sphere(h.l, h.m, n), b = sphere(h.l2, h.m2, n), v = u - Math.PI / 2; return h.amp * (a[0] * Math.cos(u) + h.spin * a[1] * Math.sin(u) + h.mix * (b[0] * Math.cos(v) + h.spin * b[1] * Math.sin(v))) / Math.sqrt(1 + h.mix ** 2); },
  chladni: c => { const { n, rms, pair } = boxMode(c), f = pair ? c.phase * Math.PI / 180 : 0, T = (a: number, b: number, d: number, p: number[]) => [a, b, d].reduce((x, k, i) => x * Math.cos(Math.PI * c.freq * k * p[i]), 1), [a, b, d] = n; return p => c.amp * Math.SQRT1_2 / rms * (Math.cos(f) * (T(a, b, d, p) + T(b, d, a, p) + T(d, a, b, p)) + Math.sin(f) * (T(a, d, b, p) + T(b, a, d, p) + T(d, b, a, p))); },
  julia: j => p => { let z = [p[2] * j.zoom, p[0] * j.zoom, p[1] * j.zoom, j.w], L = 0, o = 0, out = false; for (let i = 0; i < j.steps; i++) { if (!out) { z = [z[0] ** 2 - z[1] ** 2 - z[2] ** 2 - z[3] ** 2 + j.ca, 2 * z[0] * z[1] + j.cb, 2 * z[0] * z[2] + j.cc, 2 * z[0] * z[3] + j.cd]; const m = z.reduce((a, c) => a + c * c, 0); L = Math.log(1 + m); out = m > 1e60; } else L *= 2; o += L / 2 ** (i + 1) * Math.min(1, j.steps - i); } return j.amp * (j.rings > 0 ? Math.cos(2 * Math.PI * j.rings * o) : o); },
};
/** The field in use, in its own coordinates (what the shader calls raw, or kinetic). */
export const makeField = (d: Pick<Doc, 'field' | 'kernel' | 'fields'>): (p: number[]) => number => d.field === 'kinetic' ? makeKinetic(d.kernel) : (MIRROR[d.field] as (f: unknown) => (p: number[]) => number)(d.fields[d.field]);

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
