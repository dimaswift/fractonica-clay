import { device } from './gpu.ts';
import { evalAt } from './gpu-tests.ts';
import { PRESETS } from '../src/core/presets.ts';
import { compile, U_VEC4 } from '../src/core/scene.ts';
import { RAY, VIEW_FLOATS } from '../src/gpu/shaders.ts';
import { bakeEnv, ENV_LEVELS, ENV_WGSL } from '../src/gpu/env.ts';
import { DRIVES, ENVS, lookDefaults, MATERIALS, normaliseLook, packLook } from '../src/core/look.ts';
import { Viewer } from '../src/gpu/viewer.ts';
import { steepness } from '../src/core/fields.ts';
import { docKey } from '../src/core/store.ts';
import { normalise, type Doc } from '../src/core/doc.ts';

type Check = (n: string, ok: boolean, info?: string) => void;
const dirs = (n: number) => Array.from({ length: n }, (_, i) => { const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z), a = i * 2.39996323; return [r * Math.cos(a), r * Math.sin(a), z]; });
/** Run a compute shader over points and read back vec4s. `extra` goes into group 0 from binding 2. */
async function run(dev: GPUDevice, code: string, pts: number[][], extra: [number, GPUBindingResource][]) {
  const m = dev.createShaderModule({ code }); for (const e of (await m.getCompilationInfo()).messages) if (e.type === 'error') throw new Error(`${e.lineNum}: ${e.message}`);
  const p = await dev.createComputePipelineAsync({ layout: 'auto', compute: { module: m, entryPoint: 'probe' } }), mk = (size: number, usage: number) => dev.createBuffer({ size, usage }), n = pts.length * 16, a = mk(n, 0x88), b = mk(n, 0x84), r = mk(n, 9);
  dev.queue.writeBuffer(a, 0, new Float32Array(pts.flatMap(v => [...v, 0]))); const en = dev.createCommandEncoder(), c = en.beginComputePass(); c.setPipeline(p); c.setBindGroup(0, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: extra.map(([binding, resource]) => ({ binding, resource })) }));
  c.setBindGroup(1, dev.createBindGroup({ layout: p.getBindGroupLayout(1), entries: [a, b].map((buffer, binding) => ({ binding, resource: { buffer } })) })); c.dispatchWorkgroups(Math.ceil(pts.length / 64)); c.end(); en.copyBufferToBuffer(b, 0, r, 0, n); dev.queue.submit([en.finish()]);
  await r.mapAsync(1); const f = new Float32Array(r.getMappedRange()); return pts.map((_, i) => [...f.subarray(i * 4, i * 4 + 4)]);
}
const IO = (body: string) => `\n@group(1) @binding(0) var<storage, read> pin: array<vec4f>; @group(1) @binding(1) var<storage, read_write> pout: array<vec4f>;\n@compute @workgroup_size(64) fn probe(@builtin(global_invocation_id) id: vec3u) { if (id.x >= arrayLength(&pin)) { return; } let p = pin[id.x].xyz; ${body} }`;

