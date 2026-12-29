import { type Doc, type Part, partDefaults, kernelDefaults, mapDefaults, applyDefaults, lookDefaults, fieldDefaults, type Kernel, type Mapping, type Apply } from './doc.ts';
import type { Fields } from './fields.ts';

export const part = (o: Partial<Part>): Part => ({ ...partDefaults(), ...o });
const doc = (name: string, parts: Partial<Part>[], apply: Partial<Apply> = {}, map: Partial<Mapping> = {}, kernel: Partial<Kernel> = {}): Doc =>
  ({ v: 1, name, scale: 1, measure: null, parts: parts.map(part), field: 'kinetic', fields: fieldDefaults(), kernel: { ...kernelDefaults(), ...kernel }, map: { ...mapDefaults(), ...map }, apply: { ...applyDefaults(), ...apply }, look: lookDefaults() });

/** The same piece shaped by another field. */
const using = <K extends keyof Fields>(field: K, o: Partial<Fields[K]>, d: Doc): Doc => { d.field = field; Object.assign(d.fields[field], o); return d; };
const plain: Partial<Mapping> = { mx: false, smooth: .1 };   // the new fields bring their own symmetry

export const PRESETS: { name: string; make: () => Doc }[] = [
  { name: 'Vase', make: () => doc('Vase', [
    { name: 'Vase', section: 'circle', w: 62, h: 140, side: 'curve', curve: [[0, 0], [0.32, 17], [0.72, -7], [1, 5]], filTop: 1.6, filBot: 3, hollow: true, wall: 7, floor: 6, inFil: 8, liner: 2.4, keepFloor: 3, keepRim: 1, easeBot: 26, easeTop: 22 }],
  { q: .55, blend: .5 }, { unit: 22, origin: [0, 0, 60], polar: 5, mx: false }) },
  { name: 'Cup', make: () => doc('Cup', [
    { name: 'Handle', type: 'ring', pos: [43, 0, 16], w: 46, h: 60, corner: 20, tube: 9, tubeW: 13, tubeR: 4.4, field: false },
    { name: 'Cup', w: 78, h: 92, corner: 0, flare: 3, filTop: 1.8, filBot: 6, hollow: true, wall: 5.5, floor: 5, inFil: 9, blend: 5, liner: 2.6 }],
  { mode: 'relief', amp: 1.4, contrast: 1.2, fadeTop: 22, fadeBot: 12, q: .5 }, { unit: 20, origin: [0, 0, 45] }) },
  { name: 'Square case', make: () => doc('Square case', [
    { name: 'Case', section: 'rect', w: 90, d: 90, h: 55, corner: 12, filTop: 1.4, filBot: 3, hollow: true, wall: 6, floor: 5, inFil: 4, liner: 0, keepFloor: 3, keepRim: 2, easeBot: 14, easeTop: 12 }],
  { q: .45, blend: .4 }, { unit: 24, origin: [0, 0, 27], my: true }) },
  { name: 'Holder', make: () => doc('Holder', [
    { name: 'Block', section: 'rect', w: 110, d: 74, h: 62, corner: 14, filTop: 3, filBot: 2, keepFloor: 3, easeBot: 12 },
    { name: 'Pockets', op: 'cut', field: false, section: 'circle', w: 26, h: 80, pos: [0, 0, 8], filBot: 3, filTop: 0, arr: 'grid', nx: 3, ny: 2, sx: 33, sy: 33 }],
  { q: .5, blend: .6, depth: 5 }, { unit: 22, origin: [0, 0, 31], my: true }) },
  { name: 'Lantern', make: () => doc('Lantern', [
    { name: 'Shade', section: 'lobed', sides: 6, lobe: 4, w: 84, h: 120, side: 'curve', twist: 60, curve: [[0, -6], [0.5, 8], [1, -16]], filTop: 1.2, filBot: 1.2, hollow: true, wall: 4, open: 'both', innerField: true, keepRim: 3, keepFloor: 3, easeBot: 14, easeTop: 14 }],
  { q: .34, blend: .3 }, { unit: 15, origin: [0, 0, 60], polar: 6, mx: false }) },
  { name: 'Sheet block', make: () => doc('Sheet block', [
    { name: 'Block', section: 'rect', w: 70, d: 70, h: 70, corner: 10, filTop: 6, filBot: 6 }],
  { mode: 'sheet', thickness: 2.4, q: .5, soft: 1 }, { unit: 16, origin: [0, 0, 35], my: true }) },
  { name: 'Original block', make: () => doc('Original block', [
    { name: 'Block', section: 'rect', w: 60, d: 60, h: 97.082, corner: 2.448, filTop: 2.448, filBot: 2.448 }],
  { auto: false, level: 12.99704, blend: 1 }, { unit: 10, origin: [0, 0, 48.541] }) },
  { name: 'Wave lamp', make: () => using('standing', { solid: 'dodeca', spacing: 1.5, freq: .8, fall: .6 }, doc('Wave lamp', [
    { name: 'Shade', w: 96, h: 130, side: 'curve', curve: [[0, -8], [.45, 9], [1, -14]], filTop: 1.2, filBot: 1.2, hollow: true, wall: 4.5, open: 'both', innerField: true, keepRim: 4, keepFloor: 4, easeBot: 16, easeTop: 16 }],
  { q: .42, blend: .3 }, { ...plain, unit: 20, origin: [0, 0, 65] })) },
  { name: 'Quasicrystal bowl', make: () => using('crystal', { axes: 'fold', fold: 9, rise: .8, freq: 1 }, doc('Quasicrystal bowl', [
    { name: 'Bowl', w: 84, h: 62, side: 'curve', curve: [[0, -6], [.4, 17], [1, 30]], filTop: 1.8, filBot: 3, hollow: true, wall: 7, floor: 6, inFil: 14, liner: 2.4, keepFloor: 2, keepRim: 1.5, easeBot: 14, easeTop: 12 }],
  { q: .5, blend: .35 }, { ...plain, unit: 24 })) },
  { name: 'Coral vase', make: () => using('coral', { freq: .8, grain: -.7, spread: .25 }, doc('Coral vase', [
    { name: 'Vase', w: 58, h: 150, side: 'curve', curve: [[0, 0], [.4, 16], [.8, -6], [1, 6]], filTop: 1.6, filBot: 3, hollow: true, wall: 7, floor: 6, inFil: 8, liner: 2.4, keepFloor: 2, keepRim: 1, easeBot: 24, easeTop: 20 }],
  { q: .5, blend: .35 }, { ...plain, unit: 20, origin: [0, 0, 70] })) },
  { name: 'Petal pot', make: () => using('harmonics', { l: 8, m: 8, freq: .35, spin: 1, mix: .35, l2: 9, m2: 0 }, doc('Petal pot', [
    { name: 'Pot', w: 88, h: 84, side: 'curve', curve: [[0, -8], [.45, 9], [1, 2]], filTop: 2.4, filBot: 4, hollow: true, wall: 6, floor: 6, inFil: 10, liner: 2.6 }],
  { mode: 'relief', amp: 3, contrast: 1.1, q: .5, fadeBot: 10, fadeTop: 14 }, { ...plain, unit: 24, origin: [0, 0, 40] })) },
];
/** Starting points for the Add menu. */


