/**
 * Compiles a document into WGSL plus a uniform block.
 * The WGSL text depends only on structure (which parts, how many bodies, which modes); every number lives in the
 * uniform block. So dragging a slider only rewrites uniforms, and an unchanged text means the pipelines are reused.
 */
import type { Doc, Part, V3, Kernel, Apply } from './doc.ts';
import { buildLattice, buildR } from './lattice.ts';
import { def, HELPERS } from './fields.ts';
import { cadBounds, rotRows, spline, twins } from './cad.ts';

export const U_VEC4 = 1024, BULK = U_VEC4 - 320;
class Pack {
  data: number[] = []; tail: number[] = [];
  /** A list whose length may change with a slider. It sits at a fixed place at the end, so the text and the pipelines stay the same. */
  bulk(rows: number[][]) { if (this.tail.length) throw new Error('One list per field'); this.tail = rows.flatMap(r => [0, 1, 2, 3].map(t => Number.isFinite(r[t]) ? r[t] : 0)); return `${BULK}u`; }
  private ref(i: number) { return `U[${i >> 2}].${'xyzw'[i & 3]}`; }
  f(v: number) { this.data.push(Number.isFinite(v) ? v : 0); return this.ref(this.data.length - 1); }
  align() { while (this.data.length & 3) this.data.push(0); return this.data.length >> 2; }
  v4(v: number[]) { const i = this.align(); for (let t = 0; t < 4; t++) this.f(v[t] ?? 0); return `U[${i}]`; }
  v3(v: number[]) { return this.v4(v) + '.xyz'; }
  m3(rows: number[][]) { // rows r: result is a WGSL expression for (R * p)
    const [a, b, c] = rows.map(r => this.v3(r)); return (p: string) => `vec3f(dot(${a}, ${p}), dot(${b}, ${p}), dot(${c}, ${p}))`;
  }
}

const LIB = /* wgsl */`
const FREE = 1e4;
const PI = 3.14159265358979;
fn tanhs(x: f32) -> f32 { return tanh(clamp(x, -20.0, 20.0)); }   // plain tanh gives 0 or NaN above 44 on Apple GPUs
fn smin(a: f32, b: f32, k: f32) -> f32 { if (k <= 0.0) { return min(a, b); } let h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
fn smax(a: f32, b: f32, k: f32) -> f32 { return -smin(-a, -b, k); }
fn sabsK(x: f32, k: f32) -> f32 { let a = abs(x); return select(a, 0.5 * (x * x / max(k, 1e-9) + k), k > 0.0 && a < k); }
fn rmax(a: f32, b: f32, r: f32) -> f32 { return length(max(vec2f(a + r, b + r), vec2f(0.0))) + min(max(a + r, b + r), 0.0) - r; }
fn sdRect(p: vec2f, s: vec2f, rr: f32) -> f32 { let r = clamp(rr, 0.0, max(min(s.x, s.y), 0.0)); let q = abs(p) - s + r; return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - r; }
fn sdPoly(p: vec2f, apo: f32, n: f32, rr: f32) -> f32 {
  let r = clamp(rr, 0.0, max(apo * 0.999, 0.0)); let an = PI / n; let R = (apo - r) / cos(an);
  let a = atan2(p.y, p.x); let b = a - 2.0 * an * floor(a / (2.0 * an)) - an; let l = length(p);
  var q = l * vec2f(cos(b), abs(sin(b))) - R * vec2f(cos(an), sin(an));
  q.y += clamp(-q.y, 0.0, R * sin(an)); return length(q) * sign(q.x) - r;
}
fn sdLobe(p: vec2f, r: f32, n: f32, a: f32) -> f32 {
  let l = length(p); let t = n * atan2(p.y, p.x); let g = a * n * sin(t) / max(l, 0.5 * r + 1e-3);
  return (l - r - a * cos(t)) / sqrt(1.0 + g * g);
}
fn safe2(p: vec2f) -> vec2f { return select(p, vec2f(1e-5, 0.0), abs(p.x) + abs(p.y) < 1e-6); }
fn spl(b: u32, n: u32, end: f32, z: f32) -> vec2f {   // spline value and slope, linear beyond its ends
  var i = b; for (var k = 1u; k < n; k++) { if (z >= U[b + 2u * k].x) { i = b + 2u * k; } }
  let s = U[i]; let d = U[i + 1u].x; let t = clamp(z, U[b].x, end) - s.x; let g = s.z + t * (2.0 * s.w + 3.0 * t * d);
  return vec2f(s.y + t * (s.z + t * (s.w + t * d)) + (z - s.x - t) * g, g);
}
`;

