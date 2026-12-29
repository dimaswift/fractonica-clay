import type { Scene } from '../core/scene.ts';
import { GRAD } from '../mesh/mesher.ts';
import { LOOK_VEC4 } from '../core/look.ts';

export const BRICK = 8;
/** Samples the solid into packed half floats, copied into a filterable 3D texture. Two samples per invocation. */
export const FILL = (s: Scene) => s.wgsl + /* wgsl */`
struct G { lo: vec3f, h: f32, dim: vec3u, z0: u32, row: u32 }
@group(0) @binding(1) var<uniform> g: G;
@group(0) @binding(2) var<storage, read_write> o: array<u32>;
@compute @workgroup_size(4, 8, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id * vec3u(2u, 1u, 1u) >= g.dim)) { return; }
  var v = vec2f(0.0);
  for (var i = 0u; i < 2u; i++) { v[i] = clamp(solid(g.lo + g.h * (vec3f(vec3u(id.x * 2u + i, id.y, id.z + g.z0)) + 0.5)), -900.0, 900.0); }
  o[id.x + g.row * (id.y + g.dim.y * id.z)] = pack2x16float(v);
}`;
export const STATS = (s: Scene) => s.wgsl + /* wgsl */`
struct G { lo: vec3f, pad: f32, hi: vec3f, n: u32 }
@group(0) @binding(1) var<uniform> g: G;
@group(0) @binding(2) var<storage, read_write> o: array<f32>;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let p = mix(g.lo, g.hi, (vec3f(id) + 0.5) / f32(g.n)); let i = id.x + g.n * (id.y + g.n * id.z);
  o[i] = -1e9; if (envelope(p) > 0.0) { o[i] = field(p); }
}`;
/** Marks bricks that contain any solid (with a one-voxel border), so rays can skip empty space. */
export const OCC = /* wgsl */`
@group(0) @binding(0) var t: texture_3d<f32>;
@group(0) @binding(1) var<storage, read_write> o: array<u32>;
@group(0) @binding(2) var<uniform> d: vec4u;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  let nb = (d.xyz + ${BRICK - 1}u) / ${BRICK}u; if (any(id >= nb)) { return; }
  let a = vec3i(id) * ${BRICK} - 1; var m = -1e9;
  for (var z = 0; z < ${BRICK + 2}; z++) { for (var y = 0; y < ${BRICK + 2}; y++) { for (var x = 0; x < ${BRICK + 2}; x++) {
    m = max(m, textureLoad(t, clamp(a + vec3i(x, y, z), vec3i(0), vec3i(d.xyz) - 1), 0).x); } } }
  o[id.x + nb.x * (id.y + nb.y * id.z)] = select(0u, 1u, m > 0.0);
}`;

/** The true outer size of the piece: how far solid voxels reach each way, carried on to where the surface crosses towards the empty neighbour. In 1/256 voxel. */
export const EXTENT = /* wgsl */`
@group(0) @binding(0) var t: texture_3d<f32>;
@group(0) @binding(1) var<storage, read_write> o: array<atomic<i32>, 6>;
@group(0) @binding(2) var<uniform> d: vec4u;
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= d.xyz)) { return; } let p = vec3i(id); let v = textureLoad(t, p, 0).x; if (v <= 0.0) { return; }
  for (var a = 0u; a < 3u; a++) { var e = vec3i(0); e[a] = 1; let top = vec3i(d.xyz) - 1;
    let m = textureLoad(t, max(p - e, vec3i(0)), 0).x; let n = textureLoad(t, min(p + e, top), 0).x; let c = f32(id[a]) + 0.5;
    if (m <= 0.0) { atomicMin(&o[a], i32((c - v / (v - m)) * 256.0)); } if (n <= 0.0) { atomicMax(&o[a + 3u], i32((c + v / (v - n)) * 256.0)); } }
}`;
/** How near the piece comes to the measuring body, and how much of it is inside. Samples the exact solid on a grid around the body; wherever the
 * surface is close to a sample, Newton steps land on it, so the distances are far finer than the grid. Distances go out in thousandths of a unit. */
