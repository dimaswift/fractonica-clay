import './style.css';
import { type Doc, type Part, type V3, normalise, newId, partDefaults, kernelDefaults, mapDefaults, applyDefaults, type Mode } from './core/doc.ts';
import { PRESETS, SHAPES } from './core/presets.ts';
import { compile } from './core/scene.ts';
import { flip, localBox, middle, partCorners, twins } from './core/cad.ts';
import { docKey, merge, pack, projects, unpack, type Kept, type Project } from './core/store.ts';
import { rng } from './core/lattice.ts';
import { DRIVES, ENVS, MATERIALS, type Material } from './core/look.ts';
import { gridFor, type Mesh, type MeshOptions } from './mesh/mesher.ts';
import { Viewer, type FieldStats } from './gpu/viewer.ts';
import { el, num, toggle, seg, choice, color, triple, section, icon, setIcon, fmt, live, type Hooks } from './ui/controls.ts';
import { curveEditor } from './ui/curve.ts';
import { Gizmo, pickParts, rayAt } from './ui/gizmo.ts';
import { Library } from './ui/library.ts';

const store = { get: (k: string) => { try { return JSON.parse(localStorage.getItem('clay.' + k) ?? 'null'); } catch { return null; } }, set: (k: string, v: unknown) => { try { localStorage.setItem('clay.' + k, JSON.stringify(v)); return true; } catch { return false; } } };
let doc: Doc; try { doc = normalise(store.get('doc')); } catch { doc = PRESETS[0].make(); }
let giz = false, shot = 0; // handles showing; which background picture is being taken
let sel = doc.parts[doc.parts.length - 1]?.id ?? '', stats: FieldStats | null = null, playing = 0, playDir = 1;
const exp: MeshOptions & { cell: number } = { cell: .4, relax: 3, pieces: 'large', tolerance: 0, ...store.get('export') };

