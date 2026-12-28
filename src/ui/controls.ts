type Kid = Node | string | null | undefined | false;
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, any> = {}, ...kids: Kid[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v === undefined) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e) (e as any)[k] = v; else e.setAttribute(k, v); }
  for (const c of kids) if (c || c === '') e.append(c as any); return e;
}
export const svg = (tag: string, at: Record<string, any> = {}) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) e.setAttribute(k, String(at[k])); return e; };

/** What a control tells the app: `live` while dragging, `commit` when a change is finished (one undo step). */
export interface Hooks { live(): void; commit(): void; rebuild(): void }
export interface NumOpt { min: number; max: number; step?: number; log?: boolean; int?: boolean; unit?: string; hard?: boolean; def?: number; title?: string; deg?: boolean }

export const fmt = (v: number) => { const a = Math.abs(v); return a >= 1000 ? v.toFixed(0) : a >= 100 ? String(+v.toFixed(1)) : a >= 1 || a === 0 ? String(+v.toFixed(3)) : String(+v.toPrecision(4)); };
const parse = (s: string) => { const v = Number(s.replace(',', '.').replace(/[^\d.eE+-]/g, '')); return s.trim() && Number.isFinite(v) ? v : null; };
export const live = new Set<() => void>();        // controls that need to follow values changed elsewhere (auto level, animation)

