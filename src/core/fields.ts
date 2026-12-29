/**
 * The fields a piece can be shaped by. The kinetic field is one of them, with its own code in scene.ts; each of the others is
 * one entry here: its numbers, its controls, its shader and how to vary it. All are smooth everywhere, so any level of them
 * is a clean surface, and all have a spread of about 1 at amplitude 1. Lengths are field units, angles degrees, Z is up.
 * cpu.ts has a second, double-precision version of each that the shaders are tested against.
 */
import type { Arrangement, Doc, Profile } from './doc.ts';
import { arrange, nums, rng } from './lattice.ts';

export type Measured = 'wave' | 'intensity' | 'amplitude';
export type Solid = Exclude<Arrangement, 'random'> | 'sphere' | 'grid';
export type Axes = 'octa' | 'cube' | 'cubocta' | 'icosa' | 'dodeca' | 'fold';
export type Surface = 'gyroid' | 'primitive' | 'diamond' | 'iwp' | 'neovius' | 'koch' | 'lidinoid';

export interface Standing {
  solid: Solid; spacing: number; along: number; count: number; shells: number; gap: number; core: boolean; pts: string; w: number;
  freq: number; phase: number; step: number; swirl: number; amp: number; amps: string; fall: number; damp: number; soften: number;
  profile: Profile; measure: Measured;
}
export interface Crystal { axes: Axes; fold: number; tilt: number; rise: number; freq: number; phase: number; step: number; echo: number; ratio: number; amp: number; measure: Measured }
export interface Coral { count: number; freq: number; spread: number; grain: number; phase: number; seed: number; amp: number; measure: Measured }
export interface Minimal { a: Surface; b: Surface; mix: number; freq: number; amp: number }
export interface Harmonics { l: number; m: number; freq: number; phase: number; spin: number; l2: number; m2: number; mix: number; soften: number; amp: number }
export interface Chladni { a: number; b: number; c: number; freq: number; phase: number; amp: number }
export interface Julia { ca: number; cb: number; cc: number; cd: number; w: number; zoom: number; steps: number; rings: number; amp: number }
export interface Fields { standing: Standing; crystal: Crystal; coral: Coral; minimal: Minimal; harmonics: Harmonics; chladni: Chladni; julia: Julia }
export type FieldType = 'kinetic' | keyof Fields;

const lim = (v: number, a: number, b: number) => Math.min(b, Math.max(a, Number.isFinite(v) ? v : a)), int = (v: number, a: number, b: number) => Math.round(lim(v, a, b)), TAU = 2 * Math.PI, turn = (deg: number) => (deg / 180) % 2;

// ---------------------------------------------------------------- waves: lists of sources, shared with cpu.ts
/** at: where an emitter is, or for a plane wave its direction times its frequency. phase in half turns. */
export interface Source { at: number[]; amp: number; phase: number }
export const MAX_SOURCES = 160;
const EDGED = new Set<Solid>(['tetra', 'cube', 'octa', 'icosa', 'dodeca', 'cell5', 'cell16', 'tesseract', 'ring', 'line', 'grid']), COUNTED = new Set<Solid>(['ring', 'line', 'sphere', 'grid']), FOUR = new Set<Solid>(['cell5', 'cell16', 'tesseract', 'custom']);