// ---------------------------------------------------------------- layout
const gpu = el('canvas', { id: 'gpu', tabIndex: 0, 'aria-label': '3D preview' }), over = el('canvas', { id: 'over' }), left = el('div', { class: 'scroll' }), right = el('div', { class: 'scroll' });
const hud = el('div', { class: 'hud', role: 'status' }), snapsEl = el('div', { class: 'snaps' }), bar = el('div', { class: 'bar' }), exportEl = el('div', { class: 'export' }), mainEl = el('main', {}, gpu, over, bar, el('div', { class: 'foot' }, hud, snapsEl));
const nameIn = el('input', { class: 'name', 'aria-label': 'Name', onchange: () => { doc.name = nameIn.value || 'Untitled'; commit(); } }), undoB = el('button', { class: 'btn quiet', title: 'Undo (⌘Z)', onclick: () => step(-1) }, 'Undo'), redoB = el('button', { class: 'btn quiet', title: 'Redo (⇧⌘Z)', onclick: () => step(1) }, 'Redo');
const menu = el('div', { class: 'menu', hidden: true }, ...PRESETS.map(p => el('button', { type: 'button', onclick: () => { menu.hidden = true; load(p.make(), true); } }, p.name))), newB = el('button', { class: 'btn', 'aria-haspopup': 'true', onclick: () => { menu.style.left = newB.offsetLeft + 'px'; menu.hidden = !menu.hidden; } }, 'New from…');
const keepB = el('button', { class: 'btn', onclick: () => keep() }, 'Save');
const file = el('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => { const f = file.files?.[0]; file.value = ''; if (f) openFile(f); } });
document.getElementById('app')!.append(el('header', {}, el('b', {}, 'Fractonica Clay'), nameIn, newB, menu, undoB, redoB, el('span', { class: 'grow' }), file, el('button', { class: 'btn quiet', title: 'Open a project file or a backup', onclick: () => file.click() }, 'Open file'), el('button', { class: 'btn quiet', title: 'Save this project as a file', onclick: () => saveFile(doc) }, 'Download'), el('button', { class: 'btn', title: 'Everything saved in this browser', onclick: () => lib.show() }, 'Projects'), keepB),
  el('aside', { class: 'l', 'aria-label': 'Shape' }, left), mainEl, el('aside', { class: 'r', 'aria-label': 'Field' }, right, exportEl));
document.addEventListener('pointerdown', e => { if (!menu.hidden && !menu.contains(e.target as Node) && e.target !== newB) menu.hidden = true; });
const slugOf = (s: string) => s.trim().replace(/[^\w-]+/g, '-').toLowerCase() || 'clay', slug = () => slugOf(doc.name);
const saveFile = (d: Doc) => download(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }), slugOf(d.name) + '.json');
function download(b: Blob, name: string) { const a = el('a', { href: URL.createObjectURL(b), download: name }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
let toastT = 0; function toast(s: string, info = false) { mainEl.querySelector('.toast')?.remove(); const t = el('div', { class: 'toast' + (info ? ' info' : ''), role: 'alert' }, s); mainEl.append(t); clearTimeout(toastT); toastT = window.setTimeout(() => t.remove(), 7000); }
/** A single project file goes by its file name when that was changed, since people rename files rather than what is inside. */
function readFile(f: File, text: string) { const u = unpack(text), p = u.projects[0], base = f.name.replace(/\.json$/i, '').replace(/ \(\d+\)$/, ''); if (u.single && base && slugOf(base) !== slugOf(p.name)) p.name = p.doc.name = base; return u; }
async function openFile(f: File) { try { const u = readFile(f, await f.text()); if (u.single) load(u.projects[0].doc, true); else lib.show(await importFiles([f])); } catch { toast(`${f.name} isn't a Clay project.`); } }

// ---------------------------------------------------------------- history
// Which saved project the open piece belongs to. History entries share it, so undoing past an Open also returns to the right project.
interface Work { id: string | null; saved: string }
let work: Work = { id: store.get('cur'), saved: '' };
const past: { s: string; work: Work }[] = []; let at = -1;
const v = new Viewer(gpu), gizmo = new Gizmo(v.cam);
function edited() { shot = 0; v.setDoc(doc); meshStale(); drawOver(); }
function commit() { const s = JSON.stringify(doc); if (s === past[at]?.s && work === past[at].work) return; past.splice(at + 1); past.push({ s, work }); if (past.length > 200) past.shift(); at = past.length - 1; store.set('doc', doc); sync(); }
function step(d: number) { if (at + d < 0 || at + d >= past.length) return; at += d; doc = normalise(JSON.parse(past[at].s)); work = past[at].work; store.set('cur', work.id); store.set('doc', doc); rebuild(); edited(); }
function sync() { undoB.disabled = at <= 0; redoB.disabled = at >= past.length - 1; nameIn.value = doc.name; exportInfo(); saveMark(); }
function load(d: Doc, frame = false, w: Work = { id: null, saved: '' }) { stopPlay(); giz = false; if (dirty()) toast(`“${doc.name}” had unsaved changes. Undo brings it back.`, true); work = w; w.saved ||= docKey(d); store.set('cur', w.id); doc = d; sel = doc.parts[doc.parts.length - 1]?.id ?? ''; rebuild(); edited(); commit(); if (frame) frameAll(); }
function frameAll() { const s = compile(doc); v.cam.frame(s.lo, s.hi, gpu.clientWidth / gpu.clientHeight); v.touch(); drawOver(); }
let raf = 0; const h: Hooks = { live: () => { raf ||= requestAnimationFrame(() => { raf = 0; edited(); exportInfo(); }); }, commit: () => commit(), rebuild: () => rebuild() };
function rebuild() { live.clear(); const a = left.scrollTop, b = right.scrollTop; buildShape(); buildField(); buildBar(); left.scrollTop = a; right.scrollTop = b; sync(); }

// ---------------------------------------------------------------- shape panel
function buildShape() {
  const list = el('ul', { class: 'parts' }, ...doc.parts.map((p, i) => {
    const mv = (d: number) => { const j = i + d; if (j < 0 || j >= doc.parts.length) return; [doc.parts[i], doc.parts[j]] = [doc.parts[j], doc.parts[i]]; rebuild(); edited(); commit(); };
    return el('li', { class: (p.id === sel ? 'sel ' : '') + (p.on ? '' : 'off') }, el('button', { type: 'button', class: 'pn', 'aria-pressed': String(p.id === sel), onclick: () => { select(p.id); }, ondblclick: () => { const n = prompt('Name', p.name); if (n) { p.name = n; rebuild(); commit(); } } }, el('i', { class: p.op }, { add: '+', cut: '−', intersect: '∩' }[p.op]), el('span', {}, p.name)),
      icon('up', 'Move up', () => mv(-1)), icon('down', 'Move down', () => mv(1)), icon('copy', 'Duplicate', () => { const c = { ...structuredClone(p), id: newId(), name: p.name + ' copy' }; doc.parts.splice(i + 1, 0, c); sel = c.id; giz = true; rebuild(); edited(); commit(); }),
      icon('del', 'Delete', () => { doc.parts.splice(i, 1); if (sel === p.id) sel = doc.parts[Math.max(0, i - 1)]?.id ?? ''; rebuild(); edited(); commit(); }), icon(p.on ? 'eye' : 'eyeoff', p.on ? 'Hide' : 'Show', () => { p.on = !p.on; rebuild(); edited(); commit(); }, 'eye')); }));
  const add = el('div', { class: 'grid' }, ...SHAPES.map(s => el('button', { type: 'button', title: `Add ${s.name.toLowerCase()}`, onclick: () => { const p: Part = { ...partDefaults(), ...structuredClone(s.part), name: s.name }; if (doc.parts.some(q => q.on && q.op === 'add')) { const b = compile(doc); p.pos = [b.hi[0], (b.lo[1] + b.hi[1]) / 2, 0].map(x => +x.toFixed(1)) as V3; } doc.parts.push(p); sel = p.id; giz = true; rebuild(); edited(); commit(); } }, s.name)));
  const p = doc.parts.find(x => x.id === sel);
  left.replaceChildren(el('section', { class: 'sec' }, el('h3', { style: 'padding:9px 12px 5px;font-size:inherit' }, 'Shape'), list, el('p', { class: 'note', style: 'padding:6px 12px 0' }, 'Built top to bottom: cuts and hollows affect what is above them.'), add), ...(p ? partPanel(p) : [el('p', { class: 'note', style: 'padding:12px' }, 'Add a shape to start.')]));
}
function partPanel(p: Part): HTMLElement[] {
  const body = p.type === 'body', re = () => { h.live(); h.commit(); buildShape(); }, S = (l: string, k: keyof Part, min: number, max: number, o = {}) => num(h, l, p, k as any, { min, max, step: .1, ...o });
  const out = [section(p.name, seg([['add', 'Add'], ['cut', 'Cut'], ['intersect', 'Intersect']], () => p.op, x => { p.op = x; re(); }),
    toggle(h, p.op === 'add' ? 'Field shapes this part' : 'Field reaches this cut', p, 'field', false, p.op === 'add' ? 'Off keeps the part smooth and solid, such as a handle' : 'Off cuts cleanly after the field, so the hole keeps its exact size'), S('Blend', 'blend', 0, 20, { title: 'Smooth join with the parts above, mm' }))];
  if (body) {
    out.push(section('Size', seg([['circle', 'Round'], ['rect', 'Rect'], ['polygon', 'Polygon'], ['lobed', 'Lobed']], () => p.section, x => { p.section = x; re(); }),
      S(p.section === 'circle' || p.section === 'lobed' ? 'Diameter' : 'Width', 'w', 4, 250), p.section === 'rect' && S('Depth', 'd', 4, 250), S('Height', 'h', 2, 300), (p.section === 'rect' || p.section === 'polygon') && S('Corner radius', 'corner', 0, 60),
      (p.section === 'polygon' || p.section === 'lobed') && S(p.section === 'polygon' ? 'Sides' : 'Lobes', 'sides', p.section === 'polygon' ? 3 : 1, 24, { int: true, step: 1 }), p.section === 'lobed' && S('Lobe depth', 'lobe', 0, 20), S('Top edge', 'filTop', 0, 15, { title: 'Rounding of the top edge or rim, mm' }), S('Bottom edge', 'filBot', 0, 15), p.section !== 'circle' && S('Twist', 'twist', -360, 360, { step: 1, title: 'Degrees over the full height' })));
    out.push(section('Side', seg([['straight', 'Straight'], ['curve', 'Curve']], () => p.side, x => { p.side = x; re(); }), p.side === 'straight' ? S('Flare', 'flare', -40, 40, { title: 'How much wider the top is, per side, mm' }) : curveEditor(h, p)));
    out.push(section('Hollow', toggle(h, 'Hollow', p, 'hollow', true), ...(p.hollow ? [seg([['top', 'Open top'], ['both', 'Tube'], ['none', 'Closed']], () => p.open, x => { p.open = x; re(); }), S('Wall', 'wall', .6, 30), p.open !== 'both' && S('Floor', 'floor', .6, 30), p.open !== 'both' && S('Inner radius', 'inFil', 0, 30), toggle(h, 'Field reaches the inside', p, 'innerField', false, 'Off keeps the inner surface smooth')] : [])));
    out.push(section('Base and rim', el('p', { class: 'note' }, 'Solid keeps a plain band. Smooth lets the field grow out of it gradually, so there is no ledge.'), S('Solid base', 'keepFloor', 0, 40, { title: 'Height the field may not touch, mm' }), S('Smooth base', 'easeBot', 0, 100, { step: .5, title: 'mm over which the field grows from nothing to full depth, above the solid base' }), S('Solid rim', 'keepRim', 0, 40, { title: 'Height the field may not touch, mm' }), S('Smooth rim', 'easeTop', 0, 100, { step: .5, title: 'mm over which the field fades to nothing, below the solid rim' }), p.hollow && S('Inner liner', 'liner', 0, 15, { title: 'A solid skin around the cavity. Keeps a cup watertight.' })));
  } else if (p.type === 'ellipsoid') out.push(section('Size', S('Width', 'w', 2, 250), S('Depth', 'd', 2, 250), S('Height', 'h', 2, 250)));
  else out.push(section('Size', S('Width', 'w', 5, 250), S('Height', 'h', 5, 250), S('Corner radius', 'corner', 0, 125), S('Thickness', 'tube', 1, 50), S('Breadth', 'tubeW', 1, 80), S('Edge radius', 'tubeR', 0, 25)));
  out.push(section('Position', triple(h, 'Move', p.pos, .5), triple(h, 'Rotate', p.rot, 1)));
  const some = p.mir.some(Boolean), at = some ? p.mirAt : mirrorPlane(p), twin = (i: number) => { const t = el('input', { type: 'checkbox', checked: p.mir[i], onchange: () => { if (!some) p.mirAt = at; p.mir[i] = t.checked; re(); } }); return el('label', { class: 'tog', title: `Keep a mirror image on the other side along ${'XYZ'[i]}. It follows every change.` }, t, 'XYZ'[i]); };
  out.push(section('Mirror', el('div', { class: 'flip' }, el('span', { class: 'lab', title: 'A second one on the other side, which follows every change' }, 'Twin'), twin(0), twin(1), twin(2)), some && triple(h, 'Mirror at', p.mirAt, .5),
    el('div', { class: 'flip' }, el('span', { class: 'lab', title: 'Send this shape to the other side' }, 'Flip'), ...[0, 1, 2].map(i => el('button', { type: 'button', class: 'btn', title: `Send this shape to the other side along ${'XYZ'[i]}`, onclick: () => { flip(p, i, at[i]); re(); drawOver(); } }, 'XYZ'[i])))));
  out.push(section('Repeat', seg([['none', 'Once'], ['grid', 'Grid'], ['polar', 'Around']], () => p.arr, x => { p.arr = x; re(); }), ...(p.arr === 'grid' ? [S('Count X', 'nx', 1, 20, { int: true, step: 1 }), S('Count Y', 'ny', 1, 20, { int: true, step: 1 }), S('Spacing X', 'sx', 1, 120), S('Spacing Y', 'sy', 1, 120)] : p.arr === 'polar' ? [S('Count', 'pn', 1, 48, { int: true, step: 1 }), S('Radius', 'pr', 0, 120)] : [])));
  return out;
}

/** Where a shape is mirrored unless told otherwise: the middle of the largest other shape, normally the main body. */
function mirrorPlane(p: Part): V3 { const size = (x: Part) => { const [a, b] = localBox(x); return (b[0] - a[0]) * (b[1] - a[1]) * (b[2] - a[2]); }, q = doc.parts.filter(x => x !== p && x.on && x.op === 'add').sort((a, b) => size(b) - size(a))[0]; return (q ? middle(q) : [0, 0, middle(p)[2]]).map(x => +x.toFixed(2)) as V3; }
function select(id: string) { sel = id; giz = true; buildShape(); buildBar(); drawOver(); }

// ---------------------------------------------------------------- field panel
let histDraw = () => {};
function histogram() {
  const c = el('canvas', { class: 'hist', width: 600, height: 92, title: 'How much of the shape has each field value. Drag to move the level.' });
  histDraw = () => { const g = c.getContext('2d')!, a = doc.apply; g.clearRect(0, 0, 600, 92); if (!stats) return; const m = Math.max(...stats.hist), x = (a.level - stats.min) / (stats.max - stats.min) * 600;
    stats.hist.forEach((n, i) => { const X = i / 64 * 600, keep = a.mode === 'carve' ? (X + 4 > x) !== a.invert : Math.abs(X + 4 - x) < 40; g.fillStyle = keep ? '#8cc9b1' : '#465053'; const H = n / m * 82; g.fillRect(X + 1, 92 - H, 600 / 64 - 2, H); }); g.fillStyle = '#fff'; g.fillRect(x - 1.5, 0, 3, 92); };
  const mv = (e: PointerEvent) => { if (!stats) return; const b = c.getBoundingClientRect(), t = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), a = doc.apply;
    if (a.auto) { const s = stats.hist.reduce((x, y) => x + y, 0); let k = 0; for (let i = 0; i < t * 64 - .5; i++) k += stats.hist[i]; a.q = Math.min(.99, Math.max(.01, k / s)); } else a.level = stats.min + t * (stats.max - stats.min); refresh(); h.live(); };
  c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); mv(e); c.addEventListener('pointermove', mv); c.addEventListener('pointerup', () => { c.removeEventListener('pointermove', mv); h.commit(); }, { once: true }); }); histDraw(); return c;
}
const refresh = () => { for (const f of live) f(); histDraw(); };
const PI = Math.PI;
function buildField() {
  const a = doc.apply, k = doc.kernel, m = doc.map, K0 = kernelDefaults(), A0 = applyDefaults(), M0 = mapDefaults(), re = () => { h.live(); h.commit(); buildField(); };
  const A = (l: string, key: keyof typeof a, min: number, max: number, o = {}) => num(h, l, a, key as any, { min, max, def: A0[key] as number, ...o }), K = (l: string, key: keyof typeof k, min: number, max: number, o = {}, x?: HTMLElement) => num(h, l, k, key as any, { min, max, def: K0[key] as number, ...o }, x), M = (l: string, key: keyof typeof m, min: number, max: number, o = {}) => num(h, l, m, key as any, { min, max, def: M0[key] as number, ...o });
  const NOTE: Record<Mode, string> = { carve: 'Keeps material where the field is above the level.', sheet: 'Turns the level surface into a wall of even thickness.', relief: 'Pushes the surface in and out with the field.', off: 'The plain shape, without the field.' };
  const fades = [A('Fade at base', 'fadeBot', 0, 100, { step: .5, title: 'Closes holes towards the bottom of the whole piece, over this many mm. For a seamless base, use Smooth base on the part.' }), A('Fade at top', 'fadeTop', 0, 100, { step: .5 }), A('Up-down shift', 'gradZ', -3, 3, { title: 'Makes the level change with height: denser at one end' })];
  const apply = section('Field on shape', seg<Mode>([['carve', 'Carve'], ['sheet', 'Sheet'], ['relief', 'Relief'], ['off', 'Off']], () => a.mode, x => { a.mode = x; re(); }), el('p', { class: 'note' }, NOTE[a.mode]),
    ...(a.mode === 'off' ? [] : [histogram(), toggle(h, 'Level follows the field', a, 'auto', true, 'Keeps the same share of material while you change the field. Off holds a fixed value.'), a.auto ? A('Level %', 'q', 0, 1, { title: 'Share of the shape whose field is below the level' }) : num(h, 'Level', a, 'level', { min: stats?.min ?? 0, max: stats?.max ?? 20 }),
      ...(a.mode === 'carve' ? [A('Edge fillet', 'blend', 0, 3, { title: 'Rounding where the field meets the walls, in field units (the spec’s blend)' }), A('Carve depth', 'depth', 0, 40, { step: .1, title: 'How deep it may cut below the surface, mm. 0 cuts right through.' })] : a.mode === 'sheet' ? [A('Thickness', 'thickness', .4, 15, { step: .05, title: 'Wall thickness in mm' }), A('Edge fillet', 'soft', 0, 5)] :
        [A('Height', 'amp', -10, 10, { step: .05, title: 'mm in and out' }), seg([['smooth', 'Smooth'], ['ridge', 'Ridges'], ['terrace', 'Terraces'], ['lines', 'Lines']], () => a.shape, x => { a.shape = x; re(); }), A('Contrast', 'contrast', .1, 6, { log: true }), (a.shape === 'terrace' || a.shape === 'lines') && A('Bands', 'bands', .5, 12)]), toggle(h, 'Invert', a, 'invert'), ...fades, a.mode !== 'relief' && A('Join to solid', 'join', 0, 10, { step: .1, title: 'Blend between carved and kept-solid material, mm' })]));
  const play = icon(playing ? 'pause' : 'play', 'Sweep the slice back and forth', () => { playing ? stopPlay() : startPlay(); });
  playB = play;
  // looks never touch the geometry: only the picture is redrawn, and a built mesh stays valid
  const look = doc.look, mt = look.mat, lh: Hooks = { live: () => { v.touch(); marks(); }, commit: () => { v.touch(); commit(); }, rebuild: () => buildField() }, X = (l: string, o: any, k: string, min: number, max: number, c = {}) => num(lh, l, o, k, { min, max, ...c });
  const same = (a: Material, b: Material) => JSON.stringify(a) === JSON.stringify(b), dots = MATERIALS.map(q => el('button', { type: 'button', class: 'mat', title: q.name, 'aria-label': q.name, style: swatch(q), onclick: () => { look.mat = structuredClone(q); lh.commit(); buildField(); } })), title = el('span', { class: 'hex' });
  const marks = () => { dots.forEach((d, i) => { const on = same(MATERIALS[i], mt); d.classList.toggle('on', on); d.setAttribute('aria-pressed', String(on)); }); title.textContent = MATERIALS.some(q => same(q, mt)) ? mt.name : `${mt.name}, changed`; }; marks();
  const looks = [
    section('Material', el('div', { class: 'mats' }, ...dots), el('div', { class: 'row wide' }, el('span', { class: 'lab' }, 'Material'), title), color(lh, 'Colour', mt.base, 'color'), X('Roughness', mt.base, 'rough', .03, 1), X('Metal', mt.base, 'metal', 0, 1), X('Field grain', mt, 'grain', 0, 1, { title: 'Brushed along the gradient of the field' })),
    section('Layer 2', el('p', { class: 'note' }, 'Covers the first layer where the field says so.'), choice(lh, 'Follows', mt, 'by', DRIVES), X('Starts at', mt, 'at', 0, 1, { title: 'How high the measure must be for this layer to show' }), X('Softness', mt, 'soft', .004, .6), X('Bands', mt, 'bands', 0, 30, { step: .1, title: 'Repeats the layer in stripes. 0 is off.' }), X('Sample width', mt, 'reach', .005, .4, { log: true, title: 'Distance between the gradient samples, in field units. Wider is smoother.' }), color(lh, 'Colour', mt.top, 'color'), X('Roughness', mt.top, 'rough', .03, 1), X('Metal', mt.top, 'metal', 0, 1)),
    section('Glaze and film', X('Glaze', mt, 'glaze', 0, 1, { title: 'A clear coat over both layers' }), color(lh, 'Tint', mt, 'glazeColor'), X('Tint depth', mt, 'glazeDepth', 0, 5), X('Roughness', mt, 'glazeRough', .02, 1), choice(lh, 'Thickness by', mt, 'glazeBy', DRIVES), X('Pooling', mt, 'pool', 0, 1, { title: 'How much the thickness varies with the field' }), X('Film colour', mt, 'film', 0, 1, { title: 'Rainbow of a very thin layer, like oil or anodised metal' }), X('Film nm', mt, 'filmNm', 100, 1200, { step: 1 }), X('Film change', mt, 'filmVary', 0, 1, { title: 'How much the film follows the field' })),
    section('Light', choice(lh, 'Reflections', look, 'env', ENVS.map(e => [e.id, e.name])), X('Turn', look, 'turn', -180, 180, { step: 1, title: 'Turns the lights and reflections around the piece' }), X('Brightness', look, 'bright', .2, 3, { log: true }), toggle(lh, 'Show the surroundings', look, 'backdrop')),
  ];
  right.replaceChildren(apply,
    section('Explore', el('div', { class: 'two' }, el('button', { class: 'btn', title: 'A new field, same shape (R)', onclick: () => explore(1) }, 'New field'), el('button', { class: 'btn', title: 'A nearby field (V)', onclick: () => explore(mut.v) }, 'Vary')), num({ ...h, live: () => {}, commit: () => {} }, 'Vary by', mut, 'v', { min: .01, max: 1, log: true })),
    ...looks,
    section('Scale and slice', M('Scale', 'unit', 3, 200, { log: true, title: 'mm per field unit. Larger means larger features.' }), K('Slice W', 'w', -6, 6, { title: 'Where the 3D slice sits along the 4th axis' }, play), K('Slice X', 'cx', -4, 4), K('Slice Y', 'cy', -4, 4), K('Slice Z', 'cz', -4, 4), triple(h, 'Slide', m.shift, .02), triple(h, 'Rotate', m.rot, 1), triple(h, 'Stretch', m.stretch, .02), triple(h, 'Centre, mm', m.origin, .5)),
    section('Symmetry', el('div', { style: 'display:flex;gap:14px' }, toggle(h, 'Mirror X', m, 'mx'), toggle(h, 'Y', m, 'my'), toggle(h, 'Z', m, 'mz')), M('Seam softness', 'smooth', 0, 1), M('Repeat around', 'polar', 0, 24, { int: true, title: 'Mirrored sectors around the vertical axis. 0 is off.' }), m.polar > 0 && M('Sector softness', 'polarSmooth', 0, .7), M('Twist', 'twist', -180, 180, { title: 'Degrees per field unit of height' })),
    section('Wave', choice(h, 'Profile', k, 'profile', [['wave', 'Cosine'], ['triangle', 'Triangle'], ['square', 'Soft square'], ['pulse', 'Pulse'], ['exp', 'Exponential'], ['gauss', 'Gaussian'], ['inverse', 'Inverse'], ['linear', 'Linear']]), K('Rate', 'rate', .1, 60, { log: true, title: 'Wave frequency: distance to a body times this' }), K('Density', 'density', .002, 1, { log: true, title: 'How far from the diagonal bodies start' }), K('Kernel scale', 'scale', .002, .5, { log: true })),
    section('Dynamics', K('Extra steps', 'steps', 0, 24, { step: .01, title: '0 is one integration step. Fractions fade the last step in.' }), K('Time step', 'dt', .01, 12, { log: true }), K('Falloff', 'forceK', -1, 6, { title: 'Force exponent. 1.5 is Newton.' }), K('Softening', 'soften', .0001, 2, { log: true }), K('Spread', 'spread', 0, 1, { title: '0 starts on the diagonal, 1 along each vertex' }), choice(h, 'Measure', k, 'observable', [['kinetic', 'Kinetic energy'], ['kineticM', 'Kinetic, by mass'], ['potential', 'Potential'], ['accel', 'Acceleration'], ['angular', 'Angular momentum'], ['escape', 'Escape time'], ['trap', 'Closest approach']]), choice(h, 'Integrator', k, 'integrator', [['verlet', 'Velocity Verlet'], ['euler', 'Semi-implicit Euler'], ['explicit', 'Explicit Euler']]), choice(h, 'Response', k, 'response', [['log', 'Logarithm'], ['sqrt', 'Square root'], ['linear', 'Linear'], ['mean', 'Mean per step']]), K('Escape r²', 'escape', .01, 10000, { log: true }), K('Escape soft', 'escSoft', 0, 1)),
    section('Bodies', choice(h, 'Lattice', k, 'arrangement', [['tetra', 'Tetrahedron'], ['cube', 'Cube'], ['octa', 'Octahedron'], ['icosa', 'Icosahedron'], ['ring', 'Ring'], ['line', 'Line'], ['cell5', '5-cell (4D)'], ['cell16', '16-cell (4D)'], ['tesseract', 'Tesseract (4D)'], ['random', 'Random (4D)'], ['custom', 'Custom points']]), K('Size', 'size', .05, 500, { log: true }), toggle(h, 'Body at the centre', k, 'core'), ['ring', 'line', 'random'].includes(k.arrangement) && K('Count', 'count', 1, 24, { int: true }), k.arrangement === 'random' && K('Seed', 'seed', 1, 999, { int: true }),
      k.arrangement === 'custom' && el('textarea', { rows: 5, 'aria-label': 'Points, one per line: x y z w', value: k.pts, onchange: (e: Event) => { k.pts = (e.target as HTMLTextAreaElement).value; h.live(); h.commit(); } }), el('div', { class: 'row wide' }, el('label', { htmlFor: 'wts' }, 'Masses'), el('input', { type: 'text', id: 'wts', value: k.wts, placeholder: 'all 1', style: 'text-align:left', onchange: (e: Event) => { k.wts = (e.target as HTMLInputElement).value; h.live(); h.commit(); } })), triple(h, 'Core speed', k.vel, .01)),
    section('Tilt of the slice', ...(['rxw', 'ryw', 'rzw', 'rxy', 'rxz', 'ryz'] as const).map(r => K(r.slice(1).toUpperCase().split('').join('–'), r, -180, 180, { deg: true })), el('button', { class: 'btn', onclick: () => { doc.kernel = kernelDefaults(); rebuild(); edited(); commit(); } }, 'Reset field to ORIGINAL')));
  histDraw();
}
const swatch = (m: Material) => { const g = m.glaze > .1 && m.glazeDepth > .3, mix = (c: string) => g ? `color-mix(in srgb, ${c} ${Math.round(100 - 38 * Math.min(2, m.glazeDepth))}%, ${m.glazeColor})` : c, film = m.film > .3 ? 'conic-gradient(from 40deg, #7fd6c0a0, #b48bf0a0, #f2a0b4a0, #f0d27aa0, #7fd6c0a0), ' : ''; return `background: radial-gradient(circle at 34% 28%, #ffffff${m.glaze > .1 || m.base.metal > .5 ? 'e0' : '50'}, #fff0 ${m.glaze > .1 || m.base.metal > .5 ? 26 : 48}%), ${film}linear-gradient(135deg, ${mix(m.base.color)} 52%, ${mix(m.top.color)} 60%)`; };
const mut = { v: .2 };
function explore(s: number) {
  stopPlay(); const k = doc.kernel, r = rng((Math.random() * 1e9) | 0), g = () => (r() + r() + r() - 1.5) / 1.5, wrap = (x: number) => x - 2 * PI * Math.round(x / (2 * PI));
  if (s >= 1) { for (const c of ['cx', 'cy', 'cz', 'w'] as const) k[c] = (r() - .5) * 6; for (const c of ['rxw', 'ryw', 'rzw', 'rxy', 'rxz', 'ryz'] as const) k[c] = (r() - .5) * 2 * PI; k.rate = 9 * 2.6 ** r(); k.density = .03 * 5 ** r(); k.dt = .8 * 5 ** r(); k.forceK = 1.4 + r() * 2; k.spread = r() < .5 ? 0 : r() ** 2; }
  else { for (const c of ['cx', 'cy', 'cz', 'w'] as const) k[c] += g() * s * .35; for (const c of ['rxw', 'ryw', 'rzw', 'rxy', 'rxz', 'ryz'] as const) k[c] = wrap(k[c] + g() * s * .6); k.rate *= Math.exp(g() * s * .4); k.density *= Math.exp(g() * s * .8); k.dt *= Math.exp(g() * s * .6); k.forceK += g() * s * .7; k.spread = Math.min(1, Math.max(0, k.spread + g() * s * .3)); }
  doc.apply.auto = true; buildField(); edited(); commit();
}
let playB: HTMLElement | null = null, lastT = 0;
function startPlay() { playing = 1; lastT = performance.now(); if (playB) setIcon(playB, 'pause'); const tick = (t: number) => { if (!playing) return; const dt = Math.min(.1, (t - lastT) / 1000); lastT = t; doc.kernel.w += playDir * dt / 7.77; if (doc.kernel.w > 4) playDir = -1; if (doc.kernel.w < -4) playDir = 1; edited(); refresh(); requestAnimationFrame(tick); }; requestAnimationFrame(tick); }
function stopPlay() { if (!playing) return; playing = 0; if (playB) setIcon(playB, 'play'); commit(); }

