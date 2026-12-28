import type { Part } from '../core/doc.ts';
import { spline } from '../core/cad.ts';
import { svg, el, type Hooks } from './controls.ts';
/** Side-profile editor: the half-width of the body against its height. */
export function curveEditor(h: Hooks, p: Part): HTMLElement {
  const W = 266, H = 190, pad = 13, s = svg('svg', { class: 'curve', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Side profile' }) as SVGSVGElement;
  let max = 1; const fit = () => { let m = p.w / 2; const sp = spline(p.curve, p.h); for (let i = 0; i <= 40; i++) m = Math.max(m, p.w / 2 + sp.eval(i / 40 * p.h)[0]); max = Math.max(m * 1.25, 5); }; fit();
  const X = (r: number) => W / 2 + r / max * (W / 2 - 6), Y = (t: number) => H - pad - t * (H - 2 * pad);
  const draw = () => {
    s.replaceChildren(); const sp = spline(p.curve, p.h), pt = (k: number, off = 0) => { const L: string[] = []; for (let i = 0; i <= 80; i++) { const z = i / 80; L.push(`${X(k * Math.max(0, p.w / 2 + sp.eval(z * p.h)[0] - off)).toFixed(1)},${Y(z).toFixed(1)}`); } return L; };
    s.append(svg('path', { d: `M${pt(1).join('L')}L${pt(-1).reverse().join('L')}Z`, fill: '#8cc9b11f', stroke: 'none' })); s.append(svg('line', { x1: W / 2, x2: W / 2, y1: 4, y2: H - 4, stroke: '#394144', 'stroke-dasharray': '3 4' }));
    s.append(svg('polyline', { points: pt(-1).join(' '), fill: 'none', stroke: '#5f7a71' }), svg('polyline', { points: pt(1).join(' '), fill: 'none', stroke: '#8cc9b1', 'stroke-width': 1.6 }));
    p.curve.forEach((c, i) => { const g = svg('circle', { class: 'h', cx: X(p.w / 2 + c[1]), cy: Y(c[0]), r: 6.5 }); g.addEventListener('pointerdown', e => grab(e as PointerEvent, i)); g.addEventListener('dblclick', e => { e.stopPropagation(); if (p.curve.length > 2) { p.curve.splice(i, 1); done(); } }); const t = svg('title'); t.textContent = `Height ${(c[0] * p.h).toFixed(1)}, half-width ${(p.w / 2 + c[1]).toFixed(1)} mm`; g.append(t); s.append(g); });
  };
  const at = (e: MouseEvent): [number, number] => { const b = s.getBoundingClientRect(), x = (e.clientX - b.left) / b.width * W, y = (e.clientY - b.top) / b.height * H; return [Math.min(1, Math.max(0, (H - pad - y) / (H - 2 * pad))), Math.max(1, Math.abs(x - W / 2) / (W / 2 - 6) * max) - p.w / 2]; };
  const done = () => { fit(); draw(); h.live(); h.commit(); };
  const grab = (e: PointerEvent, i: number) => { e.preventDefault(); s.setPointerCapture(e.pointerId); const lo = i ? p.curve[i - 1][0] + .03 : 0, hi = i < p.curve.length - 1 ? p.curve[i + 1][0] - .03 : 1; let mv = false;
    const move = (m: PointerEvent) => { mv = true; const [t, o] = at(m); p.curve[i] = [Math.min(hi, Math.max(lo, t)), Math.round(o * 10) / 10]; draw(); h.live(); };
    s.addEventListener('pointermove', move); s.addEventListener('pointerup', () => { s.removeEventListener('pointermove', move); if (mv) done(); }, { once: true }); };
  s.addEventListener('dblclick', e => { if (p.curve.length >= 10) return; const c = at(e); p.curve.push(c); p.curve.sort((a, b) => a[0] - b[0]); done(); });
  draw(); return el('div', {}, s as any, el('p', { class: 'note' }, 'Drag a point. Double-click the curve to add one, or a point to remove it.'));
}