/** Emitters at the corners of a solid and at regular intervals along its edges, in one or more nested shells. Neighbouring corners are `spacing` apart. */
export function emitters(s: Standing): Source[] {
  let p: number[][]; const n = int(s.count, 1, 64);
  if (s.solid === 'sphere') p = Array.from({ length: n }, (_, i) => { const z = 1 - (2 * i + 1) / n, r = Math.sqrt(1 - z * z), a = i * 2.399963229728653; return [r * Math.cos(a), r * Math.sin(a), z]; });
  else if (s.solid === 'grid') { p = []; const k = int(s.count, 1, 5), c = (k - 1) / 2; for (let x = 0; x < k; x++) for (let y = 0; y < k; y++) for (let z = 0; z < k; z++) p.push([x - c, y - c, z - c]); }
  else p = arrange(s.solid, { count: n, seed: 1, pts: s.pts }, 64);
  if (s.solid === 'line') p = p.map(v => [0, 0, v[0]]);
  p = p.map(v => [0, 1, 2, 3].map(i => v[i] ?? 0));
  const D = (a: number[], b: number[]) => Math.hypot(...a.map((c, i) => c - b[i]));
  if (s.solid !== 'custom') { let d = Infinity; p.forEach((a, i) => p.slice(i + 1).forEach(b => d = Math.min(d, D(a, b)))); if (d > 1e-6 && d < Infinity) p = p.map(v => v.map(c => c / d)); }
  const edges: [number[], number[]][] = []; if (EDGED.has(s.solid) && s.along >= .5) p.forEach((a, i) => p.slice(i + 1).forEach(b => { if (D(a, b) < 1.01) edges.push([a, b]); }));
  // too many to compute in real time: fewer along each edge first, then fewer shells, so what is left stays symmetrical
  let along = int(s.along, 0, 16), shells = int(s.shells, 1, 8); const total = () => (p.length + edges.length * along) * shells + +s.core; while (total() > MAX_SOURCES && along) along--; while (total() > MAX_SOURCES && shells > 1) shells--;
  const all = [...p, ...edges.flatMap(([a, b]) => Array.from({ length: along }, (_, i) => a.map((c, k) => c + (b[k] - c) * (i + 1) / (along + 1))))], out: number[][] = s.core || !all.length ? [[0, 0, 0, 0]] : [];
  for (let k = 0; k < shells; k++) { const z = lim(s.spacing, .01, 1e3) * (1 + k * s.gap); out.push(...all.map(v => v.map(c => c * z))); }
  // numbered from the bottom up and around, which is what the phase step and the list of amplitudes go by
  const az = (v: number[]) => Math.hypot(v[0], v[1]) < 1e-6 ? 0 : Math.atan2(v[1], v[0]), q = (x: number) => Math.round(x * 1e5), w = nums(s.amps);
  out.sort((a, b) => q(a[2]) - q(b[2]) || q(az(a)) - q(az(b)) || q(Math.hypot(...a)) - q(Math.hypot(...b)) || q(a[3]) - q(b[3]));
  return out.map((at, i) => ({ at, amp: w.length ? w[i % w.length] : 1, phase: (turn(s.phase) + turn(s.step * i) + s.swirl * az(at) / Math.PI) % 2 }));
}
/** Distance at which an emitter's wave has its nominal strength: that of a typical emitter from the middle. */
export const nominal = (e: Source[], s: Standing) => Math.sqrt(Math.max(.25, e.reduce((a, q) => a + q.at.reduce((x, c) => x + c * c, 0), 0) / e.length) + s.soften ** 2);
/** The same for damping: the nearest emitter, and never far, since e to the power of a long way is more than a shader can hold. */
export const undamped = (e: Source[]) => Math.min(4, ...e.map(q => Math.hypot(...q.at)));

/** Directions of a symmetric set of plane waves, one per axis. */
function axes(c: Crystal): number[][] {
  if (c.axes === 'fold') { const n = int(c.fold, 1, 24), t = c.tilt * Math.PI / 180; return Array.from({ length: n }, (_, i) => { const a = (n % 2 ? TAU : Math.PI) * i / n; return [Math.cos(a) * Math.cos(t), Math.sin(a) * Math.cos(t), Math.sin(t)]; }); }
  const p = c.axes === 'cubocta' ? [[1, 1, 0], [1, -1, 0], [1, 0, 1], [1, 0, -1], [0, 1, 1], [0, 1, -1]] : arrange(c.axes, { count: 1, seed: 1, pts: '' });
  return p.map(v => { const l = Math.hypot(...v); return v.map(x => x / l); }).filter((v, i, a) => !a.slice(0, i).some(u => u.reduce((s, x, k) => s + x * v[k], 0) < -.999));
}
export function crystalWaves(c: Crystal): Source[] {
  const A = axes(c), out: Source[] = [], add = (f: number, amp: number) => A.forEach((d, i) => out.push({ at: d.map(x => x * f), amp, phase: (turn(c.phase) + turn(c.step * i)) % 2 }));
  add(c.freq, 1); if (c.axes === 'fold' && c.rise > 0) out.push({ at: [0, 0, c.freq], amp: c.rise * Math.sqrt(A.length), phase: turn(c.phase) });
  if (c.echo > 0) add(c.freq * c.ratio, c.echo); return out;
}
export function coralWaves(c: Coral): Source[] {
  const n = int(c.count, 3, 64), r = rng(int(c.seed, 0, 1e6)), e = Math.exp(lim(c.grain, -4, 4)), a0 = r() * TAU;
  return Array.from({ length: n }, (_, i) => { // spread evenly over the sphere, then shaken; each wave drifts at its own whole speed, so a full turn of the phase comes back
    const z = lim(1 - 2 * (i + r()) / n, -1, 1), q = Math.sqrt(1 - z * z), a = a0 + i * 2.399963229728653 + r() * .8, d = [q * Math.cos(a), q * Math.sin(a), z * e], l = Math.hypot(...d) || 1, f = c.freq * Math.max(.1, 1 + lim(c.spread, 0, 1) * (2 * r() - 1));
    return { at: d.map(x => x / l * f), amp: 1, phase: (2 * r() + turn(c.phase * [-2, -1, 1, 2][Math.floor(r() * 4)])) % 2 }; });
}
export const total = (e: Source[]) => Math.sqrt(e.reduce((a, q) => a + q.amp ** 2, 0)) || 1;