// ---------------------------------------------------------------- export
let worker: Worker | null = null, mesh: Mesh | null = null, stl: Uint8Array<ArrayBuffer> | null = null, stale = false, building = false, thenSave = false;
const prog = el('i'), progBox = el('div', { hidden: true }, el('div', { class: 'prog' }, prog), el('p', { class: 'note', role: 'status' }, '')), statBox = el('dl', { class: 'stats', hidden: true }), gridInfo = el('span'), buildB = el('button', { class: 'btn', onclick: () => building ? worker?.postMessage({ type: 'cancel' }) : build(false) }, 'Build mesh'), saveB = el('button', { class: 'btn main', onclick: () => stl && !stale ? save() : build(true) }, 'Export STL');
const eh: Hooks = { live: () => { meshStale(); exportInfo(); }, commit: () => store.set('export', exp), rebuild: () => {} };
const piecesR = choice(eh, 'Loose pieces', exp, 'pieces', [['large', 'Drop specks and voids'], ['largest', 'Keep the largest only'], ['all', 'Keep everything']]);
exportEl.append(el('h3', {}, 'Export', gridInfo), num(eh, 'Cell size', exp, 'cell', { min: .08, max: 3, log: true, hard: false, title: 'mm between samples. Smaller catches finer detail; vertices always sit on the exact surface.' }), num(eh, 'Simplify', exp, 'tolerance', { min: 0, max: .1, title: 'Merges triangles for a smaller file, within this many mm of the surface. 0 keeps every triangle, for the smoothest result.' }), piecesR, progBox, statBox, el('div', { class: 'two' }, buildB, saveB));
function exportInfo() { try { const s = compile(doc), { dim } = gridFor(s, exp.cell), n = dim[0] * dim[1] * dim[2]; gridInfo.textContent = `${dim.join(' × ')}`; gridInfo.title = `${(n / 1e6).toFixed(0)} million samples`; gridInfo.className = Math.max(...dim) > 4095 ? 'bad' : ''; } catch { /* shown by the viewer */ } }
const bytes = (n: number) => n > 1e9 ? (n / 1e9).toFixed(2) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e3).toFixed(0) + ' KB';
function build(andSave: boolean) {
  if (building) { thenSave ||= andSave; return; } if (!(exp.cell > 0)) return toast('Cell size must be above 0.');
  if (!worker) { worker = new Worker(new URL('./mesh/worker.ts', import.meta.url), { type: 'module' }); worker.onerror = e => { building = false; toast('The mesher stopped: ' + (e.message || 'unknown error')); worker = null; ui(); };
    worker.onmessage = e => { const d = e.data; if (d.type === 'progress') { prog.style.width = d.f * 100 + '%'; progBox.lastElementChild!.textContent = d.what; return; } building = false;
      if (d.type === 'error') { if (d.message !== 'Cancelled') toast(d.message); ui(); return; }
      mesh = d.mesh as Mesh; stl = d.stl; stale = builtFrom !== key(); v.setMesh(mesh); if (!thenSave) { v.opt.showMesh = true; buildBar(); } ui(); if (thenSave) save(); }; }
  building = true; thenSave = andSave; builtFrom = key(); prog.style.width = '0'; progBox.lastElementChild!.textContent = 'Starting'; worker.postMessage({ type: 'build', doc: structuredClone(doc), opt: { ...exp } }); ui();
}
let builtFrom = ''; const key = () => JSON.stringify([doc.parts, doc.kernel, doc.map, doc.apply, exp]);
function meshStale() { if (mesh && !stale && key() !== builtFrom) { stale = true; if (v.opt.showMesh) { v.opt.showMesh = false; v.reset(); buildBar(); } ui(); } }
function save() { if (stl) download(new Blob([stl], { type: 'model/stl' }), slug() + '.stl'); }
function ui() {
  progBox.hidden = !building; buildB.textContent = building ? 'Cancel' : 'Build mesh'; saveB.disabled = building; statBox.hidden = !mesh || building || stale; saveB.textContent = stl && !stale && !building ? `Save STL, ${bytes(stl.byteLength)}` : 'Export STL';
  if (mesh) { const s = mesh.stats, ok = s.openEdges + s.badEdges === 0, r = (a: string, b: string, c = '') => [el('dt', {}, a), el('dd', { class: c }, b)];
    statBox.replaceChildren(...r('Triangles', s.tris.toLocaleString('en') + (s.rawTris > s.tris ? ` of ${s.rawTris.toLocaleString('en')}` : '')), ...r('Size', s.size.map(x => x.toFixed(1)).join(' × ') + ' mm'), ...r('Volume', s.volume.toFixed(1) + ' cm³'), ...r('Pieces', s.pieces + (s.dropped ? ` (${s.dropped} dropped)` : '')), ...r('Watertight', ok ? 'Yes' : `No, ${s.openEdges + s.badEdges} bad edges`, ok ? 'good' : 'bad'), ...r('Built in', (s.ms / 1000).toFixed(1) + ' s')); }
}