export async function lookTests(check: Check) {
  const dev = await device();
  { // the cubemap holds env(d) in direction d, and blurring neither adds nor loses light
    const D = dirs(8192), smp = dev.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' }); let off = 0, drift = 0, where = '';
    for (const [i, e] of ENVS.entries()) {
      const t = bakeEnv(dev, e.id), n = Math.hypot(...e.key), res: [number, GPUBindingResource][] = [[0, t.createView({ dimension: 'cube' })], [1, smp]], head = '@group(0) @binding(0) var c: texture_cube<f32>; @group(0) @binding(1) var s: sampler;';
      const want = await run(dev, ENV_WGSL + IO(`let e = env(p, ${i}u, vec4f(${e.key.map(v => v / n).join(',')}, ${e.size})); pout[id.x] = vec4f(e.rgb + vec3f(${e.col.join(',')}) * e.a, e.a);`), D, []), mean = (v: number[][]) => v.reduce((a, q) => a + q[0] + q[1] + q[2], 0) / v.length; let m0 = 0;
      for (let m = 0; m < ENV_LEVELS; m++) { const got = await run(dev, head + IO(`pout[id.x] = textureSampleLevel(c, s, p, ${m}.0);`), D, res), M = mean(got); if (!m) { m0 = M; const err = got.map((g, k) => Math.abs(g[0] - want[k][0]) / (.05 + want[k][0])).sort((a, b) => a - b)[Math.floor(D.length * .9)]; off = Math.max(off, err); } const q = Math.abs(M / m0 - 1); if (q > drift) { drift = q; where = `${e.id} level ${m}`; } }
    }
    check('each cubemap shows the right direction', off < .03, `90% of directions within ${(off * 100).toFixed(1)}%`); check('blurred levels keep the same light', drift < .06, `${(drift * 100).toFixed(1)}% at ${where}`);
  }
  { // what the layers follow, against the same measures worked out here from field values alone
    const doc = PRESETS.find(p => p.name === 'Vase')!.make(), s = compile(doc), k = doc.kernel, unit = doc.map.unit, e = .05 * unit, pts = dirs(300).map((d, i) => [d[0] * 25 + i % 7, d[1] * 25, 60 + d[2] * 50]), nor = dirs(300).map((_, i, a) => a[(i * 7) % 300]);
    const f = async (o: number[]) => evalAt(dev, doc, pts.map(p => p.map((v, i) => v + o[i] * e)), 'field(p)'), T = [[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]], c = await f([0, 0, 0]), q = await Promise.all(T.map(f)), lv = await evalAt(dev, doc, [[0, 0, 0]], 'levelAt().x'), rg = await evalAt(dev, doc, [[0, 0, 0]], 'levelAt().y'), s0 = 3.5 * k.rate / 15 * k.scale / .0433;
    const want = pts.map((_, i) => { const g = [0, 1, 2].map(a => T.reduce((z, t, j) => z + t[a] * q[j][i], 0) / 4 / .05 / rg[0] / s0), l = Math.hypot(...g), lap = 2 * (q.reduce((z, v) => z + v[i], 0) / 4 - c[i]) / .0025 / rg[0] / s0 / s0; return { value: .5 + .5 * Math.tanh((c[i] - lv[0]) / rg[0]), slope: l / (1 + l), ridge: .5 - .5 * Math.tanh(.6 * lap), facing: .5 + .5 * g.reduce((z, v, a) => z + v * nor[i][a], 0) / l, updown: .5 + .5 * g[2] / l }; });
    const u = dev.createBuffer({ size: U_VEC4 * 16, usage: 0x48 }), vw = dev.createBuffer({ size: VIEW_FLOATS * 4, usage: 0x48 }), lk = dev.createBuffer({ size: 192, usage: 0x48 }); dev.queue.writeBuffer(u, 0, s.uniforms as any); const va = new Float32Array(VIEW_FLOATS); va[67] = unit; dev.queue.writeBuffer(vw, 0, va); const bad: string[] = []; let worst = 0;
    for (const [d] of DRIVES) {
      const l = lookDefaults(); Object.assign(l.mat, { by: d, at: .5, soft: .5, bands: 0, reach: .05, base: { color: '#000000', rough: 0, metal: 0 }, top: { color: '#ffffff', rough: 1, metal: 1 } }); const P = packLook(l, steepness(doc)); dev.queue.writeBuffer(lk, 0, P); // metal then equals the layer mask, smoothstep(0, 1, measure)
      const N = nor.map(n => n.map(v => v.toFixed(6)).join(',')), got = await run(dev, RAY(s) + `\nconst NN = array<vec3f, 300>(${N.map(n => `vec3f(${n})`).join(',')});` + IO('var nn = NN; pout[id.x] = vec4f(material(p, nn[id.x]).metal);'), pts, [[0, { buffer: u }], [1, { buffer: vw }], [5, { buffer: lk }]]);
      const er = got.map((g, i) => { const w = want[i][d], x = Math.max(0, Math.min(1, w)); return Math.abs(g[0] - x * x * (3 - 2 * x)); }).sort((a, b) => a - b)[285], spread = Math.max(...want.map(w => w[d])) - Math.min(...want.map(w => w[d])); worst = Math.max(worst, er); if (er > .01 || spread < .3) bad.push(`${d} ${er.toFixed(3)} over ${spread.toFixed(2)}`);
    }
    check('layers follow the field and its gradient', !bad.length, bad.join(', ') || `5 measures, off by ${worst.toExponential(1)}`);
  }
  { // looks survive files, and nonsense in one cannot reach the shader or the page
    const a = PRESETS[0].make(), b = structuredClone(a) as any; delete b.look; const same = docKey(a) === docKey(b); let round = true; for (const m of MATERIALS) for (const e of ENVS) { const l = { mat: m, env: e.id, turn: 30, bright: 1.5, backdrop: true }; round &&= JSON.stringify(normaliseLook(JSON.parse(JSON.stringify(l)))) === JSON.stringify(normaliseLook(l)) && packLook(l, steepness(a)).every(Number.isFinite); }
    const evil = normaliseLook({ env: 'x', turn: 'a', bright: null, mat: { name: 5, base: { color: 'red;background:url(//e)', rough: NaN }, by: 'constructor', glazeColor: 3 } }); check('looks read back, older files get the default', same && round && evil.env === 'studio' && evil.mat.by === 'ridge' && /^#[0-9a-f]{6}$/i.test(evil.mat.base.color) && packLook(evil, steepness(a)).every(Number.isFinite));
  }
  await views(check);
}
/** The real viewer, drawing into a texture instead of a page. */
async function views(check: Check) {
  const W = 176, H = 160, g = globalThis as any; Object.defineProperty(g, 'navigator', { value: { gpu: g.__gpu }, configurable: true }); g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0); g.devicePixelRatio = 1; g.__gpu.getPreferredCanvasFormat ??= () => 'rgba8unorm';
  let dev!: GPUDevice, tex!: GPUTexture; const canvas = { clientWidth: W, clientHeight: H, width: 0, height: 0, getContext: () => ({ configure: (c: any) => { dev = c.device; tex = dev.createTexture({ size: [W, H], format: c.format, usage: 0x11 }); }, getCurrentTexture: () => tex }) };
  const v = new Viewer(canvas as any), errs: string[] = []; v.onError = e => errs.push(e); await v.init(); v.opt.res = 96; const P = v as any, wait = async (f: () => boolean, s = 20) => { const t = Date.now(); while (!f()) { if (Date.now() - t > s * 1000) throw new Error('the viewer never settled'); await new Promise(r => setTimeout(r, 4)); } };
  const doc: Doc = normalise(PRESETS.find(p => p.name === 'Vase')!.make()); v.setDoc(doc); await wait(() => v.info()?.exact === true && !P.job && P.done === P.want); v.cam.target = [0, 0, 70];
  const shot = async () => { const r = dev.createBuffer({ size: 768 * H, usage: 9 }), en = dev.createCommandEncoder(); en.copyTextureToBuffer({ texture: tex }, { buffer: r, bytesPerRow: 768 }, [W, H]); dev.queue.submit([en.finish()]); await r.mapAsync(1); const a = new Uint8Array(r.getMappedRange()), o: number[] = []; for (let y = 30; y < H - 40; y++) for (let x = 60; x < W - 60; x++) for (let c = 0; c < 3; c++) o.push(a[y * 768 + x * 4 + c]); r.destroy(); return o; };
  const diff = (a: number[], b: number[]) => a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / a.length, mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length, still = async () => { v.touch(); P.movedAt = -1e9; P.editedAt = -1e9; P.reset(); await wait(() => P.n >= 16); return shot(); };
  const pics: [string, number[]][] = []; let gap = 0, at = ''; const dull: string[] = [];
  for (const m of MATERIALS) { doc.look.mat = structuredClone(m); v.touch(); P.dirty = true; P.scale = 1; P.movedAt = performance.now() + 1e6; P.n = 0; await wait(() => !P.dirty); const mv = await shot(), st = await still(), M = mean(st), d = Math.abs(mean(mv) - M); pics.push([m.name, st]); if (d > gap) { gap = d; at = m.name; } if (M < 12 || M > 248 || Math.max(...st) - Math.min(...st) < 25) dull.push(`${m.name} ${M.toFixed(0)}`); }
  let close = 1e9, pair = ''; pics.forEach(([a, x], i) => pics.slice(i + 1).forEach(([b, y]) => { const d = diff(x, y); if (d < close) { close = d; pair = `${a} and ${b}`; } }));
  check('every material draws, and none look alike', !errs.length && !dull.length && close > 4, errs[0] ?? (dull.join(', ') || `${pics.length} materials, closest pair ${pair}, ${close.toFixed(1)} of 255 apart`)); check('moving and still pictures are equally bright', gap < 14, `${gap.toFixed(1)} of 255 at ${at}`);
  doc.look.mat = structuredClone(MATERIALS.find(m => m.name === 'Chrome')!); const envs: number[][] = []; for (const e of ENVS) { doc.look.env = e.id; envs.push(await still()); } doc.look.env = 'studio'; doc.look.turn = 90; const turned = await still(); doc.look.turn = 0; v.opt.cut = 1; await still(); v.opt.cut = 0; v.opt.tint = true; const tA = await still(); doc.look.mat = structuredClone(MATERIALS[0]); const tB = await still(); v.opt.tint = false;
  let ec = 1e9; envs.forEach((a, i) => envs.slice(i + 1).forEach(b => ec = Math.min(ec, diff(a, b)))); check('surroundings and turning them change the reflections', !errs.length && ec > 8 && diff(envs[0], turned) > 8, errs[0] ?? `least change ${ec.toFixed(1)}, turned ${diff(envs[0], turned).toFixed(1)} of 255`); check('field colours ignore the material', diff(tA, tB) < 1, diff(tA, tB).toFixed(2));
  { // a field so steep that its measures run far past what tanh takes on some GPUs: no black pixels, no holes, and nothing left behind in the picture
    const hard: Doc = normalise(structuredClone(doc)); hard.look = lookDefaults(); Object.assign(hard.kernel, { profile: 'square' }); Object.assign(hard.apply, { mode: 'relief', auto: false, level: doc.apply.level, range: .002, contrast: 3, amp: 2 });
    const black = (a: number[]) => { let n = 0; for (let i = 0; i < a.length; i += 3) n += +(a[i] + a[i + 1] + a[i + 2] < 6); return n; }, pts = dirs(4000).map(d => [d[0] * 34, d[1] * 34, 70 + d[2] * 68]), holes: string[] = [];
    for (const shape of ['smooth', 'ridge', 'terrace', 'lines'] as const) { hard.apply.shape = shape; const o = await evalAt(dev, hard, pts, 'solid(p)'), A = await evalAt(dev, hard, pts, 'cad(p).x'), n = o.filter((q, i) => !Number.isFinite(q) || Math.abs(q - A[i]) > 2.1 && q > A[i]).length; if (n) holes.push(`${shape} ${n}`); }
    check('very steep fields keep a sound shape', !holes.length, holes.join(', ') || '4 relief shapes, 4000 points each');
    hard.apply.shape = 'smooth'; v.setDoc(hard, false); await wait(() => v.info()?.exact === true && !P.job && P.done === P.want); const n1 = black(await still());
    for (const t of [P.acc, P.fast]) { const m = dev.createShaderModule({ code: '@group(0) @binding(0) var<uniform> z: f32; @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0); } @fragment fn fs() -> @location(0) vec4f { return vec4f(bitcast<f32>(bitcast<u32>(z) | 0x7fc00000u)); }' }), p = dev.createRenderPipeline({ layout: 'auto', vertex: { module: m }, fragment: { module: m, targets: [{ format: 'rgba16float' }] } }), en = dev.createCommandEncoder(), r = en.beginRenderPass({ colorAttachments: [{ view: t.createView(), loadOp: 'load', storeOp: 'store' }] }); r.setPipeline(p); r.setBindGroup(0, dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: dev.createBuffer({ size: 16, usage: 0x40 }) } }] })); r.draw(3); r.end(); dev.queue.submit([en.finish()]); }
    const n2 = black(await still()); check('no black pixels, and a bad frame leaves no trace', !n1 && !n2 && !errs.length, errs[0] ?? `${n1} black, ${n2} after a spoilt picture`);
  }
}
