/** The document: everything that defines a piece. Plain JSON, lengths in mm, angles in degrees unless noted. */
import { type FieldType, type Fields, fieldDefaults, isField, normaliseFields } from './fields.ts';
import { type Look, lookDefaults, normaliseLook } from './look.ts';
export type V3 = [number, number, number];
export type Section = 'circle' | 'rect' | 'polygon' | 'lobed';
export type PartType = 'body' | 'ellipsoid' | 'ring';
export type Op = 'add' | 'cut' | 'intersect';

export interface Part {
  id: string; name: string; type: PartType; on: boolean;
  op: Op;
  blend: number;                 // mm, smooth join with what is above it
  field: boolean;                // add: is this part textured?  cut: is the cut textured, or clean (after the field)?
  pos: V3; rot: V3;
  mir: [boolean, boolean, boolean]; mirAt: V3;   // a twin across the world plane x, y or z = mirAt
  arr: 'none' | 'grid' | 'polar';
  nx: number; ny: number; sx: number; sy: number; pn: number; pr: number;
  w: number; d: number; h: number;
  // body
  section: Section; corner: number; sides: number; lobe: number; twist: number;
  side: 'straight' | 'curve'; flare: number;
  curve: [number, number][];     // [height 0..1, offset of the half-width in mm]
  filTop: number; filBot: number;
  hollow: boolean; wall: number; floor: number; open: 'top' | 'both' | 'none'; inFil: number;
  innerField: boolean;           // does the field reach the inside surface?
  liner: number; keepFloor: number; keepRim: number;   // mm of guaranteed solid material
  easeBot: number; easeTop: number;   // mm over which the field grows from nothing, starting at the kept base / rim. 0 = abrupt
  // ring (upright loop: handles, frames, tori)
  tube: number; tubeW: number; tubeR: number;
}

export type Arrangement = 'tetra' | 'cube' | 'octa' | 'icosa' | 'dodeca' | 'ring' | 'line' | 'cell5' | 'cell16' | 'tesseract' | 'random' | 'custom';
export type Profile = 'wave' | 'triangle' | 'square' | 'pulse' | 'exp' | 'gauss' | 'inverse' | 'linear';
export type Observable = 'kinetic' | 'kineticM' | 'potential' | 'accel' | 'angular' | 'escape' | 'trap';

export interface Kernel {
  arrangement: Arrangement; size: number; core: boolean; count: number; seed: number;
  pts: string; wts: string;
  profile: Profile; rate: number;
  density: number; steps: number; dt: number; soften: number; forceK: number; spread: number;
  escape: number; escSoft: number;
  observable: Observable; integrator: 'verlet' | 'euler' | 'explicit'; response: 'log' | 'sqrt' | 'linear' | 'mean';
  vel: [number, number, number, number];
  scale: number; w: number; cx: number; cy: number; cz: number;
  rxw: number; ryw: number; rzw: number; rxy: number; rxz: number; ryz: number;  // radians, as in the spec
}
export interface Mapping {
  unit: number;                  // mm per field unit
  origin: V3;                    // mm, where the symmetry centre / field origin sits
  shift: V3;                     // field units, slides the field under the symmetry
  rot: V3; stretch: V3;
  mx: boolean; my: boolean; mz: boolean; smooth: number;
  polar: number; polarSmooth: number;
  twist: number;                 // degrees per field unit of height
  warp: number; warpRate: number; // field units the field is bent by, and bends per field unit
}
export type Mode = 'carve' | 'sheet' | 'relief' | 'off';
export interface Apply {
  mode: Mode; invert: boolean;
  auto: boolean; q: number;      // auto: level sits at this quantile of the field inside the shape
  level: number; range: number;
  blend: number;                 // field units, the spec's fillet where the field meets the walls
  depth: number;                 // carve: mm it may cut below the CAD surface. 0 = right through
  thickness: number; soft: number;   // sheet, mm
  amp: number; shape: 'smooth' | 'ridge' | 'terrace' | 'lines'; bands: number; contrast: number; // relief
  gradZ: number; fadeBot: number; fadeTop: number;
  join: number;                  // mm, blend between textured and kept-solid material
}
/** A cylinder or box to hold against the piece. Sizes are mm in the exported file; the position is that of the middle of its base, in the piece's own units like any shape's. */
export interface Measure { on: boolean; type: 'cylinder' | 'box'; w: number; d: number; h: number; pos: V3; rot: V3 }
/** field: which field shapes the piece. The kinetic field's numbers are in `kernel`, those of the others in `fields`; all are kept, so switching loses nothing.
 *  scale: how many times larger the exported file is than the lengths in here. Nothing about the shape depends on it. */