// ---------------------------------------------------------------- viewport
function buildBar() {
  const o = v.opt, b = (l: string, on: boolean, f: () => void, t = '') => el('button', { type: 'button', class: 'btn' + (on ? ' on' : ''), 'aria-pressed': String(on), title: t, onclick: () => { f(); buildBar(); v.touch(); drawOver(); } }, l);
  const cutS = el('input', { type: 'range', min: '0', max: '1', step: 'any', value: String(o.cutAt), 'aria-label': 'Section position' }); const p = () => cutS.style.setProperty('--p', +cutS.value * 100 + '%'); p(); cutS.addEventListener('input', () => { o.cutAt = +cutS.value; p(); v.touch(); });
  bar.replaceChildren(...(mesh && !stale ? [seg([['live', 'Live'], ['mesh', 'Mesh']], () => o.showMesh ? 'mesh' : 'live', x => { o.showMesh = x === 'mesh'; buildBar(); v.touch(); })] : []), ...(o.showMesh ? [b('Wireframe', o.wire, () => { o.wire = !o.wire; })] : [b('Field colours', o.tint, () => { o.tint = !o.tint; }, 'Colour the surface by field value')]),
    seg([['0', 'Whole'], ['1', 'Cut X'], ['2', 'Cut Y'], ['3', 'Cut Z']], () => String(o.cut) as any, (x: string) => { if (+x && +x !== o.cut) { const i = +x - 1; o.cutFlip = v.cam.eye()[i] < (v.bounds.lo[i] + v.bounds.hi[i]) / 2; } o.cut = +x as any; // open towards the camera
      buildBar(); v.touch(); }), ...(giz && !o.showMesh ? [seg([['w', 'World', 'Handles follow the X, Y and Z axes'], ['l', 'Shape', 'Handles turn with the shape']], () => gizmo.local ? 'l' : 'w', x => { gizmo.local = x === 'l'; drawOver(); })] : []), ...(o.cut ? [el('div', { class: 'cut' }, cutS), b('Flip', o.cutFlip, () => { o.cutFlip = !o.cutFlip; })] : []), el('span', { class: 'grow' }),
    (() => { const s = el('select', { style: 'width:auto', 'aria-label': 'Preview detail', title: 'Preview detail at rest', onchange: () => { o.res = +s.value; store.set('res', o.res); v.reset(); } }, ...[160, 256, 384, 512].map(n => el('option', { value: String(n), selected: n === o.res }, `Detail ${n}`))); return s; })(), b('Fit', false, frameAll, 'Frame the piece (F)'));
}
function drawOver() {
  const dpr = Math.min(2, devicePixelRatio || 1), W = over.clientWidth, H = over.clientHeight; if (over.width !== Math.round(W * dpr) || over.height !== Math.round(H * dpr)) { over.width = Math.round(W * dpr); over.height = Math.round(H * dpr); }
  const g = over.getContext('2d')!; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H); const p = doc.parts.find(x => x.id === sel); if (!p || !p.on || v.opt.showMesh || !(showSel || giz)) return;
  const m = v.cam.viewProj(W / H), c = partCorners(p).map(q => { const w = m[3] * q[0] + m[7] * q[1] + m[11] * q[2] + m[15]; return w > 0 ? [((m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12]) / w * .5 + .5) * W, (.5 - (m[1] * q[0] + m[5] * q[1] + m[9] * q[2] + m[13]) / w * .5) * H] : null; });
  g.strokeStyle = p.op === 'cut' ? '#e8a07ca0' : '#8cc9b1a0'; g.lineWidth = 1; g.beginPath(); for (let i = 0; i < 8; i++) for (const b of [1, 2, 4]) { const A = c[i], B = c[i | b]; if (!(i & b) && A && B) { g.moveTo(A[0], A[1]); g.lineTo(B[0], B[1]); } } g.globalAlpha = showSel ? 1 : .45; g.stroke(); g.globalAlpha = 1;
  if (giz) gizmo.draw(g, p, W, H);
}
let showSel = false, selT = 0; left.addEventListener('pointerdown', () => { showSel = true; drawOver(); clearTimeout(selT); }); left.addEventListener('pointerup', () => { clearTimeout(selT); selT = window.setTimeout(() => { showSel = false; drawOver(); }, 1600); });
const ptr = new Map<number, [number, number]>();
const local = (e: MouseEvent): [number, number] => { const b = gpu.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }, picked = () => giz && !v.opt.showMesh ? doc.parts.find(p => p.id === sel && p.on) : undefined;
let down: [number, number] = [0, 0], travel = 0, clicked: { at: [number, number]; id: string } | null = null;
function hover(e: PointerEvent) { const p = picked(), t = p && e.type !== 'pointerleave' ? gizmo.hit(p, ...local(e), gpu.clientWidth, gpu.clientHeight) : null; if (t?.k !== gizmo.hot?.k || t?.i !== gizmo.hot?.i) { gizmo.hot = t; drawOver(); } gpu.classList.toggle('grab', !!t && t.k !== 'turn'); gpu.classList.toggle('spin', t?.k === 'turn'); }
function dropGizmo() { if (!gizmo.dragging) return; gizmo.end(); commit(); drawOver(); }
gpu.addEventListener('pointerleave', e => { if (!ptr.size && !gizmo.dragging) hover(e); });
gpu.addEventListener('pointerdown', e => { gpu.focus({ preventScroll: true }); if (gizmo.dragging) return; gpu.setPointerCapture(e.pointerId); down = [e.clientX, e.clientY]; travel = 0; const p = picked();
  if (p && e.button === 0 && !ptr.size) { const t = gizmo.hit(p, ...local(e), gpu.clientWidth, gpu.clientHeight, e.pointerType === 'touch' ? 16 : 7); if (t) { gizmo.hot = t; gizmo.begin(p, t, ...local(e), gpu.clientWidth, gpu.clientHeight); travel = 99; drawOver(); return; } }
  ptr.set(e.pointerId, [e.clientX, e.clientY]); });
