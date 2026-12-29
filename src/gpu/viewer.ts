/**
 * Live preview. The solid is sampled into a 3D texture (cheap to march, reused while the camera moves); each pixel then
 * lands on the exact surface with a few evaluations of the real function, so the voxels never show.
 * While something is being dragged the texture is as fine as fits in a frame; at rest it refines and the picture accumulates.
 */
import type { Doc, V3 } from '../core/doc.ts';
import { compile, U_VEC4, type Scene } from '../core/scene.ts';
import { EXTENT, FILL, FIT, STATS, OCC, RAY, BLIT, MESH, BRICK, VIEW_FLOATS } from './shaders.ts';
import { bakeEnv } from './env.ts';
import { steepness } from '../core/fields.ts';
import { LOOK_VEC4, packLook, lookDefaults, type Env } from '../core/look.ts';
import { gaugeRows, REACH, TOUCH, type Fit } from '../core/measure.ts';
import { Camera, invert4 } from './camera.ts';
import type { Mesh } from '../mesh/mesher.ts';

interface Bundle { fit?: Promise<GPUComputePipeline>; fill?: GPUComputePipeline; stats?: GPUComputePipeline; ray?: GPURenderPipeline; ready: Promise<void>; used: number }
interface Slot { u: GPUBuffer; tex?: GPUTexture; occ?: GPUBuffer; cap: V3; dim: V3; lo: V3; h: number; bundle?: Bundle; scene?: Scene }
export interface FieldStats { level: number; range: number; min: number; max: number; hist: number[] }
export interface ViewOptions { tint: boolean; ground: boolean; cut: 0 | 1 | 2 | 3; cutAt: number; cutFlip: boolean; res: number; wire: boolean; showMesh: boolean }

const STATS_N = 28, SAMPLES = 72, FILL_BYTES = 1 << 25;

export class Viewer {
  cam = new Camera(); opt: ViewOptions = { tint: false, ground: true, cut: 0, cutAt: .5, cutFlip: false, res: 256, wire: false, showMesh: false };
  onStats: (s: FieldStats) => void = () => {}; onInfo: (s: string) => void = () => {}; onFit: (f: Fit | null) => void = () => {}; onSize: () => void = () => {}; onFrame: () => void = () => {}; onError: (e: string) => void = () => {};
  scene?: Scene; bounds: { lo: V3; hi: V3 } = { lo: [0, 0, 0], hi: [1, 1, 1] };
  private dev!: GPUDevice; private ctx!: GPUCanvasContext; private fmt!: GPUTextureFormat;
  private bundles = new Map<string, Bundle>(); private slots!: [Slot, Slot]; private front = 0; private shown = false;
  private gu!: GPUBuffer; private fb!: GPUBuffer; private su!: GPUBuffer; private sb!: GPUBuffer; private sr!: GPUBuffer; private du!: GPUBuffer; private view!: GPUBuffer; private bu!: GPUBuffer; private wu!: GPUBuffer; private lu!: GPUBuffer; private cube?: { env: Env; t: GPUTexture; v: GPUTextureView };
  private occP!: GPUComputePipeline; private plainRay!: GPURenderPipeline; private blitP!: GPURenderPipeline; private meshP!: GPURenderPipeline; private bgP!: GPURenderPipeline; private smp!: GPUSampler;
  private acc?: GPUTexture; private fast?: GPUTexture; private msaa?: GPUTexture; private depth?: GPUTexture; private W = 0; private H = 0;
  private n = 0; private tile = 0; private tiles = 1; private tileExact = false; private haveAcc = false; private dirty = true; private movedAt = -1e9; private editedAt = -1e9; private scale = .75;
  private doc!: Doc; private want = 0; private done = -1; private running = false; private job?: { slot: Slot; z: number; n: number; gen: number; res: number }; private filledRes = 0; private filledGen = -1;
  private nsFill = 1.5; private msRay = 8; private ts?: { q: GPUQuerySet; r: GPUBuffer; m: GPUBuffer; busy: boolean };
  private extP?: GPUComputePipeline; private ext?: { gen: number; size: V3 };
  private fitKey = ''; private fitAt = 0; private fitFine = false; private fitting = false; private fitB?: GPUBuffer[];
  private mesh?: { p: GPUBuffer; i: GPUBuffer; n: number }; private thumbs: ((c: HTMLCanvasElement) => void)[] = []; private canvas: HTMLCanvasElement;
  constructor(canvas: HTMLCanvasElement) { this.canvas = canvas; }