export const FIT = (s: Scene) => s.wgsl + /* wgsl */`
struct F { r0: vec4f, r1: vec4f, r2: vec4f, h: vec4f, step: f32, tol: f32, pad: vec2f, dim: vec3u }
@group(0) @binding(1) var<uniform> f: F;
@group(0) @binding(2) var<storage, read_write> o: array<atomic<i32>, 5>;   // nearest anywhere, beside, above, below; samples inside
fn beside(q: vec3f) -> f32 { if (f.h.w < 1.5) { return length(q.xy) - f.h.x; } let a = abs(q.xy) - f.h.xy; return length(max(a, vec2f(0.0))) + min(max(a.x, a.y), 0.0); }
fn away(q: vec3f) -> f32 { let w = vec2f(beside(q), abs(q.z) - f.h.z); return length(max(w, vec2f(0.0))) + min(max(w.x, w.y), 0.0); }
fn note(q: vec3f) { let b = beside(q); let z = abs(q.z) - f.h.z; atomicMin(&o[0], i32(away(q) * 1000.0));
  if (z < -f.tol) { atomicMin(&o[1], i32(b * 1000.0)); } else if (b < -f.tol) { if (q.z > 0.0) { atomicMin(&o[2], i32(z * 1000.0)); } else { atomicMin(&o[3], i32(z * 1000.0)); } } }
fn slope(p: vec3f, e: f32) -> vec4f { var r = vec4f(0.0); for (var i = 0u; i < 4u; i++) { let k = vec3f(vec3u((i + 3u) & 2u, i & 2u, (i << 1u) & 2u)) - 1.0; let v = solid(p + k * e); r += vec4f(k * v, v); } return r / vec4f(vec3f(4.0 * e), 4.0); }
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id >= f.dim)) { return; } let q = (vec3f(id) + 0.5 - 0.5 * vec3f(f.dim)) * f.step;
  let l = q - vec3f(f.r0.w, f.r1.w, f.r2.w); let p = l.x * f.r0.xyz + l.y * f.r1.xyz + l.z * f.r2.xyz; let v = solid(p);
  if (v > 0.0) { note(q); if (away(q) < 0.0) { atomicAdd(&o[4], 1); } }
  if (abs(v) > 12.0 * f.step) { return; }
  var x = p; var last = 1e9;
  for (var i = 0; i < 5; i++) { let g = slope(x, max(0.01, 0.01 * f.step)); let g2 = dot(g.xyz, g.xyz); if (g2 < 1e-10) { return; } let d = -g.w * g.xyz / g2; last = length(d); x += d; if (distance(x, p) > 1.8 * f.step) { return; } if (last < 1e-4) { break; } }
  if (last < 0.01) { let e = vec4f(x, 1.0); note(vec3f(dot(f.r0, e), dot(f.r1, e), dot(f.r2, e))); }
}`;

export const VIEW_FLOATS = 84;
export const VIEW_STRUCT = /* wgsl */`
struct View { inv: mat4x4f, vp: mat4x4f, eye: vec3f, frame: f32, lo: vec3f, h: f32, hi: vec3f, groundZ: f32, size: vec2f, jitter: vec2f,
  scale: f32, touch: f32, pad0: f32, cut: f32, cutN: vec3f, cutD: f32, flags: vec4f, center: vec3f, radius: f32, dim: vec3f, unit: f32,
  g0: vec4f, g1: vec4f, g2: vec4f, gh: vec4f }`;   // flags: tint, moving, ground, exact. g: the measuring body, see gaugeRows; gh.w = 0 when there is none

/** The measuring body: red where the piece runs through it. */
const GAUGE = /* wgsl */`
fn toG(q: vec4f) -> vec3f { return vec3f(dot(V.g0, q), dot(V.g1, q), dot(V.g2, q)); }
fn clash(c: vec3f, p: vec3f) -> vec3f { if (V.gh.w < 0.5) { return c; } let q = abs(toG(vec4f(p, 1.0))); let h = V.gh.xyz - V.touch;
  let within = q.z < h.z && select(q.x < h.x && q.y < h.y, length(q.xy) < h.x, V.gh.w < 1.5); return select(c, mix(c, vec3f(0.95, 0.05, 0.03) * (0.3 + dot(c, vec3f(0.3, 0.6, 0.1))), 0.85), within); }`;

/** The look's uniform block, packed by packLook: 0 base rgb, rough | 1 top rgb, rough | 2 base metal, top metal, drive, at | 3 soft, bands, reach, grain
 * | 4 glaze rgb, amount | 5 depth, rough, drive, pool | 6 film, nm, vary, backdrop | 7 key direction, size | 8 key colour, cos turn | 9 sky inner, sin turn | 10 sky outer, brightness | 11 1/steepness */