let ids = 0;
export function num<T extends object>(h: Hooks, label: string, o: T, key: keyof T & (string | number), c: NumOpt, extra?: HTMLElement): HTMLElement {
  const k = c.deg ? 180 / Math.PI : 1, get = () => (o[key] as unknown as number) * k, set = (v: number) => { (o as any)[key] = (c.int ? Math.round(v) : v) / k; };
  const toS = (v: number) => c.log ? Math.log(Math.max(v, 1e-9) / c.min) / Math.log(c.max / c.min) : (v - c.min) / (c.max - c.min), fromS = (t: number) => c.log ? c.min * (c.max / c.min) ** t : c.min + t * (c.max - c.min);
  const id = 'c' + ids++, r = el('input', { type: 'range', min: '0', max: '1', step: c.int ? String(1 / (c.max - c.min)) : 'any', 'aria-label': label }), t = el('input', { type: 'text', id, inputMode: 'decimal', spellcheck: false });
  const show = () => { const v = get(), p = Math.min(1, Math.max(0, toS(v))); r.value = String(p); r.style.setProperty('--p', p * 100 + '%'); if (document.activeElement !== t) t.value = fmt(v); };
  r.addEventListener('input', () => { let v = fromS(+r.value); if (c.step) v = Math.round(v / c.step) * c.step; set(v); show(); h.live(); }); r.addEventListener('change', () => h.commit());
  const typed = () => { const v = parse(t.value); if (v !== null && v !== +fmt(get())) { set(c.hard ? Math.min(c.max, Math.max(c.min, v)) : v); h.live(); h.commit(); } t.value = fmt(get()); show(); };
  t.addEventListener('focus', () => t.select()); t.addEventListener('blur', typed);
  t.addEventListener('keydown', e => { if (e.key === 'Enter') { typed(); t.select(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const s = (c.int ? 1 : c.step ?? (c.log ? get() * .02 : (c.max - c.min) / 200)) * (e.shiftKey ? 10 : 1); set(get() + (e.key === 'ArrowUp' ? s : -s)); t.value = fmt(get()); show(); h.live(); h.commit(); } });
  const lab = el('label', { htmlFor: id, title: c.title ?? label }, c.unit ? `${label}` : label); if (c.def !== undefined) { lab.title += `\nDouble-click to reset to ${fmt(c.def * k)}`; lab.addEventListener('dblclick', () => { (o as any)[key] = c.def; show(); h.live(); h.commit(); }); }
  show(); const row = el('div', { class: 'row' }, extra ? el('span', { style: 'display:flex;align-items:center;gap:2px;min-width:0' }, lab, extra) : lab, r, t); (row as any).show = show; live.add(show); return row;
}
export function toggle<T extends object>(h: Hooks, label: string, o: T, key: keyof T, rebuild = false, title?: string) {
  const i = el('input', { type: 'checkbox', checked: !!o[key] }); i.addEventListener('change', () => { (o as any)[key] = i.checked; h.live(); h.commit(); if (rebuild) h.rebuild(); }); return el('label', { class: 'tog', title }, i, label);
}
export function color<T extends object>(h: Hooks, label: string, o: T, key: keyof T) {
  const i = el('input', { type: 'color', value: String(o[key]), 'aria-label': label }), t = el('span', { class: 'hex' }, String(o[key]));
  i.addEventListener('input', () => { (o as any)[key] = i.value; t.textContent = i.value; h.live(); }); i.addEventListener('change', () => h.commit()); return el('label', { class: 'row wide col' }, el('span', { class: 'lab' }, label), el('span', {}, i, t));
}
export function seg<V extends string>(opts: [V, string, string?][], get: () => V, set: (v: V) => void) {
  const d = el('div', { class: 'seg', role: 'group' }), sync = () => { bs.forEach((b, i) => { const on = opts[i][0] === get(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); };
  const bs = opts.map(([v, l, t]) => el('button', { type: 'button', title: t, onclick: () => { set(v); sync(); } }, l)); d.append(...bs); sync(); (d as any).sync = sync; return d;
}
export function choice<T extends object>(h: Hooks, label: string, o: T, key: keyof T, opts: [string, string][]) {
  const s = el('select', { 'aria-label': label, onchange: () => { (o as any)[key] = s.value; h.live(); h.commit(); h.rebuild(); } }, ...opts.map(([v, l]) => el('option', { value: v, selected: o[key] === (v as any) }, l))); return el('div', { class: 'row wide' }, el('span', { class: 'lab' }, label), s);
}
/** Three numbers in a row; drag sideways on a number to scrub it. */
export function triple(h: Hooks, label: string, a: number[], step: number, names = ['X', 'Y', 'Z']) {
  return el('div', { class: 'trip' }, el('span', { class: 'lab' }, label), ...a.map((_, i) => {
    const t = el('input', { value: fmt(a[i]), inputMode: 'decimal', 'aria-label': `${label} ${names[i]}`, title: `${names[i]}: drag sideways or type` });
    const typed = () => { const v = parse(t.value); if (v !== null && v !== +fmt(a[i])) { a[i] = v; h.live(); h.commit(); } t.value = fmt(a[i]); };
    t.addEventListener('blur', typed); t.addEventListener('keydown', e => { if (e.key === 'Enter') { typed(); t.select(); } if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); a[i] += (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1); t.value = fmt(a[i]); h.live(); h.commit(); } });
    t.addEventListener('pointerdown', e => { if (document.activeElement === t) return; const x0 = e.clientX, v0 = a[i]; let moved = false; e.preventDefault(); t.setPointerCapture(e.pointerId);
      const mv = (m: PointerEvent) => { const d = m.clientX - x0; if (Math.abs(d) > 2) moved = true; if (moved) { a[i] = v0 + Math.round(d / 2) * step * (m.shiftKey ? 10 : 1); t.value = fmt(a[i]); h.live(); } };
      t.addEventListener('pointermove', mv); t.addEventListener('pointerup', () => { t.removeEventListener('pointermove', mv); if (moved) h.commit(); else { t.focus(); t.select(); } }, { once: true }); });
    live.add(() => { if (document.activeElement !== t) t.value = fmt(a[i]); }); return t; }));
}
const shut = new Set<string>(JSON.parse(localStorage.getItem('clay.shut') ?? '["Layer 2","Glaze and film","Bodies","Dynamics","Tilt of the slice","Repeat"]'));
export function section(title: string, ...kids: Kid[]) {
  const s = el('section', { class: 'sec' + (shut.has(title) ? ' shut' : '') }), b = el('button', { type: 'button', 'aria-expanded': String(!shut.has(title)), onclick: () => { const c = s.classList.toggle('shut'); b.setAttribute('aria-expanded', String(!c)); if (c) shut.add(title); else shut.delete(title); localStorage.setItem('clay.shut', JSON.stringify([...shut])); } }, title);
  s.append(el('h3', {}, b), el('div', { class: 'in' }, ...kids)); return s;
}
const I: Record<string, string> = { eye: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6.2a1.8 1.8 0 100 3.6 1.8 1.8 0 000-3.6', eyeoff: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM3 13L13 3', up: 'M8 13V3M4 7l4-4 4 4', down: 'M8 3v10M4 9l4 4 4-4', copy: 'M6 6h7v7H6zM3 10V3h7', del: 'M4 4l8 8M12 4l-8 8', play: 'M5 3l8 5-8 5z', pause: 'M5 3v10M11 3v10' };
export const icon = (n: string, title: string, on: (e: MouseEvent) => void, cls = '') => { const b = el('button', { type: 'button', class: 'ico ' + cls, title, 'aria-label': title, onclick: on }); setIcon(b, n); return b; };
export const setIcon = (b: HTMLElement, n: string) => { const s = svg('svg', { viewBox: '0 0 16 16' }); s.append(svg('path', { d: I[n] })); b.replaceChildren(s); };
