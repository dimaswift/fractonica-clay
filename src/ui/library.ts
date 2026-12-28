/** The Projects window: thumbnails of everything saved in this browser. */
import { type Doc, newId } from '../core/doc.ts';
import { projects, type Project } from '../core/store.ts';
import { el } from './controls.ts';

export interface LibraryHost {
  current(): string | null; open(p: Project): void; removed(id: string): void; renamed(p: Project): void; saveNew(): Promise<void>;
  importFiles(f: File[]): Promise<string>; exportAll(): Promise<string>; download(d: Doc): void; fail(e: unknown): void;
}
const date = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export class Library {
  private box = el('dialog', { class: 'lib', 'aria-label': 'Projects' }); private grid = el('div', { class: 'cards' }); private msg = el('p', { class: 'note', role: 'status' }); private h: LibraryHost;
  constructor(h: LibraryHost) {
    this.h = h; const pick = el('input', { type: 'file', accept: '.json,application/json', multiple: true, hidden: true, onchange: () => { const f = [...pick.files ?? []]; pick.value = ''; if (f.length) this.run('Importing…', () => h.importFiles(f)); } });
    this.box.append(el('div', { class: 'top' }, el('h2', {}, 'Projects'), el('span', { class: 'grow' }), pick,
      el('button', { type: 'button', class: 'btn', title: 'Add projects from a backup, or from single project files', onclick: () => pick.click() }, 'Import…'), el('button', { type: 'button', class: 'btn', title: 'Download every project as one file', onclick: () => this.run('Exporting…', () => h.exportAll()) }, 'Export all'),
      el('button', { type: 'button', class: 'btn main', title: 'Save what is open now as a separate project', onclick: () => this.run('Saving…', async () => { await h.saveNew(); return ''; }) }, 'Save as new'), el('button', { type: 'button', class: 'btn quiet', onclick: () => this.box.close() }, 'Close')), this.msg, this.grid);
    this.box.addEventListener('click', e => { if (e.target === this.box) this.box.close(); });
    this.box.addEventListener('dragover', e => e.preventDefault()); this.box.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); const f = [...e.dataTransfer?.files ?? []]; if (f.length) this.run('Importing…', () => h.importFiles(f)); });
    document.body.append(this.box);
  }
  get open() { return this.box.open; }
  close() { this.box.close(); }
  async show(text = '') { this.msg.textContent = text; await this.refresh(); if (!this.box.open) this.box.showModal(); }
  private async run(busy: string, f: () => Promise<string>) { this.msg.textContent = busy; try { this.msg.textContent = await f(); } catch (e: any) { this.msg.textContent = String(e?.message ?? e); } await this.refresh(); }
  async refresh() {
    let all: Project[]; try { all = await projects.all(); } catch (e) { this.grid.replaceChildren(); this.msg.textContent = 'This browser will not let the page store projects. Private windows often block it.'; this.h.fail(e); return; }
    const cur = this.h.current(); if (!all.length) { this.grid.replaceChildren(el('p', { class: 'note empty' }, 'Nothing saved yet. Press Save to keep the piece you are working on, or import project files.')); return; }
    this.grid.replaceChildren(...all.map(p => this.card(p, p.id === cur)));
  }
  private card(p: Project, cur: boolean) {
    const name = el('input', { value: p.name, 'aria-label': 'Project name', title: 'Click to rename', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') name.blur(); }, onchange: () => { const n = name.value.trim() || p.name; name.value = n; this.act(async () => { const q = await projects.get(p.id); if (!q) return; q.name = n; q.doc.name = n; await projects.put(q); p.name = n; this.h.renamed(q); }); } });
    const del = el('button', { type: 'button', class: 'lnk', onclick: () => { if (!del.classList.contains('sure')) { del.classList.add('sure'); del.textContent = 'Delete for good?'; setTimeout(() => { del.classList.remove('sure'); del.textContent = 'Delete'; }, 4000); return; } this.act(async () => { await projects.del(p.id); this.h.removed(p.id); await this.refresh(); }); } }, 'Delete');
    return el('article', { class: 'card' + (cur ? ' cur' : '') }, el('button', { type: 'button', class: 'pic', title: `Open ${p.name}`, 'aria-label': `Open ${p.name}`, onclick: () => { this.box.close(); this.h.open(p); } }, p.img ? el('img', { src: p.img, alt: '' }) : el('span', {}, 'No picture yet')), name,
      el('div', { class: 'meta' }, el('span', {}, cur ? 'Open now' : date(p.updated)), el('span', { class: 'grow' }), el('button', { type: 'button', class: 'lnk', onclick: () => this.act(async () => { const t = Date.now(), n = p.name + ' copy'; await projects.put({ ...p, id: newId(), name: n, doc: { ...structuredClone(p.doc), name: n }, created: t, updated: t }); await this.refresh(); }) }, 'Copy'), el('button', { type: 'button', class: 'lnk', title: 'Download as a file', onclick: () => this.h.download(p.doc) }, 'File'), del));
  }
  private async act(f: () => Promise<void>) { try { await f(); } catch (e) { this.msg.textContent = 'That did not work: ' + String((e as any)?.message ?? e); this.h.fail(e); } }
}