// A click picks the shape under the pointer; clicking the same spot again goes to the one behind it; clicking nothing puts the handles away.
gpu.addEventListener('click', e => { if (travel > 4 || e.detail > 1 || v.opt.showMesh) return; const [x, y] = local(e), { o, d } = rayAt(v.cam, x, y, gpu.clientWidth, gpu.clientHeight), l = pickParts(doc.parts, o, d); if (!l.length) { hideGizmo(); return; }
  const same = giz && clicked && Math.hypot(clicked.at[0] - x, clicked.at[1] - y) < 6 && clicked.id === sel, p = same ? l[(l.findIndex(q => q.id === sel) + 1) % l.length] : l[0]; clicked = { at: [x, y], id: p.id }; select(p.id); });
function hideGizmo() { if (!giz) return; giz = false; gizmo.hot = null; gpu.classList.remove('grab', 'spin'); buildBar(); drawOver(); }
gpu.addEventListener('pointermove', e => { if (gizmo.dragging) { const q = picked(); if (q) { gizmo.move(q, ...local(e), e.shiftKey); refresh(); h.live(); drawOver(); } return; } travel = Math.max(travel, Math.hypot(e.clientX - down[0], e.clientY - down[1])); const p = ptr.get(e.pointerId); if (!p) { hover(e); return; } const dx = e.clientX - p[0], dy = e.clientY - p[1];
  if (ptr.size === 2) { const o = [...ptr].find(([i]) => i !== e.pointerId)![1], d0 = Math.hypot(p[0] - o[0], p[1] - o[1]), d1 = Math.hypot(e.clientX - o[0], e.clientY - o[1]); v.cam.zoom(d0 / Math.max(1, d1)); v.cam.pan(dx / 2, dy / 2, gpu.clientHeight); }
  else if (e.shiftKey || e.buttons & 6) v.cam.pan(dx, dy, gpu.clientHeight); else v.cam.orbit(dx, dy); ptr.set(e.pointerId, [e.clientX, e.clientY]); v.touch(); drawOver(); });
