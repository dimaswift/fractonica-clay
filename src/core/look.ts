/** How a piece is shown: its layered material and its surroundings. Nothing here changes the geometry or the exported file. */
import type { Kernel, V3 } from './doc.ts';

/** What a layer follows, all sampled from the kinetic field and its gradient at the surface point. Each runs 0..1. */
export type Drive = 'value' | 'slope' | 'facing' | 'updown' | 'ridge';
export type Env = 'studio' | 'daylight' | 'sunset' | 'neon' | 'gallery';
export interface Layer { color: string; rough: number; metal: number }
export interface Material {
  name: string;
  base: Layer; top: Layer;                            // the top layer covers the base where its drive is above `at`
  by: Drive; at: number; soft: number; bands: number; // bands > 0 repeats the layer that many times over the drive's range
  reach: number;                                      // field units between the gradient samples: larger is smoother
  glaze: number; glazeColor: string; glazeDepth: number; glazeRough: number; glazeBy: Drive; pool: number;  // a clear coat whose thickness follows a drive
  film: number; filmNm: number; filmVary: number;     // thin-film colour; its thickness follows the glaze's drive
  grain: number;                                      // brushed along the gradient
}
export interface Look { mat: Material; env: Env; turn: number; bright: number; backdrop: boolean }

const L = (color: string, rough: number, metal = 0): Layer => ({ color, rough, metal });
const M = (name: string, base: Layer, top: Layer, o: Partial<Material> = {}): Material => ({ name, base, top, by: 'value', at: .5, soft: .3, bands: 0, reach: .04, glaze: 0, glazeColor: '#ffffff', glazeDepth: 1, glazeRough: .05, glazeBy: 'ridge', pool: .6, film: 0, filmNm: 420, filmVary: .5, grain: 0, ...o });
export const MATERIALS: Material[] = [
  M('Stoneware', L('#cbc1b7', .85), L('#b9a795', .75), { by: 'ridge', at: .75, soft: .3 }),
  M('Porcelain', L('#dddad4', .5), L('#cfd8de', .45), { by: 'ridge', at: .7, glaze: 1, glazeColor: '#e6f0f2', glazeDepth: .5, glazeRough: .04 }),
  M('Celadon', L('#c9d6c4', .6), L('#a9764c', .8), { by: 'ridge', at: .9, soft: .12, glaze: 1, glazeColor: '#a3c9b8', glazeDepth: 1.9, glazeRough: .05, pool: .9 }),
  M('Cobalt glaze', L('#e4e2dc', .5), L('#7b4a2c', .7), { by: 'ridge', at: .92, soft: .1, glaze: 1, glazeColor: '#6f8fd0', glazeDepth: 2.6, glazeRough: .06, pool: .9 }),
  M('Terracotta', L('#c4774f', .9), L('#e9d5bd', .85), { by: 'slope', at: .72, soft: .2 }),
  M('Kintsugi', L('#1d1f22', .35), L('#f2bd57', .22, 1), { by: 'value', bands: 2, at: .94, soft: .025, glaze: .6, glazeRough: .08, glazeColor: '#ffffff', glazeDepth: 0 }),
  M('Patina bronze', L('#b0713f', .32, 1), L('#5aa690', .85), { by: 'ridge', at: .74, soft: .2, reach: .06 }),
  M('Brushed steel', L('#c6c9cc', .34, 1), L('#8f9499', .42, 1), { by: 'slope', at: .55, soft: .4, grain: .9 }),
  M('Damascus', L('#d4d6d8', .2, 1), L('#4a4d52', .5, 1), { by: 'value', bands: 7, at: .5, soft: .22 }),
  M('Titanium', L('#b9b4b0', .24, 1), L('#9a9694', .3, 1), { by: 'slope', at: .6, soft: .4, film: .75, filmNm: 250, filmVary: .45, glazeBy: 'value', grain: .3 }),
  M('Oil slick', L('#0d0e11', .25), L('#15161c', .12), { glaze: 1, glazeRough: .03, glazeDepth: 0, film: .9, filmNm: 480, filmVary: 1, glazeBy: 'updown' }),
  M('Pearl', L('#efe6e1', .4), L('#e2dcea', .35), { by: 'facing', soft: .5, glaze: .8, glazeRough: .12, glazeDepth: 0, film: .45, filmNm: 380, filmVary: .5, glazeBy: 'facing' }),
  M('Lacquer', L('#a5170f', .4), L('#120c0b', .35), { by: 'value', bands: 3, at: .62, soft: .06, glaze: 1, glazeRough: .03, glazeDepth: 0 }),
  M('Gold', L('#f4c063', .16, 1), L('#d6933a', .38, 1), { by: 'ridge', at: .6, soft: .4 }),
  M('Chrome', L('#dfe2e4', .04, 1), L('#aeb4b9', .22, 1), { by: 'slope', at: .85, soft: .15 }),
  M('Basalt', L('#5f6163', .8), L('#2b2c2f', .45), { by: 'facing', at: .55, soft: .3 }),
];
export const DRIVES: [Drive, string][] = [['value', 'Field value'], ['slope', 'Steepness'], ['ridge', 'Ridges, not hollows'], ['facing', 'Facing the gradient'], ['updown', 'Gradient up or down']];

