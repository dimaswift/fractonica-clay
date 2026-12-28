import { device } from './gpu.ts';
import { compile, U_VEC4 } from '../src/core/scene.ts';
import { PRESETS, SHAPES, part } from '../src/core/presets.ts';
import { kernelDefaults, type Doc, type Kernel } from '../src/core/doc.ts';
import { makeKinetic, originalSolid, REFERENCE } from '../src/core/cpu.ts';
import { buildMesh, toSTL, weld, analyse } from '../src/mesh/mesher.ts';
import { flip } from '../src/core/cad.ts';
import { simplifier } from '../src/mesh/simplify.ts';
import { PINCH } from '../src/mesh/topology.ts';
import { writeFileSync, mkdirSync } from 'node:fs';

type Check = (n: string, ok: boolean, info?: string) => void;

export async function evalAt(dev: GPUDevice, doc: Doc, pts: number[][], expr: string) {
  const s = compile(doc), code = s.wgsl + `
@group(0) @binding(1) var<storage, read> i: array<vec4f>; @group(0) @binding(2) var<storage, read_write> o: array<f32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) { let p = i[id.x].xyz; o[id.x] = ${expr}; }`;
  const m = dev.createShaderModule({ code }), info = await m.getCompilationInfo();
  for (const e of info.messages) if (e.type === 'error') throw new Error(`${e.lineNum}: ${e.message}\n${code.split('\n')[e.lineNum - 1]}`);
  const p = await dev.createComputePipelineAsync({ layout: 'auto', compute: { module: m, entryPoint: 'main' } });
  const mk = (size: number, usage: number) => dev.createBuffer({ size, usage });
  const u = mk(U_VEC4 * 16, 0x48), a = mk(pts.length * 16, 0x88), b = mk(pts.length * 4, 0x84), r = mk(pts.length * 4, 9);
  dev.queue.writeBuffer(u, 0, s.uniforms as any); dev.queue.writeBuffer(a, 0, new Float32Array(pts.flatMap(v => [...v, 0])));
  const en = dev.createCommandEncoder(), c = en.beginComputePass(); c.setPipeline(p);
  c.setBindGroup(0, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [u, a, b].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
  c.dispatchWorkgroups(pts.length); c.end(); en.copyBufferToBuffer(b, 0, r, 0, pts.length * 4); dev.queue.submit([en.finish()]);
  await r.mapAsync(1); return [...new Float32Array(r.getMappedRange())];
}

export async function kernelTests(check: Check) {
  const dev = await device();
  const orig = PRESETS.find(p => p.name === 'Original block')!.make();
  { // reference table, through the real pipeline. field (x, y, z) sits at mm (x, -z, y) * unit + origin
    const mm = REFERENCE.map(([p]) => [p[0] * 10, -p[2] * 10, p[1] * 10 + 48.541]);
    const s = await evalAt(dev, orig, mm, 'solid(p)'), f = await evalAt(dev, orig, mm, 'field(p)'), k = await evalAt(dev, orig, REFERENCE.map(r => r[0]), 'kinetic(p)');
    let ek = 0, ef = 0, es = 0; REFERENCE.forEach((r, i) => { ek = Math.max(ek, Math.abs(k[i] - r[1])); ef = Math.max(ef, Math.abs(f[i] - r[2])); es = Math.max(es, Math.abs(s[i] / 10 - r[3])); });
    check('GPU kernel matches the reference', ek < 1e-5, `max error ${ek.toExponential(1)}`);
    check('GPU symmetric field matches', ef < 1e-5, ef.toExponential(1));
    check('GPU solid of ORIGINAL matches', es < 1e-5, es.toExponential(1));
  }
  { // random kernels: every option, GPU against the double-precision mirror
    let worst = 0, n = 0, bad = ''; let seed = 1; const r = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }, pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
    for (let t = 0; t < 60; t++) {
      const k: Kernel = { ...kernelDefaults(), arrangement: pick(['tetra', 'cube', 'octa', 'icosa', 'ring', 'line', 'cell5', 'cell16', 'random', 'custom']), core: r() > .4, count: 3 + Math.floor(r() * 5),
        size: pick([1, 5, 55, 300]), wts: pick(['', '1 2 .5']), profile: pick(['wave', 'triangle', 'square', 'pulse', 'wave']), rate: 2 + r() * 20, density: .02 + r() * .2, steps: pick([0, 0, 1, 2.5, 4]), dt: .3 + r() * 1.5,
        forceK: .5 + r() * 2, spread: pick([0, .1, 1]), observable: pick(['kinetic', 'kineticM', 'potential', 'accel', 'angular', 'escape', 'trap']), integrator: pick(['verlet', 'euler', 'explicit']),
        response: pick(['log', 'sqrt', 'linear', 'mean']), escape: pick([4611, 1, .05]), escSoft: pick([0, 1]), vel: pick([[0, 0, 0, 0], [.1, .05, 0, .02]]) };
      const cpu = makeKinetic(k), pts = Array.from({ length: 64 }, () => [r() * 6 - 3, r() * 6 - 3, r() * 6 - 3]);
      const g = await evalAt(dev, { ...orig, kernel: k }, pts, 'kinetic(p)');
      const e = pts.map((p, i) => { const c = cpu(p); return Math.abs(g[i] - c) / Math.max(1, Math.abs(c)); }).sort((a, b) => a - b)[57]; // 90th percentile: escape tests are discontinuous
      n++; if (e > worst) { worst = e; bad = `${k.arrangement}/${k.profile}/${k.observable}/${k.integrator}/steps ${k.steps}`; }
    }
    check(`GPU matches CPU on ${n} random kernels`, worst < 2e-3, `worst ${worst.toExponential(1)} (${bad})`);
  }
  { // mirroring: a flipped part is the exact reflection, and a twin is the union of a part and its flip
    let ef = 0, et = 0; const at = [4, -3, 20], base = part({ section: 'rect', w: 30, d: 14, h: 40, pos: [22, 9, 5], rot: [20, -35, 50], twist: 40, flare: 4, corner: 3 });
    for (const [n, o] of [['rect', {}], ['polygon', { sides: 5 }], ['lobed', { sides: 3 }], ['polar', { arr: 'polar', pn: 5, pr: 12 }], ['hollow', { hollow: true, side: 'curve' }]] as const) for (let ax = 0; ax < 3; ax++) {
      const p = part({ ...structuredClone(base), ...(o as object), ...(n === 'polygon' || n === 'lobed' ? { section: n } : {}) }), q = structuredClone(p); flip(q, ax, at[ax]);
      const D = (...parts: (typeof p)[]): Doc => ({ ...orig, parts, apply: { ...orig.apply, mode: 'off' } }), m = structuredClone(p); m.mir[ax] = true; m.mirAt = [at[0], at[1], at[2]];
      const pts = Array.from({ length: 2000 }, (_, i) => [((i * .618034) % 1) * 140 - 70, ((i * .754878) % 1) * 140 - 70, ((i * .569840) % 1) * 140 - 50]), rf = pts.map(v => v.map((c, k) => k === ax ? 2 * at[ax] - c : c));
      const [a, b, t, u] = await Promise.all([evalAt(dev, D(p), pts, 'envelope(p)'), evalAt(dev, D(q), rf, 'envelope(p)'), evalAt(dev, D(m), pts, 'envelope(p)'), evalAt(dev, D(p, q), pts, 'envelope(p)')]);
      a.forEach((v, i) => { ef = Math.max(ef, Math.abs(v - b[i])); et = Math.max(et, Math.abs(t[i] - u[i])); });
    }
    check('flipping a part reflects it exactly', ef < 1e-3, `${ef.toExponential(1)} mm`); check('a mirrored twin equals a flipped copy', et < 1e-3, `${et.toExponential(1)} mm`);
  }
  // The seam: how far the field has moved an upright face, by height above the solid base and below the solid rim.
  for (const [mode, liner, ap] of [['relief', 0, { amp: 5 }], ['carve', 2, {}], ['carve', 0, { depth: 3 }], ['sheet', 2, {}]] as const) {
    const run = async (ease: number) => {
      const d: Doc = { ...orig, parts: [part({ section: 'rect', w: 100, d: 100, h: 100, corner: 6, filTop: 0, filBot: 0, hollow: true, wall: 8, liner, keepFloor: 6, keepRim: 6, easeBot: ease, easeTop: ease })], map: { ...orig.map, unit: 22 }, apply: { ...orig.apply, mode, auto: true, q: .6, ...ap } };
      const L = await autoLevel(dev, d); d.apply.level = L.level; d.apply.range = L.range;
      const hs = [-1, .25, .5, 1, 2, 4, 30], xs = 25, n = 140, pts: number[][] = []; // rays into the face, 0.1 mm apart
      for (const z of [...hs.map(h => 6 + h), ...hs.map(h => 94 - h)]) for (let x = 0; x < xs; x++) for (let i = 0; i < n; i++) pts.push([50 + 6 - i * .1, (x / (xs - 1) - .5) * 80, z]);
      const s = await evalAt(dev, d, pts, 'solid(p)');
      return hs.map((_, j) => Math.max(...[j, j + hs.length].flatMap(r => Array.from({ length: xs }, (_, x) => { const o = (r * xs + x) * n; let i = 0; while (i < n - 1 && s[o + i] <= 0) i++; if (!i) return 6; const a = s[o + i - 1], b = s[o + i]; return Math.abs(6 - (i - 1 + a / (a - b)) * .1); }))));
    };
    const [on, off] = await Promise.all([run(18), run(0)]), f = (v: number[]) => v.map(x => x.toFixed(2)).join(' ');
    check(`${mode}, liner ${liner}: base and rim are seamless when smoothed`, on[0] < .01 && on[2] < .03 && on[3] < .08 && on[4] < .3 && on[6] > 1 && off[2] > .5, `mm moved at -1 .25 .5 1 2 4 30 mm: ${f(on)}   abrupt: ${f(off)}`);
  }
  let multi = 0; for (let c = 0; c < 256; c++) if (PINCH[c] & (PINCH[c] - 1)) multi++;
  check('at most one pinched face per cell case', multi === 0, `${multi} cases with more`);
}