for (const t of ['pointerup', 'pointercancel'] as const) gpu.addEventListener(t, e => { ptr.delete(e.pointerId); dropGizmo(); }); gpu.addEventListener('contextmenu', e => e.preventDefault());
gpu.addEventListener('wheel', e => { e.preventDefault(); v.cam.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * (e.ctrlKey ? .01 : .0022))); v.touch(); drawOver(); }, { passive: false }); gpu.addEventListener('dblclick', frameAll);
new ResizeObserver(() => { v.touch(); drawOver(); }).observe(mainEl);
addEventListener('keydown', e => { const t = e.target as HTMLElement; if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!lib.open) { (document.activeElement as HTMLElement | null)?.blur(); keep(); } return; } if (lib.open || gizmo.dragging) return; if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { if (t.matches('input[type=text],textarea,.name,.trip input')) return; e.preventDefault(); step(e.shiftKey ? 1 : -1); return; } if (e.metaKey || e.ctrlKey || e.altKey || t.matches('input:not([type=range]):not([type=checkbox]),textarea,select')) return;
  if (e.key === 'f') frameAll(); else if (e.key === 'r') explore(1); else if (e.key === 'v') explore(mut.v); else if (e.key === 's') snap(); else if (e.key === 'Escape') hideGizmo(); else if ((e.key === 'Delete' || e.key === 'Backspace') && picked() && (t === gpu || t === document.body)) { const i = doc.parts.findIndex(p => p.id === sel); doc.parts.splice(i, 1); sel = doc.parts[Math.max(0, i - 1)]?.id ?? ''; hideGizmo(); rebuild(); edited(); commit(); } });
