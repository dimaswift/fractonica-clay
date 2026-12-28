/**
 * Dual marching cubes topology, derived rather than tabulated.
 * Each cell's crossing edges are linked into closed loops across its faces; each loop becomes one mesh vertex, and each
 * crossing grid edge becomes one quad. A face whose corners alternate in/out/in/out is ambiguous: both cells sharing it
 * use the same rule (cut the inside corners apart), so they always agree. If both of the face's segments belong to one
 * loop in *both* cells the mesh edge would be shared by four quads, so that face is flipped, which splits both loops.
 */
// corner i: x = i&1, y = i>>1&1, z = i>>2.  Edges: x-edges 0..3 (y + 2z), y-edges 4..7 (x + 2z), z-edges 8..11 (x + 2y)
export const EDGE: [number, number][] = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
const edgeOf = (a: number, b: number) => EDGE.findIndex(e => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a));
// faces: -x +x -y +y -z +z, corners in cyclic order
const FACE = [[0, 2, 6, 4], [1, 3, 7, 5], [0, 1, 5, 4], [2, 3, 7, 6], [0, 1, 3, 2], [4, 5, 7, 6]];
const FEDGE = FACE.map(f => f.map((c, i) => edgeOf(c, f[(i + 1) % 4])));

export interface Loops { count: number; loopOf: Int8Array; masks: number[] }
export function trace(cfg: number, flips: number): Loops {
  const link: number[][] = Array.from({ length: 12 }, () => []), ins = (c: number) => cfg >> c & 1;
  FACE.forEach((f, fi) => {
    const e = FEDGE[fi], x = [0, 1, 2, 3].filter(i => ins(f[i]) !== ins(f[(i + 1) % 4]));
    const j = (a: number, b: number) => { link[e[a]].push(e[b]); link[e[b]].push(e[a]); };
    if (x.length === 2) j(x[0], x[1]);
    else if (x.length === 4) { // segment around corner i joins edges i-1 and i
      const first = (ins(f[0]) ? 0 : 1) ^ (flips >> fi & 1);
      j((first + 3) % 4, first); j((first + 1) % 4, first + 2);
    }
  });
  const loopOf = new Int8Array(12).fill(-1), masks: number[] = [];
  for (let s = 0; s < 12; s++) if (link[s].length && loopOf[s] < 0) {
    const id = masks.length; let m = 0; const st = [s];
    while (st.length) { const e = st.pop()!; if (loopOf[e] >= 0) continue; loopOf[e] = id; m |= 1 << e; st.push(...link[e]); }
    masks.push(m);
  }
  return { count: masks.length, loopOf, masks };
}
/** Bit f set: face f is ambiguous and both of its segments lie on the same loop. */
export const PINCH = new Uint8Array(256);
for (let c = 0; c < 256; c++) { const t = trace(c, 0); FACE.forEach((f, fi) => {
  const s = f.map(k => c >> k & 1); if (s[0] === s[2] && s[1] === s[3] && s[0] !== s[1] && FEDGE[fi].every(e => t.loopOf[e] === t.loopOf[FEDGE[fi][0]])) PINCH[c] |= 1 << fi; }); }

const cache: (Loops | undefined)[] = new Array(256 * 64);
export const loops = (key: number) => cache[key] ??= trace(key & 255, key >> 8);
