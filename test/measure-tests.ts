import { device } from './gpu.ts';
import { PRESETS, part } from '../src/core/presets.ts';
import { compile } from '../src/core/scene.ts';
import { normalise, type Doc, type Measure, type V3 } from '../src/core/doc.ts';
import { docKey } from '../src/core/store.ts';
import { newMeasure } from '../src/core/measure.ts';
import { rotRows } from '../src/core/cad.ts';
import { Viewer } from '../src/gpu/viewer.ts';
import { analyse, buildMesh, toSTL, weld } from '../src/mesh/mesher.ts';

type Check = (n: string, ok: boolean, info?: string) => void;
/** The viewer's own fit check on a document, without a page around it. */
async function checker(dev: GPUDevice) {
  const v = new Viewer({} as any) as any; v.dev = dev; return (doc: Doc, n = 3e6) => { v.scene = compile(doc); v.doc = doc; return v.checkFit(n) as ReturnType<Viewer['checkFit']>; };
}
export async function measureTests(check: Check) {
  const dev = await device(), fit = await checker(dev), box = (o: Partial<Measure> = {}): Measure => ({ on: true, type: 'cylinder', w: 40, d: 40, h: 50, pos: [0, 0, 5], rot: [0, 0, 0], ...o });
  const plain = (o: object, scale = 1): Doc => normalise({ parts: [part({ filTop: 0, filBot: 0, inFil: 0, ...o })], kernel: {}, apply: { mode: 'off' }, scale });
  { // bodies whose clearance is known: inside a plain cup, 60 wide with a wall of 5, a floor of 5 and 80 high
    const cup = { section: 'circle' as const, w: 60, h: 80, hollow: true, wall: 5, floor: 5 }, tray = { section: 'rect' as const, w: 90, d: 70, h: 40, corner: 0, hollow: true, wall: 5, floor: 5 }; let e = 0; const bad: string[] = [];
    const see = async (name: string, doc: Doc, m: Measure, want: { hit: boolean; side?: number | null; above?: number | null; below?: number | null; deep?: number; volume?: number }) => { doc.measure = m; const f = await fit(doc) as any; for (const [k, w] of Object.entries(want)) { const g = f[k], tol = k === 'volume' ? .06 * (w as number) : .06, off = typeof w === 'number' && typeof g === 'number' ? Math.abs(g - w) : g === w ? 0 : Infinity; if (k !== 'volume') e = Math.max(e, off); if (off > tol) bad.push(`${name}: ${k} ${g}, not ${w}`); } };
    await see('standing', plain(cup), box(), { hit: false, side: 5, below: 0, above: null });
    await see('raised and off centre', plain(cup), box({ pos: [2, 1, 9] }), { hit: false, side: 5 - Math.hypot(2, 1), below: 4 });
    await see('too wide', plain(cup), box({ w: 54 }), { hit: true, deep: 2, volume: Math.PI * (27 ** 2 - 25 ** 2) * 50 / 1000 });
    await see('through the floor', plain(cup), box({ pos: [0, 0, 2] }), { hit: true, deep: 3, volume: Math.PI * 400 * 3 / 1000 });
    await see('box in a tray', plain(tray), box({ type: 'box', w: 70, d: 50, h: 20 }), { hit: false, side: 5, below: 0 });
    await see('box, turned a quarter', plain(tray), box({ type: 'box', w: 50, d: 70, h: 20, rot: [0, 0, 90] }), { hit: false, side: 5, below: 0 });
    const a = 20 * Math.PI / 180; await see('box, turned a little', plain(tray), box({ type: 'box', w: 40, d: 30, h: 20, pos: [0, 0, 8], rot: [0, 0, 20] }), { hit: false, below: 3, side: 30 - (20 * Math.sin(a) + 15 * Math.cos(a)) });
    await see('lying down', plain(tray), box({ w: 20, h: 60, pos: [-30, 0, 17], rot: [0, 90, 0] }), { hit: false, side: 2, below: 10, above: 10 });
    await see('nowhere near', plain(cup), box({ pos: [200, 0, 0] }), { hit: false, side: null, above: null, below: null });
    await see('piece twice the size', plain(cup, 2), box({ w: 80, h: 100 }), { hit: false, side: 10, below: 0, above: null });
    await see('piece half the size', plain(cup, .5), box({ w: 20, h: 30 }), { hit: false, side: 2.5, below: 0 });
    await see('same body, half the piece', plain(cup, .5), box(), { hit: true, volume: 0 + Math.PI * (15 ** 2 - 12.5 ** 2) * 37.5 / 1000 });
    check('the fit check agrees with known clearances', !bad.length, bad.join('; ') || `12 cases, off by at most ${e.toFixed(3)} mm`);
  }
  { // on a real field: against the finished mesh, whose vertices all lie on the surface
    const doc = PRESETS.find(p => p.name === 'Cup')!.make(), h = .4, m = await buildMesh(dev, doc, { cell: h, relax: 0, pieces: 'all', tolerance: 0 }); const bad: string[] = []; let e = 0;
    const by = (g: Measure) => { const R = rotRows(g.rot), c = g.pos.map((v, i) => v + R[i][2] * g.h / 2); let all = 1e9; for (let i = 0; i < m.pos.length; i += 3) { const d = c.map((v, k) => m.pos[i + k] - v), q = [0, 1, 2].map(j => R[0][j] * d[0] + R[1][j] * d[1] + R[2][j] * d[2]), a = Math.hypot(q[0], q[1]) - g.w / 2, b = Math.abs(q[2]) - g.h / 2; all = Math.min(all, Math.hypot(Math.max(a, 0), Math.max(b, 0)) + Math.min(Math.max(a, b), 0)); } return all; };
    for (const [pos, rot, w, hh] of [[[62, 0, 20], [0, 0, 0], 12, 40], [[-58, 10, 30], [0, 20, 0], 20, 40], [[0, -60, 10], [15, 0, 40], 18, 50], [[45, 45, 45], [40, 30, 0], 22, 22]] as [V3, V3, number, number][]) { const g = box({ pos, rot, w, h: hh }); doc.measure = g; const f = await fit(doc), want = by(g), got = f.hit ? -f.deep : f.near ?? 99; if (f.hit === want < -.05) { const off = f.hit ? Math.max(0, got - want) : Math.abs(got - want); e = Math.max(e, off); if (off > .1) /* an overlap can be deeper inside the material than any vertex */ bad.push(`${got.toFixed(2)}, mesh says ${want.toFixed(2)}`); } else bad.push(`hit ${f.hit}, mesh says ${want.toFixed(2)}`); }
    check('and with the finished mesh of a textured cup', !bad.length, bad.join('; ') || `off by at most ${e.toFixed(2)} mm`);
    // the export scale multiplies the file and nothing else
    const want = analyse(m.pos, m.idx), wrong: string[] = []; for (const k of [.05, .3337, 1, 2.54, 17.3]) { const b = toSTL(m.pos, m.idx, 'x', k), dv = new DataView(b.buffer), n = dv.getUint32(80, true), sp = new Float32Array(n * 9); for (let i = 0; i < n; i++) for (let j = 0; j < 9; j++) sp[i * 9 + j] = dv.getFloat32(84 + i * 50 + 12 + j * 4, true); const g = analyse(sp, weld(sp)); if (n !== m.idx.length / 3 || g.bad.size || g.size.some((v, i) => Math.abs(v / want.size[i] / k - 1) > 1e-5) || Math.abs(g.volume / want.volume / k ** 3 - 1) > 1e-4) wrong.push(`×${k}: ${g.bad.size} bad`); }
    check('scaled files stay watertight and in proportion', !wrong.length, wrong.join(', ') || `×0.05 to ×17.3, ${(m.idx.length / 3).toLocaleString('en')} triangles`);
  }
  { // the size shown before a mesh exists, against the mesh
    const g = globalThis as any; Object.defineProperty(g, 'navigator', { value: { gpu: g.__gpu }, configurable: true }); g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0); g.devicePixelRatio = 1; g.__gpu.getPreferredCanvasFormat ??= () => 'rgba8unorm'; let tex: GPUTexture;
    const v = new Viewer({ clientWidth: 32, clientHeight: 32, getContext: () => ({ configure: (c: any) => { tex = c.device.createTexture({ size: [32, 32], format: c.format, usage: 0x10 }); }, getCurrentTexture: () => tex }) } as any); await v.init(); let e = 0, at = '', slack = 0;
    for (const p of PRESETS) { const doc = p.make(); v.setDoc(doc, false); const t = Date.now(); while (!v.size) { if (Date.now() - t > 30000) throw new Error('no size'); await new Promise(r => setTimeout(r, 5)); } const m = await buildMesh(dev, structuredClone(doc), { cell: .5, relax: 0, pieces: 'all', tolerance: 0 }); m.stats.size.forEach((w, i) => { const d = Math.abs(v.size![i] - w); slack = Math.max(slack, v.bounds.hi[i] - v.bounds.lo[i] - w); if (d > e) { e = d; at = p.name; } }); }
    check('the size shown before building is that of the mesh', e < .25, `${PRESETS.length} presets, off by at most ${e.toFixed(2)} mm (${at}); the CAD outline by ${slack.toFixed(1)}`);
  }
  { // the scale and the body are kept with the project but never reach the shape
    const a = PRESETS[0].make(), s = compile(a), b = structuredClone(a); b.scale = 3; b.measure = newMeasure(b); const t = compile(b), old = structuredClone(a) as any; delete old.scale; delete old.measure;
    const evil = [normalise({ parts: [], scale: 0 }), normalise({ parts: [], scale: 'x', measure: 7 }), normalise({ parts: [], scale: -2, measure: { on: 1, w: -4, h: NaN, pos: 'abc' } })];
    check('scale and body leave the shape alone', s.wgsl === t.wgsl && s.uniforms.every((v, i) => v === t.uniforms[i]) && String([s.lo, s.hi]) === String([t.lo, t.hi]) && docKey(a) !== docKey(b) && docKey(normalise(JSON.parse(JSON.stringify(b)))) === docKey(b));
    check('older files open at ×1, nonsense is dropped', docKey(old) === docKey(a) && evil.every(d => d.scale === 1) && evil[1].measure === null && evil[2].measure!.w > 0 && evil[2].measure!.h > 0 && evil[2].measure!.pos.every(Number.isFinite) && !evil[2].measure!.on);
  }
}