// ---------------------------------------------------------------- the rest of the numbers shared with cpu.ts
/** Root mean square of each surface's formula, so that all have the same spread. */
export const SURFACE_RMS: Record<Surface, number> = { gyroid: Math.sqrt(.75), primitive: Math.sqrt(1.5), diamond: .5, iwp: Math.sqrt(4.5), neovius: Math.sqrt(15.5), koch: Math.sqrt(.375), lidinoid: Math.sqrt(.28125 + .0225) };
export const MAX_L = 12;
/** Degree and order in range, and the factor that gives the harmonic a mean square of 1 over the sphere. */
export function harmonic(l0: number, m0: number) { const l = int(l0, 0, MAX_L), m = int(m0, 0, l); let q = m ? 2 : 1; for (let k = 1; k <= m; k++) q *= (2 * k + 1) / (2 * k); return { l, m, k: Math.sqrt(q) }; }
/** Whole half-waves along the three edges, and the spread of the sum over their orderings. Two equal counts leave one set of orderings only. */
export function boxMode(c: Chladni) {
  let n = [c.a, c.b, c.c].map(v => int(v, 0, 12)); if (!n.some(Boolean)) n = [1, 0, 0]; const even = [n, [n[1], n[2], n[0]], [n[2], n[0], n[1]]];
  const same = (x: number, y: number) => x === y ? x ? .5 : 1 : 0; let q = 0; for (const u of even) for (const v of even) q += u.reduce((a, x, i) => a * same(x, v[i]), 1);
  return { n, rms: Math.sqrt(q), pair: new Set(n).size === 3 };
}

// ---------------------------------------------------------------- shaders
export interface Packer { f(v: number): string; v3(v: number[]): string; v4(v: number[]): string; bulk(rows: number[][]): string }
const WAVE: Record<Profile, string> = { wave: 'cos(PI * u)', triangle: 'asin(0.995 * cos(PI * u)) / 1.4707546', square: 'tanh(4.0 * cos(PI * u)) / 0.99932930', pulse: '2.0 * pow(0.5 + 0.5 * cos(PI * u), 4.0) - 1.0', exp: '', gauss: '', inverse: '', linear: '' };
/** Add up the sources. `u` is a source's phase at p in half turns and `g` its strength there; the quarter-turn copy gives what the wave does over time. */
function sum(e: Source[], pk: Packer, each: string, wave: string, measure: Measured, k: number): string {
  const b = pk.bulk(e.flatMap(q => [[...q.at, 0, 0].slice(0, 4), [q.amp, q.phase]])), quad = measure !== 'wave', N = pk.f(k / total(e));
  return `var c = 0.0; var s = 0.0; let n = u32(${pk.f(e.length)}); for (var i = 0u; i < n; i++) { let e = U[${b} + 2u * i]; let a = U[${b} + 2u * i + 1u]; var u: f32; var g: f32; ${each} c += g * (${wave});${quad ? ` u -= 0.5; s += g * (${wave});` : ''} }
  ${measure === 'wave' ? `return c * ${N};` : measure === 'intensity' ? `return (c * c + s * s) * ${pk.f(k / total(e) ** 2)};` : `return sqrt(c * c + s * s + 1e-4) * ${N};`}`;
}
const plane = (e: Source[], pk: Packer, m: Measured, amp: number) => sum(e, pk, 'u = 2.0 * dot(e.xyz, p) + a.y; g = a.x;', WAVE.wave, m, amp);
const SURFACE: Record<Surface, string> = {
  gyroid: 's.x * c.y + s.y * c.z + s.z * c.x', primitive: 'c.x + c.y + c.z', diamond: 'c.x * c.y * c.z - s.x * s.y * s.z',
  iwp: '2.0 * (c.x * c.y + c.y * c.z + c.z * c.x) - (C.x + C.y + C.z)', neovius: '3.0 * (c.x + c.y + c.z) + 4.0 * c.x * c.y * c.z',
  koch: 'C.x * s.y * c.z + c.x * C.y * s.z + s.x * c.y * C.z', lidinoid: '0.5 * (S.x * c.y * s.z + S.y * c.z * s.x + S.z * c.x * s.y) - 0.5 * (C.x * C.y + C.y * C.z + C.z * C.x) + 0.15',
};

// ---------------------------------------------------------------- controls
interface Base { k: string; l: string; t?: string; when?: (p: any) => boolean }
export type Control = Base & ({ min: number; max: number; log?: boolean; int?: boolean; step?: number } | { opts: [string, string][] } | { bool: true } | { text: 'line' | 'lines' });
type R = () => number;
interface Def<T> {
  name: string; note: string; make: () => T;
  panel: [title: string, ...Control[]][];
  wgsl: (p: T, pk: Packer) => string;          // the body of raw(p: vec3f) -> f32
  pitch: (p: T) => number;                     // about how many radians its waves turn through per field unit
  vary: (p: T, s: number, r: R, g: R) => void; // s below 1: a step of that size. 1: anything. r: 0..1, g: about -1..1
  tally?: (p: T) => string;                    // a line under the first panel
  play: { k: string; to: [number, number]; rate: number; loop: boolean };   // what the play button moves, per second
}
const MEASURE: [string, string][] = [['wave', 'Wave height'], ['intensity', 'Intensity over time'], ['amplitude', 'Amplitude over time']], AMP: Control = { k: 'amp', l: 'Amplitude', min: .1, max: 5, log: true, t: 'Strength of the field. Higher makes its walls crisper; lower lets the edge fillet round them more.' }, PHASE: Control = { k: 'phase', l: 'Phase', min: -180, max: 180, t: 'Degrees. Moves the wave on in time.' };
const pick = <T,>(r: R, a: readonly T[]) => a[Math.floor(r() * a.length)], wrap = (d: number) => d - 360 * Math.round(d / 360), SURFACES: [Surface, string][] = [['gyroid', 'Gyroid'], ['primitive', 'Schwarz P'], ['diamond', 'Schwarz D'], ['iwp', 'I-WP'], ['neovius', 'Neovius'], ['koch', 'Fischer-Koch S'], ['lidinoid', 'Lidinoid']];

