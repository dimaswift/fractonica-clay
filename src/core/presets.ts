import { type Doc, type Part, partDefaults, kernelDefaults, mapDefaults, applyDefaults, lookDefaults, type Kernel, type Mapping, type Apply } from './doc.ts';

export const part = (o: Partial<Part>): Part => ({ ...partDefaults(), ...o });
const doc = (name: string, parts: Partial<Part>[], apply: Partial<Apply> = {}, map: Partial<Mapping> = {}, kernel: Partial<Kernel> = {}): Doc =>
  ({ v: 1, name, scale: 1, measure: null, parts: parts.map(part), kernel: { ...kernelDefaults(), ...kernel }, map: { ...mapDefaults(), ...map }, apply: { ...applyDefaults(), ...apply }, look: lookDefaults() });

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
