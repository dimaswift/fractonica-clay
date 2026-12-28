/** CPU side of the CAD parts: profile splines, transforms and bounds. */
import type { Part, V3, Doc } from './doc.ts';

/** Natural cubic spline through [z, o] points: C2, so walls have no curvature seams. */
export function spline(pts: [number, number][], h: number) {
  const p = pts.map(([t, o]) => [t * h, o]).sort((a, b) => a[0] - b[0]).filter((q, i, a) => !i || q[0] - a[i - 1][0] > 1e-4 * h);
  const n = p.length;
  if (n < 2) return { segs: [[0, p[0]?.[1] ?? 0, 0, 0, 0]], eval: () => [p[0]?.[1] ?? 0, 0] as [number, number], end: h };
  const hs = p.slice(1).map((q, i) => q[0] - p[i][0]), M = new Array(n).fill(0), c = new Array(n).fill(0), d = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const r = 6 * ((p[i + 1][1] - p[i][1]) / hs[i] - (p[i][1] - p[i - 1][1]) / hs[i - 1]);
    const den = 2 * (hs[i - 1] + hs[i]) - hs[i - 1] * c[i - 1]; c[i] = hs[i] / den; d[i] = (r - hs[i - 1] * d[i - 1]) / den;
  }
  for (let i = n - 2; i > 0; i--) M[i] = d[i] - c[i] * M[i + 1];
  const segs = hs.map((w, i) => [p[i][0], p[i][1], (p[i + 1][1] - p[i][1]) / w - w * (2 * M[i] + M[i + 1]) / 6, M[i] / 2, (M[i + 1] - M[i]) / (6 * w)]);
  const end = p[n - 1][0];
  const ev = (z: number): [number, number] => {
    let s = segs[0]; for (const q of segs) if (z >= q[0]) s = q;
    const t = Math.min(Math.max(z, segs[0][0]), end) - s[0], ex = z - (s[0] + t), g = s[2] + t * (2 * s[3] + 3 * t * s[4]);
    return [s[1] + t * (s[2] + t * (s[3] + t * s[4])) + ex * g, g];
  };
  return { segs, eval: ev, end };
}

const rad = Math.PI / 180;
/** Rows of the local-to-world rotation (X, then Y, then Z). */
export function rotRows(r: V3): number[][] {
  const [a, b, c] = r.map(v => v * rad), [ca, sa, cb, sb, cc, sc] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  return [[cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa], [sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa], [-sb, cb * sa, cb * ca]];
}

/** Angles whose rotRows is R. */
export function anglesOf(R: number[][]): V3 {
  const d = 180 / Math.PI, s = Math.max(-1, Math.min(1, -R[2][0]));
  return Math.abs(s) > 1 - 1e-9 ? [0, Math.asin(s) * d, Math.atan2(-R[0][1], R[1][1]) * d] : [Math.atan2(R[2][1], R[2][2]) * d, Math.asin(s) * d, Math.atan2(R[1][0], R[0][0]) * d];
}
/** R turned by a radians about the world direction n. */
export function turned(R: number[][], n: number[], a: number) {
  const c = Math.cos(a), s = Math.sin(a), [x, y, z] = n, t = 1 - c, Q = [[t * x * x + c, t * x * y - s * z, t * x * z + s * y], [t * x * y + s * z, t * y * y + c, t * y * z - s * x], [t * x * z - s * y, t * y * z + s * x, t * z * z + c]];
  return Q.map(q => [0, 1, 2].map(j => q[0] * R[0][j] + q[1] * R[1][j] + q[2] * R[2][j]));
}
/** The middle of the part, which is what it turns about on screen. */
export const middle = (p: Part): V3 => { const R = rotRows(p.rot); return p.pos.map((v, i) => v + R[i][2] * p.h / 2) as V3; };
/** Reflect a part across the world plane [axis] = at. Every section is symmetric in its own y, so only the twist changes hand. */
export function flip(p: Part, axis: number, at: number) {
  const R = rotRows(p.rot).map((r, i) => r.map((v, j) => v * (i === axis ? -1 : 1) * (j === 1 ? -1 : 1)));
  p.rot = anglesOf(R).map(v => +v.toFixed(6) + 0) as V3; p.pos[axis] = 2 * at - p.pos[axis]; p.twist = p.twist ? -p.twist : 0;
}
/** Which mirror images of the part exist, itself first: each entry says which axes are reflected. */
export function twins(p: Part): boolean[][] {
  let l: boolean[][] = [[false, false, false]];
  for (let i = 0; i < 3; i++) if (p.mir[i]) l = [...l, ...l.map(s => s.map((v, k) => v || k === i))];
  return l;
}

/** Largest offset the side profile reaches. */
export function maxOffset(p: Part) {
  if (p.side === 'straight') return Math.max(0, p.flare);
  const s = spline(p.curve, p.h); let m = -1e9;
  for (let i = 0; i <= 64; i++) m = Math.max(m, s.eval(i / 64 * p.h)[0]);
  return m;
}
export function localBox(p: Part): [V3, V3] {
  let x = p.w / 2, y = p.d / 2, lo: V3, hi: V3;
  if (p.type === 'ring') y = p.tubeW / 2;
  else if (p.type === 'body') {
    const o = maxOffset(p);
    if (p.section !== 'rect') y = x;
    x += o; y += o;
    if (p.section === 'polygon') x = y = (x - Math.min(p.corner, x)) / Math.cos(Math.PI / Math.max(3, Math.round(p.sides))) + Math.min(p.corner, x);
    if (p.section === 'lobed') x = y = x + Math.abs(p.lobe);
    if (p.section === 'rect' && p.twist) x = y = Math.hypot(x, y);
  }
  if (p.arr === 'grid') { x += (Math.max(1, Math.round(p.nx)) - 1) / 2 * Math.abs(p.sx); y += (Math.max(1, Math.round(p.ny)) - 1) / 2 * Math.abs(p.sy); }
  if (p.arr === 'polar') x = y = Math.abs(p.pr) + Math.hypot(x, y);
  lo = [-x, -y, 0]; hi = [x, y, p.h];
  return [lo, hi];
}
export function partCorners(p: Part): V3[] {
  const [a, b] = localBox(p), R = rotRows(p.rot), out: V3[] = [];
  for (let i = 0; i < 8; i++) { const v = [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]];
    out.push([0, 1, 2].map(r => R[r][0] * v[0] + R[r][1] * v[1] + R[r][2] * v[2] + p.pos[r]) as V3); }
  return out;
}
/** World bounds of everything that adds material, without padding. */
export function cadBounds(doc: Doc): { lo: V3; hi: V3; empty: boolean } {
  const lo: V3 = [1e9, 1e9, 1e9], hi: V3 = [-1e9, -1e9, -1e9]; let empty = true;
  for (const p of doc.parts) if (p.on && p.op === 'add') { empty = false;
    for (const s of twins(p)) for (const q of partCorners(p)) for (let i = 0; i < 3; i++) { const c = q.map((v, k) => s[k] ? 2 * p.mirAt[k] - v : v); lo[i] = Math.min(lo[i], c[i] - p.blend / 4); hi[i] = Math.max(hi[i], c[i] + p.blend / 4); } }
  return empty ? { lo: [-10, -10, 0], hi: [10, 10, 20], empty } : { lo, hi, empty };
}