/** How deep the field typically moves this part's surface, mm: sets how steep the eased transition is. */
function reach(p: Part, a: Apply, len: number) {
  if (a.mode === 'relief') return Math.max(.05, Math.abs(a.amp));
  return Math.max(.3, Math.min(a.mode === 'carve' && a.depth > 0 ? a.depth : 1e9, p.hollow ? p.wall - p.liner : len * .4));
}

function partCode(p: Part, i: number, pk: Pack, a: Apply): string {
  const R = rotRows(p.rot), inv = [0, 1, 2].map(r => [R[0][r], R[1][r], R[2][r]]);
  const L: string[] = [];
  L.push(`fn part${i}(w: vec3f) -> vec4f {`);                // x: solid, y: cavity, z: kept region (all positive inside, mm), w: how far the field may reach here, mm
  L.push(`  let l = w - ${pk.v3(p.pos)};`);
  L.push(p.rot.some(v => v) ? `  var p = ${pk.m3(inv)('l')};` : `  var p = l;`);
  if (p.arr === 'grid') {
    const n = [p.nx, p.ny].map(v => Math.max(1, Math.round(v)) - 1), a = pk.v4([Math.max(.01, Math.abs(p.sx)), Math.max(.01, Math.abs(p.sy)), n[0], n[1]]);
    L.push(`  { let a = ${a}; let k = clamp(floor(p.xy / a.xy + 0.5 * a.zw + 0.5), vec2f(0.0), a.zw) - 0.5 * a.zw; p = vec3f(p.xy - k * a.xy, p.z); }`);
  } else if (p.arr === 'polar') {
    L.push(`  { let n = ${pk.f(Math.max(1, Math.round(p.pn)))}; let q = safe2(p.xy); let s = 2.0 * PI / n; let a0 = atan2(q.y, q.x); let a = a0 - s * floor(a0 / s + 0.5); p = vec3f(length(q) * vec2f(cos(a), sin(a)) - vec2f(${pk.f(p.pr)}, 0.0), p.z); }`);
  }
  if (p.type === 'ellipsoid') {
    L.push(`  let r = ${pk.v3([p.w / 2, p.d / 2, p.h / 2])}; let q = p - vec3f(0.0, 0.0, r.z); let k0 = length(q / r); let k1 = length(q / (r * r));`);
    L.push(`  return vec4f(select(k0 * (1.0 - k0) / max(k1, 1e-9), min(r.x, min(r.y, r.z)), k0 < 1e-4), -1e9, -1e9, FREE);`);
  } else if (p.type === 'ring') {
    const t = Math.min(p.tube, p.w * .98, p.h * .98), hs = [(p.w - t) / 2, (p.h - t) / 2];
    L.push(`  let a = ${pk.v4([hs[0], hs[1], Math.min(p.corner, ...hs), p.h / 2])}; let b = ${pk.v3([t / 2, p.tubeW / 2, p.tubeR])};`);
    L.push(`  let e = abs(sdRect(vec2f(p.x, p.z - a.w), a.xy, a.z)); return vec4f(-sdRect(vec2f(e, p.y), b.xy, b.z), -1e9, -1e9, FREE);`);
  } else {
    const hz = `H`;
    L.push(`  let H = ${pk.f(p.h)}; let z = p.z;`);
    if (p.twist) L.push(`  { let t = -${pk.f(p.twist * Math.PI / 180 / p.h)} * z; let c = cos(t); let s = sin(t); p = vec3f(c * p.x - s * p.y, s * p.x + c * p.y, z); }`);
    if (p.side === 'curve') {
      const s = spline(p.curve, p.h), base = pk.align();
      for (const g of s.segs) { pk.v4(g.slice(0, 4)); pk.v4([g[4]]); }
      let m = 0; for (let k = 0; k <= 128; k++) m = Math.max(m, Math.abs(s.eval(k / 128 * p.h)[1]));
      L.push(`  let sb = ${base}u; let sn = ${s.segs.length}u; let se = ${pk.f(s.end)}; let cm = ${pk.f(1 / Math.sqrt(1 + m * m * 1.05))};`);
      L.push(`  let o = spl(sb, sn, se, clamp(z, -1.0, H + 1.0)).x;`);
    } else L.push(`  let g = ${pk.f(p.flare / p.h)}; let o = g * clamp(z, -1.0, H + 1.0);`);
    const hw = p.w / 2;
    if (p.section === 'rect') L.push(`  let s0 = sdRect(p.xy, ${pk.v4([hw, p.d / 2])}.xy + o, ${pk.f(p.corner)});`);
    else if (p.section === 'polygon') L.push(`  let s0 = sdPoly(safe2(p.xy), ${pk.f(hw)} + o, ${pk.f(Math.max(3, Math.round(p.sides)))}, ${pk.f(p.corner)});`);
    else if (p.section === 'lobed') L.push(`  let s0 = sdLobe(safe2(p.xy), ${pk.f(hw)} + o, ${pk.f(Math.max(1, Math.round(p.sides)))}, ${pk.f(p.lobe)});`);
    else L.push(`  let s0 = length(p.xy) - (${pk.f(hw)} + o);`);
    if (p.side === 'curve') {
      // true distance to the profile curve: Gauss-Newton for the closest height, clamped so its sign can never be wrong
      L.push(`  let sr = s0 + o; var t = z; var c = spl(sb, sn, se, t);`);
      L.push(`  for (var k = 0; k < 4; k++) { t += clamp(((sr - c.x) * c.y + (z - t)) / (1.0 + c.y * c.y), -0.25 * H, 0.25 * H); c = spl(sb, sn, se, t); }`);
      L.push(`  let sd = ((sr - c.x) - (z - t) * c.y) / sqrt(1.0 + c.y * c.y); let s = sign(s0) * clamp(sign(s0) * sd, abs(s0) * cm, abs(s0));`);
    } else L.push(`  let s = s0 / sqrt(1.0 + g * g);`);
    const rmaxv = Math.max(0, p.h / 2 - .01);
    L.push(`  let zc = abs(z - 0.5 * H) - 0.5 * H;`);
    L.push(`  let outer = -rmax(s, zc, select(${pk.f(Math.min(p.filBot, rmaxv))}, ${pk.f(Math.min(p.filTop, rmaxv))}, z > 0.5 * H));`);
    // The reach grows as u²/(1-u) from the kept band: it leaves the plain surface tangentially and is unlimited at u = 1.
    // An eased band needs no entry in the kept region, because there the reach is already zero.
    const ends = [[p.easeBot, `z - ${pk.f(p.keepFloor)}`], [p.easeTop, `H - z - ${pk.f(p.keepRim)}`]] as const;
    L.push('  var iv = 1e-8;');
    for (const [len, h] of ends) if (len > 0) L.push(`  { let e = ${pk.v3([1 / len, 1 / reach(p, a, len)])}; let u = clamp((${h}) * e.x, 1e-3, 1.0); let q = (1.0 - u) * e.y / (u * u); iv += q * q; }`);
    L.push('  let free = inverseSqrt(iv);');
    const kb = p.easeBot > 0 ? 0 : p.keepFloor, kt = p.easeTop > 0 ? 0 : p.keepRim;
    if (p.hollow) {
      const rim = Math.max(1e-3, Math.min(p.filTop, p.wall * .49)), rimB = Math.max(1e-3, Math.min(p.filBot, p.wall * .49));
      L.push(`  let wall = ${pk.f(p.wall)}; let fl = ${pk.f(p.floor)}; let ir = ${pk.f(p.inFil)};`);
      L.push(`  var c2 = s + wall;`);
      if (p.open !== 'none') L.push(`  { let r = ${pk.f(rim)}; let e = clamp(z - (H - r), 0.0, r); c2 -= r - sqrt(max(r * r - e * e, 0.0)); }`);
      if (p.open === 'both') L.push(`  { let r = ${pk.f(rimB)}; let e = clamp(r - z, 0.0, r); c2 -= r - sqrt(max(r * r - e * e, 0.0)); }`);
      L.push(p.open === 'both' ? `  let cav = c2;` : p.open === 'top' ? `  let cav = rmax(c2, fl - z, ir);` : `  let cav = rmax(c2, abs(z - 0.5 * H) - (0.5 * H - fl), ir);`);
      L.push(`  let kp = ${pk.v3([p.liner || -1e3, kb || -1e3, kt || -1e3])};`);
      L.push(`  return vec4f(outer, -cav, min(min(outer, cav), max(kp.x - cav, max(kp.y - z, z - H + kp.z))), free);`);
    } else {
      L.push(`  let kp = ${pk.v3([0, kb || -1e3, kt || -1e3])};`);
      L.push(`  return vec4f(outer, -1e9, min(outer, max(kp.y - z, z - ${hz} + kp.z)), free);`);
    }
  }
  L.push('}');
  return L.join('\n');
}

