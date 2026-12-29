/**
 * Document -> watertight mesh.
 *  1. The GPU evaluates the exact function on a grid, slab by slab, so size is bounded by the mesh and not the volume.
 *  2. The CPU builds manifold dual topology from the signs alone.
 *  3. The GPU solves every vertex against the exact function: root-found edge crossings, a QEF for sharp creases,
 *     Newton projection onto the surface everywhere else. The grid decides connectivity, never position.
 *  4. Vertices slide along the surface to even out the triangles, and are projected back each time.
 */
import type { Doc, V3 } from '../core/doc.ts';
import { compile, U_VEC4, type Scene } from '../core/scene.ts';
import { loops, PINCH } from './topology.ts';

export interface MeshOptions { cell: number; relax: number; pieces: 'all' | 'large' | 'largest'; tolerance: number }
export interface MeshStats {
  tris: number; verts: number; rawTris: number; pieces: number; dropped: number; volume: number; area: number;
  openEdges: number; badEdges: number; size: V3; grid: V3; ms: number; compileMs: number; maxError: number; meanError: number;
}
export interface Mesh { pos: Float32Array; idx: Uint32Array; stats: MeshStats }
export type Progress = (f: number, what: string) => void;
export type Simplify = (idx: Uint32Array, pos: Float32Array, normals: Float32Array, tol: number, lock: Uint8Array) => Uint32Array;

class U32 { a = new Uint32Array(1 << 16); n = 0;
  need(k: number) { if (this.n + k > this.a.length) { const b = new Uint32Array(Math.max(this.a.length * 2, this.n + k)); b.set(this.a.subarray(0, this.n)); this.a = b; } }
  view() { return this.a.subarray(0, this.n); } }

const GRID = (s: Scene) => s.wgsl + /* wgsl */`
struct G { lo: vec3f, h: f32, dim: vec3u, z0: u32 }
@group(0) @binding(1) var<uniform> g: G;
@group(0) @binding(2) var<storage, read_write> o: array<f32>;
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= g.dim)) { return; }
  o[id.x + g.dim.x * (id.y + g.dim.y * id.z)] = solid(g.lo + g.h * vec3f(id + vec3u(0u, 0u, g.z0)));
}`;

/** Tetrahedral gradient, written as a loop so the kernel is inlined once and not four times (compile time). */
export const GRAD = /* wgsl */`fn grad(p: vec3f, e: f32) -> vec3f { var r = vec3f(0.0);
  for (var i = 0u; i < 4u; i++) { let k = vec3f(vec3u((i + 3u) & 2u, i & 2u, (i << 1u) & 2u)) - 1.0; r += k * solid(p + k * e); }
  return r / (4.0 * e); }`;