/** Each surrounding: its picture is drawn in env.ts by the same index; the key light also casts the shadows. */
export const ENVS: { id: Env; name: string; key: V3; col: V3; size: number; sky: [V3, V3] }[] = [
  { id: 'studio', name: 'Studio', key: [-.48, -.52, .71], col: [2.05, 1.93, 1.76], size: .34, sky: [[.335, .35, .36], [.10, .108, .115]] },
  { id: 'daylight', name: 'Daylight', key: [-.40, -.55, .73], col: [2.5, 2.3, 1.95], size: .13, sky: [[.44, .52, .60], [.17, .21, .26]] },
  { id: 'sunset', name: 'Sunset', key: [-.80, -.50, .33], col: [2.7, 1.45, .70], size: .15, sky: [[.40, .27, .23], [.10, .085, .125]] },
  { id: 'neon', name: 'Neon', key: [-.62, -.55, .56], col: [.95, .3, .85], size: .3, sky: [[.085, .075, .13], [.02, .02, .038]] },
  { id: 'gallery', name: 'Gallery', key: [-.45, -.35, .82], col: [1.7, 1.68, 1.62], size: .4, sky: [[.60, .60, .585], [.33, .33, .325]] },
];
export const lookDefaults = (): Look => ({ mat: structuredClone(MATERIALS[0]), env: 'studio', turn: 0, bright: 1, backdrop: false });

const hex = (s: unknown, d: string) => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s) ? s : d, one = <T,>(v: any, of: T[], d: T) => of.includes(v) ? v as T : d;
/** Fill in and check a look read from a file. */
export function normaliseLook(x: any): Look {
  const d = lookDefaults(), m = x?.mat ?? {}, D = DRIVES.map(q => q[0]), num = (v: unknown, z: number) => typeof v === 'number' && Number.isFinite(v) ? v : z;
  const layer = (v: any, z: Layer): Layer => ({ color: hex(v?.color, z.color), rough: num(v?.rough, z.rough), metal: num(v?.metal, z.metal) }), z = MATERIALS.find(q => q.name === m.name) ?? d.mat, n = (k: keyof Material) => num(m[k], z[k] as number);
  return { env: one(x?.env, ENVS.map(e => e.id), d.env), turn: num(x?.turn, d.turn), bright: num(x?.bright, d.bright), backdrop: x?.backdrop === true, mat: { name: typeof m.name === 'string' ? m.name : z.name, base: layer(m.base, z.base), top: layer(m.top, z.top), by: one(m.by, D, z.by), at: n('at'), soft: n('soft'), bands: n('bands'), reach: n('reach'),
    glaze: n('glaze'), glazeColor: hex(m.glazeColor, z.glazeColor), glazeDepth: n('glazeDepth'), glazeRough: n('glazeRough'), glazeBy: one(m.glazeBy, D, z.glazeBy), pool: n('pool'), film: n('film'), filmNm: n('filmNm'), filmVary: n('filmVary'), grain: n('grain') } };
}

export const linear = (h: string): V3 => [1, 3, 5].map(i => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; }) as V3;
export const LOOK_VEC4 = 12;
/** The look as the shader's uniform block; see struct notes in shaders.ts. */
export function packLook(l: Look, k: Kernel): Float32Array<ArrayBuffer> {
  const m = l.mat, e = ENVS.find(q => q.id === l.env) ?? ENVS[0], o = new Float32Array(LOOK_VEC4 * 4), a = l.turn * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), D = (d: Drive) => DRIVES.findIndex(q => q[0] === d), n = Math.hypot(...e.key), key = e.key.map(v => v / n);
  // steepness grows with the wave rate and the kernel scale, so it is measured against them: 3.5 is typical of ORIGINAL
  const s0 = Math.max(.05, 3.5 * k.rate / 15 * k.scale / .0433);
  o.set([...linear(m.base.color), Math.max(.03, m.base.rough), ...linear(m.top.color), Math.max(.03, m.top.rough), m.base.metal, m.top.metal, D(m.by), m.at, Math.max(.004, m.soft), Math.max(0, m.bands), Math.max(.002, m.reach), m.grain,
    ...linear(m.glazeColor), m.glaze, m.glazeDepth, Math.max(.02, m.glazeRough), D(m.glazeBy), m.pool, m.film, m.filmNm, m.filmVary, +l.backdrop,
    c * key[0] - s * key[1], s * key[0] + c * key[1], key[2], e.size, ...e.col.map(v => v * l.bright), c, ...e.sky[0].map(v => v * l.bright), s, ...e.sky[1].map(v => v * l.bright), l.bright, 1 / s0, 0, 0, 0]);
  return o;
}