const eased = (p: Part) => p.type === 'body' && (p.easeBot > 0 || p.easeTop > 0);
const keeps = (p: Part) => p.type === 'body' && ((p.hollow && p.liner > 0) || p.keepFloor > 0 || p.keepRim > 0);

const usesEase = (doc: Doc) => doc.parts.some(p => p.on && p.op === 'add' && p.field && eased(p));

function cadCode(doc: Doc, pk: Pack): string {
  const parts = doc.parts.filter(p => p.on);
  const fns = parts.map((p, i) => partCode(p, i, pk, doc.apply)), ease = usesEase(doc);
  // A: material the field may shape.  S: material it may not.  C: clean cuts, applied after the field.
  // K: A with each part's reach taken off, so A - K is how far the field may move the surface here.
  const b = ['fn cad(p: vec3f) -> vec4f {', '  var A = -1e9; var S = -1e9; var C = -1e9; var K = -1e9;'], E = (s: string) => { if (ease) b.push(s); };
  let nq = 0;
  parts.forEach((p, i) => {
    const k = p.blend > 0 ? pk.f(p.blend) : '0.0', t = twins(p), at = t.length > 1 ? pk.v4(p.mirAt.map(v => 2 * v)) : '';
    const calls = t.map(s => s.some(Boolean) ? `part${i}(vec3f(${s.map((on, j) => on ? `${at}.${'xyz'[j]} - p.${'xyz'[j]}` : `p.${'xyz'[j]}`).join(', ')}))` : `part${i}(p)`);
    // twins are added or cut one after another; an intersection is with all of them together
    for (const call of p.op === 'intersect' ? [calls.reduce((x, y) => `max(${x}, ${y})`)] : calls) {
    const q = `q${nq++}`;
    b.push(`  let ${q} = ${call};`);
    if (p.op === 'add') {
      if (p.field) { b.push(`  A = smax(A, ${q}.x, ${k}); C = min(C, -${q}.x);`); E(`  K = smax(K, ${q}.x - ${q}.w, ${k});`); if (keeps(p)) b.push(`  S = max(S, ${q}.z);`); }
      else b.push(`  S = smax(S, ${q}.x, ${k});`);
      if (p.type === 'body' && p.hollow) {
        b.push(`  S = smin(S, -${q}.y, 0.0);`);
        b.push(p.innerField ? `  A = min(A, -${q}.y);` : `  C = max(C, ${q}.y);`); if (p.innerField) E(`  K = min(K, -${q}.y);`);
      }
    } else {
      const v = p.op === 'cut' ? `${q}.x` : `-${q}.x`;
      b.push(`  S = smin(S, -(${v}), ${k});`);
      b.push(p.field ? `  A = smin(A, -(${v}), ${k});` : `  C = smax(C, ${v}, ${k});`); if (p.field) E(`  K = smin(K, -(${v}), ${k});`);
    }
    }
  });
  b.push('  return vec4f(A, S, C, K);', '}');
  return fns.join('\n') + '\n' + b.join('\n');
}

