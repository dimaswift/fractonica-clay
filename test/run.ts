import { kernelDefaults } from '../src/core/doc.ts';
import { PRESETS } from '../src/core/presets.ts';
import { anglesOf, rotRows, turned } from '../src/core/cad.ts';
import { docKey, merge, pack, unpack, type Project } from '../src/core/store.ts';
import { Gizmo, pickParts, rayAt } from '../src/ui/gizmo.ts';
import { Camera } from '../src/gpu/camera.ts';
import { middle } from '../src/core/cad.ts';
import { part } from '../src/core/presets.ts';
import { spawn } from 'node:child_process';
import { makeKinetic, originalSolid, REFERENCE } from '../src/core/cpu.ts';
// no argument: run every group at once, each in its own process. One group: cpu | kernel | fields | fields-mesh | look | measure | fuzz<seed> | <preset name>
const group = process.argv[2];
if (!group) {
  const codes = await Promise.all(['cpu', 'kernel', 'fields', 'fields-mesh', 'look', 'measure', 'fuzz1', 'fuzz2', 'fuzz3', ...PRESETS.map(p => p.name)].map(g => new Promise<number>(done => {
    const c = spawn(process.execPath, [import.meta.filename, g]); let o = ''; c.stdout.on('data', d => o += d); c.stderr.on('data', d => o += d);
    c.on('close', code => { console.log(`[${g}]\n${o.trimEnd()}`); done(code ?? 1); });
  })));
  process.exit(codes.some(Boolean) ? 1 : 0);
}
let fails = 0;
export const check = (name: string, ok: boolean, info = '') => { if (!ok) fails++; console.log(`${ok ? '  ok ' : 'FAIL '} ${name}${info ? '  — ' + info : ''}`); };
if (group === 'cpu') {
  const kin = makeKinetic(kernelDefaults()); let e = 0;
  for (const [p, k, f, s] of REFERENCE) { const o = originalSolid(kin, p); e = Math.max(e, Math.abs(kin(p) - k), Math.abs(o.field - f), Math.abs(o.solid - s)); }
  check('CPU kernel matches the 30 reference values', e < 2e-6, `max error ${e.toExponential(2)}`);
  let er = 0; for (let i = 0; i < 4000; i++) { const f = (k: number) => ((i * k) % 1) * 360 - 180, a = i % 9 ? f(.618) : 90, r: [number, number, number] = [f(.755), a, f(.57)], R = rotRows(r), n = [f(.33137), f(.41421), f(.23607)], l = Math.hypot(...n), Q = turned(R, n.map(v => v / l), f(.91)); for (const M of [R, Q]) { const B = rotRows(anglesOf(M)); M.forEach((q, x) => q.forEach((v, y) => er = Math.max(er, Math.abs(v - B[x][y])))); } }
  check('rotations survive the trip to angles and back', er < 1e-4, er.toExponential(1));
  { // handles: point at a spot on one, drag to where that spot should end up, and the part must have gone there
    let seed = 5; const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647, u = (a: number, b: number) => a + (b - a) * r(), W = 900, H = 700; let em = 0, et = 0, ec = 0, n = 0, picks = 0, lost = 0, other = 0;
    for (let t = 0; t < 400; t++) {
      const cam = new Camera(), z = new Gizmo(cam), p = part({ pos: [u(-30, 30), u(-30, 30), u(0, 40)], rot: [u(-180, 180), u(-90, 90), u(-180, 180)], h: 40 }); cam.yaw = u(-3, 3); cam.pitch = u(-.3, 1.3); z.local = t % 2 === 1; cam.target = [0, 0, 30];
      const c = middle(p), R0 = rotRows(p.rot), m = cam.viewProj(W / H), px = (q: number[]) => { const w = m[3] * q[0] + m[7] * q[1] + m[11] * q[2] + m[15]; return [((m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12]) / w * .5 + .5) * W, (.5 - (m[1] * q[0] + m[5] * q[1] + m[9] * q[2] + m[13]) / w * .5) * H]; };
      const i = t % 3, ax = [0, 1, 2].map(j => z.local ? R0.map(q => q[j]) : [0, 1, 2].map(k => +(k === j))), n0 = ax[i], e = cam.eye(), s = 2 * Math.tan(cam.fov / 2) * cam.basis().f.reduce((a, v, k) => a + v * (c[k] - e[k]), 0) / H, view = Math.abs(n0.reduce((a, v, k) => a + v * (e[k] - c[k]), 0)) / Math.hypot(...e.map((v, k) => v - c[k]));
      const ray = rayAt(cam, ...(px(c) as [number, number]), W, H); if (pickParts([p], ray.o, ray.d).length) picks++;
      if (view < .9) { const q = structuredClone(p), a = px(c.map((v, k) => v + n0[k] * 90 * s)), b = px(c.map((v, k) => v + n0[k] * (90 * s + 25))); const g = z.hit(q, a[0], a[1], W, H); if (g?.k !== 'move') lost++; else if (g.i !== i) other++; else { z.begin(q, g, a[0], a[1], W, H); z.move(q, b[0], b[1], false); z.end(); em = Math.max(em, Math.hypot(...q.pos.map((v, k) => v - p.pos[k] - n0[k] * 25))); n++; } }
      if (view > .35) { const q = structuredClone(p), U = ax[(i + 1) % 3], V = ax[(i + 2) % 3], at = (x: number) => px(c.map((v, k) => v + (U[k] * Math.cos(x) + V[k] * Math.sin(x)) * 74 * s)), a0 = u(0, 6), a = at(a0); z.begin(q, { k: 'turn', i }, a[0], a[1], W, H); for (let k = 1; k <= 8; k++) { const b = at(a0 + k * .5); z.move(q, b[0], b[1], false); } z.end(); const T = turned(R0, n0, Math.round(4 * 360 / Math.PI) / 2 * Math.PI / 180), G = rotRows(q.rot); G.forEach((g, x) => g.forEach((v, y) => et = Math.max(et, Math.abs(v - T[x][y])))); ec = Math.max(ec, Math.hypot(...middle(q).map((v, k) => v - c[k]))); n++; }
    }
    check('gizmo handles follow the pointer', em < .06 && et < 1e-3 && ec < .01 && n > 500 && picks === 400 && lost + other < 40, `${n} drags: move off by ${em.toFixed(3)} mm, turn ${et.toExponential(1)}, middle drifts ${ec.toFixed(4)} mm, ${picks} picks, another handle in front ${lost + other}`);
  }
  { // backup: out and back, imported twice, and over edited projects
    const ps: Project[] = PRESETS.map((p, i) => { const doc = p.make(); return { id: 'a' + i, name: doc.name, doc, img: 'data:image/jpeg;base64,AAAA', created: 1, updated: 2 }; }), text = JSON.stringify(pack(ps, [{ img: '', doc: ps[0].doc }])), u = unpack(text);
    check('a backup reads back the same', !u.single && u.kept.length === 1 && u.projects.length === ps.length && u.projects.every((p, i) => p.id === ps[i].id && p.img === ps[i].img && docKey(p.doc) === docKey(ps[i].doc)));
    const first = merge([], u.projects), again = merge(first.add, u.projects), mine = structuredClone(ps); mine[0].doc.parts[0].h += 5; const over = merge(mine, u.projects), twice = merge([...mine, ...over.add], u.projects);
    check('importing never replaces or doubles a project', first.add.length === ps.length && again.add.length === 0 && over.add.length === 1 && over.add[0].id !== 'a0' && twice.add.length === 0, `${first.add.length}, ${again.add.length}, ${over.add.length}, ${twice.add.length}`);
    const auto = PRESETS[0].make(), k = docKey(auto); auto.apply.level = 3; let threw = 0; for (const t of ['{}', '[]', '{"parts":3}', 'x', 'null']) try { unpack(t); } catch { threw++; }
    const evil = unpack(JSON.stringify({ kind: 'library', projects: [{ doc: ps[0].doc, img: 'https://example.com/x.png' }, { doc: 5 }] }));
    check('unreadable files are refused, foreign pictures dropped', threw === 5 && evil.projects[0].img === '' && evil.skipped === 1 && docKey(auto) === k);
  }
  let inside = 0, lo = 1e9, hi = -1e9; const n = 40;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let l = 0; l < n; l++) {
    const o = originalSolid(kin, [((i + .5) / n * 2 - 1) * 3, ((j + .5) / n * 2 - 1) * 4.8541, ((l + .5) / n * 2 - 1) * 3]);
    inside += +(o.solid > 0); lo = Math.min(lo, o.field); hi = Math.max(hi, o.field);
  }
  check('27.07% of the box is solid', Math.abs(inside / n ** 3 - .2707) < 1e-4, `${(inside / n ** 3 * 100).toFixed(2)}%, field ${lo.toFixed(3)}..${hi.toFixed(3)}`);
}
else if (group === 'look') await (await import('./look-tests.ts')).lookTests(check);
else if (group.startsWith('fields')) await (await import('./fields-tests.ts')).fieldsTests(check, group === 'fields-mesh');
else if (group === 'measure') await (await import('./measure-tests.ts')).measureTests(check);
else { const g = await import('./gpu-tests.ts'); if (group === 'kernel') await g.kernelTests(check); else if (group.startsWith('fuzz')) await g.fuzzTests(check, +group.slice(4)); else await g.meshTests(check, group); }
console.log(fails ? `\n${fails} failed` : '\nall passed'); process.exit(fails ? 1 : 0);