export interface Doc { v: 1; name: string; scale: number; parts: Part[]; field: FieldType; kernel: Kernel; fields: Fields; map: Mapping; apply: Apply; look: Look; measure: Measure | null }

let uid = 0;
export const newId = () => 'p' + Date.now().toString(36) + (uid++).toString(36);

export const partDefaults = (): Part => ({
  id: newId(), name: 'Body', type: 'body', on: true, op: 'add', blend: 0, field: true,
  pos: [0, 0, 0], rot: [0, 0, 0], mir: [false, false, false], mirAt: [0, 0, 0],
  arr: 'none', nx: 3, ny: 2, sx: 20, sy: 20, pn: 6, pr: 30,
  w: 60, d: 60, h: 60, section: 'circle', corner: 4, sides: 6, lobe: 3, twist: 0,
  side: 'straight', flare: 0, curve: [[0, 0], [0.35, 8], [0.75, -4], [1, 2]], filTop: 1, filBot: 2,
  hollow: false, wall: 4, floor: 4, open: 'top', inFil: 3, innerField: false,
  liner: 0, keepFloor: 0, keepRim: 0, easeBot: 0, easeTop: 0,
  tube: 8, tubeW: 12, tubeR: 4,
});

/** The kernel of ORIGINAL (original.json), exactly as in kinetic-field.md section 1. */
export const kernelDefaults = (): Kernel => ({
  arrangement: 'tetra', size: 55, core: true, count: 6, seed: 7, pts: '1 0 0 0\n0 1 0 0\n0 0 1 0\n0 0 0 1', wts: '',
  profile: 'wave', rate: 15,
  density: 0.06359693915192609, steps: 0, dt: 2.3423170371563566, soften: 0.05,
  forceK: 2.5015061211340197, spread: 0.00077857, escape: 4611.216245283059, escSoft: 0.9992080111683849,
  observable: 'kinetic', integrator: 'verlet', response: 'log', vel: [0, 0, 0, 0],
  scale: 0.043298738321925705, w: -3, cx: 0.46641, cy: 0.14332, cz: -0.72991,
  rxw: -1.16457, ryw: 0.59518, rzw: 2.35199, rxy: -2.13844, rxz: -2.9739, ryz: -2.15402,
});
export const mapDefaults = (): Mapping => ({
  unit: 20, origin: [0, 0, 0], shift: [0, 0, 0], rot: [0, 0, 0], stretch: [1, 1, 1],
  mx: true, my: false, mz: false, smooth: 0.10413981958762887, polar: 0, polarSmooth: 0.05, twist: 0, warp: 0, warpRate: .35,
});
export const applyDefaults = (): Apply => ({
  mode: 'carve', invert: false, auto: true, q: 0.6, level: 12.99704, range: 0.5, blend: 0.6, depth: 0,
  thickness: 2, soft: 0.6, amp: 1.5, shape: 'smooth', bands: 2, contrast: 1,
  gradZ: 0, fadeBot: 0, fadeTop: 0, join: 1,
});

export { lookDefaults, fieldDefaults };
export const SCALE_MIN = .05, SCALE_MAX = 50;
export const cleanScale = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(SCALE_MAX, Math.max(SCALE_MIN, +v.toPrecision(6))) : 1;
function normaliseMeasure(m: any): Measure | null {
  if (!m || typeof m !== 'object') return null; const size = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 40, v3 = (a: any) => [0, 1, 2].map(i => Number.isFinite(a?.[i]) ? +a[i] : 0) as V3;
  return { on: m.on === true, type: m.type === 'box' ? 'box' : 'cylinder', w: size(m.w), d: size(m.d), h: size(m.h), pos: v3(m.pos), rot: v3(m.rot) };
}
/** Fill in anything a saved or hand-written document leaves out. */
export function normalise(d: any): Doc {
  if (!d || typeof d !== 'object') throw new Error('Not a Clay document');
  return {
    v: 1, name: typeof d.name === 'string' ? d.name : 'Untitled', scale: cleanScale(d.scale),
    parts: (Array.isArray(d.parts) ? d.parts : []).map((p: any) => ({ ...partDefaults(), ...p, id: p.id ?? newId() })),
    field: isField(d.field) ? d.field : 'kinetic', kernel: { ...kernelDefaults(), ...d.kernel }, fields: normaliseFields(d.fields), map: { ...mapDefaults(), ...d.map }, apply: { ...applyDefaults(), ...d.apply }, look: normaliseLook(d.look), measure: normaliseMeasure(d.measure),
  };
}