const PROFILE: Record<Kernel['profile'], string> = {
  wave: 'cos(PI * u)', triangle: 'asin(0.995 * cos(PI * u)) / 1.4707546', square: 'tanh(4.0 * cos(PI * u)) / 0.99932930',
  pulse: '2.0 * pow(0.5 + 0.5 * cos(PI * u), 4.0) - 1.0', exp: 'exp(-u)', gauss: 'exp(-u * u)', inverse: '1.0 / (1.0 + u)', linear: 'u',
};
const PERIODIC = new Set(['wave', 'triangle', 'square', 'pulse']);

function kernelCode(k: Kernel, pk: Pack): string {
  const { V, D, U, m } = buildLattice(k), n = V.length, R = buildR(k), id = [...Array(n).keys()];
  const P0 = [k.cx, k.cy, k.cz, k.w], per = PERIODIC.has(k.profile);
  const out: string[] = [], xs = (f: (i: number) => string, j = ' ') => id.map(f).join(j);
  const plainM = m.every(v => v === 1), M = m.map(v => plainM ? '' : pk.f(v)), moving = U.some(u => u.some(c => c));
  out.push(`struct Bodies { ${xs(i => `b${i}: vec4f,`)} }`);
  // --- embedding. |P-V| is about 34 and gets multiplied by rate*pi, which eats float32's digits. So the distance from a
  // fixed point P0 is taken in double precision here, reduced modulo the wave's period, and the shader only adds the
  // small remaining difference:  |K+e| - |K| = (2 K.e + e.e) / (|K+e| + |K|)
  const cols = [0, 1, 2].map(c => pk.v4(R.map(r => r[c] * k.scale)));
  out.push(`fn start(p: vec3f) -> Bodies { let e = ${cols[0]} * p.x + ${cols[1]} * p.y + ${cols[2]} * p.z; let ee = dot(e, e); var x: Bodies; var d: f32; var u: f32;`);
  const rate = pk.f(k.rate), dens = pk.f(k.density);
  for (const i of id) {
    const K = P0.map((c, t) => c - V[i][t]), d0 = Math.hypot(...K), ph = per ? (k.rate * d0) % 2 : k.rate * d0;
    const kv = pk.v4(K), dv = pk.v4([d0, ph]), dir = pk.v4(D[i].map(c => 1 + (c - 1) * k.spread));
    out.push(` d = (2.0 * dot(${kv}, e) + ee) / (length(${kv} + e) + ${dv}.x + 1e-12); u = ${dv}.y + ${rate} * d; x.b${i} = ${dens} * (${PROFILE[k.profile]}) * ${dir};`);
  }
  out.push(' return x; }');
  // --- forces, unrolled over every pair
  const soft = pk.f(Math.max(k.soften, 1e-4)), fk = pk.f(-k.forceK), pot = k.observable === 'potential', trap = k.observable === 'trap';
  out.push(`struct Acc { a: Bodies, s: f32 }`);
  out.push(`fn accel(x: Bodies) -> Acc { var o: Acc; ${trap ? 'o.s = 1e30;' : ''} var r: vec4f; var q: f32; var f: vec4f;`);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    out.push(` r = x.b${j} - x.b${i}; q = dot(r, r) + ${soft}; f = r * pow(q, ${fk}); o.a.b${i} += ${plainM ? 'f' : `f * ${M[j]}`}; o.a.b${j} -= ${plainM ? 'f' : `f * ${M[i]}`};`
      + (pot ? ` o.s += ${plainM ? '' : `${M[i]} * ${M[j]} * `}inverseSqrt(q);` : trap ? ' o.s = min(o.s, q);' : ''));
  }
  out.push(' return o; }');
  const obs: Record<Kernel['observable'], string> = {
    kinetic: xs(i => `dot(v.b${i}, v.b${i})`, ' + '), kineticM: xs(i => `${plainM ? '' : M[i] + ' * '}dot(v.b${i}, v.b${i})`, ' + '),
    potential: 'c.s', accel: xs(i => `dot(c.a.b${i}, c.a.b${i})`, ' + '),
    angular: xs(i => `ang(x.b${i}, v.b${i})`, ' + '), escape: '0.0', trap: '0.0',
  };
  // |x ^ v| from its 2x2 minors: |x|²|v|² - (x.v)² would cancel to noise when the two are nearly parallel
  out.push(`fn ang(x: vec4f, v: vec4f) -> f32 { let a = x.xyz * v.yzx - x.yzx * v.xyz; let b = x.xyz * v.w - x.w * v.xyz; return sqrt(dot(a, a) + dot(b, b)); }`);
  const dt = pk.f(k.dt);
  const step = k.integrator === 'verlet'
    ? `${xs(i => `x.b${i} += v.b${i} * dt + a.a.b${i} * (0.5 * dt * dt);`)} c = accel(x); ${xs(i => `v.b${i} += (a.a.b${i} + c.a.b${i}) * (0.5 * dt);`)} a = c;`
    : k.integrator === 'euler' ? `${xs(i => `v.b${i} += a.a.b${i} * dt; x.b${i} += v.b${i} * dt;`)} c = accel(x); a = c;`
      : `${xs(i => `x.b${i} += v.b${i} * dt; v.b${i} += a.a.b${i} * dt;`)} c = accel(x); a = c;`;
  out.push(`fn kinetic(p: vec3f) -> f32 { let dt = ${dt}; var x = start(p); var v: Bodies; ${moving ? xs(i => U[i].some(c => c) ? `v.b${i} = ${pk.v4(U[i])};` : '') : ''} var a = accel(x); var c: Acc; var acc = 0.0;`);
  if (trap) out.push(' var mr = a.s;');
  const single = k.steps <= 0 && k.observable !== 'escape';
  if (single) out.push(` ${step} acc = ${obs[k.observable]};${trap ? ' mr = min(mr, c.s);' : ''}`);
  else {
    const total = Math.min(Math.max(k.steps, 0), 1000) + 1;
    const t = pk.v3([total, Math.floor(total), total - Math.floor(total)]), esc = pk.f(k.escape), es = pk.f(k.escape * (1 + 20 * k.escSoft));
    if (k.observable === 'escape') out.push(` acc = ${t}.x;`);
    out.push(` var alive = 1.0; for (var s = 0.0; s <= ${t}.y; s += 1.0) { let g = select(${t}.z, 1.0, s < ${t}.y); if (g <= 0.0) { break; } ${step}`);
    out.push(`  let m2 = ${id.reduce((e, i) => e ? `max(${e}, dot(x.b${i}, x.b${i}))` : `dot(x.b${i}, x.b${i})`, '')};`);
    if (trap) out.push('  mr = min(mr, c.s);');
    if (k.observable === 'escape') out.push(`  if (m2 > ${esc}) { acc = s + 1.0 - clamp(log2(m2 / ${esc}), 0.0, 1.0); break; }`);
    else out.push(`  acc += g * alive * (${obs[k.observable]});`);
    out.push(k.escSoft > 0 ? `  alive *= 1.0 - smoothstep(${esc}, ${es}, m2); if (alive < 1e-3) { break; } }` : `  if (m2 > ${esc}) { break; } }`);
  }
  if (trap) out.push(` return -log(sqrt(max(mr - ${soft}, 0.0)) + 1e-3); }`);
  else out.push(` return clamp(${k.response === 'log' ? 'sign(acc) * log(1.0 + abs(acc))' : k.response === 'sqrt' ? 'sign(acc) * sqrt(abs(acc))' : k.response === 'mean' ? `acc / ${pk.f(Math.max(k.steps, 0) + 1)}` : 'acc'}, -60000.0, 60000.0); }`);
  return out.join('\n');
}