export const SHAPES: { name: string; part: Partial<Part> }[] = [
  { name: 'Box', part: { section: 'rect', w: 60, d: 40, h: 30, corner: 4 } },
  { name: 'Cylinder', part: { section: 'circle', w: 40, h: 40 } },
  { name: 'Prism', part: { section: 'polygon', w: 40, h: 40, sides: 6, corner: 3 } },
  { name: 'Vase', part: { section: 'circle', w: 60, h: 120, side: 'curve', hollow: true, wall: 6, floor: 5, inFil: 6, keepFloor: 3, easeBot: 22, easeTop: 18 } },
  { name: 'Cup', part: { section: 'circle', w: 78, h: 90, flare: 3, hollow: true, wall: 5, floor: 5, inFil: 8, filBot: 5, keepFloor: 3, easeBot: 18, easeTop: 14 } },
  { name: 'Case', part: { section: 'rect', w: 80, d: 80, h: 50, corner: 10, hollow: true, wall: 5, floor: 4, inFil: 3, keepFloor: 3, easeBot: 12, easeTop: 10 } },
  { name: 'Lobed', part: { section: 'lobed', w: 50, h: 60, sides: 6, lobe: 4 } },
  { name: 'Ball', part: { type: 'ellipsoid', w: 50, d: 50, h: 50 } },
  { name: 'Handle', part: { type: 'ring', w: 44, h: 58, corner: 19, tube: 9, tubeW: 12, tubeR: 4.4, field: false } },
  { name: 'Torus', part: { type: 'ring', w: 60, h: 60, corner: 30, tube: 12, tubeW: 12, tubeR: 6, rot: [90, 0, 0] } },
];