const LOOKB = (n: number) => /* wgsl */`
@group(0) @binding(${n}) var<uniform> L: array<vec4f, ${LOOK_VEC4}>;
@group(0) @binding(${n + 1}) var cube: texture_cube<f32>;
@group(0) @binding(${n + 2}) var csmp: sampler;`;
const SKY = /* wgsl */`
fn sky(uv: vec2f) -> vec3f { let v = length((uv - vec2f(0.5, 0.42)) * vec2f(1.0, 0.85)); return mix(L[9].xyz, L[10].xyz, smoothstep(0.0, 0.95, v)); }
/** The cubemap in direction d; lod 0 is sharp, 5 fully blurred. Alpha is the key light's share. */
fn around(d: vec3f, lod: f32) -> vec4f { let c = L[8].w; let s = L[9].w; return textureSampleLevel(cube, csmp, vec3f(c * d.x + s * d.y, c * d.y - s * d.x, d.z), lod) * vec4f(vec3f(L[10].w), 1.0); }
fn ambient(d: vec3f, lod: f32) -> vec3f { let c = around(d, lod); return max(c.rgb - L[8].rgb * c.a, vec3f(0.0)); }   // without the key, which is lit separately so it can cast shadows
fn schlick(f0: vec3f, c: f32) -> vec3f { return f0 + (1.0 - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
fn roughF(f0: vec3f, c: f32, r: f32) -> vec3f { return f0 + (max(vec3f(1.0 - r), f0) - f0) * pow(1.0 - clamp(c, 0.0, 1.0), 5.0); }
fn ramp(t0: f32) -> vec3f { let t = clamp(t0, 0.0, 1.0);   // field colours: deep blue, celadon, bone, ember
  let a = vec3f(0.02, 0.05, 0.16); let b = vec3f(0.10, 0.40, 0.36); let c = vec3f(0.78, 0.72, 0.54); let d = vec3f(0.72, 0.14, 0.04);
  if (t < 0.33) { return mix(a, b, t / 0.33); } if (t < 0.66) { return mix(b, c, (t - 0.33) / 0.33); } return mix(c, d, (t - 0.66) / 0.34); }`;

