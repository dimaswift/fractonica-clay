import type { V3 } from '../core/doc.ts';
/** Orbit camera, Z up. Matrices are column-major. */
export class Camera {
  yaw = -0.9; pitch = 0.42; dist = 300; target: V3 = [0, 0, 50]; fov = 0.52;
  eye(): V3 { const c = Math.cos(this.pitch); return [this.target[0] + this.dist * c * Math.cos(this.yaw), this.target[1] + this.dist * c * Math.sin(this.yaw), this.target[2] + this.dist * Math.sin(this.pitch)]; }
  basis() { const f = [-Math.cos(this.pitch) * Math.cos(this.yaw), -Math.cos(this.pitch) * Math.sin(this.yaw), -Math.sin(this.pitch)], r = [-Math.sin(this.yaw), Math.cos(this.yaw), 0];
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]]; return { f, r, u }; }
  viewProj(aspect: number): Float32Array {
    const { f, r, u } = this.basis(), e = this.eye(), t = 1 / Math.tan(this.fov / 2), n = this.dist * .02, fr = this.dist * 20, dot = (a: number[]) => a[0] * e[0] + a[1] * e[1] + a[2] * e[2];
    const x = t / aspect, A = fr / (fr - n), B = -fr * n / (fr - n); // clip z = depth*A + B, w = depth
    return new Float32Array([r[0] * x, u[0] * t, f[0] * A, f[0], r[1] * x, u[1] * t, f[1] * A, f[1], r[2] * x, u[2] * t, f[2] * A, f[2], -dot(r) * x, -dot(u) * t, -dot(f) * A + B, -dot(f)]);
  }
  orbit(dx: number, dy: number) { this.yaw -= dx * .007; this.pitch = Math.max(-1.5, Math.min(1.55, this.pitch + dy * .007)); }
  pan(dx: number, dy: number, H: number) { const { r, u } = this.basis(), k = 2 * Math.tan(this.fov / 2) * this.dist / H; for (let i = 0; i < 3; i++) this.target[i] += (-dx * r[i] + dy * u[i]) * k; }
  zoom(f: number) { this.dist = Math.max(4, Math.min(6000, this.dist * f)); }
  frame(lo: V3, hi: V3, aspect: number) { this.target = lo.map((v, i) => (v + hi[i]) / 2) as V3; const R = Math.hypot(...lo.map((v, i) => hi[i] - v)) / 2; this.dist = R / Math.sin(this.fov / 2) / Math.min(1, aspect) * .86; }
}
export function invert4(m: Float32Array): Float32Array {
  const a = Array.from({ length: 4 }, (_, r) => Array.from({ length: 8 }, (_, c) => c < 4 ? m[c * 4 + r] : +(c - 4 === r)));
  for (let i = 0; i < 4; i++) { let p = i; for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r; [a[i], a[p]] = [a[p], a[i]];
    const d = a[i][i]; for (let c = 0; c < 8; c++) a[i][c] /= d; for (let r = 0; r < 4; r++) if (r !== i) { const f = a[r][i]; if (f) for (let c = 0; c < 8; c++) a[r][c] -= f * a[i][c]; } }
  const o = new Float32Array(16); for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) o[c * 4 + r] = a[r][c + 4]; return o;
}
