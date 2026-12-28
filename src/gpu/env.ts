/** The surroundings as a cubemap. Drawn from formulas, so there is nothing to download; each smaller level is blurred for a rougher surface. */
import { ENVS, type Env } from '../core/look.ts';

export const ENV_SIZE = 256, ENV_LEVELS = 6;
/** env(d, i): rgb is the light arriving from direction d; alpha is the share of it that is the key light, in units of the key's colour. */
export const ENV_WGSL = /* wgsl */`
fn box2(q: vec2f, h: vec2f, s: f32) -> f32 { let e = smoothstep(h + s, h - s, abs(q)); return e.x * e.y; }
/** A flat rectangle of light, w by h half-extents at distance 1 in direction c. */
fn panel(d: vec3f, c0: vec3f, h: vec2f, s: f32) -> f32 { let c = normalize(c0); let k = dot(d, c); if (k <= 0.02) { return 0.0; } let r = normalize(cross(select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(c.z) > 0.95), c)); let u = cross(c, r); let q = d / k; return box2(vec2f(dot(q, r), dot(q, u)), h, s); }
fn disc(d: vec3f, c: vec3f, r: f32) -> f32 { return 1.0 - smoothstep(r * 0.75, r * 1.25, acos(clamp(dot(d, normalize(c)), -1.0, 1.0))); }
fn env(d: vec3f, i: u32, key: vec4f) -> vec4f {
  let up = 0.5 + 0.5 * d.z; var c: vec3f; var k = 0.0;
  if (i == 0u) {        // studio: a big soft box, a strip on the other side, a panel overhead, a dark gap between so edges read
    c = mix(vec3f(0.15, 0.137, 0.128), vec3f(0.37, 0.40, 0.44), smoothstep(0.1, 1.0, up)); c *= 1.0 - 0.45 * exp(-pow(d.z * 5.0, 2.0));
    c += vec3f(2.6, 2.75, 3.1) * panel(d, vec3f(0.86, -0.42, 0.25), vec2f(0.13, 0.75), 0.03); c += vec3f(1.5, 1.55, 1.6) * panel(d, vec3f(0.25, 0.55, 0.9), vec2f(0.6, 0.28), 0.05); c += vec3f(1.1, 1.0, 0.9) * panel(d, vec3f(-0.5, 0.86, 0.12), vec2f(0.09, 0.6), 0.03);
    k = panel(d, key.xyz, vec2f(key.w), 0.035) * 3.14159 / (4.0 * key.w * key.w);
  } else if (i == 1u) { // daylight: blue sky, bright horizon, warm ground, soft clouds
    let h = max(d.z, 0.0); c = mix(vec3f(0.92, 0.98, 1.05), vec3f(0.20, 0.40, 0.82), pow(h, 0.45)); let q = d.xy / (h + 0.18); let w = sin(q.x * 1.7 + sin(q.y * 1.3) * 1.4) * sin(q.y * 1.9 + sin(q.x * 0.9 + 1.0) * 1.6);
    c = mix(c, vec3f(1.15, 1.15, 1.17), smoothstep(0.15, 0.85, w) * smoothstep(0.03, 0.3, h) * 0.8); c = mix(c, vec3f(0.26, 0.235, 0.20), smoothstep(0.01, -0.03, d.z)); c += vec3f(0.5, 0.45, 0.35) * pow(max(dot(d, normalize(key.xyz)), 0.0), 24.0);
    k = disc(d, key.xyz, key.w) / (key.w * key.w);
  } else if (i == 2u) { // sunset: orange band under violet, dark ground
    let az = 0.5 + 0.5 * dot(normalize(d.xy + vec2f(1e-5, 0.0)), normalize(key.xy)); let h = max(d.z, 0.0); c = mix(mix(vec3f(0.30, 0.20, 0.34), vec3f(1.9, 0.78, 0.26), az * az), vec3f(0.13, 0.15, 0.36), smoothstep(0.0, 0.62, h));
    c = mix(c, vec3f(0.09, 0.06, 0.06), smoothstep(0.015, -0.03, d.z)); c += vec3f(1.6, 0.6, 0.15) * pow(max(dot(d, normalize(key.xyz)), 0.0), 18.0); k = disc(d, key.xyz, key.w) / (key.w * key.w);
  } else if (i == 3u) { // neon: tubes in the dark
    c = mix(vec3f(0.035, 0.03, 0.06), vec3f(0.06, 0.055, 0.11), up); c += vec3f(0.15, 3.2, 4.2) * panel(d, vec3f(0.9, -0.3, 0.3), vec2f(0.06, 0.95), 0.03); c += vec3f(4.6, 1.5, 0.15) * panel(d, vec3f(0.2, 0.95, 0.35), vec2f(0.8, 0.05), 0.03); c += vec3f(0.5, 0.35, 3.6) * panel(d, vec3f(-0.1, 0.1, 1.0), vec2f(0.75, 0.07), 0.03);
    k = panel(d, key.xyz, vec2f(key.w, key.w), 0.05) * 3.14159 / (4.0 * key.w * key.w);
  } else {              // gallery: a white room, a row of tall windows, a skylight, a wooden floor
    c = mix(vec3f(0.52, 0.51, 0.49), vec3f(0.66, 0.66, 0.65), smoothstep(-0.1, 0.8, d.z)); c = mix(c, vec3f(0.30, 0.215, 0.15), smoothstep(-0.12, -0.16, d.z));
    if (d.x > 0.05) { let q = d.yz / d.x; let bay = abs(fract(q.x * 1.25 + 0.5) - 0.5) / 1.25; let s = box2(vec2f(bay, q.y - 0.42), vec2f(0.29, 0.45), 0.012) * step(abs(q.x), 2.0); let bar = max(smoothstep(0.02, 0.008, bay), smoothstep(0.02, 0.008, abs(q.y - 0.42))); c = mix(c, vec3f(2.3, 2.45, 2.65) * (1.0 - 0.85 * bar), s); }
    if (d.y > 0.3) { let q = d.xz / d.y; c = mix(c, vec3f(0.16, 0.17, 0.19), box2(q - vec2f(-0.35, 0.15), vec2f(0.32, 0.24), 0.012)); }
    k = panel(d, key.xyz, vec2f(key.w), 0.02) * 3.14159 / (4.0 * key.w * key.w);
  }
  return vec4f(c, k);
}
fn faceDir(f: u32, q: vec2f) -> vec3f { var d: vec3f; switch f { case 0u: { d = vec3f(1.0, -q.y, -q.x); } case 1u: { d = vec3f(-1.0, -q.y, q.x); } case 2u: { d = vec3f(q.x, 1.0, q.y); } case 3u: { d = vec3f(q.x, -1.0, -q.y); } case 4u: { d = vec3f(q.x, -q.y, 1.0); } default: { d = vec3f(-q.x, -q.y, -1.0); } } return normalize(d); }`;
const BAKE = ENV_WGSL + /* wgsl */`
struct B { key: vec4f, col: vec3f, id: f32, rough: f32, size: f32 }
@group(0) @binding(0) var<uniform> b: B; @group(0) @binding(1) var o: texture_storage_2d_array<rgba16float, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = u32(b.size); if (id.x >= n || id.y >= n) { return; } let N = faceDir(id.z, (vec2f(id.xy) + 0.5) / b.size * 2.0 - 1.0); var s = vec4f(0.0); let i = u32(b.id);
  if (b.rough <= 0.0) { s = env(N, i, b.key); } else { // what a surface this rough would gather when seen straight on (GGX, weighted by the cosine)
    let T = normalize(cross(select(vec3f(0.0, 0.0, 1.0), vec3f(1.0, 0.0, 0.0), abs(N.z) > 0.9), N)); let U = cross(N, T); let a = b.rough * b.rough; var w = 0.0;
    for (var k = 0u; k < 512u; k++) { let x = (f32(k) + 0.5) / 512.0; let ph = 2.39996323 * f32(k); let ct = sqrt((1.0 - x) / (1.0 + (a * a - 1.0) * x)); let st = sqrt(max(0.0, 1.0 - ct * ct)); let h = (T * cos(ph) + U * sin(ph)) * st + N * ct; let l = 2.0 * dot(N, h) * h - N; let c = dot(N, l); if (c > 0.0) { s += env(l, i, b.key) * c; w += c; } }
    s /= max(w, 1e-4); }
  textureStore(o, id.xy, id.z, vec4f(s.rgb + b.col * s.a, s.a));
}`;
let cache: { d: GPUDevice; p: GPUComputePipeline } | null = null;
export function bakeEnv(d: GPUDevice, env: Env): GPUTexture {
  if (cache?.d !== d) cache = { d, p: d.createComputePipeline({ layout: 'auto', compute: { module: d.createShaderModule({ code: BAKE }) } }) };
  const p = cache.p, i = Math.max(0, ENVS.findIndex(e => e.id === env)), e = ENVS[i], t = d.createTexture({ size: [ENV_SIZE, ENV_SIZE, 6], format: 'rgba16float', mipLevelCount: ENV_LEVELS, usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
  const n = Math.hypot(...e.key), en = d.createCommandEncoder(), us: GPUBuffer[] = [];
  for (let m = 0; m < ENV_LEVELS; m++) { const size = ENV_SIZE >> m, u = d.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); us.push(u); d.queue.writeBuffer(u, 0, new Float32Array([...e.key.map(v => v / n), e.size, ...e.col, i, m / (ENV_LEVELS - 1), size, 0, 0]));
    const c = en.beginComputePass(); c.setPipeline(p); c.setBindGroup(0, d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }, { binding: 1, resource: t.createView({ dimension: '2d-array', baseMipLevel: m, mipLevelCount: 1 }) }] })); c.dispatchWorkgroups(Math.ceil(size / 8), Math.ceil(size / 8), 6); c.end(); }
  d.queue.submit([en.finish()]); us.forEach(u => u.destroy()); return t;
}
