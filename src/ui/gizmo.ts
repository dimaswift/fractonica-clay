/** Move and turn handles, drawn over the view for one part. All the maths is in world millimetres; sizes are in screen pixels. */
import type { Part, V3 } from '../core/doc.ts';
import type { Camera } from '../gpu/camera.ts';
import { anglesOf, localBox, middle, rotRows, turned, twins } from '../core/cad.ts';

export interface Handle { k: 'move' | 'plane' | 'turn' | 'free'; i: number }
interface Frame { c: V3; eye: V3; f: number[]; s: number; ax: V3[]; W: number; H: number; m: Float32Array }
interface Drag { h: Handle; fr: Frame; R: number[][]; p0: V3; grab: number[]; a: number; last: number; at: [number, number]; tan: [number, number] | null; text: string }

const COL = ['#ee6f60', '#83c55f', '#62a2f5'], HOT = '#ffe39a', LEN = 96, RING = 74, Q0 = 24, Q1 = 42;
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], add = (a: number[], b: number[], k = 1) => a.map((v, i) => v + b[i] * k) as V3, sub = (a: number[], b: number[]) => add(a, b, -1);
const cross = (a: number[], b: number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], unit = (a: number[]) => { const l = Math.hypot(...a) || 1; return a.map(v => v / l) as V3; };
const seg = (x: number, y: number, a: number[], b: number[]) => { const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); };
const inside = (x: number, y: number, q: number[][]) => { let s = 0; for (let i = 0; i < q.length; i++) { const a = q[i], b = q[(i + 1) % q.length], c = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); if (c * s < 0) return false; s = c || s; } return true; };
/** Write into the array itself: the number fields in the panel hold on to it. */
const put = (a: number[], b: number[]) => { for (let i = 0; i < a.length; i++) a[i] = b[i]; };
const tidy = (v: number, q: number) => +(Math.round(v / q) * q).toFixed(4) + 0;

/** The view ray through a pixel. */
export function rayAt(cam: Camera, x: number, y: number, W: number, H: number) {
  const { f, r, u } = cam.basis(), t = Math.tan(cam.fov / 2), a = (x / W * 2 - 1) * t * W / H, b = (1 - y / H * 2) * t; return { o: cam.eye(), d: unit(f.map((v, i) => v + r[i] * a + u[i] * b)) };
}
/** Parts whose box the ray meets, nearest first. */
export function pickParts(parts: Part[], o: V3, d: V3): Part[] {
  const hit: [number, Part][] = [];
  for (const p of parts) if (p.on) { const R = rotRows(p.rot), [lo, hi] = localBox(p); let best = Infinity;
    for (const s of twins(p)) { const oo = o.map((v, k) => s[k] ? 2 * p.mirAt[k] - v : v), dd = d.map((v, k) => s[k] ? -v : v), q = sub(oo, p.pos); let a = 0, b = Infinity;
      for (let j = 0; j < 3; j++) { const e = R[0][j] * q[0] + R[1][j] * q[1] + R[2][j] * q[2], g = R[0][j] * dd[0] + R[1][j] * dd[1] + R[2][j] * dd[2] || 1e-12, t0 = (lo[j] - e) / g, t1 = (hi[j] - e) / g; a = Math.max(a, Math.min(t0, t1)); b = Math.min(b, Math.max(t0, t1)); }
      if (a <= b) best = Math.min(best, a); }
    if (best < Infinity) hit.push([best, p]); }
  return hit.sort((a, b) => a[0] - b[0]).map(h => h[1]);
}

export class Gizmo {
  local = false; hot: Handle | null = null; private drag: Drag | null = null; private cam: Camera;
  constructor(cam: Camera) { this.cam = cam; }
  get dragging() { return !!this.drag; }