/** exact = false needs no scene code, so it can draw while the scene's own shader is still compiling. */
export const RAY = (s: Scene | null) => (s ? s.wgsl + GRAD : '') + VIEW_STRUCT + LOOKB(5) + SKY + GAUGE + /* wgsl */`
@group(0) @binding(1) var<uniform> V: View;
@group(0) @binding(2) var vol: texture_3d<f32>;
@group(0) @binding(3) var smp: sampler;
@group(0) @binding(4) var<storage, read> occ: array<u32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0); }
fn vox(p: vec3f) -> f32 { return textureSampleLevel(vol, smp, clamp((p - V.lo) / V.h, vec3f(0.5), V.dim - 0.5) / vec3f(textureDimensions(vol)), 0.0).x; }   // the texture may be larger than the volume
fn voxGrad(p: vec3f) -> vec3f { let e = vec2f(V.h, 0.0); return vec3f(vox(p + e.xyy) - vox(p - e.xyy), vox(p + e.yxy) - vox(p - e.yxy), vox(p + e.yyx) - vox(p - e.yyx)); }
fn boxHit(ro: vec3f, ird: vec3f) -> vec2f { let a = (V.lo - ro) * ird; let b = (V.hi - ro) * ird; let mn = min(a, b); let mx = max(a, b); return vec2f(max(mn.x, max(mn.y, mn.z)), min(mx.x, min(mx.y, mx.z))); }
struct Hit { t: f32, ok: bool, inside: bool }
fn march(ro: vec3f, rd0: vec3f, tmin: f32, tmaxIn: f32, stepk: f32, lim: i32) -> Hit {
  let rd = select(rd0, vec3f(1e-6), abs(rd0) < vec3f(1e-6)); let ird = 1.0 / rd; let b = boxHit(ro, ird);
  var t = max(b.x + 1e-4, tmin); let tmax = min(b.y, tmaxIn); let bs = V.h * ${BRICK}.0; let nb = (vec3u(V.dim) + ${BRICK - 1}u) / ${BRICK}u; let st = V.h * stepk; var first = true;
  for (var i = 0; i < lim; i++) {
    if (t >= tmax) { break; }
    let p = ro + rd * t; let q = (p - V.lo) / bs; let c = min(vec3u(max(q, vec3f(0.0))), nb - 1u);
    if (occ[c.x + nb.x * (c.y + nb.y * c.z)] == 0u) {
      let e = (V.lo + (vec3f(c) + select(vec3f(0.0), vec3f(1.0), rd > vec3f(0.0))) * bs - ro) * ird; t = max(min(e.x, min(e.y, e.z)), t) + 0.02 * V.h; first = false; continue; }
    if (vox(p) > 0.0) { return Hit(t, true, first); }
    t += st; first = false;
  }
  return Hit(tmaxIn, false, false);
}
/** Two even numbers per pixel. Successive frames step through a low-discrepancy sequence, so a still picture settles quickly. */
fn hash(p: vec2f, k: f32) -> vec2f {
  if (V.flags.y < 0.5) { var q = vec3u(vec2u(p), 77u) * 1664525u + 1013904223u; q.x += q.y * q.z; q.y += q.z * q.x; q.z += q.x * q.y; q ^= q >> vec3u(16u); q.x += q.y * q.z; q.y += q.z * q.x; return fract(vec2f(q.xy >> vec2u(8u)) / 16777216.0 + k * vec2f(0.7548777, 0.5698403)); }
  let a = 52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))); let b = 52.9829189 * fract(dot(p + vec2f(47.0, 17.0), vec2f(0.00583715, 0.06711056))); return fract(vec2f(a, b) + k * vec2f(0.7548777, 0.5698403));   // moving: an ordered pattern, which looks calmer than grain
}
fn hemi(n: vec3f, u: vec2f) -> vec3f { let z = 1.0 - 2.0 * u.x; let r = sqrt(max(0.0, 1.0 - z * z)); let a = 6.2831853 * u.y; return normalize(n * 1.001 + vec3f(r * cos(a), r * sin(a), z)); }
${s ? '' : 'const PI = 3.14159265358979; fn tanhs(x: f32) -> f32 { return x; } fn field(p: vec3f) -> f32 { return 0.0; } fn levelAt() -> vec2f { return vec2f(0.0, 1.0); }'}
fn tint(p: vec3f) -> vec3f { let l = levelAt(); return ramp(0.5 + 0.42 * (field(p) - l.x) / l.y); }

struct Mat { alb: vec3f, rough: f32, f0: vec3f, metal: f32, coat: f32, coatRough: f32, thru: vec3f, film: f32, nm: f32, tan: vec3f, grain: f32 }
fn plain(alb: vec3f, rough: f32) -> Mat { return Mat(alb, rough, vec3f(0.04), 0.0, 0.0, 0.1, vec3f(1.0), 0.0, 0.0, vec3f(0.0), 0.0); }
/** The layers at a surface point, from five samples of the kinetic field: the value there and a tetrahedron around it, which gives the gradient and the curvature. */
fn material(p: vec3f, n: vec3f) -> Mat {
  let e = L[3].z * V.unit; let c = field(p); var g = vec3f(0.0); var m = 0.0;
  for (var i = 0u; i < 4u; i++) { let k = vec3f(vec3u((i + 3u) & 2u, i & 2u, (i << 1u) & 2u)) - 1.0; let f = field(p + k * e); g += k * f; m += 0.25 * f; }
  let l = levelAt(); let s0 = L[11].x; g *= s0 / (4.0 * L[3].z * l.y); let slope = length(g); let dir = g / max(slope, 1e-6); let lap = 2.0 * (m - c) * s0 * s0 / (L[3].z * L[3].z * l.y);
  var d = array<f32, 5>(0.5 + 0.5 * tanhs((c - l.x) / l.y), slope / (1.0 + slope), 0.5 - 0.5 * tanhs(0.6 * lap), 0.5 + 0.5 * dot(dir, n), 0.5 + 0.5 * dir.z);
  var x = d[u32(L[2].z)]; if (L[3].y > 0.0) { x = 0.5 - 0.5 * cos(2.0 * PI * L[3].y * x); }
  let t = smoothstep(L[2].w - L[3].x, L[2].w + L[3].x, x); let y = d[u32(L[5].z)];
  var o: Mat; let col = mix(L[0].xyz, L[1].xyz, t); o.metal = mix(L[2].x, L[2].y, t); o.rough = mix(L[0].w, L[1].w, t);
  o.coat = L[4].w; o.coatRough = L[5].y; let thick = L[5].x * mix(1.0, 2.0 * (1.0 - y), L[5].w);   // glaze runs off the ridges and gathers in the hollows
  o.thru = pow(max(L[4].xyz, vec3f(0.004)), vec3f(thick * o.coat)); o.film = L[6].x; o.nm = L[6].y * mix(1.0, 0.5 + 1.6 * y, L[6].z);
  o.alb = col * (1.0 - o.metal); o.f0 = mix(vec3f(0.04), col, o.metal);
  let tg = g - n * dot(g, n); let tl = length(tg); o.tan = tg / max(tl, 1e-6); o.grain = L[3].w * smoothstep(0.02, 0.15, tl); return o;
}
/** Colour of a thin clear film: light reflected from its two faces, in or out of step depending on thickness and angle. */
fn film(nm: f32, c: f32) -> vec3f { let k = sqrt(1.0 - (1.0 - c * c) / 2.1); return 0.5 - 0.5 * cos(4.0 * PI * 1.45 * nm * k / vec3f(640.0, 540.0, 450.0)); }

/** Visible normals of the rough surface, stretched along the grain (Heitz 2018), in the frame of t, b, n. */
fn facet(v: vec3f, a: vec2f, u: vec2f) -> vec3f {
  let h = normalize(vec3f(a * v.xy, v.z)); let q = dot(h.xy, h.xy); let t1 = select(vec3f(1.0, 0.0, 0.0), vec3f(-h.y, h.x, 0.0) / sqrt(max(q, 1e-12)), q > 1e-8); let t2 = cross(h, t1);
  let r = sqrt(u.x); let ph = 2.0 * PI * u.y; let x = r * cos(ph); let s = 0.5 * (1.0 + h.z); let y = mix(sqrt(max(0.0, 1.0 - x * x)), r * sin(ph), s);
  let m = x * t1 + y * t2 + sqrt(max(0.0, 1.0 - x * x - y * y)) * h; return normalize(vec3f(a * m.xy, max(1e-5, m.z)));
}
/** Light coming back along a reflected ray: the piece itself, the floor, or the surroundings. */
fn trace(q: vec3f, r: vec3f, lod: f32) -> vec3f {
  let h = march(q, r, 0.0, 4.0 * V.radius, 1.2, 200);
  if (h.ok) { let p = q + r * h.t; let n = -normalize(voxGrad(p) + vec3f(1e-9)); let col = mix(L[0].xyz, L[1].xyz, 0.35) * mix(vec3f(1.0), L[4].xyz, 0.6 * L[4].w * min(L[5].x, 1.0)); return col * (ambient(n, 5.0) * 0.75 + L[8].rgb * max(dot(n, L[7].xyz), 0.0) * 0.45); }
  let s = around(r, lod).rgb;
  if (V.flags.z > 0.5 && r.z < -0.01) { let f = q.xy + r.xy * (V.groundZ - q.z) / r.z; let d = length(f - V.center.xy) / V.radius; return mix(vec3f(0.14) * (ambient(vec3f(0.0, 0.0, 1.0), 5.0) + L[8].rgb * L[7].z), s, smoothstep(1.4, 4.2, d)); }
  return s;
}
fn light(p: vec3f, n: vec3f, rd: vec3f, m: Mat, shiny: bool, px: vec2f) -> vec3f {
  let q = p + n * V.h * 1.6; let R = V.radius; let moving = V.flags.y > 0.5; let K = select(1u, 3u, moving);   // a moving picture cannot accumulate, so it takes more rays per pixel
  let key = L[7].xyz; var sh = 0.0; var amb = vec3f(0.0); var ao = 0.0;
  for (var i = 0u; i < K; i++) {
    let u = hash(px, V.frame + f32(i) * 11.0); let w = hash(px + 91.0, V.frame + 7.0 + f32(i) * 13.0);
    let ld = normalize(key + 0.16 * (hemi(vec3f(0.0, 0.0, 1.0), w) - vec3f(0.0, 0.0, 0.5)));
    if (dot(n, ld) > 0.0) { sh += select(1.0, 0.0, march(q, ld, 0.0, 4.0 * R, 1.1, 260).ok) / f32(K); }
    let hd = hemi(n, u); let a = march(q, hd, 0.0, 0.7 * R, 1.6, 90); let o = select(1.0, 0.25 + 0.55 * clamp(a.t / (0.7 * R), 0.0, 1.0), a.ok); ao += o / f32(K); amb += ambient(hd, 3.5) * o / f32(K);
  }
  let direct = L[8].rgb * max(dot(n, key), 0.0) * sh; var col = m.alb * m.thru * (direct + amb);
  if (!shiny) { return col; }
  let v = -rd; let nv = max(dot(n, v), 1e-3); var f0 = mix(m.f0, film(m.nm, nv) * mix(vec3f(0.55), max(m.f0, vec3f(0.1)), m.metal), m.film * select(0.0, 1.0, m.coat < 0.01)); let cf0 = mix(vec3f(0.04), film(m.nm, nv) * 0.5, m.film);
  let Fc = m.coat * schlick(cf0, nv); let under = (1.0 - Fc) * m.thru;
  if (moving) {   // one mirror ray, blurred by the cubemap's levels
    var bn = n; if (m.grain > 0.0) { let b = cross(n, m.tan); bn = normalize(mix(n, normalize(cross(cross(b, v), b)), 0.6 * m.grain)); }
    let r0 = reflect(rd, bn); let r = normalize(r0 + n * max(0.0, 0.02 - dot(r0, n))); let lod = 5.0 * m.rough; let mirror = select(m.rough, min(m.rough, m.coatRough), m.coat > 0.01); let s = trace(q, r, 5.0 * mirror);
    let base = mix(s, around(r, lod).rgb * (0.65 + 0.25 * ao), clamp(m.rough * 2.0, 0.0, 1.0)); col = col * (1.0 - Fc) + base * roughF(f0, nv, m.rough) * under + s * Fc; return col;
  }
  // at rest every frame follows one ray, either off the glaze or off the layer below, spread by the roughness
  let w = hash(px + 37.0, V.frame + 23.0); let u = hash(px + 151.0, V.frame + 41.0); let pc = select(0.0, clamp(0.25 + 0.5 * m.coat * (1.0 - m.metal), 0.0, 0.75), m.coat > 0.01); let onCoat = w.x < pc; let rough = select(m.rough, m.coatRough, onCoat);
  var T = m.tan; if (m.grain < 0.01 || dot(T, T) < 0.5) { T = normalize(cross(select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(n.z) > 0.9), n)); } let B = cross(n, T); let al = max(rough * rough, 0.0012);
  let a = select(vec2f(al * (1.0 - 0.85 * m.grain), min(1.0, al * (1.0 + 1.5 * m.grain))), vec2f(al), onCoat); let vl = vec3f(dot(v, T), dot(v, B), nv); let h = facet(vl, a, u); let rl = reflect(-vl, h);
  if (rl.z > 0.0) {
    let r = normalize(T * rl.x + B * rl.y + n * rl.z); let G = 2.0 / (1.0 + sqrt(1.0 + dot(a * a, rl.xy * rl.xy) / (rl.z * rl.z))); let c = dot(vl, h); let s = min(trace(q, r, min(3.4 * rough, 3.0)), vec3f(12.0)) * G;
    if (onCoat) { col = col * (1.0 - Fc) + s * m.coat * schlick(cf0, c) / pc; } else { col = col * (1.0 - Fc) + s * schlick(f0, c) * under / (1.0 - pc); }
  } else { col *= 1.0 - Fc; }
  return col;
}
/** The measuring body over a picture whose surface is far along the ray: clear glass, denser where seen at a slant. */
fn ghost(c: vec3f, ro: vec3f, rd: vec3f, far: f32) -> vec3f {
  if (V.gh.w < 0.5) { return c; } let o = toG(vec4f(ro, 1.0)); var d = toG(vec4f(rd, 0.0)); d = select(d, vec3f(1e-6), abs(d) < vec3f(1e-6)); let h = V.gh.xyz;
  let a = (-sign(d) * h - o) / d; let b = (sign(d) * h - o) / d; var t = vec2f(a.z, b.z); var k = vec2f(abs(d.z)); var s: vec2f; var ks: vec2f;
  if (V.gh.w < 1.5) { let A = dot(d.xy, d.xy); let B = dot(o.xy, d.xy); let D = B * B - A * (dot(o.xy, o.xy) - h.x * h.x); if (D <= 0.0) { return c; } let r = sqrt(D); s = vec2f(-B - r, -B + r) / A; ks = vec2f(r / h.x); }
  else { s = vec2f(max(a.x, a.y), min(b.x, b.y)); ks = vec2f(select(abs(d.y), abs(d.x), a.x > a.y), select(abs(d.y), abs(d.x), b.x < b.y)); }
  if (s.x > t.x) { t.x = s.x; k.x = ks.x; } if (s.y < t.y) { t.y = s.y; k.y = ks.y; } if (t.y <= max(t.x, 0.0)) { return c; }
  var out = c; for (var i = 1; i >= 0; i--) { if (t[i] > 0.0 && t[i] < far) { out = mix(out, vec3f(0.13, 0.42, 0.95), mix(0.16, 0.62, pow(1.0 - min(k[i], 1.0), 2.5))); } }
  return out;
}
@fragment fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = (fc.xy + V.jitter) / V.size; let nd = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  let f4 = V.inv * vec4f(nd, 1.0, 1.0); let ro = V.eye; let rd = normalize(f4.xyz / f4.w - ro);
  var tmin = 0.0; var tmax = 1e5; var onCut = false;
  if (V.cut > 0.5) { let s = dot(V.cutN, ro) - V.cutD; let c = dot(V.cutN, rd); let t = -s / c;   // keep the side where n.p < d
    if (s > 0.0) { if (c < 0.0) { tmin = t; onCut = true; } else { tmin = 1e5; } } else if (c > 0.0) { tmax = t; } }
  let h = march(ro, rd, tmin, tmax, 0.6, 900);
  if (h.ok) {
    var t = h.t; var n: vec3f; var p: vec3f; let cap = onCut && h.inside && h.t <= tmin + 0.001 * V.radius;
    if (cap) { p = ro + rd * t; n = V.cutN; }
    else {
      var ta = max(tmin, h.t - 0.6 * V.h); var tb = h.t; var va = vox(ro + rd * ta); var vb = vox(ro + rd * tb);
      for (var i = 0; i < 4; i++) { let m = mix(ta, tb, clamp(va / (va - vb), 0.05, 0.95)); let vm = vox(ro + rd * m); if (vm > 0.0) { tb = m; vb = vm; } else { ta = m; va = vm; } }
      t = tb; p = ro + rd * t; n = -normalize(voxGrad(p) + vec3f(1e-9));
${s ? /* wgsl */`
      if (V.flags.w > 0.5) {   // land on the exact surface: the voxels only said where to look
        var a = max(tmin, t - 0.9 * V.h); var b = t + 0.9 * V.h; var fa = 0.0; var fb = 0.0; var m = a; var ok = true;
        for (var i = 0; i < 8; i++) { let f = solid(ro + rd * m);
          if (i == 0) { fa = f; m = b; if (f > 0.0) { ok = false; break; } continue; }
          if (i == 1) { fb = f; if (f <= 0.0) { ok = false; break; } } else if (f > 0.0) { b = m; fb = f; fa *= 0.5; } else { a = m; fa = f; fb *= 0.5; }
          m = mix(a, b, clamp(fa / (fa - fb), 0.03, 0.97)); }
        if (ok) { t = b; p = ro + rd * t; }
        let g = grad(p, max(0.03 * V.h, 0.0004 * V.unit)); if (dot(g, g) > 0.0) { n = -normalize(g); }
      }` : ''}
      if (dot(n, rd) > 0.0) { n = normalize(n - rd * dot(n, rd) * 1.01); }
    }
    var m: Mat;
    if (V.flags.x > 0.5) { m = plain(tint(p) * select(1.0, 0.8, cap), 0.6); }
    else if (cap) { let l = levelAt(); let f = (field(p) - l.x) / l.y * 3.0; let alb = mix(L[0].xyz, vec3f(0.3), L[2].x) * 0.55; m = plain(mix(alb, alb * 1.5, smoothstep(0.15, 0.02, abs(fract(f + 0.5) - 0.5))), 0.8); }
    else { m = material(p, n); }
    return vec4f(clash(ghost(light(p, n, rd, m, !cap, fc.xy), ro, rd, t), p), 1.0);
  }
  var far = 1e9;
  var col = sky(uv); if (L[6].w > 0.5) { col = min(around(rd, 2.2).rgb, vec3f(3.0)) * 0.8; }
  if (V.flags.z > 0.5 && rd.z < -1e-4 && ro.z > V.groundZ) {
    let t = (V.groundZ - ro.z) / rd.z; let p = ro + rd * t; let r = length(p.xy - V.center.xy) / V.radius; let k = 1.0 - smoothstep(1.4, 4.2, r);
    if (k > 0.0) { far = t;
      let fw = V.scale * max(t * length(rd.xy) / -rd.z * 0.0011, t * 0.0009); let e = p.xy * V.scale; let g10 = abs(fract(e / 10.0 + 0.5) - 0.5) * 10.0; let g50 = abs(fract(e / 50.0 + 0.5) - 0.5) * 50.0;   // squares of 10 and 50 mm in the exported file
      let l1 = 1.0 - smoothstep(0.0, fw * 1.3, min(g10.x, g10.y)); let l5 = 1.0 - smoothstep(0.0, fw * 1.3, min(g50.x, g50.y));
      let lit = light(vec3f(p.xy, V.groundZ + 0.02), vec3f(0.0, 0.0, 1.0), rd, plain(vec3f(0.135, 0.142, 0.147), 1.0), false, fc.xy);
      col = mix(col, lit * (1.0 + 0.10 * l1 * clamp(1.5 - fw, 0.0, 1.0) + 0.15 * l5), k);
    }
  }
  return vec4f(ghost(col, ro, rd, far), 1.0);
}`;