addEventListener('dragover', e => e.preventDefault()); addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer?.files[0]; if (f) openFile(f); });

// ---------------------------------------------------------------- snapshots
interface Snap { img: string; doc: Doc } let snaps: Snap[] = store.get('snaps') ?? [];
function buildSnaps() { snapsEl.replaceChildren(el('button', { class: 'btn', title: 'Keep this version (S)', onclick: snap }, 'Keep'), ...snaps.map((s, i) => el('div', { class: 'snap' }, el('button', { type: 'button', title: s.doc.name, 'aria-label': `Open kept version ${i + 1}, ${s.doc.name}`, onclick: () => load(normalise(structuredClone(s.doc))) }, el('img', { src: s.img, alt: '' })), el('button', { type: 'button', class: 'x', title: 'Remove', 'aria-label': 'Remove', onclick: () => { snaps.splice(i, 1); store.set('snaps', snaps); buildSnaps(); } }, '×')))); }
async function snap() { const d = structuredClone(doc), img = await v.thumb(); snaps.unshift({ img, doc: d }); while (snaps.length > 60 || !store.set('snaps', snaps)) { if (snaps.length <= 1) break; snaps.pop(); } buildSnaps(); }

// ---------------------------------------------------------------- projects saved in this browser
const dirty = () => work.saved !== '' && docKey(doc) !== work.saved;
function saveMark() { const d = dirty(); keepB.replaceChildren('Save', ...(d ? [el('i', { class: 'dot' })] : [])); keepB.title = !work.id ? 'Save in this browser (⌘S)' : d ? 'Save your changes (⌘S)' : 'Saved in this browser (⌘S)'; }
const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), ms))]);
/** Save the open piece over its project, or as a new one. The picture follows, so a slow frame can never lose the work. */
async function keep(asNew = false) {
  const w: Work = asNew ? { id: null, saved: '' } : work, fresh = !w.id, id: string = w.id ??= newId(); // claimed at once, so saving twice quickly still makes one project
  try {
    const d = structuredClone(doc), k = docKey(d), t = Date.now(), old = fresh ? undefined : await projects.get(id);
    await projects.put({ id, name: d.name, doc: d, img: old?.img ?? '', created: old?.created ?? t, updated: t }); w.saved = k; if (asNew) { work = w; commit(); }
    store.set('cur', work.id); saveMark(); if (!asNew) toast(old ? `Saved “${d.name}”.` : `Saved “${d.name}” to Projects.`, true); navigator.storage?.persist?.().catch(() => {});
    await shooting; const img = await within(v.portrait(), 20000); if (img && docKey(doc) === k) { const p = await projects.get(id); if (p && docKey(p.doc) === k) { await projects.put({ ...p, img }); if (lib.open) lib.refresh(); } }
  } catch (e: any) { if (fresh) w.id = null; toast('This project could not be saved in the browser. Use Download to keep it. ' + String(e?.message ?? '')); }
}
/** Pictures for imported pieces that came without one: each is shown for a moment behind the window. Stops if you edit meanwhile. */
let shooting: Promise<void> = Promise.resolve(); const shoot = (list: Project[]) => { shooting = shooting.then(() => shootAll(list)).catch(e => console.warn(e)); };
async function shootAll(list: Project[]) {
  const mine = shot = Date.now(), cam = { ...v.cam, target: [...v.cam.target] as V3 }, o = { ...v.opt }; Object.assign(v.opt, { showMesh: false, cut: 0, tint: false, wire: false });
  const back = () => { Object.assign(v.cam, cam); Object.assign(v.opt, o); v.setDoc(doc, false); v.touch(); drawOver(); };
  for (const p of list) { const d = normalise(structuredClone(p.doc)), s = compile(d); v.cam.yaw = -.9; v.cam.pitch = .42; v.cam.frame(s.lo, s.hi, gpu.clientWidth / gpu.clientHeight); v.setDoc(d, false); const img = await within(v.portrait(), 12000); if (shot !== mine) break; if (!img) continue; const q = await projects.get(p.id); if (q && !q.img) await projects.put({ ...q, img }); if (lib.open) await lib.refresh(); }
  if (shot === mine) shot = 0; back();
}
async function importFiles(files: File[]): Promise<string> {
  const incoming: Project[] = [], kept: Kept[] = [], bad: string[] = []; let skipped = 0;
  for (const f of files) try { const u = readFile(f, await f.text()); incoming.push(...u.projects); kept.push(...u.kept); skipped += u.skipped; } catch { bad.push(f.name); }
  const { add, same } = merge(await projects.all(), incoming); if (add.length) await projects.put(...add);
  const have = new Set(snaps.map(s => docKey(s.doc))); let nk = 0, full = 0; for (const s of kept) { const k = docKey(s.doc); if (have.has(k)) continue; have.add(k); if (snaps.length >= 60) { full++; continue; } snaps.push(s); if (store.set('snaps', snaps)) nk++; else { snaps.pop(); full++; } } if (nk) buildSnaps();
  const blank = add.filter(p => !p.img); if (blank.length) shoot(blank);
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
  return [`Imported ${n(add.length, 'project')}${nk ? ` and ${n(nk, 'kept version')}` : ''}.`, same && `${same} already here.`, full && `${n(full, 'kept version')} did not fit.`, skipped && `${skipped} could not be read.`, bad.length && `Not a Clay file: ${bad.join(', ')}.`].filter(Boolean).join(' ');
}
async function exportAll(): Promise<string> {
  const all = await projects.all(); if (!all.length && !snaps.length) return 'There is nothing saved to export yet.'; download(new Blob([JSON.stringify(pack(all, snaps))], { type: 'application/json' }), `fractonica-clay-${new Date().toLocaleDateString('sv')}.json`);
  return `Exported ${all.length} project${all.length === 1 ? '' : 's'}${snaps.length ? ` and ${snaps.length} kept version${snaps.length === 1 ? '' : 's'}` : ''} to your downloads.`;
}
const lib: Library = new Library({
  current: () => work.id, open: p => { const d = normalise(structuredClone(p.doc)); d.name = p.name; load(d, true, { id: p.id, saved: docKey(d) }); }, saveNew: () => keep(true), importFiles, exportAll, download: saveFile, fail: e => console.warn(e),
  removed: id => { for (const x of [work, ...past.map(q => q.work)]) if (x.id === id) { x.id = null; x.saved = ''; } store.set('cur', work.id); saveMark(); },
  renamed: p => { if (work.id !== p.id) return; const d = dirty(); doc.name = p.name; if (!d) work.saved = docKey(doc); commit(); },
});
if (work.id) projects.get(work.id).then(p => { if (p) work.saved = docKey(p.doc); else { work.id = null; store.set('cur', null); } saveMark(); }, () => {});

// ---------------------------------------------------------------- start
v.onStats = s => { stats = s; histDraw(); };
v.onError = toast; v.opt.res = store.get('res') ?? 256;
rebuild(); buildBar(); buildSnaps(); ui(); commit();
let frames = 0, fpsT = performance.now(), fps = 0; const cnt = () => { frames++; const n = performance.now(); if (n - fpsT > 500) { fps = frames / (n - fpsT) * 1000; frames = 0; fpsT = n; const i = v.info(); if (i) hud.textContent = `${v.bounds.hi.map((x, k) => (x - v.bounds.lo[k]).toFixed(0)).join(' × ')} mm    ${v.busy ? 'refining' : i.exact ? 'exact surface' : 'compiling exact surface'}    ${fps.toFixed(0)} fps`; } requestAnimationFrame(cnt); }; requestAnimationFrame(cnt);
v.init().then(() => { frameAll(); v.setDoc(doc, false); }, e => { hud.textContent = ''; toast(e.message); });
(window as any).clay = { v, get doc() { return doc; }, load, PRESETS, fmt }; // for the console and tests