const VERT = (s: Scene) => s.wgsl + /* wgsl */`
struct G { lo: vec3f, h: f32, n: u32, pad0: u32, pad1: u32, pad2: u32 }
@group(0) @binding(1) var<uniform> g: G;
@group(0) @binding(2) var<storage, read> cells: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> o: array<vec4f>;
${GRAD}
fn corner(e: u32, b: u32) -> vec3f { let i = e & 3u; let u = f32(i & 1u); let v = f32(i >> 1u); let w = f32(b);
  if (e < 4u) { return vec3f(w, u, v); } if (e < 8u) { return vec3f(u, w, v); } return vec3f(u, v, w); }
fn cross0(a0: vec3f, b0: vec3f) -> vec3f {           // Illinois root finder on the exact function, one call site
  var a = a0; var b = b0; var fa = 0.0; var fb = 0.0; var m = a0;
  for (var i = -2; i < 9; i++) {
    let fm = solid(m);
    if (i == -2) { fa = fm; m = b0; continue; }
    if (i == -1) { fb = fm; if ((fa > 0.0) == (fb > 0.0)) { return select(b, a, abs(fa) < abs(fb)); } }
    else if ((fm > 0.0) == (fb > 0.0)) { b = m; fb = fm; fa *= 0.5; } else { a = b; fa = fb; b = m; fb = fm; }
    var t = clamp(fa / (fa - fb), 0.02, 0.98); if (i == 1 || i == 4) { t = 0.5; }
    m = mix(a, b, t);
  }
  return b;
}
fn rot(m: ptr<function, mat3x3f>, v: ptr<function, mat3x3f>, p: u32, q: u32) {
  let apq = (*m)[p][q]; if (abs(apq) < 1e-9) { return; }
  let th = ((*m)[q][q] - (*m)[p][p]) / (2.0 * apq); let t = select(-1.0, 1.0, th >= 0.0) / (abs(th) + sqrt(th * th + 1.0));
  let c = 1.0 / sqrt(t * t + 1.0); let s = t * c;
  for (var k = 0u; k < 3u; k++) { let a = (*m)[k][p]; let b = (*m)[k][q]; (*m)[k][p] = c * a - s * b; (*m)[k][q] = s * a + c * b; }
  for (var k = 0u; k < 3u; k++) { let a = (*m)[p][k]; let b = (*m)[q][k]; (*m)[p][k] = c * a - s * b; (*m)[q][k] = s * a + c * b; }
  for (var k = 0u; k < 3u; k++) { let a = (*v)[p][k]; let b = (*v)[q][k]; (*v)[p][k] = c * a - s * b; (*v)[q][k] = s * a + c * b; }
}
fn newton(p0: vec3f, reach: f32) -> vec4f {          // xyz: projected point, w: |f| there
  var p = p0; var q = p0; var f = 1e30;
  for (var i = 0; i < 5; i++) {
    let fq = solid(q); if (abs(fq) >= abs(f)) { break; } p = q; f = fq; if (i == 4) { break; }
    let gr = grad(p, 0.02 * g.h); var d = -f * gr / max(dot(gr, gr), 1e-12); let l = length(d); if (l > 0.35 * reach) { d *= 0.35 * reach / l; }
    q = p + d;
  }
  return vec4f(p, abs(f));
}
@compute @workgroup_size(64) fn solve(@builtin(global_invocation_id) id: vec3u) {
  let k = id.x + id.y * 8388480u; if (k >= g.n) { return; }
  let c = cells[k]; let ijk = vec3u(c.x & 4095u, (c.x >> 12u) & 4095u, (c.x >> 24u) | ((c.y & 15u) << 8u)); let mask = c.y >> 4u;
  let base = vec3f(ijk);
  var ps: array<vec3f, 12>; var ns: array<vec3f, 12>; var n = 0u; var mass = vec3f(0.0); var mean = vec3f(0.0);
  for (var e = 0u; e < 12u; e++) { if (((mask >> e) & 1u) == 0u) { continue; }
    let p = cross0(g.lo + g.h * (base + corner(e, 0u)), g.lo + g.h * (base + corner(e, 1u)));
    let gr = grad(p, 0.02 * g.h); let nn = -gr / max(length(gr), 1e-12);
    ps[n] = p; ns[n] = nn; mass += p; mean += nn; n++; }
  mass /= f32(max(n, 1u)); mean /= max(length(mean), 1e-6);
  var agree = 1.0; var far = mean; for (var i = 0u; i < n; i++) { let d = dot(ns[i], mean); if (d < agree) { agree = d; far = ns[i]; } }
  let cmin = g.lo + g.h * base; let cmax = cmin + g.h;
  let smoothV = agree > 0.92;
  var A = mat3x3f(); var r = vec3f(0.0);
  for (var i = 0u; i < n; i++) { let q = ns[i]; A += mat3x3f(q * q.x, q * q.y, q * q.z); r += q * dot(q, ps[i] - mass); }
  var V = mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0);
  for (var s = 0; s < 5; s++) { rot(&A, &V, 0u, 1u); rot(&A, &V, 0u, 2u); rot(&A, &V, 1u, 2u); }
  let ev = vec3f(A[0][0], A[1][1], A[2][2]); let mx = max(ev.x, max(ev.y, ev.z)); var x = vec3f(0.0);
  for (var i = 0u; i < 3u; i++) { if (ev[i] > 0.08 * mx) { x += V[i] * dot(V[i], r) / ev[i]; } }
  // A crease only if the solved point lies on the surface and the normal really jumps there, probed a little to each side.
  // Tight but smooth curvature must not count: those vertices belong on the surface and are free to even out.
  let p = clamp(mass + x, cmin, cmax); var crease = false; var fp = 1e30;
  if (!smoothV) { fp = abs(solid(p));
    if (fp < 0.05 * g.h) { let t = normalize(far - mean) * 0.12 * g.h; var a = vec3f(0.0); var b = vec3f(0.0);
      for (var i = 0; i < 2; i++) { let gr = grad(p + select(t, -t, i == 0), 0.02 * g.h); a = b; b = gr / max(length(gr), 1e-12); }
      crease = dot(a, b) < 0.8; } }
  if (crease) { o[k] = vec4f(p, 1.0); return; }
  let q = newton(mass, g.h); if (q.w <= fp) { o[k] = vec4f(clamp(q.xyz, cmin, cmax), 0.0); } else { o[k] = vec4f(p, 0.0); }
}`;