const TONE = /* wgsl */`fn tone(c: vec3f) -> vec3f { let x = c * 0.92; let y = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14); return pow(clamp(y, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2)); }`;
export const BLIT = TONE + /* wgsl */`
@group(0) @binding(0) var t: texture_2d<f32>; @group(0) @binding(1) var s: sampler; @group(0) @binding(2) var<uniform> k: vec4f;
struct O { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let q = vec2f(f32(i & 1u) * 2.0, f32(i >> 1u) * 2.0); return O(vec4f(q * 2.0 - 1.0, 0.0, 1.0), vec2f(q.x, 1.0 - q.y)); }
@fragment fn fs(o: O) -> @location(0) vec4f { let d = fract(52.9829189 * fract(dot(o.p.xy, vec2f(0.06711056, 0.00583715)))) - 0.5; return vec4f(tone(textureSampleLevel(t, s, min(o.uv * k.xy, k.xy - k.zw), 0.0).xyz) + d / 255.0, 1.0); }`;

/** The exported mesh itself: flat facet normals, so what you see is what is in the file. */
export const MESH = VIEW_STRUCT + LOOKB(4) + SKY + GAUGE + TONE + /* wgsl */`
@group(0) @binding(0) var<uniform> V: View; @group(0) @binding(1) var<storage, read> P: array<f32>; @group(0) @binding(2) var<storage, read> I: array<u32>; @group(0) @binding(3) var<uniform> W: vec4f;
struct O { @builtin(position) p: vec4f, @location(0) w: vec3f, @location(1) b: vec3f, @location(2) @interpolate(flat) n: vec3f }
fn pt(i: u32) -> vec3f { let k = I[i] * 3u; return vec3f(P[k], P[k + 1u], P[k + 2u]); }
@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let t = i - i % 3u; let a = pt(t); let b = pt(t + 1u); let c = pt(t + 2u); let p = pt(i); let k = i % 3u; let n = cross(b - a, c - a);
  return O(V.vp * vec4f(p, 1.0), p, vec3f(f32(k == 0u), f32(k == 1u), f32(k == 2u)), n / max(length(n), 1e-20)); }
@fragment fn fs(o: O, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let fw = fwidth(o.b); if (V.cut > 0.5 && dot(V.cutN, o.w) > V.cutD) { discard; }
  let rd = normalize(o.w - V.eye); var n = o.n; var alb = L[0].xyz; var metal = L[2].x; if (!ff) { n = -n; alb = vec3f(0.32, 0.09, 0.05); metal = 0.0; }   // the base layer only: the file has no field in it
  let nv = max(dot(n, -rd), 1e-3); let r = reflect(rd, n); let rough = L[0].w; let coat = L[4].w; let Fc = coat * schlick(vec3f(0.04), nv).x; alb *= pow(max(L[4].xyz, vec3f(0.004)), vec3f(L[5].x * coat));
  var c = (1.0 - Fc) * (alb * (1.0 - metal) * (L[8].rgb * max(dot(n, L[7].xyz), 0.0) + ambient(n, 5.0)) + roughF(mix(vec3f(0.04), alb, metal), nv, rough) * around(r, 5.0 * rough).rgb * 0.8) + Fc * around(r, 5.0 * L[5].y).rgb;
  if (W.x > 0.5) { let e = smoothstep(vec3f(0.0), fw * 1.1, o.b); let den = max(fw.x, max(fw.y, fw.z)); c = mix(mix(c, vec3f(0.01, 0.03, 0.03), 0.75 * (1.0 - smoothstep(0.25, 0.8, den))), c, min(e.x, min(e.y, e.z))); }
  return vec4f(tone(clash(c, o.w)), 1.0);
}
struct B { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn bvs(@builtin(vertex_index) i: u32) -> B { let q = vec2f(f32(i & 1u) * 2.0, f32(i >> 1u) * 2.0); return B(vec4f(q * 2.0 - 1.0, 1.0, 1.0), vec2f(q.x, 1.0 - q.y)); }
@fragment fn bfs(o: B) -> @location(0) vec4f { return vec4f(tone(sky(o.uv)), 1.0); }`;