export async function meshTests(check: Check, name: string) {
  const dev = await device(), simp = await simplifier(), out = process.env.OUT; if (out) mkdirSync(out, { recursive: true });
  const cell = +(process.env.CELL ?? 1);
  for (const pr of PRESETS.filter(p => p.name === name)) for (const tolerance of [0, .02]) {
    const d = pr.make(); if (d.apply.auto) { const L = await autoLevel(dev, d); d.apply.level = L.level; d.apply.range = L.range; }
    const m = await buildMesh(dev, d, { cell, relax: 3, pieces: 'large', tolerance }, () => {}, simp), s = m.stats;
    check(`${pr.name}${tolerance ? ' simplified' : ''} is watertight and manifold`, s.openEdges + s.badEdges === 0 && s.volume > 0,
      `${s.tris} tris (raw ${s.rawTris}), ${s.pieces} pieces +${s.dropped} dropped, ${s.volume.toFixed(1)} cm³, ${s.size.map(v => v.toFixed(1)).join('×')} mm, err mean ${s.meanError.toExponential(1)} max ${s.maxError.toExponential(1)}, open ${s.openEdges} bad ${s.badEdges}, ${s.ms.toFixed(0)} ms (compile ${s.compileMs.toFixed(0)}), grid ${s.grid.join('×')}`);
    const w = weld(m.pos), a = analyse(m.pos, m.idx.map(i => w[i])); // as a slicer sees it: welded by position
    check(`${pr.name}${tolerance ? ' simplified' : ''} stays manifold after welding, as STL readers do`, a.openEdges + a.badEdges === 0, `open ${a.openEdges} bad ${a.badEdges}, ${m.pos.length / 3 - new Set(w).size} shared spots`);
    const fe = await facetError(dev, d, m); check(`${pr.name}${tolerance ? ' simplified' : ''} facets follow the true surface`, fe.median < (tolerance ? 6 : 3), `normal error median ${fe.median.toFixed(2)}°, 99% under ${fe.p99.toFixed(1)}°`);
    if (tolerance) check(`${pr.name} was actually simplified`, s.tris < s.rawTris * .95, `${s.rawTris} -> ${s.tris}`);
    const b = toSTL(m.pos, m.idx, pr.name), dv = new DataView(b.buffer), nt = dv.getUint32(80, true), sp = new Float32Array(nt * 9); // read the file back from its bytes
    for (let t = 0; t < nt; t++) for (let k = 0; k < 9; k++) sp[t * 9 + k] = dv.getFloat32(84 + t * 50 + 12 + k * 4, true);
    const sw = weld(sp), sa = analyse(sp, sw); check(`${pr.name}${tolerance ? ' simplified' : ''} STL file reads back closed`, b.length === 84 + 50 * nt && sa.openEdges + sa.badEdges === 0 && Math.abs(sa.volume - s.volume) < .01 * s.volume, `${nt} triangles, ${sa.volume.toFixed(1)} cm³`);
    if (out) writeFileSync(`${out}/${pr.name.replace(/ /g, '-')}${tolerance ? '-s' : ''}.stl`, toSTL(m.pos, m.idx, pr.name));
  }
}
/** Random shapes, fields and modes: whatever comes out must be a closed, manifold solid. */
export async function fuzzTests(check: Check, seed0: number) {
  const dev = await device(), simp = await simplifier(); let seed = seed0 * 7919 + 1; const r = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; }, pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)], u = (a: number, b: number) => a + (b - a) * r();
  let built = 0, empty = 0, worst = '';
  for (let t = 0; t < 14; t++) {
    const d = pick(PRESETS).make(), n = Math.floor(r() * 3), k = d.kernel, a = d.apply, m = d.map;
    for (let i = 0; i < n; i++) d.parts.push(part({ ...structuredClone(pick(SHAPES).part), op: pick(['add', 'cut', 'cut', 'intersect']), field: r() > .5, blend: pick([0, 3]), pos: [u(-25, 25), u(-25, 25), u(-10, 40)], rot: r() > .5 ? [u(-90, 90), u(-90, 90), 0] : [0, 0, 0], arr: pick(['none', 'none', 'polar', 'grid']), pn: 5, pr: 25, twist: pick([0, 90]) }));
    for (const c of ['cx', 'cy', 'cz', 'w'] as const) k[c] = u(-3, 3); k.rate = u(8, 24); k.dt = u(.8, 4); k.steps = pick([0, 0, 2.5]); k.arrangement = pick(['tetra', 'cell5', 'octa', 'ring']); m.unit = u(12, 30); m.polar = pick([0, 0, 7]); m.twist = pick([0, 60]);
    a.auto = true; a.q = u(.2, .7); a.mode = pick(['carve', 'carve', 'sheet', 'relief', 'off']); a.shape = pick(['smooth', 'ridge', 'terrace', 'lines']); a.depth = pick([0, 0, 3]); a.invert = r() > .5; a.fadeBot = pick([0, 15]); for (const p of d.parts) { p.easeBot = pick([0, 0, 10, 25]); p.easeTop = pick([0, 0, 10, 25]); p.mir = [r() > .8, r() > .8, r() > .9]; p.mirAt = [u(-10, 10), 0, u(20, 40)]; }
    const tag = `#${seed0}.${t} ${d.name} +${n} ${a.mode}`;
    try { const L = await autoLevel(dev, d); if (!Number.isFinite(L.level)) { empty++; continue; } a.level = L.level; a.range = L.range;
      const e = await buildMesh(dev, d, { cell: 1.2, relax: 3, pieces: 'all', tolerance: pick([0, .02]) }, () => {}, simp), w = weld(e.pos), g = analyse(e.pos, e.idx.map(i => w[i])); built++;
      if (e.stats.openEdges + e.stats.badEdges + g.openEdges + g.badEdges) worst += ` ${tag}: ${e.stats.openEdges}/${e.stats.badEdges} welded ${g.openEdges}/${g.badEdges};`; if ([...e.pos].some(v => !Number.isFinite(v))) worst += ` ${tag}: NaN;`;
    } catch (e: any) { if (/empty/.test(e.message)) empty++; else worst += ` ${tag}: ${String(e.message).slice(0, 200)};`; }
  }
  check(`${built} random pieces are closed and manifold`, !worst && built > 5, worst || `${empty} came out empty`);
}
/** How far each facet's normal is from the true surface normals at its corners, in degrees: median and 99th percentile. */
export async function facetError(dev: GPUDevice, d: Doc, m: { pos: Float32Array; idx: Uint32Array }) {
  const n = m.idx.length / 3, pick = Array.from({ length: 6000 }, (_, i) => Math.floor(i * n / 6000)), pts: number[][] = [], fn: number[][] = [];
  for (const t of pick) { const v = [0, 1, 2].map(s => [...m.pos.subarray(m.idx[t * 3 + s] * 3, m.idx[t * 3 + s] * 3 + 3)]), u = v[1].map((c, k) => c - v[0][k]), w = v[2].map((c, k) => c - v[0][k]);
    const x = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...x) || 1; fn.push(x.map(c => c / l)); const c = [0, 1, 2].map(k => (v[0][k] + v[1][k] + v[2][k]) / 3), e = .004;
    for (let k = 0; k < 3; k++) for (const s of [e, -e]) pts.push(c.map((q, j) => j === k ? q + s : q)); }
  const f = await evalAt(dev, d, pts, 'solid(p)'), a = fn.map((x, i) => { const g = [0, 1, 2].map(k => f[i * 6 + k * 2 + 1] - f[i * 6 + k * 2]), l = Math.hypot(...g) || 1; return Math.acos(Math.min(1, x.reduce((s, c, k) => s + c * g[k] / l, 0))) * 180 / Math.PI; }).sort((p, q) => p - q);
  return { median: a[3000], p99: a[5940] };
}
export async function autoLevel(dev: GPUDevice, d: Doc) {
  const s = compile(d), pts: number[][] = [], n = 22; for (let i = 0; i < n ** 3; i++) { const c = [i % n, Math.floor(i / n) % n, Math.floor(i / n / n)]; pts.push(c.map((v, k) => s.lo[k] + (s.hi[k] - s.lo[k]) * (v + .5) / n)); }
  const f = await evalAt(dev, d, pts, 'field(p)'), e = await evalAt(dev, d, pts, 'envelope(p)'), v = f.filter((_, i) => e[i] > 0).sort((a, b) => a - b), q = (t: number) => v[Math.floor(t * (v.length - 1))];
  return { level: q(d.apply.q), range: Math.max(1e-4, (q(.9) - q(.1)) / 2) };
}