const PROJ = (s: Scene) => VERT(s).split('@compute')[0].replace('var<storage, read> cells: array<vec2u>', 'var<storage, read> cells: array<vec4f>') + /* wgsl */`
@compute @workgroup_size(64) fn proj(@builtin(global_invocation_id) id: vec3u) {   // in: position, flag   out: position, |f|/|grad|; normal, flag
  let k = id.x + id.y * 8388480u; if (k >= g.n) { return; }
  let c = cells[k]; var p = c.xyz; if (c.w < 0.75) { p = newton(p, g.h).xyz; }
  let gr = grad(p, 0.02 * g.h); let l = max(length(gr), 1e-9);
  o[2u * k] = vec4f(p, abs(solid(p)) / l); o[2u * k + 1u] = vec4f(-gr / l, c.w);
}`;

export function gridFor(s: { lo: V3; hi: V3 }, cell: number): { lo: V3; dim: V3 } {
  const dim = [0, 1, 2].map(i => Math.ceil((s.hi[i] - s.lo[i]) / cell) + 5) as V3;
  // an irrational-ish offset keeps flat CAD faces from landing exactly on grid planes
  const lo = [0, 1, 2].map(i => (s.lo[i] + s.hi[i]) / 2 - (dim[i] - 1) / 2 * cell + cell * [.0713, .1137, .0891][i]) as V3;
  return { lo, dim };
}