function fieldCode(doc: Doc, pk: Pack): string {
  const m = doc.map, L = [`fn field(w: vec3f) -> f32 {`, `  var p = (w - ${pk.v3(m.origin)}) * ${pk.f(1 / m.unit)};`];
  if (m.twist) L.push(`  { let t = ${pk.f(m.twist * Math.PI / 180)} * p.z; let c = cos(t); let s = sin(t); p = vec3f(c * p.x - s * p.y, s * p.x + c * p.y, p.z); }`);
  if (m.polar >= 1) // mirrored n-fold repeat; the acos form is a triangle wave with rounded corners, so the seams are smooth
    L.push(`  { let n = ${pk.f(Math.round(m.polar))}; let q = safe2(p.xy); let a = acos(${pk.f(1 - Math.min(.5, Math.max(2e-5, m.polarSmooth ** 2)))} * cos(n * atan2(q.y, q.x))) / n; p = vec3f(length(q) * vec2f(cos(a), sin(a)), p.z); }`);
  if (m.mx || m.my || m.mz) { const s = pk.f(m.smooth); for (const [on, c] of [[m.mx, 'x'], [m.my, 'y'], [m.mz, 'z']] as const) if (on) L.push(`  p.${c} = sabsK(p.${c}, ${s});`); }
  if (m.rot.some(v => v)) L.push(`  p = ${pk.m3(rotRows(m.rot))('p')};`);
  L.push(`  p = p * ${pk.v3(m.stretch)} + ${pk.v3(m.shift)};`);
  if (m.warp > 0) L.push(`  { let a = ${pk.f(m.warp)}; let q = ${pk.f(2 * Math.PI * m.warpRate)} * p; p += a * (sin(q.yzx + vec3f(0.0, 2.1, 4.2)) + 0.5 * sin(1.9 * q.zxy + vec3f(1.3, 3.7, 5.9))); }`);
  L.push(doc.field === 'kinetic' ? `  return kinetic(vec3f(p.x, p.z, -p.y));` : '  return raw(p);', '}');       // the kernel's y axis points up
  return L.join('\n');
}