export const FIELDS: { [K in keyof Fields]: Def<Fields[K]> } = {
  standing: {
    name: 'Standing wave', note: 'Interference of waves from emitters in step with each other, set out on a solid.',
    make: () => ({ solid: 'icosa', spacing: 1.6, along: 0, count: 8, shells: 1, gap: 1, core: false, pts: '1 0 0\n0 1 0\n0 0 1', w: 0, freq: .8, phase: 0, step: 0, swirl: 0, amp: 1, amps: '', fall: 1, damp: 0, soften: .2, profile: 'wave', measure: 'wave' }),
    panel: [['Emitters',
      { k: 'solid', l: 'Set out as', opts: [['tetra', 'Tetrahedron'], ['cube', 'Cube'], ['octa', 'Octahedron'], ['dodeca', 'Dodecahedron'], ['icosa', 'Icosahedron'], ['ring', 'Ring'], ['line', 'Upright line'], ['sphere', 'Even sphere'], ['grid', 'Cubic grid'], ['cell5', '5-cell (4D)'], ['cell16', '16-cell (4D)'], ['tesseract', 'Tesseract (4D)'], ['custom', 'Custom points']] },
      { k: 'spacing', l: 'Spacing', min: .1, max: 12, log: true, t: 'Distance between neighbouring corners, in field units' },
      { k: 'along', l: 'Along edges', min: 0, max: 8, int: true, t: 'Emitters at regular intervals between neighbouring corners', when: p => EDGED.has(p.solid) },
      { k: 'count', l: 'Count', min: 1, max: 48, int: true, t: 'For the grid: emitters per side, up to 5', when: p => COUNTED.has(p.solid) },
      { k: 'shells', l: 'Shells', min: 1, max: 6, int: true, t: 'Larger copies of the solid around the first' }, { k: 'gap', l: 'Shell gap', min: .1, max: 3, t: 'How much larger each shell is, as a share of the first', when: p => p.shells > 1 },
      { k: 'core', l: 'Emitter at the centre', bool: true }, { k: 'w', l: 'Slice W', min: -4, max: 4, t: 'Where the 3D slice sits along the 4th axis', when: p => FOUR.has(p.solid) },
      { k: 'pts', l: 'Points, one per line: x y z w', text: 'lines', when: p => p.solid === 'custom' }],
    ['Wave', { k: 'freq', l: 'Frequency', min: .05, max: 24, log: true, t: 'Waves per field unit' }, PHASE,
      { k: 'step', l: 'Phase step', min: -180, max: 180, t: 'Degrees each emitter lags the one before, counted from the bottom up and around' }, { k: 'swirl', l: 'Swirl', min: -6, max: 6, int: true, t: 'Turns of phase around the vertical axis. Makes the pattern spiral.' },
      AMP, { k: 'amps', l: 'Per emitter', text: 'line', t: 'Amplitudes, repeated over the emitters from the bottom up. Negative is out of step.' },
      { k: 'fall', l: 'Falloff', min: 0, max: 3, t: 'How the wave weakens with distance. 0 not at all, 1 as sound does, 2 faster.' }, { k: 'damp', l: 'Damping', min: 0, max: 2, t: 'Extra loss per field unit travelled' }, { k: 'soften', l: 'Softening', min: .02, max: 2, log: true, t: 'Rounds the field off next to an emitter, field units' },
      { k: 'profile', l: 'Profile', opts: [['wave', 'Sine'], ['triangle', 'Triangle'], ['square', 'Soft square'], ['pulse', 'Pulse']] }, { k: 'measure', l: 'Measure', opts: MEASURE }]],
    wgsl: (s, pk) => { const e = emitters(s), L = nominal(e, s); return `let q = vec4f(p, ${pk.f(FOUR.has(s.solid) ? s.w : 0)}); let k = ${pk.v4([2 * s.freq, s.soften ** 2, s.fall / 2, s.damp * Math.LOG2E])}; let l = ${pk.v3([1 / L ** 2, undamped(e), 0])};
  ${sum(e, pk, 'let d = q - e; let r2 = dot(d, d) + k.y; let r = sqrt(r2); u = k.x * r + a.y; g = a.x * exp2(-k.z * log2(r2 * l.x) - k.w * (r - l.y));', WAVE[s.profile], s.measure, s.amp)}`; },
    pitch: s => TAU * s.freq,
    tally: s => { const n = emitters(s).length, full = emitters({ ...s, along: 0, shells: 1 }).length, cut = EDGED.has(s.solid) && s.along > 0 || s.shells > 1 ? n + full * (s.along > 0 ? 1 : int(s.shells, 1, 8)) > MAX_SOURCES : false; return `${n} emitter${n === 1 ? '' : 's'}${cut ? `, near the most that fit (${MAX_SOURCES})` : ''}`; },
    vary: (s, n, r, g) => { if (n >= 1) { s.solid = pick(r, ['tetra', 'cube', 'octa', 'dodeca', 'icosa', 'dodeca', 'icosa'] as const); s.along = pick(r, [0, 0, 0, 1]); s.shells = pick(r, [1, 1, 2]); s.gap = .4 + r(); s.core = r() > .6; s.spacing = .6 * 6 ** r(); s.freq = .45 * 3 ** r(); s.step = r() < .6 ? 0 : (r() - .5) * 180; s.swirl = r() < .6 ? 0 : Math.round((r() - .5) * 6); s.phase = (r() - .5) * 360; s.fall = r() * 1.6; }
      else { s.spacing *= Math.exp(g() * n * .5); s.freq *= Math.exp(g() * n * .4); s.phase = wrap(s.phase + g() * n * 180); s.step = wrap(s.step + g() * n * 40); s.gap = Math.max(.1, s.gap + g() * n * .4); s.fall = lim(s.fall + g() * n * .6, 0, 3); } },
    play: { k: 'phase', to: [-180, 180], rate: 40, loop: true },
  },
  crystal: {
    name: 'Quasicrystal', note: 'Flat waves along the axes of a solid. Five- and more-fold orders never repeat.',
    make: () => ({ axes: 'icosa', fold: 7, tilt: 0, rise: .8, freq: .7, phase: 0, step: 0, echo: 0, ratio: 1.618034, amp: 1, measure: 'wave' }),
    panel: [['Axes', { k: 'axes', l: 'Symmetry', opts: [['octa', 'Cubic, 3 axes'], ['cube', 'Diagonal, 4 axes'], ['cubocta', 'Edge-on, 6 axes'], ['icosa', 'Icosahedral, 6 axes'], ['dodeca', 'Dodecahedral, 10 axes'], ['fold', 'Around the vertical']] },
      { k: 'fold', l: 'Axes', min: 2, max: 16, int: true, t: 'Waves around the vertical axis', when: p => p.axes === 'fold' }, { k: 'tilt', l: 'Tilt', min: -80, max: 80, t: 'Degrees the waves lean out of the horizontal', when: p => p.axes === 'fold' }, { k: 'rise', l: 'Upright wave', min: 0, max: 2, t: 'A wave along the height. At 0 without tilt the pattern is the same at every height.', when: p => p.axes === 'fold' }],
    ['Wave', { k: 'freq', l: 'Frequency', min: .05, max: 24, log: true, t: 'Waves per field unit' }, PHASE, { k: 'step', l: 'Phase step', min: -180, max: 180, t: 'Degrees each axis lags the one before. Rearranges the pattern.' }, AMP, { k: 'echo', l: 'Second wave', min: 0, max: 1.5, t: 'A finer copy of the pattern on top' }, { k: 'ratio', l: 'Its ratio', min: 1, max: 5, t: 'Frequency of the second wave against the first. 1.618 suits five-fold orders.', when: p => p.echo > 0 }, { k: 'measure', l: 'Measure', opts: MEASURE }]],
    wgsl: (c, pk) => plane(crystalWaves(c), pk, c.measure, c.amp), pitch: c => TAU * c.freq,
    vary: (c, n, r, g) => { if (n >= 1) { c.axes = pick(r, ['cube', 'cubocta', 'icosa', 'icosa', 'dodeca', 'fold', 'fold'] as const); c.fold = pick(r, [5, 7, 8, 9, 12]); c.tilt = r() < .5 ? 0 : (r() - .5) * 80; c.rise = .4 + r(); c.freq = .4 * 3 ** r(); c.phase = (r() - .5) * 360; c.step = r() < .4 ? 0 : (r() - .5) * 360; c.echo = r() < .5 ? 0 : r() * .8; }
      else { c.freq *= Math.exp(g() * n * .4); c.phase = wrap(c.phase + g() * n * 180); c.step = wrap(c.step + g() * n * 60); c.tilt = lim(c.tilt + g() * n * 30, -80, 80); c.echo = c.echo && lim(c.echo + g() * n * .4, .02, 1.5); } },
    play: { k: 'phase', to: [-180, 180], rate: 40, loop: true },
  },
  coral: {
    name: 'Coral', note: 'Waves of one length from every direction, at random. Branching like coral or brain folds.',
    make: () => ({ count: 32, freq: .7, spread: .1, grain: 0, phase: 0, seed: 3, amp: 1, measure: 'wave' }),
    panel: [['Growth', { k: 'freq', l: 'Frequency', min: .05, max: 24, log: true, t: 'Branches per field unit' }, { k: 'spread', l: 'Irregularity', min: 0, max: 1, t: 'How much the branch size varies' }, { k: 'grain', l: 'Grain', min: -3, max: 3, t: 'Below 0 stands the branches upright, above 0 lays them in layers' }, { k: 'phase', l: 'Evolve', min: -180, max: 180, t: 'Changes the shape gradually and comes back after a full turn' }, AMP, { k: 'count', l: 'Waves', min: 3, max: 64, int: true, t: 'Few make a more regular pattern' }, { k: 'seed', l: 'Seed', min: 1, max: 999, int: true }, { k: 'measure', l: 'Measure', opts: MEASURE }]],
    wgsl: (c, pk) => plane(coralWaves(c), pk, c.measure, c.amp), pitch: c => TAU * c.freq,
    vary: (c, n, r, g) => { if (n >= 1) { c.seed = 1 + Math.floor(r() * 999); c.freq = .4 * 3 ** r(); c.spread = r() ** 2 * .6; c.grain = r() < .5 ? 0 : (r() - .5) * 3; c.phase = 0; } else { c.phase = wrap(c.phase + g() * n * 120); c.freq *= Math.exp(g() * n * .4); c.spread = lim(c.spread + g() * n * .2, 0, 1); c.grain += g() * n * .8; } },
    play: { k: 'phase', to: [-180, 180], rate: 18, loop: true },
  },
  minimal: {
    name: 'Minimal surface', note: 'Soap-film surfaces that divide space evenly. Blend one into another.',
    make: () => ({ a: 'gyroid', b: 'primitive', mix: 0, freq: .5, amp: 1 }),
    panel: [['Surface', { k: 'a', l: 'Surface', opts: SURFACES }, { k: 'b', l: 'Blend into', opts: SURFACES }, { k: 'mix', l: 'Blend', min: 0, max: 1 }, { k: 'freq', l: 'Frequency', min: .05, max: 16, log: true, t: 'Cells per field unit' }, AMP]],
    wgsl: (m, pk) => { const w = lim(m.mix, 0, 1), k = m.amp * .7071; return `let q = ${pk.f(TAU * m.freq)} * p; let s = sin(q); let c = cos(q); let S = 2.0 * s * c; let C = 1.0 - 2.0 * s * s; return ${pk.f(k * (1 - w) / SURFACE_RMS[m.a])} * (${SURFACE[m.a]}) + ${pk.f(k * w / SURFACE_RMS[m.b])} * (${SURFACE[m.b]});`; },
    pitch: m => TAU * m.freq * 1.3,
    vary: (m, n, r, g) => { if (n >= 1) { m.a = pick(r, SURFACES)[0]; m.b = pick(r, SURFACES.filter(x => x[0] !== m.a))[0]; m.mix = r() < .4 ? 0 : r() * .7; m.freq = .3 * 3 ** r(); } else { m.mix = lim(m.mix + g() * n * .6, 0, 1); m.freq *= Math.exp(g() * n * .5); } },
    play: { k: 'mix', to: [0, 1], rate: .15, loop: false },
  },
  harmonics: {
    name: 'Harmonics', note: 'The ways a ball can ring, as in electron orbitals. Grows in petals from the centre.',
    make: () => ({ l: 5, m: 3, freq: .5, phase: 0, spin: .5, l2: 4, m2: 1, mix: .4, soften: .5, amp: 1 }),
    panel: [['Mode', { k: 'l', l: 'Degree', min: 0, max: MAX_L, int: true, t: 'Number of nodal lines over the sphere' }, { k: 'm', l: 'Order', min: 0, max: MAX_L, int: true, t: 'Petals around the vertical axis. At most the degree.' }, { k: 'spin', l: 'Spiral', min: -1, max: 1, t: 'Turns the petals into spiral arms' }, { k: 'mix', l: 'Second mode', min: 0, max: 1.5 }, { k: 'l2', l: 'Its degree', min: 0, max: MAX_L, int: true, when: p => p.mix > 0 }, { k: 'm2', l: 'Its order', min: 0, max: MAX_L, int: true, when: p => p.mix > 0 }],
    ['Wave', { k: 'freq', l: 'Frequency', min: .02, max: 16, log: true, t: 'Shells per field unit from the centre' }, PHASE, AMP, { k: 'soften', l: 'Softening', min: .05, max: 3, log: true, t: 'Size of the calm middle, field units' }]],
    wgsl: (h, pk) => { const A = harmonic(h.l, h.m), B = harmonic(h.l2, h.m2), k = h.amp / Math.sqrt(1 + h.mix ** 2);
      return `let r = sqrt(dot(p, p) + ${pk.f(h.soften ** 2)}); let n = p / r; let w = ${pk.v4([2 * h.freq, turn(h.phase), h.spin, 0])}; let u = PI * (w.x * r + w.y);
  let a = ylm(n, ${pk.v3([A.l, A.m, A.k])}); let b = ylm(n, ${pk.v3([B.l, B.m, B.k])});
  return ${pk.f(k)} * (a.x * cos(u) + w.z * a.y * sin(u)) + ${pk.f(k * h.mix)} * (b.x * sin(u) - w.z * b.y * cos(u));`; },
    pitch: h => TAU * h.freq,
    vary: (h, n, r, g) => { if (n >= 1) { h.l = 2 + Math.floor(r() * 7); h.m = Math.floor(r() * (h.l + 1)); h.l2 = 1 + Math.floor(r() * 8); h.m2 = Math.floor(r() * (h.l2 + 1)); h.mix = r() < .3 ? 0 : r(); h.freq = .25 * 4 ** r(); h.spin = r() < .4 ? 0 : 2 * r() - 1; h.phase = (r() - .5) * 360; } else { h.freq *= Math.exp(g() * n * .5); h.phase = wrap(h.phase + g() * n * 180); h.spin = lim(h.spin + g() * n * .6, -1, 1); h.mix = Math.max(0, h.mix + g() * n * .5); } },
    play: { k: 'phase', to: [-180, 180], rate: 40, loop: true },
  },
  chladni: {
    name: 'Chladni', note: 'Where sand would settle in a singing box: the patterns of cymatics, in three dimensions.',
    make: () => ({ a: 1, b: 2, c: 4, freq: .35, phase: -45, amp: 1 }),
    panel: [['Mode', ...(['a', 'b', 'c'] as const).map((k, i): Control => ({ k, l: `Waves ${i + 1}`, min: 0, max: 9, int: true, t: 'Half waves along an edge of the box. The three numbers take turns on the three axes.' })), { k: 'freq', l: 'Frequency', min: .02, max: 12, log: true, t: 'Boxes per field unit' }, { k: 'phase', l: 'Balance', min: -180, max: 180, t: 'Degrees between the two ways round the numbers can take the axes. Needs three different numbers.' }, AMP]],
    wgsl: (c, pk) => { const b = boxMode(c), f = b.pair ? c.phase * Math.PI / 180 : 0; return `let q = ${pk.f(Math.PI * c.freq)} * p; let n = ${pk.v3(b.n)}; let a = cos(n.x * q); let b = cos(n.y * q); let c = cos(n.z * q);
  return ${pk.f(c.amp * .7071 * Math.cos(f) / b.rms)} * (a.x * b.y * c.z + b.x * c.y * a.z + c.x * a.y * b.z) + ${pk.f(c.amp * .7071 * Math.sin(f) / b.rms)} * (a.x * c.y * b.z + b.x * a.y * c.z + c.x * b.y * a.z);`; },
    pitch: c => Math.PI * c.freq * Math.hypot(...boxMode(c).n),
    vary: (c, n, r, g) => { if (n >= 1) { const a = [0, 1, 2, 3, 4, 5, 6]; for (const k of ['a', 'b', 'c'] as const) c[k] = a.splice(Math.floor(r() * a.length), 1)[0]; c.phase = pick(r, [-45, 45, (r() - .5) * 360]); c.freq = 1.1 * 2 ** r() / Math.hypot(c.a, c.b, c.c); } else { c.phase = wrap(c.phase + g() * n * 120); c.freq *= Math.exp(g() * n * .5); } },
    play: { k: 'phase', to: [-180, 180], rate: 25, loop: true },
  },
  julia: {
    name: 'Julia', note: 'Points sent through z² + c in four dimensions, measured by how far they are flung.',
    make: () => ({ ca: -.45, cb: .55, cc: .35, cd: .2, w: 0, zoom: .4, steps: 5, rings: .8, amp: 1 }),
    panel: [['Orbit', { k: 'steps', l: 'Steps', min: 1, max: 9, step: .01, t: 'More steps, more folds. Fractions fade the last one in.' }, { k: 'zoom', l: 'Size', min: .05, max: 3, log: true, t: 'How much of the set fits in a field unit' }, { k: 'rings', l: 'Rings', min: 0, max: 8, step: .01, t: 'Waves over the measure. 0 is off: one smooth hill.' }, { k: 'w', l: 'Slice W', min: -1.5, max: 1.5, t: 'Where the 3D slice sits along the 4th axis' }, { k: 'ca', l: 'C up', min: -1.2, max: 1.2 }, { k: 'cb', l: 'C x', min: -1.2, max: 1.2 }, { k: 'cc', l: 'C y', min: -1.2, max: 1.2 }, { k: 'cd', l: 'C w', min: -1.2, max: 1.2 }, AMP]],
    // log(1 + |z|²) / 2^k, added over the steps. Once |z| is huge each further term equals the last, so the rest is added in one go before it overflows.
    wgsl: (j, pk) => `let c = ${pk.v4([j.ca, j.cb, j.cc, j.cd])}; let k = ${pk.v4([j.zoom, j.w, lim(j.steps, 1, 12), TAU * j.rings])}; var z = vec4f(p.z * k.x, p.x * k.x, p.y * k.x, k.y); var o = 0.0; var h = 0.5;
  for (var i = 0.0; i < k.z; i += 1.0) { z = vec4f(z.x * z.x - dot(z.yzw, z.yzw), 2.0 * z.x * z.yzw) + c; let m = dot(z, z); if (m > 1e12) { o += h * log(m) * (k.z - i); break; } o += h * log(1.0 + m) * min(1.0, k.z - i); h *= 0.5; }
  return ${pk.f(j.amp)} * ${j.rings > 0 ? 'cos(k.w * o)' : 'o'};`,
    pitch: j => 2 * j.zoom * (j.rings > 0 ? TAU * j.rings * 2.4 : 4),
    vary: (j, n, r, g) => { const C = ['ca', 'cb', 'cc', 'cd'] as const; if (n >= 1) { const v = C.map(() => r() + r() + r() - 1.5), l = Math.hypot(...v) || 1, q = .55 + .4 * r(); C.forEach((k, i) => j[k] = v[i] / l * q); j.w = (r() - .5) * .8; j.steps = 3 + Math.floor(r() * 4); j.zoom = .28 * 2 ** r(); j.rings = (1.5 + r() * 4.5) / j.steps; } else { for (const k of C) j[k] += g() * n * .3; j.w += g() * n * .4; j.zoom *= Math.exp(g() * n * .3); if (j.rings) j.rings = Math.max(.1, j.rings * Math.exp(g() * n * .4)); } },
    play: { k: 'w', to: [-1.2, 1.2], rate: .12, loop: false },
  },
};
/** Shader helpers beyond the ones in scene.ts, by field. ylm: a harmonic's cosine and sine parts at a direction; o is degree, order and scale. */
export const HELPERS: Partial<Record<FieldType, string>> = { harmonics: `fn ylm(n: vec3f, o: vec3f) -> vec2f { var e = vec2f(o.z, 0.0); for (var i = 0.0; i < o.y - 0.5; i += 1.0) { e = vec2f(e.x * n.x - e.y * n.y, e.x * n.y + e.y * n.x); }
  var a = 1.0; var b = 0.0; let m2 = o.y * o.y; for (var j = o.y + 1.0; j < o.x + 0.5; j += 1.0) { let i = j - 1.0; let t = sqrt((4.0 * j * j - 1.0) / (j * j - m2)) * (n.z * a - sqrt(max(i * i - m2, 0.0) / max(4.0 * i * i - 1.0, 1.0)) * b); b = a; a = t; } return e * a; }` };

