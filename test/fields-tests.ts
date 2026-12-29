import { device } from './gpu.ts';
import { autoLevel, evalAt } from './gpu-tests.ts';
import { PRESETS, part } from '../src/core/presets.ts';
import { compile } from '../src/core/scene.ts';
import { makeField } from '../src/core/cpu.ts';
import { rng } from '../src/core/lattice.ts';
import { active, def, emitters, FIELD_TYPES, FIELDS, fieldDefaults, MAX_SOURCES, normaliseFields, steepness, type Fields, type FieldType, type Solid } from '../src/core/fields.ts';
import { normalise, type Doc } from '../src/core/doc.ts';
import { docKey } from '../src/core/store.ts';
import { buildMesh, weld, analyse } from '../src/mesh/mesher.ts';
import { simplifier } from '../src/mesh/simplify.ts';

type Check = (n: string, ok: boolean, info?: string) => void;
const TYPES = Object.keys(FIELDS) as (keyof Fields)[], block = (field: FieldType): Doc => { const d = PRESETS.find(p => p.name === 'Original block')!.make(); d.field = field; d.apply.auto = true; d.apply.blend = .3; d.apply.q = .5; return d; };
/** Settings anywhere in their controls' range. */
function shake(d: Doc, r: () => number) {
  const f = active(d); if (d.field !== 'kinetic') for (const c of def(d.field).panel.flatMap(([, ...c]) => c)) { if ('opts' in c) f[c.k] = c.opts[Math.floor(r() * c.opts.length)][0]; else if ('bool' in c) f[c.k] = r() > .5; else if ('min' in c) { const v = c.log ? c.min * (c.max / c.min) ** r() : c.min + (c.max - c.min) * r(); f[c.k] = c.int ? Math.round(v) : v; } }
  if ('amps' in f) f.amps = r() > .5 ? '1 -1 .5' : ''; return d;
}
const pts = (n: number, s: number, r: () => number) => Array.from({ length: n }, () => [0, 0, 0].map(() => (r() * 2 - 1) * s));