export interface Scene { wgsl: string; uniforms: Float32Array; lo: V3; hi: V3; empty: boolean }

export function compile(doc: Doc): Scene {
  const pk = new Pack(), a = doc.apply, b = cadBounds(doc);
  const cad = cadCode(doc, pk), kern = doc.field === 'kinetic' ? kernelCode(doc.kernel, pk) : `${HELPERS[doc.field] ?? ''}\nfn raw(p: vec3f) -> f32 { ${def(doc.field).wgsl(doc.fields[doc.field], pk)} }`, fld = fieldCode(doc, pk);
  const zr = pk.v4([b.lo[2], 1 / Math.max(1e-3, b.hi[2] - b.lo[2]), b.hi[2]]);
  const level = pk.f(a.level), range = pk.f(Math.max(1e-6, a.range)), unit = pk.f(doc.map.unit), iu = pk.f(1 / doc.map.unit);
  const join = pk.f(a.join), fb = pk.f(Math.max(1e-3, a.fadeBot)), ft = pk.f(Math.max(1e-3, a.fadeTop)), gz = pk.f(a.gradZ);
  const L = [cad, kern, fld];
  L.push(`fn level(p: vec3f) -> f32 { return ${level} - ${gz} * ${range} * ((p.z - ${zr}.x) * ${zr}.y - 0.5) * 2.0; }`);
  L.push(`fn levelAt() -> vec2f { return vec2f(${level}, ${range}); }`);
  L.push(`fn fade(p: vec3f) -> f32 { return max(${a.fadeBot > 0 ? `1.0 - smoothstep(0.0, ${fb}, p.z - ${zr}.x)` : '0.0'}, ${a.fadeTop > 0 ? `1.0 - smoothstep(0.0, ${ft}, ${zr}.z - p.z)` : '0.0'}); }`);
  const sgn = a.invert ? '-1.0' : '1.0';
  L.push(`fn textured(p: vec3f, A: f32) -> f32 {`);
  if (a.mode === 'off') L.push('  return A;');
  else if (a.mode === 'carve') {
    const bl = pk.f(a.blend);
    L.push(`  let g = A * ${iu}; let b = ${bl}; if (g < -max(b, 0.05)) { return A; }`);
    if (a.depth > 0) L.push(`  let core = A - ${pk.f(a.depth)}; if (core > 4.0 * b * ${unit} + 2.0) { return core; }`);
    L.push(`  let F = ${sgn} * (field(p) - level(p)) + fade(p) * (3.0 * ${range} + 2.0 * b);`);
    L.push(a.depth > 0 ? `  return min(smax(smin(F, g, b) * ${unit}, core, ${join}), A);` : `  return smin(F, g, b) * ${unit};`);
  } else if (a.mode === 'sheet') {
    const th = pk.f(a.thickness / 2), sf = pk.f(Math.min(a.soft, a.thickness * .9));
    L.push(`  if (A < -max(${sf}, 1.0)) { return A; }`);
    // value and gradient from one tetrahedral stencil, so the sheet's thickness is in real millimetres
    L.push(`  let e = 2e-3 * ${unit}; var gr = vec3f(0.0); var F = -level(p);`);
    L.push(`  for (var i = 0u; i < 4u; i++) { let k = vec3f(vec3u((i + 3u) & 2u, i & 2u, (i << 1u) & 2u)) - 1.0; let f = field(p + k * e); F += 0.25 * f; gr += k * f; } gr /= 4.0 * e;`);
    L.push(`  let sh = ${th} * (1.0 + 6.0 * fade(p)) - abs(F) / max(length(gr), 1e-4 * ${iu});`);
    L.push(a.invert ? `  return smin(-sh, A, ${sf});` : `  return smin(sh, A, ${sf});`);
  } else {
    const amp = pk.f(a.amp), am = pk.f(Math.abs(a.amp) * 1.02 + .5);
    L.push(`  if (abs(A) > ${am}) { return A; }`);
    L.push(`  let n = ${sgn} * (field(p) - level(p)) / ${range} * ${pk.f(a.contrast)}; var d: f32;`);
    const B = pk.f(Math.max(.1, a.bands));
    if (a.shape === 'smooth') L.push('  d = tanhs(n);');
    else if (a.shape === 'ridge') L.push('  d = 1.0 - 2.0 * sqrt(tanhs(n) * tanhs(n) + 0.002);');
    else if (a.shape === 'terrace') L.push(`  { let t = (tanhs(n) * 0.5 + 0.5) * ${B}; let f = fract(t); d = (floor(t) + smoothstep(0.35, 0.65, f)) / ${B} * 2.0 - 1.0; }`);
    else L.push(`  { let c = 0.5 + 0.5 * cos(2.0 * PI * ${B} * n); d = -pow(c, 6.0); }`);
    L.push(`  return A + ${amp} * d * (1.0 - fade(p));`);
  }
  L.push('}');
  // Positive inside, zero on the surface, mm-like away from the field.
  L.push(`fn solid(p: vec3f) -> f32 {
  let c = cad(p);
  if (c.y > max(${join}, 0.5) * 2.0) { return c.y; }
  if (-c.z < -2.0 && c.y < -2.0 - ${join}) { return max(-c.z, c.y); }
  var t = textured(p, c.x);
${usesEase(doc) && a.mode !== 'off' ? `  { let free = max(c.x - c.w, 0.0); let d = t - c.x; let r = ${a.mode === 'relief' ? pk.f(Math.max(.05, Math.abs(a.amp))) : 'd'}; t = c.x + d * free / sqrt(r * r + free * free + 1e-12); }` : ''}
  let T = min(t, -c.z);
  ${a.mode === 'relief' || a.mode === 'off' ? 'return max(T, c.y);' : `return min(smax(T, c.y, ${join}), max(min(c.x, -c.z), c.y));`}
}
fn envelope(p: vec3f) -> f32 { let c = cad(p); return max(min(c.x, -c.z), c.y); }`);
  if (pk.data.length > (pk.tail.length ? BULK : U_VEC4) * 4) throw new Error('Too many parts or bodies for one scene');
  const u = new Float32Array(U_VEC4 * 4); u.set(pk.data); u.set(pk.tail, BULK * 4);
  const ex = a.mode === 'relief' ? Math.abs(a.amp) : 0;
  return {
    wgsl: `@group(0) @binding(0) var<uniform> U: array<vec4f, ${U_VEC4}>;\n` + LIB + L.join('\n'),
    uniforms: u, lo: b.lo.map(v => v - ex) as V3, hi: b.hi.map(v => v + ex) as V3, empty: b.empty,
  };
}