export async function buildMesh(dev: GPUDevice, doc: Doc, opt: MeshOptions, progress: Progress = () => {}, simplify?: Simplify, cancelled = () => false): Promise<Mesh> {
  const t0 = performance.now(), sc = compile(doc), h = opt.cell, { lo, dim } = gridFor(sc, h), [nx, ny, nz] = dim;
  if (Math.max(nx, ny, nz) > 4095) throw new Error(`Cell size ${h} mm needs a ${nx}×${ny}×${nz} grid; the limit is 4095 per side`);
  const stop = () => { if (cancelled()) throw new Error('Cancelled'); };
  const mk = (code: string, entryPoint: string) => dev.createComputePipelineAsync({ layout: 'auto', compute: { module: dev.createShaderModule({ code }), entryPoint } });
  progress(0, 'Compiling'); 
  const [pg, pv, pp] = await Promise.all([mk(GRID(sc), 'main'), mk(VERT(sc), 'solve'), mk(PROJ(sc), 'proj')]);
  const compiled = performance.now() - t0;
  const ub = dev.createBuffer({ size: U_VEC4 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  dev.queue.writeBuffer(ub, 0, sc.uniforms as Float32Array<ArrayBuffer>);
  const own: GPUBuffer[] = [ub];
  const buf = (size: number, usage: number) => { const b = dev.createBuffer({ size, usage }); own.push(b); return b; };
  try {
    // ---- 1 + 2: signs and topology
    const plane = nx * ny, maxB = Math.min(dev.limits.maxStorageBufferBindingSize, dev.limits.maxBufferSize, 1 << 26);
    const slab = Math.max(1, Math.min(nz, Math.floor(maxB / 4 / plane)));
    if (plane * 4 > dev.limits.maxStorageBufferBindingSize) throw new Error('Grid layer too large for this GPU');
    const gu = buf(32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST), gs = buf(slab * plane * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
    const rd = buf(slab * plane * 4, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const bg = dev.createBindGroup({ layout: pg.getBindGroupLayout(0), entries: [ub, gu, gs].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const cx = nx - 1, cy = ny - 1, cz = nz - 1, cp = cx * cy;
    const cells = new U32(), quads = new U32(); let nv = 0;
    let S0 = new Uint8Array(plane), S1 = new Uint8Array(plane);
    type Layer = { cfg: Uint8Array; key: Uint16Array; base: Uint32Array; act: U32 };
    const mkL = (): Layer => ({ cfg: new Uint8Array(cp), key: new Uint16Array(cp), base: new Uint32Array(cp), act: new U32() });
    let prev = mkL(), cur = mkL(), next = mkL();
    const SP = Uint8Array.from({ length: 16 }, (_, c) => (c & 1) | (c & 2) << 1 | (c & 4) << 2 | (c & 8) << 3);
    const configs = (L: Layer, a: Uint8Array, b: Uint8Array) => {
      L.act.n = 0; L.act.need(cp); const act = L.act.a, cfg = L.cfg; let n = 0;
      for (let j = 0; j < cy; j++) { let r = j * nx, q = j * cx, c = SP[a[r] | a[r + nx] << 1 | b[r] << 2 | b[r + nx] << 3];
        for (let i = 0; i < cx; i++, q++) { r++; const d = SP[a[r] | a[r + nx] << 1 | b[r] << 2 | b[r + nx] << 3], v = c | d << 1; cfg[q] = v; c = d; if (v !== 0 && v !== 255) act[n++] = q; } }
      L.act.n = n;
    };
    const emit = (L: Layer, P: Layer, N: Layer | null, k: number) => {
      const act = L.act.a, cnt = L.act.n; cells.need(cnt * 8);
      for (let t = 0; t < cnt; t++) { const q = act[t], c = L.cfg[q]; let fl = 0; const m = PINCH[c];
        if (m) { // faces pair up as -x|+x, -y|+y, -z|+z
          if (m & 1 && PINCH[L.cfg[q - 1]] & 2) fl |= 1; if (m & 2 && PINCH[L.cfg[q + 1]] & 1) fl |= 2;
          if (m & 4 && PINCH[L.cfg[q - cx]] & 8) fl |= 4; if (m & 8 && PINCH[L.cfg[q + cx]] & 4) fl |= 8;
          if (m & 16 && PINCH[P.cfg[q]] & 32) fl |= 16; if (m & 32 && N && PINCH[N.cfg[q]] & 16) fl |= 32; }
        const key = c | fl << 8, lp = loops(key), i = q % cx, j = (q - i) / cx; L.key[q] = key; L.base[q] = nv;
        for (let s = 0; s < lp.count; s++) { cells.a[cells.n++] = (i | j << 12 | (k & 255) << 24) >>> 0; cells.a[cells.n++] = k >> 8 | lp.masks[s] << 4; nv++; } }
      quads.need(cnt * 12);
      const Q = quads.a; let w = quads.n;
      const id = (A: Layer, q: number, e: number) => A.base[q] + loops(A.key[q]).loopOf[e];
      for (let t = 0; t < cnt; t++) { const q = act[t], c = L.cfg[q], s = c & 1;
        if ((c >> 1 & 1) !== s) { const a = id(P, q - cx, 3), b = id(P, q, 2), d = id(L, q, 0), e = id(L, q - cx, 1); Q[w] = a; Q[w + 2] = d; if (s) { Q[w + 1] = b; Q[w + 3] = e; } else { Q[w + 1] = e; Q[w + 3] = b; } w += 4; }
        if ((c >> 2 & 1) !== s) { const a = id(P, q - 1, 7), b = id(L, q - 1, 5), d = id(L, q, 4), e = id(P, q, 6); Q[w] = a; Q[w + 2] = d; if (s) { Q[w + 1] = b; Q[w + 3] = e; } else { Q[w + 1] = e; Q[w + 3] = b; } w += 4; }
        if ((c >> 4 & 1) !== s) { const a = id(L, q - cx - 1, 11), b = id(L, q - cx, 10), d = id(L, q, 8), e = id(L, q - 1, 9); Q[w] = a; Q[w + 2] = d; if (s) { Q[w + 1] = b; Q[w + 3] = e; } else { Q[w + 1] = e; Q[w + 3] = b; } w += 4; } }
      quads.n = w;
    };
    let zc = 0; // sample layers consumed. cell layer k needs samples k, k+1 and, for the pinch test, cell layer k+1
    const chunk = Math.max(4, Math.min(slab, 32));
    for (let z = 0; z < nz;) {
      stop(); const n = Math.min(slab, nz - z);
      for (let u = 0; u < n; u += chunk) { // small dispatches: a heavy kernel must not trip the GPU watchdog
        const m = Math.min(chunk, n - u), g = new ArrayBuffer(32); new Float32Array(g, 0, 4).set([...lo, h]); new Uint32Array(g, 16).set([nx, ny, m, z + u]);
        dev.queue.writeBuffer(gu, 0, g);
        const en = dev.createCommandEncoder(), ps = en.beginComputePass(); ps.setPipeline(pg); ps.setBindGroup(0, bg);
        ps.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(ny / 8), Math.ceil(m / 4)); ps.end();
        en.copyBufferToBuffer(gs, 0, rd, u * plane * 4, m * plane * 4); dev.queue.submit([en.finish()]);
      }
      await rd.mapAsync(GPUMapMode.READ, 0, n * plane * 4);
      const v = new Float32Array(rd.getMappedRange(0, n * plane * 4));
      for (let u = 0; u < n; u++, zc++) {
        [S0, S1] = [S1, S0]; const off = u * plane, edge = zc === 0 || zc === nz - 1;
        if (edge) S1.fill(0); else { for (let i = 0; i < plane; i++) S1[i] = v[off + i] > 0 ? 1 : 0;
          for (let i = 0; i < nx; i++) S1[i] = S1[plane - 1 - i] = 0; for (let j = 0; j < ny; j++) S1[j * nx] = S1[j * nx + nx - 1] = 0; }
        if (zc >= 1) { // cell layer zc-1 is ready as "next"
          [prev, cur, next] = [cur, next, prev]; configs(next, S0, S1); if (zc >= 2) emit(cur, prev, next, zc - 2);
        }
      }
      rd.unmap(); z += n; progress(.05 + .4 * z / nz, 'Sampling the exact function');
      if (nv > 60e6) throw new Error('More than 60 million vertices; use a larger cell');
    }
    emit(next, cur, null, cz - 1);
    if (!nv) throw new Error('The solid is empty at these settings');

    // ---- 3: vertices on the exact surface
    const B = Math.min(1 << 18, Math.floor(maxB / 32));
    const vu = buf(32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST), vin = buf(B * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
    const vout = buf(B * 32, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC), vrd = buf(B * 32, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    const run = async (p: GPUComputePipeline, data: Uint32Array | Float32Array, stride: number, outStride: number, each: (at: number, o: Float32Array) => void, f0: number, f1: number, what: string) => {
      const g = dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [ub, vu, vin, vout].map((buffer, binding) => ({ binding, resource: { buffer } })) });
      for (let at = 0; at < nv; at += B) {
        stop(); const n = Math.min(B, nv - at), u = new ArrayBuffer(32); new Float32Array(u, 0, 4).set([...lo, h]); new Uint32Array(u, 16)[0] = n;
        dev.queue.writeBuffer(vu, 0, u); dev.queue.writeBuffer(vin, 0, data.buffer as ArrayBuffer, data.byteOffset + at * stride * 4, n * stride * 4);
        const en = dev.createCommandEncoder(), ps = en.beginComputePass(); ps.setPipeline(p); ps.setBindGroup(0, g); ps.dispatchWorkgroups(Math.ceil(n / 64)); ps.end();
        en.copyBufferToBuffer(vout, 0, vrd, 0, n * outStride * 4); dev.queue.submit([en.finish()]);
        await vrd.mapAsync(GPUMapMode.READ, 0, n * outStride * 4); each(at, new Float32Array(vrd.getMappedRange(0, n * outStride * 4))); vrd.unmap();
        progress(f0 + (f1 - f0) * (at + n) / nv, what);
      }
    };
    const P = new Float32Array(nv * 4), N = new Float32Array(nv * 3), E = new Float32Array(nv);
    await run(pv, cells.view(), 2, 4, (at, o) => P.set(o, at * 4), .45, .65, 'Solving vertices on the surface');
    cells.a = new Uint32Array(0);
    const q = quads.view();
    // ---- 4: even out the triangles
    const readProj = (at: number, o: Float32Array) => { for (let i = 0, a = at; i < o.length; i += 8, a++) {
      P[a * 4] = o[i]; P[a * 4 + 1] = o[i + 1]; P[a * 4 + 2] = o[i + 2]; E[a] = o[i + 3]; N[a * 3] = o[i + 4]; N[a * 3 + 1] = o[i + 5]; N[a * 3 + 2] = o[i + 6]; } };
    const R = Math.max(0, opt.relax);
    for (let it = 0; it <= R; it++) {
      await run(pp, P, 4, 8, readProj, .65 + .2 * it / (R + 1), .65 + .2 * (it + 1) / (R + 1), 'Evening out triangles');
      if (it === R) break;
      const A = new Float32Array(nv * 3), c = new Uint8Array(nv);
      for (let i = 0; i < q.length; i += 4) for (let s = 0; s < 4; s++) { const a = q[i + s], b = q[i + (s + 1 & 3)];
        A[a * 3] += P[b * 4]; A[a * 3 + 1] += P[b * 4 + 1]; A[a * 3 + 2] += P[b * 4 + 2]; c[a]++; }
      const lim = .25 * h;
      for (let a = 0; a < nv; a++) { if (P[a * 4 + 3] > .25 || !c[a]) continue;
        let dx = A[a * 3] / c[a] - P[a * 4], dy = A[a * 3 + 1] / c[a] - P[a * 4 + 1], dz = A[a * 3 + 2] / c[a] - P[a * 4 + 2];
        const nX = N[a * 3], nY = N[a * 3 + 1], nZ = N[a * 3 + 2], d = dx * nX + dy * nY + dz * nZ; dx -= d * nX; dy -= d * nY; dz -= d * nZ;
        const l = Math.hypot(dx, dy, dz), s = l > lim ? .5 * lim / l : .5; P[a * 4] += dx * s; P[a * 4 + 1] += dy * s; P[a * 4 + 2] += dz * s; }
    }
    stop(); progress(.86, 'Sorting pieces');
    // ---- pieces
    const par = new Uint32Array(nv); for (let i = 0; i < nv; i++) par[i] = i;
    const find = (a: number) => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
    for (let i = 0; i < q.length; i += 4) { const a = find(q[i]); for (let s = 1; s < 4; s++) { const b = find(q[i + s]); if (b !== a) par[b] = a; } }
    const nq = new Map<number, [number, number]>();
    const tri = new Uint32Array(q.length / 4 * 6); let w = 0;
    const px = (a: number, k: number) => P[a * 4 + k];
    const fit = (a: number, b: number, c: number) => { // how well a triangle's normal matches the true surface normals
      const ux = px(b, 0) - px(a, 0), uy = px(b, 1) - px(a, 1), uz = px(b, 2) - px(a, 2), vx = px(c, 0) - px(a, 0), vy = px(c, 1) - px(a, 1), vz = px(c, 2) - px(a, 2);
      const X = uy * vz - uz * vy, Y = uz * vx - ux * vz, Z = ux * vy - uy * vx, l = Math.hypot(X, Y, Z) || 1e-20; let m = 1;
      for (const t of [a, b, c]) m = Math.min(m, (X * N[t * 3] + Y * N[t * 3 + 1] + Z * N[t * 3 + 2]) / l); return m; };
    const vol6 = (a: number, b: number, c: number) => px(a, 0) * (px(b, 1) * px(c, 2) - px(b, 2) * px(c, 1)) + px(a, 1) * (px(b, 2) * px(c, 0) - px(b, 0) * px(c, 2)) + px(a, 2) * (px(b, 0) * px(c, 1) - px(b, 1) * px(c, 0));
    for (let i = 0; i < q.length; i += 4) { const a = q[i], b = q[i + 1], c = q[i + 2], d = q[i + 3];
      const l1 = Math.hypot(px(a, 0) - px(c, 0), px(a, 1) - px(c, 1), px(a, 2) - px(c, 2)), l2 = Math.hypot(px(b, 0) - px(d, 0), px(b, 1) - px(d, 1), px(b, 2) - px(d, 2));
      const f1 = Math.min(fit(a, b, c), fit(a, c, d)), f2 = Math.min(fit(a, b, d), fit(b, c, d));
      const first = Math.abs(f1 - f2) > .02 ? f1 > f2 : l1 <= l2;
      if (first) { tri[w] = a; tri[w + 1] = b; tri[w + 2] = c; tri[w + 3] = a; tri[w + 4] = c; tri[w + 5] = d; } else { tri[w] = a; tri[w + 1] = b; tri[w + 2] = d; tri[w + 3] = b; tri[w + 4] = c; tri[w + 5] = d; }
      const r = find(a), e = nq.get(r) ?? nq.set(r, [0, 0]).get(r)!; e[0]++; e[1] += vol6(tri[w], tri[w + 1], tri[w + 2]) + vol6(tri[w + 3], tri[w + 4], tri[w + 5]); w += 6; }
    let big = 0, bigR = -1; for (const [r, [n, vol]] of nq) if (vol > 0 && n > big) { big = n; bigR = r; }
    const keep = new Set<number>(); for (const [r, [n, vol]] of nq) if (opt.pieces === 'all' || (opt.pieces === 'largest' ? r === bigR : vol > 0 && n >= .01 * big)) keep.add(r);
    let t = 0; const all = keep.size === nq.size;
    if (!all) { for (let i = 0; i < tri.length; i += 3) if (keep.has(find(tri[i]))) { tri[t] = tri[i]; tri[t + 1] = tri[i + 1]; tri[t + 2] = tri[i + 2]; t += 3; } } else t = tri.length;
    let idx = tri.subarray(0, t); const rawTris = t / 3;
    let eMax = 0, eSum = 0, eN = 0; for (let a = 0; a < nv; a++) if (P[a * 4 + 3] < .25 && keep.has(find(a))) { eMax = Math.max(eMax, E[a]); eSum += E[a]; eN++; }
    // ---- compact, simplify
    let nrm = new Float32Array(0); const pack = (src: (a: number, k: number) => number, n: number) => { const map = new Uint32Array(n).fill(0xffffffff); let c = 0; const out = new Uint32Array(idx.length);
      for (let i = 0; i < idx.length; i++) { const a = idx[i]; if (map[a] === 0xffffffff) map[a] = c++; out[i] = map[a]; }
      const p = new Float32Array(c * 3); for (let a = 0; a < n; a++) if (map[a] !== 0xffffffff) for (let k = 0; k < 3; k++) p[map[a] * 3 + k] = src(a, k);
      if (n === nv) { nrm = new Float32Array(c * 3); for (let a = 0; a < n; a++) if (map[a] !== 0xffffffff) for (let k = 0; k < 3; k++) nrm[map[a] * 3 + k] = N[a * 3 + k]; }
      idx = out; return p; };
    let pos = pack(px, nv);
    separate(pos, idx, h);
    if (opt.tolerance > 0 && simplify) {
      stop(); progress(.9, 'Simplifying flat areas'); await new Promise(r => setTimeout(r));
      // very thin walls can make an edge collapse pinch. Pin the vertices around any such spot and go again;
      // only a result that is still watertight is ever accepted
      const lock = new Uint8Array(pos.length / 3);
      for (let k = 0; k < 6; k++) {
        const s = simplify(idx, pos, nrm, opt.tolerance, lock), an = analyse(pos, s);
        if (!an.bad.size) { idx = s as Uint32Array<ArrayBuffer>; const p0 = pos; pos = pack((a, k) => p0[a * 3 + k], p0.length / 3); break; }
        let ring = an.bad;
        for (let r = 0; r < 2 + k; r++) { const nx = new Set(ring); for (let i = 0; i < idx.length; i += 3) if (ring.has(idx[i]) || ring.has(idx[i + 1]) || ring.has(idx[i + 2])) { nx.add(idx[i]); nx.add(idx[i + 1]); nx.add(idx[i + 2]); } ring = nx; }
        for (const v of ring) lock[v] = 1;
      }
    }
    progress(.97, 'Checking'); const { bad: _, ...an } = analyse(pos, idx);
    const stats: MeshStats = { ...an, tris: idx.length / 3, verts: pos.length / 3, rawTris, pieces: keep.size, dropped: nq.size - keep.size, grid: dim, ms: performance.now() - t0, compileMs: compiled, maxError: eMax, meanError: eSum / Math.max(1, eN) };
    progress(1, 'Done');
    return { pos, idx, stats };
  } finally { for (const b of own) b.destroy(); }
}

/** Hash of a vertex position -> first vertex index with exactly that position. */
export function weld(pos: Float32Array): Uint32Array {
  const n = pos.length / 3, bits = new Uint32Array(pos.buffer, pos.byteOffset, pos.length); let cap = 1024; while (cap < n * 2) cap *= 2;
  const tab = new Uint32Array(cap), out = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let k = Math.imul(bits[i * 3], 0x9e3779b1) ^ Math.imul(bits[i * 3 + 1], 0x85ebca6b) ^ Math.imul(bits[i * 3 + 2], 0xc2b2ae35); k = (k ^ k >>> 15) & cap - 1;
    for (;; k = k + 1 & cap - 1) { const j = tab[k]; if (!j) { tab[k] = i + 1; out[i] = i; break; }
      if (pos[(j - 1) * 3] === pos[i * 3] && pos[(j - 1) * 3 + 1] === pos[i * 3 + 1] && pos[(j - 1) * 3 + 2] === pos[i * 3 + 2]) { out[i] = j - 1; break; } } }
  return out;
}
/** STL has no indices: readers weld by position. Two different vertices on one spot would be fused into a pinch, so
 *  nudge such pairs apart, each towards its own neighbours, by a thousandth of a cell. */
function separate(pos: Float32Array, idx: Uint32Array, h: number) {
  for (let pass = 0; pass < 8; pass++) {
    const w = weld(pos), dup = new Map<number, number[]>(); for (let i = 0; i < w.length; i++) if (w[i] !== i) { dup.set(i, [0, 0, 0, 0]); dup.set(w[i], [0, 0, 0, 0]); }
    if (!dup.size) return;
    for (let i = 0; i < idx.length; i++) { const e = dup.get(idx[i]); if (!e) continue; const t = i - i % 3; for (let s = 0; s < 3; s++) { const b = idx[t + s]; for (let k = 0; k < 3; k++) e[k] += pos[b * 3 + k]; e[3]++; } }
    let j = 0; for (const [a, e] of dup) { const d = [0, 1, 2].map(k => e[k] / Math.max(1, e[3]) - pos[a * 3 + k]), l = Math.hypot(...d) || 1, s = h * 1e-3 * (1 + pass + (j++ % 3) * .3); for (let k = 0; k < 3; k++) pos[a * 3 + k] += d[k] / l * s; }
  }
}

/** Edge manifoldness, volume (cm³), area (cm²) and size of an indexed mesh. */
export function analyse(pos: Float32Array, idx: Uint32Array) {
  // every directed edge must be matched by exactly one opposite edge: open-addressing hash of edge -> forward/backward counts
  let cap = 1 << 10; while (cap < idx.length) cap *= 2; const kA = new Uint32Array(cap), kB = new Uint32Array(cap), cnt = new Uint8Array(cap);
  let volume = 0, area = 0; const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  for (let i = 0; i < idx.length; i += 3) {
    for (let s = 0; s < 3; s++) { const a = idx[i + s], b = idx[i + (s + 1) % 3], f = a < b, u = f ? a : b, v = f ? b : a;
      let k = (Math.imul(u, 0x9e3779b1) ^ Math.imul(v, 0x85ebca6b)); k = (k ^ k >>> 15) & cap - 1;
      while (cnt[k] && (kA[k] !== u || kB[k] !== v)) k = k + 1 & cap - 1; kA[k] = u; kB[k] = v; cnt[k] += f ? 1 : 16; }
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const X = uy * vz - uz * vy, Y = uz * vx - ux * vz, Z = ux * vy - uy * vx; area += Math.hypot(X, Y, Z) / 2; volume += (pos[a] * X + pos[a + 1] * Y + pos[a + 2] * Z) / 6;
  }
  const bad = new Set<number>(); let openEdges = 0, badEdges = 0; for (let k = 0; k < cap; k++) if (cnt[k] && cnt[k] !== 17) { const f = cnt[k] & 15, b = cnt[k] >> 4; bad.add(kA[k]); bad.add(kB[k]); if (f + b === 1) openEdges++; else badEdges++; }
  for (let i = 0; i < pos.length; i++) { const k = i % 3; if (pos[i] < lo[k]) lo[k] = pos[i]; if (pos[i] > hi[k]) hi[k] = pos[i]; }
  return { volume: volume / 1000, area: area / 100, openEdges, badEdges, bad, size: hi.map((v, i) => v - lo[i]) as V3 };
}

/** The mesh as a binary STL, every length times `scale`. */
export function toSTL(pos: Float32Array, idx: Uint32Array, name: string, scale = 1): Uint8Array<ArrayBuffer> {
  const n = idx.length / 3, out = new Uint8Array(84 + 50 * n), dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode(`Fractonica Clay (mm) ${name}`.replace(/^solid/i, '')).slice(0, 80)); dv.setUint32(80, n, true);
  const f = new Float32Array(12), fb = new Uint8Array(f.buffer);
  for (let i = 0, o = 84; i < idx.length; i += 3, o += 50) {
    for (let s = 0; s < 3; s++) { const a = idx[i + s] * 3; f[3 + s * 3] = pos[a] * scale; f[4 + s * 3] = pos[a + 1] * scale; f[5 + s * 3] = pos[a + 2] * scale; }
    const ux = f[6] - f[3], uy = f[7] - f[4], uz = f[8] - f[5], vx = f[9] - f[3], vy = f[10] - f[4], vz = f[11] - f[5];
    const X = uy * vz - uz * vy, Y = uz * vx - ux * vz, Z = ux * vy - uy * vx, l = Math.hypot(X, Y, Z) || 1; f[0] = X / l; f[1] = Y / l; f[2] = Z / l;
    out.set(fb, o);
  }
  return out;
}
