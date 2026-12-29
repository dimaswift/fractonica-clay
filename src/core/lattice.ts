import type { Arrangement, Kernel } from './doc.ts';
export type V4 = [number, number, number, number];

export function rng(seed: number) {               // mulberry32
  let a = (seed * 0x9e3779b1) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const nums = (s: string) => s.split(/[\s,;]+/).filter(Boolean).map(Number).filter(Number.isFinite);
export const MAX_BODIES = 25;

export interface Bodies { V: V4[]; D: V4[]; U: V4[]; m: number[] }

/** The points of an arrangement around the origin, one unit apart where it has edges. `a` carries what some of them need. */
export function arrange(kind: Arrangement, a: { count: number; seed: number; pts: string }, most = 24): number[][] {
  let p: number[][] = [];
  const n = Math.max(1, Math.min(most, Math.round(a.count) || 1));
  switch (kind) {
    case 'tetra': { const t = 1 / (2 * Math.SQRT2); p = [[t, t, t], [t, -t, -t], [-t, t, -t], [-t, -t, t]]; break; }
    case 'cube': for (const x of [-.5, .5]) for (const y of [-.5, .5]) for (const z of [-.5, .5]) p.push([x, y, z]); break;
    case 'octa': { const s = Math.SQRT1_2; for (let a = 0; a < 3; a++) for (const g of [s, -s]) { const v = [0, 0, 0]; v[a] = g; p.push(v); } break; }
    case 'icosa': { const g = (1 + Math.sqrt(5)) / 4; for (const a of [-.5, .5]) for (const b of [-g, g]) p.push([0, a, b], [a, b, 0], [b, 0, a]); break; }
    case 'dodeca': { const g = (1 + Math.sqrt(5)) / 2, s = g / 2, b = 1 / g; for (const x of [-s, s]) for (const y of [-s, s]) { for (const z of [-s, s]) p.push([x, y, z]); p.push([0, x * b, y * g], [x * b, y * g, 0], [y * g, 0, x * b]); } break; }
    case 'ring': for (let i = 0; i < n; i++) p.push([.5 * Math.cos(2 * Math.PI * i / n), .5 * Math.sin(2 * Math.PI * i / n), 0]); break;
    case 'line': for (let i = 0; i < n; i++) p.push([i - (n - 1) / 2, 0, 0]); break;
    case 'cell5': { const a = 1 / Math.sqrt(10), b = 1 / Math.sqrt(3), c = 1 / Math.sqrt(6);
      p = [[1, b, c, a], [-1, b, c, a], [0, -2 * b, c, a], [0, 0, -3 / Math.sqrt(6), a], [0, 0, 0, -4 * a]].map(v => v.map(x => x / 2)); break; }
    case 'cell16': { const s = Math.SQRT1_2; for (let a = 0; a < 4; a++) for (const g of [s, -s]) { const v = [0, 0, 0, 0]; v[a] = g; p.push(v); } break; }
    case 'tesseract': for (let i = 0; i < 16; i++) p.push([0, 1, 2, 3].map(b => (i >> b & 1) - .5)); break;
    case 'random': { const r = rng(a.seed); for (let i = 0; i < n; i++) p.push([r() - .5, r() - .5, r() - .5, r() - .5]); break; }
    case 'custom': p = a.pts.split(/\n/).map(nums).filter(v => v.length).slice(0, most); break;
  }
  return p;
}
export function buildLattice(k: Kernel): Bodies {
  let p = arrange(k.arrangement, k);
  if (k.core || !p.length) p = [[0, 0, 0], ...p];
  p = p.slice(0, MAX_BODIES);
  const V = p.map(v => [0, 1, 2, 3].map(i => Math.round((v[i] ?? 0) * k.size * 1e7) / 1e7) as V4);
  const w = nums(k.wts);
  const m = V.map((_, i) => w.length ? w[i % w.length] : 1);
  const D = V.map(v => { const l = Math.hypot(...v); return (l > 1e-6 ? v.map(x => x / l * 2) : [1, 1, 1, 1]) as V4; });
  const U = V.map((_, i) => (i === 0 ? [...k.vel] : [0, 0, 0, 0]) as V4);
  return { V, D, U, m };
}

/** 4x4 rotation as rows, spec 4.1. */
export function buildR(k: Kernel): number[][] {
  const R = [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => +(i === j)));
  const rot = (i: number, j: number, a: number) => {
    if (!a) return; const c = Math.cos(a), s = Math.sin(a);
    for (const r of R) { const x = r[i], y = r[j]; r[i] = x * c + y * s; r[j] = -x * s + y * c; }
  };
  rot(2, 3, k.rzw); rot(1, 3, k.ryw); rot(0, 3, k.rxw); rot(1, 2, k.ryz); rot(0, 2, k.rxz); rot(0, 1, k.rxy);
  return R;
}