  private frame(p: Part, W: number, H: number): Frame | null {
    const c = middle(p), eye = this.cam.eye(), { f } = this.cam.basis(), depth = dot(sub(c, eye), f); if (depth <= 0) return null;
    const R = rotRows(p.rot), ax = [0, 1, 2].map(j => this.local ? [R[0][j], R[1][j], R[2][j]] : [+(j === 0), +(j === 1), +(j === 2)]) as V3[];
    return { c, eye, f, s: 2 * Math.tan(this.cam.fov / 2) * depth / H, ax: this.drag?.h.k === 'turn' ? this.drag.fr.ax : ax, W, H, m: this.cam.viewProj(W / H) };
  }
  private px(fr: Frame, q: number[]): [number, number] { const m = fr.m, w = m[3] * q[0] + m[7] * q[1] + m[11] * q[2] + m[15]; return [((m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12]) / w * .5 + .5) * fr.W, (.5 - (m[1] * q[0] + m[5] * q[1] + m[9] * q[2] + m[13]) / w * .5) * fr.H]; }
  private view(fr: Frame) { return unit(sub(fr.eye, fr.c)); }
  /** Arrows seen end-on and planes seen edge-on cannot be dragged sensibly, so they are not offered. */
  private usable(fr: Frame, h: Handle) { const a = Math.abs(dot(this.view(fr), fr.ax[h.i] ?? [0, 0, 0])); return h.k === 'move' ? a < .97 : h.k === 'plane' ? a > .2 : true; }
  private quad(fr: Frame, i: number) { const u = fr.ax[(i + 1) % 3], v = fr.ax[(i + 2) % 3]; return [[Q0, Q0], [Q1, Q0], [Q1, Q1], [Q0, Q1]].map(([a, b]) => this.px(fr, add(add(fr.c, u, a * fr.s), v, b * fr.s))); }
  private ring(fr: Frame, i: number) { const u = fr.ax[(i + 1) % 3], v = fr.ax[(i + 2) % 3], e = this.view(fr), out: { p: [number, number]; front: boolean }[] = []; for (let k = 0; k <= 72; k++) { const t = k / 36 * Math.PI, d = add(u.map(x => x * Math.cos(t)), v, Math.sin(t)); out.push({ p: this.px(fr, add(fr.c, d, RING * fr.s)), front: dot(d, e) > -.03 }); } return out; }

  hit(p: Part, x: number, y: number, W: number, H: number, slack = 7): Handle | null {
    const fr = this.frame(p, W, H); if (!fr) return null; const o = this.px(fr, fr.c), tip = (i: number, l: number) => this.px(fr, add(fr.c, fr.ax[i], l * fr.s)), idx = [0, 1, 2], ok = (h: Handle) => this.usable(fr, h);
    if (Math.hypot(x - o[0], y - o[1]) < slack + 3) return { k: 'free', i: -1 };
    for (const i of idx) if (ok({ k: 'move', i }) && seg(x, y, tip(i, LEN - 8), tip(i, LEN + 10)) < slack + 2) return { k: 'move', i };
    for (const i of idx) if (ok({ k: 'plane', i }) && inside(x, y, this.quad(fr, i))) return { k: 'plane', i };
    let best = slack, h: Handle | null = null;
    for (const i of idx) if (ok({ k: 'move', i })) { const d = seg(x, y, tip(i, 14), tip(i, LEN)); if (d < best) { best = d; h = { k: 'move', i }; } }
    for (const i of idx) { const r = this.ring(fr, i); for (let k = 0; k < 72; k++) if (r[k].front && r[k + 1].front) { const d = seg(x, y, r[k].p, r[k + 1].p) + .5; if (d < best) { best = d; h = { k: 'turn', i }; } } }
    return h;
  }

  private onPlane(fr: Frame, n: number[], x: number, y: number): V3 | null { const { o, d } = rayAt(this.cam, x, y, fr.W, fr.H), k = dot(d, n); if (Math.abs(k) < 1e-4) return null; const t = dot(sub(fr.c, o), n) / k; return t > 0 ? add(o, d, t) : null; }
  private along(fr: Frame, n: number[], x: number, y: number) { const { o, d } = rayAt(this.cam, x, y, fr.W, fr.H), w = sub(fr.c, o), b = dot(n, d); return (b * dot(d, w) - dot(n, w)) / (1 - b * b); }

  begin(p: Part, h: Handle, x: number, y: number, W: number, H: number) {
    const fr = this.frame(p, W, H); if (!fr) return; const n = fr.ax[h.i] ?? fr.f, d: Drag = { h, fr, R: rotRows(p.rot), p0: [...p.pos], grab: [0, 0, 0], a: 0, last: 0, at: [x, y], tan: null, text: '' };
    if (h.k === 'move') d.grab = [this.along(fr, n, x, y), 0, 0];
    else if (h.k === 'turn') { // near edge-on the ring's plane says nothing about the pointer, so follow the ring's direction on screen instead
      if (Math.abs(dot(n, this.view(fr))) < .25) { const r = this.ring(fr, h.i); let b = 1e9, k0 = 0; for (let k = 0; k < 72; k++) if (r[k].front) { const e = Math.hypot(r[k].p[0] - x, r[k].p[1] - y); if (e < b) { b = e; k0 = k; } } const A = r[(k0 + 71) % 72].p, B = r[(k0 + 1) % 72].p, l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1; d.tan = [(B[0] - A[0]) / l, (B[1] - A[1]) / l]; }
      else d.last = this.angle(fr, h.i, x, y) ?? 0;
    } else d.grab = this.onPlane(fr, n, x, y) ?? fr.c;
    this.drag = d;
  }
  private angle(fr: Frame, i: number, x: number, y: number) { const q = this.onPlane(fr, fr.ax[i], x, y); if (!q) return null; const w = sub(q, fr.c); return Math.atan2(dot(w, fr.ax[(i + 2) % 3]), dot(w, fr.ax[(i + 1) % 3])); }
  /** Follow the pointer. With snap, moves go in 5 mm and turns in 15° steps. */
  move(p: Part, x: number, y: number, snap: boolean) {
    const d = this.drag; if (!d) return; const { fr, h } = d, n = fr.ax[h.i] ?? fr.f, q = snap ? 5 : .1, mm = (v: number) => `${v > 0 ? '+' : ''}${+v.toFixed(1)}`;
    if (h.k === 'turn') {
      if (d.tan) d.a = ((x - d.at[0]) * d.tan[0] + (y - d.at[1]) * d.tan[1]) / RING;
      else { const a = this.angle(fr, h.i, x, y); if (a === null) return; let e = a - d.last; e -= 2 * Math.PI * Math.round(e / (2 * Math.PI)); d.a += e; d.last = a; }
      const deg = tidy(d.a * 180 / Math.PI, snap ? 15 : .5), R = turned(d.R, n, deg * Math.PI / 180); put(p.rot, anglesOf(R).map(v => tidy(v, .001)));
      put(p.pos, fr.c.map((c, i) => tidy(c - R[i][2] * p.h / 2, .001))); d.text = `${deg}°`; return; // turns about the middle
    }
    let v: V3;
    if (h.k === 'move') { const t = tidy(this.along(fr, n, x, y) - d.grab[0], q); v = n.map(c => c * t) as V3; d.text = `${mm(t)} mm`; }
    else { const w = this.onPlane(fr, n, x, y); if (!w) return; const e = sub(w, d.grab);
      if (h.k === 'plane') { const a = fr.ax[(h.i + 1) % 3], b = fr.ax[(h.i + 2) % 3], s = tidy(dot(e, a), q), t = tidy(dot(e, b), q); v = add(a.map(c => c * s), b, t); d.text = `${mm(s)}, ${mm(t)} mm`; }
      else { v = e.map(c => tidy(c, q)) as V3; d.text = v.map(mm).join(', ') + ' mm'; } }
    if (v.every(Number.isFinite) && Math.hypot(...v) < 5000) put(p.pos, d.p0.map((c, i) => tidy(c + v[i], .001)));
  }
  end() { this.drag = null; }

  draw(g: CanvasRenderingContext2D, p: Part, W: number, H: number) {
    const fr = this.frame(p, W, H); if (!fr) return; const on = this.drag?.h ?? this.hot, is = (k: string, i: number) => on?.k === k && on.i === i, dim = (k: string, i: number) => this.drag && !is(k, i) ? .22 : 1, o = this.px(fr, fr.c);
    const line = (pts: number[][], c: string, w: number, a: number) => { if (pts.length < 2) return; g.beginPath(); pts.forEach((q, i) => i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])); g.globalAlpha = a * .5; g.strokeStyle = '#0b0e0f'; g.lineWidth = w + 2; g.stroke(); g.globalAlpha = a; g.strokeStyle = c; g.lineWidth = w; g.stroke(); };
    g.save(); g.lineCap = 'round'; g.lineJoin = 'round';
    for (const i of [0, 1, 2]) { const r = this.ring(fr, i), h = is('turn', i), runs: number[][][] = [[]]; g.globalAlpha = .16 * dim('turn', i); g.strokeStyle = COL[i]; g.lineWidth = 1.2; g.beginPath(); r.forEach((q, k) => k ? g.lineTo(...q.p) : g.moveTo(...q.p)); g.stroke();
      for (const q of r) if (q.front) runs[runs.length - 1].push(q.p); else if (runs[runs.length - 1].length) runs.push([]); for (const run of runs) line(run, h ? HOT : COL[i], h ? 3.4 : 2.2, dim('turn', i)); }
    for (const i of [0, 1, 2]) if (this.usable(fr, { k: 'plane', i })) { const q = this.quad(fr, i), h = is('plane', i); g.beginPath(); q.forEach((v, k) => k ? g.lineTo(...v) : g.moveTo(...v)); g.closePath(); g.globalAlpha = (h ? .85 : .42) * dim('plane', i); g.fillStyle = h ? HOT : COL[i]; g.fill(); g.globalAlpha = dim('plane', i); g.lineWidth = 1.2; g.strokeStyle = h ? HOT : COL[i]; g.stroke(); }
    for (const i of [0, 1, 2].sort((a, b) => dot(fr.ax[a], this.view(fr)) - dot(fr.ax[b], this.view(fr)))) if (this.usable(fr, { k: 'move', i })) { const h = is('move', i), a = this.px(fr, add(fr.c, fr.ax[i], 14 * fr.s)), b = this.px(fr, add(fr.c, fr.ax[i], (LEN - 8) * fr.s)), t = this.px(fr, add(fr.c, fr.ax[i], (LEN + 10) * fr.s)), c = h ? HOT : COL[i];
      line([a, b], c, h ? 3.6 : 2.6, dim('move', i)); let dx = t[0] - o[0], dy = t[1] - o[1]; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l; const z = h ? 7.5 : 6.5; g.globalAlpha = dim('move', i); g.fillStyle = c; g.strokeStyle = '#0b0e0f80'; g.lineWidth = 1; g.beginPath(); g.moveTo(t[0], t[1]); g.lineTo(t[0] - dx * 2.1 * z - dy * z, t[1] - dy * 2.1 * z + dx * z); g.lineTo(t[0] - dx * 2.1 * z + dy * z, t[1] - dy * 2.1 * z - dx * z); g.closePath(); g.fill(); g.stroke(); }
    const f = is('free', -1); g.globalAlpha = dim('free', -1); g.beginPath(); g.arc(o[0], o[1], f ? 7.5 : 6, 0, 7); g.fillStyle = f ? HOT : '#f2f6f5'; g.fill(); g.strokeStyle = '#0b0e0f90'; g.lineWidth = 1; g.stroke();
    if (this.drag?.text) { g.globalAlpha = 1; g.font = '600 12px -apple-system, "Segoe UI", system-ui, sans-serif'; const w = g.measureText(this.drag.text).width + 16, x = Math.min(W - w - 6, Math.max(6, o[0] + 20)), y = Math.min(H - 30, Math.max(6, o[1] + 20)); g.fillStyle = '#14181aea'; g.beginPath(); g.roundRect(x, y, w, 24, 6); g.fill(); g.fillStyle = '#f2f6f5'; g.textBaseline = 'middle'; g.fillText(this.drag.text, x + 8, y + 12.5); }
    g.restore();
  }
}
