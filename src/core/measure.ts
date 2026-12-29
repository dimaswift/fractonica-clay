/** The measuring body: a cylinder or box of real size, held against the piece to see whether something would fit. It never becomes part of the shape. */
import { type Doc, type Measure, type Part, type V3, partDefaults } from './doc.ts';
import { cadBounds, middle, rotRows } from './cad.ts';

export const GAUGE = 'measure';
/** How far around the body the fit check looks, and what still counts as touching. Millimetres in the exported file. */
export const REACH = 20, TOUCH = .05;
/** What the check found, in millimetres of the exported file. A distance is null when nothing is within reach on that side. `near` is the closest point in any direction, so also past an edge. */
export interface Fit { hit: boolean; near: number | null; deep: number; volume: number; side: number | null; above: number | null; below: number | null }

const base = partDefaults();
/** The body as a part, in the piece's own units, so the handles and outlines work on it. Its sizes are what the exported file will have to hold, hence the division. */
export const gaugePart = (m: Measure, scale: number): Part => ({ ...base, id: GAUGE, name: 'Measure', section: m.type === 'box' ? 'rect' : 'circle', w: m.w / scale, d: (m.type === 'box' ? m.d : m.w) / scale, h: m.h / scale, corner: 0, filTop: 0, filBot: 0, pos: m.pos, rot: m.rot });

/** World to body coordinates, as three rows with the offset last, then the half sizes and the kind: 1 cylinder, 2 box. */
export function gaugeRows(m: Measure, scale: number): number[] {
  const p = gaugePart(m, scale), R = rotRows(p.rot), c = middle(p);
  return [...[0, 1, 2].flatMap(j => { const a = R.map(r => r[j]); return [...a, -(a[0] * c[0] + a[1] * c[1] + a[2] * c[2])]; }), p.w / 2, p.d / 2, p.h / 2, m.type === 'box' ? 2 : 1];
}

/** Where a new body goes: standing on the floor of the first hollow shape, or in the middle of the piece. */
export function measureSpot(doc: Doc): V3 {
  const { lo, hi } = cadBounds(doc), c = doc.parts.find(p => p.on && p.op === 'add' && p.type === 'body' && p.hollow && p.arr === 'none' && !p.rot.some(v => v));
  return (c ? [c.pos[0], c.pos[1], c.pos[2] + (c.open === 'both' ? 0 : c.floor)] : [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, lo[2]]).map(v => +v.toFixed(3)) as V3;
}
export function newMeasure(doc: Doc): Measure {
  const { lo, hi } = cadBounds(doc), round = (v: number) => Math.max(1, v > 20 ? Math.round(v / 5) * 5 : Math.round(v)), w = round(Math.min(hi[0] - lo[0], hi[1] - lo[1]) * doc.scale * .35);
  return { on: true, type: 'cylinder', w, d: w, h: round((hi[2] - lo[2]) * doc.scale * .6), pos: measureSpot(doc), rot: [0, 0, 0] };
}
