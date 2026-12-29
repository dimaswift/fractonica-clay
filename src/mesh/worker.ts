/** Meshing runs here, on its own GPU device, so the interface never blocks. */
import { buildMesh, toSTL, type MeshOptions } from './mesher.ts';
import { simplifier } from './simplify.ts';
import type { Doc } from '../core/doc.ts';
let dev: Promise<GPUDevice> | undefined, stop = false;
const device = () => dev ??= (async () => {
  const ad = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }); if (!ad) throw new Error('WebGPU is not available in workers in this browser');
  const d = await ad.requestDevice({ requiredLimits: { maxBufferSize: ad.limits.maxBufferSize, maxStorageBufferBindingSize: ad.limits.maxStorageBufferBindingSize } });
  d.lost.then(() => { dev = undefined; }); return d;
})();
const post = (m: any, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t);
self.onmessage = async (e: MessageEvent<{ type: 'build'; doc: Doc; opt: MeshOptions } | { type: 'cancel' }>) => {
  if (e.data.type === 'cancel') { stop = true; return; }
  stop = false; const { doc, opt } = e.data;
  try {
    const m = await buildMesh(await device(), doc, opt, (f, what) => post({ type: 'progress', f, what }), await simplifier(), () => stop);
    const stl = toSTL(m.pos, m.idx, doc.name, doc.scale);
    post({ type: 'done', mesh: m, stl, scale: doc.scale }, [m.pos.buffer, m.idx.buffer, stl.buffer]);
  } catch (err: any) { post({ type: 'error', message: String(err?.message ?? err) }); }
};