  async init() {
    if (!navigator.gpu) throw new Error('This browser has no WebGPU. Use a current Chrome, Edge or Safari.');
    const ad = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }); if (!ad) throw new Error('No GPU adapter available.');
    const ts = ad.features.has('timestamp-query');
    const d = this.dev = await ad.requestDevice({ requiredFeatures: ts ? ['timestamp-query'] : [], requiredLimits: { maxBufferSize: ad.limits.maxBufferSize, maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize } });
    d.addEventListener('uncapturederror', e => { console.error(e.error.message); this.onError(e.error.message.slice(0, 300)); });
    d.lost.then(i => { if (i.reason !== 'destroyed') this.onError('The GPU was reset. Reload the page to continue; your work is saved.'); });
    this.ctx = this.canvas.getContext('webgpu')!; this.fmt = navigator.gpu.getPreferredCanvasFormat(); this.ctx.configure({ device: d, format: this.fmt, alphaMode: 'opaque' });
    const B = GPUBufferUsage, b = (size: number, usage: number) => d.createBuffer({ size, usage }), uni = (n: number) => b(n, B.UNIFORM | B.COPY_DST);
    this.gu = uni(48); this.su = uni(32); this.du = uni(16); this.view = uni(VIEW_FLOATS * 4); this.bu = uni(16); this.wu = uni(16); this.lu = uni(LOOK_VEC4 * 16);
    this.fb = b(FILL_BYTES, B.STORAGE | B.COPY_SRC); this.sb = b(STATS_N ** 3 * 4, B.STORAGE | B.COPY_SRC); this.sr = b(STATS_N ** 3 * 4, B.MAP_READ | B.COPY_DST);
    const slot = (): Slot => ({ u: uni(U_VEC4 * 16), cap: [0, 0, 0], dim: [1, 1, 1], lo: [0, 0, 0], h: 1 }); this.slots = [slot(), slot()];
    this.smp = d.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
    if (ts) this.ts = { q: d.createQuerySet({ type: 'timestamp', count: 4 }), r: b(32, B.QUERY_RESOLVE | B.COPY_SRC), m: b(32, B.MAP_READ | B.COPY_DST), busy: false };
    const mod = (code: string) => d.createShaderModule({ code }), blit = mod(BLIT), mesh = mod(MESH), t = [{ format: this.fmt }];
    this.occP = d.createComputePipeline({ layout: 'auto', compute: { module: mod(OCC) } }); this.plainRay = this.rayPipe(RAY(null), false) as GPURenderPipeline;
    this.blitP = d.createRenderPipeline({ layout: 'auto', vertex: { module: blit }, fragment: { module: blit, targets: t } });
    const ds = (w: boolean): GPUDepthStencilState => ({ format: 'depth32float', depthWriteEnabled: w, depthCompare: w ? 'less' : 'always' });
    this.meshP = d.createRenderPipeline({ layout: 'auto', vertex: { module: mesh, entryPoint: 'vs' }, fragment: { module: mesh, entryPoint: 'fs', targets: t }, depthStencil: ds(true), multisample: { count: 4 } });
    this.bgP = d.createRenderPipeline({ layout: 'auto', vertex: { module: mesh, entryPoint: 'bvs' }, fragment: { module: mesh, entryPoint: 'bfs', targets: t }, depthStencil: ds(false), multisample: { count: 4 } });
    const loop = () => { requestAnimationFrame(loop); this.frame(); }; requestAnimationFrame(loop);
  }
  private rayPipe(code: string, async: boolean) {
    const m = this.dev.createShaderModule({ code }), blend = { srcFactor: 'constant', dstFactor: 'one-minus-constant' } as const;
    const p: GPURenderPipelineDescriptor = { layout: 'auto', vertex: { module: m }, fragment: { module: m, targets: [{ format: 'rgba16float', blend: { color: blend, alpha: blend } }] } };
    return async ? this.dev.createRenderPipelineAsync(p) : this.dev.createRenderPipeline(p);
  }
  private bundle(s: Scene): Bundle {
    let b = this.bundles.get(s.wgsl);
    if (!b) {
      const c = (code: string) => this.dev.createComputePipelineAsync({ layout: 'auto', compute: { module: this.dev.createShaderModule({ code }) } }), nb: Bundle = { used: 0, ready: Promise.resolve() }; b = nb;
      nb.ready = Promise.all([c(FILL(s)), c(STATS(s))]).then(([f, t]) => { nb.fill = f; nb.stats = t;
        (this.rayPipe(RAY(s), true) as Promise<GPURenderPipeline>).then(r => { nb.ray = r; this.reset(); }, e => this.onError(String(e.message ?? e))); });
      this.bundles.set(s.wgsl, nb);
      if (this.bundles.size > 24) { const old = [...this.bundles].sort((a, z) => a[1].used - z[1].used)[0]; this.bundles.delete(old[0]); }
    }
    b.used = performance.now(); return b;
  }

  /** The document changed. Cheap to call on every slider event; only the latest version is ever computed. */
  setDoc(doc: Doc, live = true) { this.doc = doc; this.want++; if (live) this.editedAt = performance.now(); this.pump(); }
  touch() { this.movedAt = performance.now(); this.reset(); }
  reset() { this.n = 0; this.tile = 0; this.haveAcc = false; this.dirty = true; }
  /** The level and range in the document belong to the field in it. Not so for a moment after a change, longest when a new shader has to compile. */
  get levelled() { return this.done === this.want; }
  get busy() { return this.done !== this.want || !!this.job || (this.shown && this.filledRes < this.opt.res); }

  private async pump() {
    if (this.running) return; this.running = true;
    try {
      while (this.done !== this.want) {
        const gen = this.want, doc = this.doc; let s = compile(doc); const b = this.bundle(s);
        if (!b.fill) { this.onInfo('Compiling shader…'); await b.ready; if (gen !== this.want) continue; }
        // field statistics inside the shape: they place the level when it is automatic, and draw the histogram
        this.dev.queue.writeBuffer(this.su, 0, new Float32Array([...s.lo, 0, ...s.hi, 0])); this.dev.queue.writeBuffer(this.su, 28, new Uint32Array([STATS_N]));
        const u = this.dev.createBuffer({ size: U_VEC4 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); this.dev.queue.writeBuffer(u, 0, s.uniforms as Float32Array<ArrayBuffer>);
        const en = this.dev.createCommandEncoder(), p = en.beginComputePass(); p.setPipeline(b.stats!); p.setBindGroup(0, this.bind(b.stats!, [u, this.su, this.sb])); p.dispatchWorkgroups(STATS_N / 4, STATS_N / 4, STATS_N / 4); p.end();
        en.copyBufferToBuffer(this.sb, 0, this.sr, 0, this.sr.size); this.dev.queue.submit([en.finish()]);
        await this.sr.mapAsync(GPUMapMode.READ); const v = new Float32Array(this.sr.getMappedRange()).filter(x => x > -1e8).sort(); this.sr.unmap(); u.destroy();
        if (v.length > 8) {
          const q = (t: number) => { const x = Math.min(1, Math.max(0, t)) * (v.length - 1), i = Math.floor(x); return v[i] + (v[Math.min(i + 1, v.length - 1)] - v[i]) * (x - i); };
          const min = q(.003), max = q(.997), a = doc.apply; if (a.auto) { a.level = q(a.q); a.range = Math.max(1e-5, (q(.9) - q(.1)) / 2); s = compile(doc); }
          const hist = new Array(64).fill(0); for (const x of v) { const i = Math.floor((x - min) / (max - min || 1) * 64); if (i >= 0 && i < 64) hist[i]++; }
          this.onStats({ level: a.level, range: a.range, min, max, hist });
        }
        this.scene = s; this.done = gen; this.startFill(s, b, gen, performance.now() - this.editedAt < 150);
      }
    } catch (e: any) { this.done = this.want; this.onError(String(e.message ?? e)); }
    this.running = false; if (this.done !== this.want) this.pump();
  }
  private dims(s: Scene, res: number) { const L = Math.max(...s.hi.map((v, i) => v - s.lo[i])), h = L / (res - 4), dim = s.hi.map((v, i) => Math.ceil((v - s.lo[i]) / h) + 4) as V3; return { h, dim, lo: s.lo.map((v, i) => (v + s.hi[i]) / 2 - dim[i] * h / 2) as V3 }; }
  private startFill(s: Scene, b: Bundle, gen: number, live: boolean) {
    let res = this.opt.res; const cost = (r: number) => { const { dim } = this.dims(s, r); return dim[0] * dim[1] * dim[2] * this.nsFill * 1e-6; };
    if (live) while (res > 56 && cost(res) > 11) res = Math.round(res * .85);
    const slot = this.slots[1 - this.front], d = this.dims(s, res); Object.assign(slot, d); slot.bundle = b; slot.scene = s;
    const need = d.dim.map(v => Math.ceil(v / 16) * 16) as V3, vol = (v: V3) => v[0] * v[1] * v[2];
    if (!slot.tex || need.some((v, i) => v > slot.cap[i]) || vol(slot.cap) > 2.5 * vol(need)) {
      slot.tex?.destroy(); slot.occ?.destroy(); slot.cap = need; slot.tex = this.dev.createTexture({ size: need, dimension: '3d', format: 'r16float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      slot.occ = this.dev.createBuffer({ size: Math.max(256, vol(need.map(v => Math.ceil(v / BRICK)) as V3) * 4), usage: GPUBufferUsage.STORAGE });
    }
    this.dev.queue.writeBuffer(slot.u, 0, s.uniforms as Float32Array<ArrayBuffer>);
    this.job = { slot, z: 0, n: d.dim[2], gen, res };
  }
  private bind(p: GPUComputePipeline | GPURenderPipeline, r: (GPUBuffer | GPUTexture | GPUTextureView | GPUSampler)[], first = 0) {
    return this.dev.createBindGroup({ layout: p.getBindGroupLayout(0), entries: r.map((x, i) => ({ binding: i + first, resource: x instanceof GPUBuffer ? { buffer: x } : x instanceof GPUTexture ? x.createView() : x })) });
  }
  private stepFill() {
    const j = this.job!, { slot } = j, [nx, ny] = slot.dim, row = Math.ceil(nx * 2 / 256) * 64, per = nx * ny, live = performance.now() - this.editedAt < 150;
    const m = Math.min(j.n - j.z, Math.floor(FILL_BYTES / (row * ny * 4)), Math.max(4, live && j.z === 0 ? 4096 : Math.floor(10 / (per * this.nsFill * 1e-6))));
    const g = new ArrayBuffer(48); new Float32Array(g, 0, 4).set([...slot.lo, slot.h]); new Uint32Array(g, 16).set([nx, ny, j.n, j.z, row]);
    this.dev.queue.writeBuffer(this.gu, 0, g);
    const en = this.dev.createCommandEncoder(), t = this.ts && !this.ts.busy ? this.ts : undefined;
    const p = en.beginComputePass(t ? { timestampWrites: { querySet: t.q, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {}); p.setPipeline(slot.bundle!.fill!); p.setBindGroup(0, this.bind(slot.bundle!.fill!, [slot.u, this.gu, this.fb]));
    p.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(ny / 8), Math.ceil(m / 4)); p.end();
    en.copyBufferToTexture({ buffer: this.fb, bytesPerRow: row * 4, rowsPerImage: ny }, { texture: slot.tex!, origin: [0, 0, j.z] }, [nx, ny, m]);
    j.z += m; const last = j.z >= j.n;
    if (last) { this.dev.queue.writeBuffer(this.du, 0, new Uint32Array([...slot.dim, 0])); const o = en.beginComputePass(); o.setPipeline(this.occP); o.setBindGroup(0, this.bind(this.occP, [slot.tex!, slot.occ!, this.du])); o.dispatchWorkgroups(...(slot.dim.map(v => Math.ceil(Math.ceil(v / BRICK) / 4)) as V3)); o.end(); }
    this.time(en, t, 0, ms => { this.nsFill = this.nsFill * .5 + .5 * Math.max(.02, ms * 1e6 / (per * m)); });
    if (last) { this.job = undefined; this.front = 1 - this.front; this.shown = true; this.filledRes = j.res; this.filledGen = j.gen; this.bounds = { lo: slot.scene!.lo, hi: slot.scene!.hi }; this.reset(); if (j.res === this.opt.res) this.findSize(slot, j.gen).catch(e => console.warn(e)); }
  }
  /** The size of the piece itself, without the slack the CAD outline has around a field. Null until the preview has settled. */
  get size(): V3 | null { return this.ext?.gen === this.want ? this.ext.size : null; }
  private async findSize(slot: Slot, gen: number) {
    const d = this.dev, B = GPUBufferUsage, h = slot.h, o = d.createBuffer({ size: 24, usage: B.STORAGE | B.COPY_SRC | B.COPY_DST }), r = d.createBuffer({ size: 24, usage: B.MAP_READ | B.COPY_DST }), p = this.extP ??= d.createComputePipeline({ layout: 'auto', compute: { module: d.createShaderModule({ code: EXTENT }) } });
    d.queue.writeBuffer(o, 0, new Int32Array([1e9, 1e9, 1e9, -1e9, -1e9, -1e9])); const en = d.createCommandEncoder(), c = en.beginComputePass(); c.setPipeline(p); c.setBindGroup(0, this.bind(p, [slot.tex!, o, this.du])); c.dispatchWorkgroups(...(slot.dim.map(v => Math.ceil(v / 4)) as V3)); c.end(); en.copyBufferToBuffer(o, 0, r, 0, 24); d.queue.submit([en.finish()]);
    await r.mapAsync(GPUMapMode.READ); const v = [...new Int32Array(r.getMappedRange())]; o.destroy(); r.destroy(); if (v[0] < 1e9) { this.ext = { gen, size: [0, 1, 2].map(i => (v[i + 3] - v[i]) / 256 * h) as V3 }; this.onSize(); }
  }
  private time(en: GPUCommandEncoder, t: Viewer['ts'], at: number, f: (ms: number) => void) {
    if (!t) { this.dev.queue.submit([en.finish()]); return; }
    en.resolveQuerySet(t.q, at, 2, t.r, 0); en.copyBufferToBuffer(t.r, 0, t.m, 0, 16); this.dev.queue.submit([en.finish()]); t.busy = true;
    t.m.mapAsync(GPUMapMode.READ, 0, 16).then(() => { const v = new BigInt64Array(t.m.getMappedRange(0, 16)); const ms = Number(v[1] - v[0]) / 1e6; t.m.unmap(); t.busy = false; if (ms > 0 && ms < 5000) f(ms); }, () => {});
  }

  /** Keeps the fit check up to date: a quick look while things move, a careful one once they rest. */
  private stepFit(now: number) {
    const m = this.doc?.measure; if (!m?.on) { if (this.fitKey) { this.fitKey = ''; this.onFit(null); } return; }
    if (this.fitting || !this.scene || this.done !== this.want || this.thumbs.length) return;
    const k = JSON.stringify([this.done, m, this.doc.scale]), fresh = k !== this.fitKey; if (fresh) { this.fitKey = k; this.fitAt = now; this.fitFine = false; } else if (this.fitFine || now - this.fitAt < 200) return; else this.fitFine = true;
    const ms = fresh ? 4 : 60, n = Math.max(3e4, Math.min(fresh ? 4e5 : 3e6, ms * 1e6 / this.nsFill)); this.fitting = true;
    this.checkFit(n).then(f => { if (this.doc?.measure?.on) this.onFit(f); }, e => this.onError(String(e.message ?? e))).finally(() => { this.fitting = false; });
  }
  /** Compare the measuring body with the exact solid, using about n samples. */
  async checkFit(n: number): Promise<Fit> {
    const s = this.scene!, k = this.doc.scale, g = gaugeRows(this.doc.measure!, k), b = this.bundle(s), B = GPUBufferUsage, d = this.dev;
    b.fit ??= d.createComputePipelineAsync({ layout: 'auto', compute: { module: d.createShaderModule({ code: FIT(s) }) } }); const p = await b.fit;
    const [su, fu, out, rd] = this.fitB ??= [d.createBuffer({ size: U_VEC4 * 16, usage: B.UNIFORM | B.COPY_DST }), d.createBuffer({ size: 96, usage: B.UNIFORM | B.COPY_DST }), d.createBuffer({ size: 20, usage: B.STORAGE | B.COPY_SRC | B.COPY_DST }), d.createBuffer({ size: 20, usage: B.MAP_READ | B.COPY_DST })];
    const span = g.slice(12, 15).map(v => 2 * (v + REACH / k)), step = Math.cbrt(span[0] * span[1] * span[2] / n), dim = span.map(v => Math.ceil(v / step)), u = new ArrayBuffer(96); new Float32Array(u).set([...g, step, TOUCH / k]); new Uint32Array(u).set(dim, 20);
    d.queue.writeBuffer(su, 0, s.uniforms as Float32Array<ArrayBuffer>); d.queue.writeBuffer(fu, 0, u); d.queue.writeBuffer(out, 0, new Int32Array([1e9, 1e9, 1e9, 1e9, 0]));
    const en = d.createCommandEncoder(), c = en.beginComputePass(); c.setPipeline(p); c.setBindGroup(0, this.bind(p, [su, fu, out])); c.dispatchWorkgroups(...(dim.map(v => Math.ceil(v / 4)) as V3)); c.end(); en.copyBufferToBuffer(out, 0, rd, 0, 20); d.queue.submit([en.finish()]);
    await rd.mapAsync(GPUMapMode.READ); const r = [...new Int32Array(rd.getMappedRange())]; rd.unmap();
    const mm = (v: number) => v * k / 1000, near = (v: number) => v < 1e9 && mm(v) < REACH ? Math.max(0, mm(v)) : null, hit = r[0] < 1e9 && mm(r[0]) < -TOUCH;
    return { hit, near: near(r[0]), deep: hit ? -mm(r[0]) : 0, volume: r[4] * (step * k) ** 3 / 1000, side: near(r[1]), above: near(r[2]), below: near(r[3]) };
  }

  private resize() {
    const dpr = Math.min(2, devicePixelRatio || 1), W = Math.max(8, Math.round(this.canvas.clientWidth * dpr)), H = Math.max(8, Math.round(this.canvas.clientHeight * dpr));
    if (W === this.W && H === this.H) return; this.W = this.canvas.width = W; this.H = this.canvas.height = H;
    for (const t of [this.acc, this.fast, this.msaa, this.depth]) t?.destroy(); const R = GPUTextureUsage.RENDER_ATTACHMENT, d = this.dev;
    const mk = () => d.createTexture({ size: [W, H], format: 'rgba16float', usage: R | GPUTextureUsage.TEXTURE_BINDING }); this.acc = mk(); this.fast = mk();
    this.msaa = d.createTexture({ size: [W, H], format: this.fmt, sampleCount: 4, usage: R }); this.depth = d.createTexture({ size: [W, H], format: 'depth32float', sampleCount: 4, usage: R }); this.reset();
  }
  vp() { return this.cam.viewProj(this.W / this.H); }
  private writeView(w: number, h: number, moving: boolean, exact: boolean) {
    const s = this.slots[this.front], o = this.opt, vp = this.vp(), v = new Float32Array(VIEW_FLOATS), { lo, hi } = this.bounds, ax = o.cut - 1, sg = o.cutFlip ? -1 : 1, hal = (b: number) => { let f = 1, r = 0, i = this.n + 1; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r - .5; };
    v.set(invert4(vp), 0); v.set(vp, 16); v.set([...this.cam.eye(), this.n % 128], 32); v.set([...s.lo, s.h], 36); v.set([...s.lo.map((c, i) => c + s.h * s.dim[i]), lo[2]], 40);
    v.set([w, h, this.n ? hal(2) : 0, this.n ? hal(3) : 0], 44); const k = this.doc?.scale ?? 1; v.set([k, TOUCH / k, 0, +(o.cut > 0)], 48);
    if (this.doc?.measure?.on && !this.thumbs.length) v.set(gaugeRows(this.doc.measure, k), 68);   // project pictures show the piece alone
    if (o.cut) { const at = lo[ax] + (hi[ax] - lo[ax]) * o.cutAt; v[52 + ax] = sg; v[55] = sg * at; }
    v.set([+o.tint, +moving, +o.ground, +exact], 56); v.set([(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2, Math.hypot(...lo.map((c, i) => hi[i] - c)) / 2], 60); v.set([...s.dim, this.doc?.map.unit ?? 1], 64);
    this.dev.queue.writeBuffer(this.view, 0, v); const l = this.doc?.look ?? lookDefaults(); if (this.doc) this.dev.queue.writeBuffer(this.lu, 0, packLook(l, steepness(this.doc)));
    if (this.cube?.env !== l.env) { this.cube?.t.destroy(); const t = bakeEnv(this.dev, l.env); this.cube = { env: l.env, t, v: t.createView({ dimension: 'cube' }) }; }
  }
  private frame() {
    if (!this.dev) return; this.resize(); const now = performance.now();
    this.stepFit(now); if (this.job) this.stepFill();
    else if (this.shown && this.scene && this.done === this.want && this.filledRes !== this.opt.res && now - this.editedAt > 160) { const f = this.slots[this.front]; this.startFill(this.scene, f.bundle!, this.done, false); }
    if (this.opt.showMesh && this.mesh) { if (this.dirty) { this.drawMesh(); this.dirty = false; this.finish(); } return; }
    if (!this.shown) return;
    const moving = now - this.movedAt < 160 || now - this.editedAt < 160 || !!this.job, slot = this.slots[this.front], exactP = slot.bundle?.ray;
    if (!moving && this.n >= SAMPLES && !this.dirty) return;
    if (moving) {
      if (!this.dirty) { if (this.job || now - Math.max(this.movedAt, this.editedAt) < 160) return; }
      // hold the frame rate by resolution first; the exact surface stays on unless the kernel is very heavy
      const target = 9; if (this.msRay > target * 1.3) this.scale = Math.max(.3, this.scale * .9); else if (this.msRay < target * .7) this.scale = Math.min(1, this.scale * 1.06);
      const w = Math.round(this.W * this.scale), h = Math.round(this.H * this.scale), exact = !!exactP && this.nsFill < 25; this.n = 0; this.writeView(w, h, true, exact);
      this.ray(exact ? exactP! : this.plainRay, exact, this.fast!, w, h, 1, 0, 1); this.dirty = false; this.blit(this.fast!, w, h);
    } else {
      this.dirty = false; const px = this.W * this.H, est = this.msRay / Math.max(.05, this.scale ** 2), ex = !!exactP && est < 2500; void px;
      // the strip count is fixed for a whole picture: the timing it comes from changes while the strips are being drawn
      if (this.tile === 0) { this.tiles = Math.max(1, Math.min(24, Math.ceil(est / 22))); this.tileExact = ex; this.writeView(this.W, this.H, false, ex); }
      const K = this.tiles, exact = this.tileExact && !!exactP;
      this.ray(exact ? exactP! : this.plainRay, exact, this.acc!, this.W, this.H, 1 / (this.n + 1), this.tile, K);
      if (++this.tile >= K) { this.tile = 0; this.n++; this.haveAcc = true; if (this.n === 1) this.onFrame(); }
      if (this.haveAcc) this.blit(this.acc!, this.W, this.H); else return;
    }
    this.finish();
  }
  /** Adds one strip of one sample. A new picture starts from a cleared target: blending at full weight would still keep an old NaN. */
  private ray(p: GPURenderPipeline, exact: boolean, to: GPUTexture, w: number, h: number, k: number, tile: number, K: number) {
    const s = this.slots[this.front], en = this.dev.createCommandEncoder(), t = this.ts && !this.ts.busy ? this.ts : undefined;
    const r = en.beginRenderPass({ colorAttachments: [{ view: to.createView(), loadOp: k === 1 && tile === 0 ? 'clear' : 'load', storeOp: 'store' }], ...(t ? { timestampWrites: { querySet: t.q, beginningOfPassWriteIndex: 2, endOfPassWriteIndex: 3 } } : {}) });
    const rest = [this.view, s.tex!, this.smp, s.occ!, this.lu, this.cube!.v, this.smp]; r.setPipeline(p); r.setBindGroup(0, exact ? this.bind(p, [s.u, ...rest]) : this.bind(p, rest, 1)); r.setViewport(0, 0, w, h, 0, 1);
    const y0 = Math.floor(h * tile / K), y1 = Math.floor(h * (tile + 1) / K); r.setScissorRect(0, y0, w, Math.max(1, y1 - y0)); r.setBlendConstant([k, k, k, k]); r.draw(3); r.end();
    const area = (w * h) / (this.W * this.H) / K; this.time(en, t, 2, ms => { const full = ms / area; this.msRay = this.msRay * .5 + .5 * full * this.scale ** 2; });
  }
  private blit(from: GPUTexture, w: number, h: number) {
    this.dev.queue.writeBuffer(this.bu, 0, new Float32Array([w / this.W, h / this.H, .5 / this.W, .5 / this.H]));
    const en = this.dev.createCommandEncoder(), r = en.beginRenderPass({ colorAttachments: [{ view: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    r.setPipeline(this.blitP); r.setBindGroup(0, this.bind(this.blitP, [from, this.smp, this.bu])); r.draw(3); r.end(); this.dev.queue.submit([en.finish()]);
  }
  private drawMesh() {
    this.writeView(this.W, this.H, false, false); this.dev.queue.writeBuffer(this.wu, 0, new Float32Array([+this.opt.wire, 0, 0, 0]));
    const en = this.dev.createCommandEncoder(), r = en.beginRenderPass({ colorAttachments: [{ view: this.msaa!.createView(), resolveTarget: this.ctx.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'discard' }], depthStencilAttachment: { view: this.depth!.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' } });
    r.setPipeline(this.bgP); r.setBindGroup(0, this.dev.createBindGroup({ layout: this.bgP.getBindGroupLayout(0), entries: [{ binding: 4, resource: { buffer: this.lu } }] })); r.draw(3); r.setPipeline(this.meshP); r.setBindGroup(0, this.bind(this.meshP, [this.view, this.mesh!.p, this.mesh!.i, this.wu, this.lu, this.cube!.v, this.smp])); r.draw(this.mesh!.n); r.end(); this.dev.queue.submit([en.finish()]);
  }
  setMesh(m?: Mesh) {
    this.mesh?.p.destroy(); this.mesh?.i.destroy(); this.mesh = undefined; if (m) {
      const up = (a: Float32Array | Uint32Array) => { const b = this.dev.createBuffer({ size: Math.max(16, a.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); this.dev.queue.writeBuffer(b, 0, a.buffer as ArrayBuffer, a.byteOffset, a.byteLength); return b; };
      this.mesh = { p: up(m.pos), i: up(m.idx), n: m.idx.length }; } this.reset();
  }
  private finish() { if (this.thumbs.length && !this.job && this.done === this.want && (this.n >= 10 || this.opt.showMesh)) { for (const f of this.thumbs) f(this.canvas); this.thumbs = []; if (this.doc?.measure?.on) this.reset(); } }
  /** The picture area that holds the whole piece, as [x, y, width, height] in canvas pixels. It may reach past the edges. */
  private around(aspect: number) {
    const m = this.vp(), { lo, hi } = this.bounds; let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
    for (let i = 0; i < 8; i++) { const q = lo.map((v, k) => i >> k & 1 ? hi[k] : v), w = m[3] * q[0] + m[7] * q[1] + m[11] * q[2] + m[15], x = ((m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12]) / w * .5 + .5) * this.W, y = (.5 - (m[1] * q[0] + m[5] * q[1] + m[9] * q[2] + m[13]) / w * .5) * this.H; if (w <= 0) return null; a = Math.min(a, x); c = Math.max(c, x); b = Math.min(b, y); d = Math.max(d, y); }
    const h = Math.max(d - b, (c - a) / aspect) * 1.06, w = h * aspect; return [(a + c - w) / 2, (b + d - h) / 2, w, h];
  }
  /** A picture of the whole piece as it is seen now. Where it reaches past the view, the backdrop is carried on. */
  portrait(w = 400, h = 300): Promise<string> {
    return new Promise(res => { this.thumbs.push(c => { const r = this.around(w / h); if (!r) { res(''); return; } const o = document.createElement('canvas'), g = o.getContext('2d')!, k = w / r[2]; o.width = w; o.height = h; g.imageSmoothingQuality = 'high';
      const cl = (v: number, m: number) => Math.max(0, Math.min(m, v)), x0 = cl(r[0], c.width - 2), x1 = Math.max(x0 + 2, cl(r[0] + r[2], c.width)), y0 = cl(r[1], c.height - 2), y1 = Math.max(y0 + 2, cl(r[1] + r[3], c.height)), X0 = (x0 - r[0]) * k, X1 = (x1 - r[0]) * k, Y0 = (y0 - r[1]) * k, Y1 = (y1 - r[1]) * k;
      if (X0 > 0) g.drawImage(c, x0, y0, 2, y1 - y0, 0, Y0, X0 + 1, Y1 - Y0); if (X1 < w) g.drawImage(c, x1 - 2, y0, 2, y1 - y0, X1 - 1, Y0, w - X1 + 1, Y1 - Y0); g.drawImage(c, x0, y0, x1 - x0, y1 - y0, X0, Y0, X1 - X0, Y1 - Y0);
      const t = Math.ceil(Y0), e = Math.floor(Y1); if (t > 0) g.drawImage(o, 0, t + 1, w, 2, 0, 0, w, t + 1); if (e < h) g.drawImage(o, 0, e - 3, w, 2, 0, e - 1, w, h - e + 1); res(o.toDataURL('image/jpeg', .85)); }); this.reset(); });
  }
  /** A small picture of the current view, taken once the next picture has settled. */
  thumb(w = 176, h = 132): Promise<string> {
    return new Promise(res => { this.thumbs.push(c => { const o = document.createElement('canvas'); o.width = w; o.height = h; const k = Math.min(c.width / w, c.height / h); o.getContext('2d')!.drawImage(c, (c.width - w * k) / 2, (c.height - h * k) / 2, w * k, h * k, 0, 0, w, h); res(o.toDataURL('image/jpeg', .82)); }); this.reset(); });
  }
  info() { const s = this.slots?.[this.front]; return s?.tex ? { res: this.filledRes, voxel: s.h, samples: this.n, fillNs: this.nsFill, rayMs: this.msRay, exact: !!s.bundle?.ray, scale: this.scale } : null; }
}
