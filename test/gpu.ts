import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);
/** Headless WebGPU (Dawn) device with the adapter's full buffer limits. */
export async function device(): Promise<GPUDevice> {
  const gpu = create([]) as GPU;
  (globalThis as any).__gpu = gpu;               // keep alive
  const ad = await gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!ad) throw new Error('no adapter');
  const l = ad.limits;
  const d = await ad.requestDevice({ requiredLimits: {
    maxStorageBufferBindingSize: l.maxStorageBufferBindingSize, maxBufferSize: l.maxBufferSize } });
  d.addEventListener('uncapturederror', (e: any) => { console.error('GPU ERROR', e.error.message); process.exitCode = 1; });
  return d;
}
