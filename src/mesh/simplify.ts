import { MeshoptSimplifier } from 'meshoptimizer';
import type { Simplify } from './mesher.ts';
/** Edge collapse that stays within `tol` mm of the surface. The true surface normals count as error too: a 1/16 change in
 *  normal weighs as much as the whole position tolerance, so curved areas keep their smooth shading. `lock` pins vertices. */
export async function simplifier(): Promise<Simplify> {
  await MeshoptSimplifier.ready;
  return (idx, pos, nrm, tol, lock) => { const w = tol * 16; return MeshoptSimplifier.simplifyWithAttributes(idx, pos, 3, nrm, 3, [w, w, w], lock, 0, tol, ['ErrorAbsolute'])[0] as Uint32Array; };
}