/** part 0: the maths. part 1: meshes. */
export async function fieldsTests(check: Check, part1: boolean) {
  if (part1) return meshes(check); const dev = await device(), r = rng(11);
  { // GPU against the double-precision version, over the whole range of every control
    const bad: string[] = []; let worst = 0, n = 0, at = '';
    await Promise.all(TYPES.map(async t => { const jobs = Array.from({ length: 40 }, () => [shake(block(t), r), pts(64, 4, r)] as const);
      for (const [d, p] of jobs) { const cpu = makeField(d), g = await evalAt(dev, d, p, 'raw(p)'), want = p.map(cpu), size = Math.max(1, ...want.map(Math.abs)), e = Math.max(...g.map((v, i) => Number.isFinite(v) ? Math.abs(v - want[i]) / size : 1e9)); n++; if (e > worst) { worst = e; at = t; } if (!(e < 3e-3)) bad.push(`${t} ${e.toExponential(1)} ${JSON.stringify(active(d))}`); } }));
    check(`GPU matches CPU on ${n} random settings of ${TYPES.length} fields`, !bad.length, bad.slice(0, 3).join('\n') || `worst ${worst.toExponential(1)} of full scale, in ${at}`);
  }
  { // continuous: halving the step halves the largest change. A jump or a crease that never closes would not
    const bad: string[] = [], info: string[] = [];
    for (const t of TYPES) { let jump = 0; for (let k = 0; k < 12; k++) { const d = shake(block(t), r), f = active(d); if ('freq' in f) f.freq = Math.min(f.freq, 1.5); const F = makeField(d), D = (h: number) => Math.max(...P.map(([a, u]) => Math.abs(F(a.map((c, i) => c + u[i] * h)) - F(a)))), P = pts(400, 3, r).map(a => [a, pts(1, 1, r)[0]] as const), size = Math.max(1, ...P.map(([a]) => Math.abs(F(a)))); jump = Math.max(jump, D(1e-6) / size); } info.push(`${t} ${jump.toExponential(0)}`); if (jump > 1e-3) bad.push(t); }
    check('no field has a jump anywhere', !bad.length, info.join(', '));
  }
  { // solids: right number of corners, all a spacing apart, edges filled evenly, never too many
    const want: [Solid, number, number][] = [['tetra', 4, 6], ['cube', 8, 12], ['octa', 6, 12], ['dodeca', 20, 30], ['icosa', 12, 30], ['cell5', 5, 10], ['cell16', 8, 24], ['tesseract', 16, 32], ['ring', 7, 7], ['line', 7, 6]], bad: string[] = [], D = (a: number[], b: number[]) => Math.hypot(...a.map((c, i) => c - b[i]));
    for (const [solid, v, e] of want) for (const along of [0, 1, 3]) { const s = { ...fieldDefaults().standing, solid, count: 7, spacing: 2.5, along }, p = emitters(s).map(q => q.at), near = p.map((a, i) => Math.min(...p.filter((_, j) => j !== i).map(b => D(a, b)))), off = Math.max(...near.map(x => Math.abs(x - 2.5 / (along + 1)))), mid = Math.hypot(...[0, 1, 2, 3].map(k => p.reduce((q, x) => q + x[k], 0) / p.length));
      if (p.length !== v + e * along || off > 1e-6 && !(solid === 'tetra' && along) || mid > 1e-6) bad.push(`${solid}+${along}: ${p.length} of ${v + e * along}, spacing off ${off.toFixed(3)}, middle ${mid.toFixed(3)}`); }
    let most = 0; for (const solid of FIELDS.standing.panel[0].slice(1).flatMap(c => (c as any).k === 'solid' ? (c as any).opts : []).map((o: string[]) => o[0] as Solid)) for (const along of [0, 8]) for (const count of [1, 48]) most = Math.max(most, emitters({ ...fieldDefaults().standing, solid, along, count, shells: 6, core: true }).length);
    check('emitters stand at regular intervals on their solid', !bad.length && most <= MAX_SOURCES, bad.join('; ') || `10 solids, at most ${most} emitters`);
  }
  { // two emitters: bright where the paths differ by whole waves, dark at half waves. The textbook case
    const d = block('standing'); Object.assign(d.fields.standing, { solid: 'line', count: 2, spacing: 4, freq: 1, fall: 0, soften: .02, measure: 'intensity' }); const F = makeField(d), on = (m: number) => { const a = m / 2, b = Math.sqrt(4 - a * a), x = 3, z = a * Math.sqrt(1 + x * x / (b * b)); return F([x, 0, z]); };
    const w = [on(0), on(1), on(2), on(3)], k = [on(.5), on(1.5), on(2.5)]; d.fields.standing.step = 180; const flip = makeField(d)([3, 0, 0]); check('two emitters give the textbook fringes', w.every(x => Math.abs(x - 2) < .01) && k.every(x => x < .01) && flip < .01, `bright ${w.map(x => x.toFixed(3)).join(' ')}, dark ${k.map(x => x.toFixed(3)).join(' ')}, middle when out of step ${flip.toFixed(3)}`);
  }
  { // the pattern has the solid's own symmetry: a fifth of a turn about a corner of the icosahedron changes nothing
    const d = block('standing'); Object.assign(d.fields.standing, { along: 1 }); const g = (1 + Math.sqrt(5)) / 2, ax = [0, .5, g / 2].map(c => c / Math.hypot(.5, g / 2)), th = TAU / 5, rot = (v: number[]) => { const c = Math.cos(th), s = Math.sin(th), k = ax.reduce((a, x, i) => a + x * v[i], 0), x = [ax[1] * v[2] - ax[2] * v[1], ax[2] * v[0] - ax[0] * v[2], ax[0] * v[1] - ax[1] * v[0]]; return v.map((q, i) => q * c + x[i] * s + ax[i] * k * (1 - c)); }; const P = pts(200, 3, r), out: string[] = []; let e = 0;
    for (const t of ['standing', 'crystal'] as const) { d.field = t; const F = makeField(d), o = Math.max(...[ax, [0, -ax[1], ax[2]]].slice(0, 1).map(() => Math.max(...P.map(p => Math.abs(F(p) - F(rot(p))))))); e = Math.max(e, o); out.push(`${t} ${o.toExponential(1)}`); }
    check('icosahedral fields have five-fold symmetry', e < 1e-9, out.join(', '));
  }
  { // same spread for all, or the edge fillet and the level slider would mean something else on each. And the slope the materials expect
    const bad: string[] = [], info: string[] = []; for (const t of TYPES) { const d = block(t), F = makeField(d), P = pts(6000, 3, r), v = P.map(F).sort((a, b) => a - b), spread = (v[5400] - v[600]) / 2, sl = P.slice(0, 1500).map(p => Math.hypot(...[0, 1, 2].map(i => (F(p.map((c, k) => k === i ? c + 1e-4 : c)) - F(p)) / 1e-4)) / spread).sort((a, b) => a - b)[750] / steepness(d); info.push(`${t} ${spread.toFixed(2)}/${sl.toFixed(2)}`); if (spread < .4 || spread > 1.6 || sl < .4 || sl > 2.2) bad.push(t); }
    check('all fields have a similar spread and the expected slope', !bad.length, info.join(', '));
  }
  { // sliders must not recompile, whatever they change
    const bad: string[] = []; for (const t of TYPES) { const d = block(t), a = compile(d), f = active(d); for (const c of def(t).panel.flatMap(([, ...c]) => c)) if ('min' in c) { const was = f[c.k]; f[c.k] = c.min + (c.max - c.min) * .37; if (c.int) f[c.k] = Math.round(f[c.k]); if (f[c.k] === was) f[c.k]++; const b = compile(d); if (a.wgsl !== b.wgsl) bad.push(`${t}.${c.k}`); if (a.uniforms.every((x, i) => x === b.uniforms[i]) && !(c.when && !c.when(f)) && !(t === 'minimal' && c.k === 'mix')) bad.push(`${t}.${c.k} does nothing`); f[c.k] = was; } }
    check('moving a slider only changes numbers', !bad.length, bad.join(', ') || 'every slider of every field');
  }
  { // files
    const a = PRESETS[0].make(), old = structuredClone(a) as any; delete old.field; delete old.fields; delete old.map.warp; delete old.map.warpRate; const back = normalise(old), all = TYPES.map(t => shake(block(t), r)), same = all.every(d => JSON.stringify(normalise(JSON.parse(JSON.stringify(d))).fields) === JSON.stringify(d.fields));
    const evil = normaliseFields({ standing: { solid: 'x"); evil(', count: 1e99, freq: NaN, amps: 5, profile: 'constructor' }, crystal: { axes: 'toString' }, julia: { steps: 1e9 }, harmonics: { l: 1e9, m: -4 }, coral: null }), ev = block('standing'); ev.fields = evil; const sane = TYPES.every(t => { ev.field = t; const s = compile(ev); return !/evil|constructor|toString|undefined|NaN/.test(s.wgsl.replace(/\/\/.*/g, '')) && s.uniforms.every(Number.isFinite); });
    check('older files are kinetic, fields read back, nonsense is dropped', back.field === 'kinetic' && docKey(back) === docKey(a) && normalise({ ...a, field: 'toString' }).field === 'kinetic' && same && sane && evil.standing.solid === 'icosa' && evil.standing.profile === 'wave');
  }
}
async function meshes(check: Check) {
  const dev = await device(), r = rng(12);
  { // "New field" and "Vary" stay in range, and every random piece comes out closed
    const simp = await simplifier(), bad: string[] = []; let n = 0, none = 0;
    for (const t of FIELD_TYPES.map(f => f.id).filter(t => t !== 'kinetic')) for (let i = 0; i < 6; i++) {
      const d = block(t), g = () => (r() + r() + r() - 1.5) / 1.5, f = active(d), a = d.apply; def(t).vary(f, 1, r, g); for (let k = 0; k < 20; k++) def(t).vary(f, .2, r, g); if (Object.values(f).some(v => typeof v === 'number' && !Number.isFinite(v))) bad.push(`${t} NaN`);
      if (i % 2) d.parts = [part({ w: 60, h: 70, hollow: true, wall: 6, side: 'curve', easeBot: 12, keepFloor: 3 })]; a.mode = (['carve', 'sheet', 'relief'] as const)[i % 3]; a.q = [.5, .35, .6][i % 3]; d.map.unit = 16; d.map.warp = i > 3 ? .15 : 0; const L = await autoLevel(dev, d); a.level = L.level; a.range = L.range;
      try { const m = await buildMesh(dev, d, { cell: 1.3, relax: 3, pieces: 'all', tolerance: 0 }, () => {}, simp), w = weld(m.pos), q = analyse(m.pos, m.idx.map(i => w[i])); n++; if (m.stats.openEdges + m.stats.badEdges + q.openEdges + q.badEdges || m.pos.some(v => !Number.isFinite(v))) bad.push(`${t} ${a.mode} ${m.stats.openEdges}/${m.stats.badEdges}/${q.openEdges}/${q.badEdges} ${JSON.stringify(f)}`); } catch (e: any) { if (/empty/.test(e.message)) none++; else bad.push(`${t}: ${e.message}`); } }
    check(`${n} pieces with random new fields are closed and manifold`, !bad.length && n > 35, bad.join('\n') || `${none} came out empty`);
  }
}
const TAU = 2 * Math.PI;
