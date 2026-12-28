/** Saved projects: kept in this browser's IndexedDB, and packed into one JSON file for backup. */
import { type Doc, newId, normalise } from './doc.ts';

export interface Project { id: string; name: string; doc: Doc; img: string; created: number; updated: number }
export interface Kept { img: string; doc: Doc }
export interface Backup { app: 'fractonica-clay'; kind: 'library'; v: 1; exported: string; projects: Project[]; kept: Kept[] }

/** The document as text, without the level that "Level follows the field" works out by itself. Equal text means the same piece. */
export function docKey(d: Doc): string { const n = normalise(d); if (n.apply.auto) n.apply = { ...n.apply, level: 0, range: 0 }; return JSON.stringify(n); }

const picture = (s: unknown) => typeof s === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s) ? s : '';
const isDoc = (d: any) => !!d && typeof d === 'object' && Array.isArray(d.parts) && !!d.kernel && typeof d.kernel === 'object';
const when = (t: unknown) => typeof t === 'number' && Number.isFinite(t) ? t : Date.now();

export const pack = (projects: Project[], kept: Kept[]): Backup => ({ app: 'fractonica-clay', kind: 'library', v: 1, exported: new Date().toISOString(), projects, kept });
/** Read a backup or a single saved piece. Throws when the text is neither. */
export function unpack(text: string): { single: boolean; projects: Project[]; kept: Kept[]; skipped: number } {
  const d = JSON.parse(text);
  if (d?.kind === 'library' && Array.isArray(d.projects)) {
    const good = d.projects.filter((p: any) => isDoc(p?.doc)), kept = (Array.isArray(d.kept) ? d.kept : []), gk = kept.filter((k: any) => isDoc(k?.doc));
    return { single: false, skipped: d.projects.length - good.length + kept.length - gk.length, kept: gk.map((k: any) => ({ img: picture(k.img), doc: normalise(k.doc) })),
      projects: good.map((p: any) => ({ id: typeof p.id === 'string' && p.id ? p.id : newId(), name: String(p.name || p.doc.name || 'Untitled'), doc: normalise(p.doc), img: picture(p.img), created: when(p.created), updated: when(p.updated) })) };
  }
  if (!isDoc(d)) throw new Error('Not a Clay file');
  const doc = normalise(d), t = Date.now(); return { single: true, skipped: 0, kept: [], projects: [{ id: newId(), name: doc.name, doc, img: '', created: t, updated: t }] };
}
/** What an import adds. Nothing already saved is ever replaced: the same piece is skipped, a different one under a taken id comes in as a copy. */
export function merge(have: Project[], incoming: Project[]): { add: Project[]; same: number } {
  const ids = new Map(have.map(p => [p.id, p])), seen = new Set(have.map(p => p.name + '\n' + docKey(p.doc))), add: Project[] = []; let same = 0;
  for (const p of incoming) { const k = p.name + '\n' + docKey(p.doc); if (seen.has(k)) { same++; continue; } seen.add(k); let q = p;
    if (ids.has(p.id)) { const name = `${p.name} (imported)`; q = { ...p, id: newId(), name, doc: { ...p.doc, name } }; const c = name + '\n' + docKey(q.doc); if (seen.has(c)) { same++; continue; } seen.add(c); }
    ids.set(q.id, q); add.push(q); }
  return { add, same };
}

let db: Promise<IDBDatabase> | null = null;
const open = () => db ??= new Promise<IDBDatabase>((res, rej) => { const r = indexedDB.open('fractonica-clay', 1); r.onupgradeneeded = () => r.result.createObjectStore('projects', { keyPath: 'id' }); r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); db = null; }; res(r.result); }; r.onerror = () => { db = null; rej(r.error); }; });
async function tx<T>(mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  const d = await open(); return new Promise((res, rej) => { const t = d.transaction('projects', mode), r = f(t.objectStore('projects')); t.oncomplete = () => res(r ? r.result : undefined as T); t.onabort = t.onerror = () => rej(t.error ?? r?.error); });
}
export const projects = {
  all: async () => (await tx<Project[]>('readonly', s => s.getAll())).sort((a, b) => b.updated - a.updated),
  get: (id: string) => tx<Project | undefined>('readonly', s => s.get(id)),
  put: (...p: Project[]) => tx<void>('readwrite', s => { for (const x of p) s.put(x); }),
  del: (id: string) => tx<void>('readwrite', s => { s.delete(id); }),
};