export const FIELD_TYPES: { id: FieldType; name: string; note: string }[] = [{ id: 'kinetic', name: 'Kinetic', note: 'Bodies let go from rest and pulled together for a moment; the energy they pick up.' }, ...(Object.keys(FIELDS) as (keyof Fields)[]).map(id => ({ id, name: FIELDS[id].name, note: FIELDS[id].note }))];
export const isField = (s: unknown): s is FieldType => typeof s === 'string' && (s === 'kinetic' || Object.hasOwn(FIELDS, s));
export const fieldDefaults = (): Fields => Object.fromEntries((Object.keys(FIELDS) as (keyof Fields)[]).map(k => [k, FIELDS[k].make()])) as unknown as Fields;
/** Read the fields of a file. Every value must have the type of its default, and a choice must be one on offer, since choices end up in the shader's text. */
export function normaliseFields(x: any): Fields {
  const out = fieldDefaults() as any;
  for (const id of Object.keys(FIELDS) as (keyof Fields)[]) { const from = x?.[id], to = out[id], list = new Map(FIELDS[id].panel.flatMap(([, ...c]) => c).map(c => [c.k, c])); if (!from || typeof from !== 'object') continue;
    for (const k of Object.keys(to)) { const v = from[k], c = list.get(k); if (typeof v !== typeof to[k] || typeof v === 'number' && !Number.isFinite(v) || c && 'opts' in c && !c.opts.some(o => o[0] === v)) continue; to[k] = v; } }
  return out;
}
/** The numbers of the field in use. */
export const active = (d: Doc): Record<string, any> => d.field === 'kinetic' ? d.kernel : d.fields[d.field];
export const def = (t: Exclude<FieldType, 'kinetic'>) => FIELDS[t] as unknown as Def<Record<string, any>>;
/** The usual slope of the field per unit, relative to its spread: 3.5 for ORIGINAL. For the kinetic field it grows with the wave rate and the kernel scale. */
export const steepness = (d: Doc) => Math.max(.05, d.field === 'kinetic' ? 3.5 * d.kernel.rate / 15 * d.kernel.scale / .0433 : .72 * def(d.field).pitch(d.fields[d.field]));
