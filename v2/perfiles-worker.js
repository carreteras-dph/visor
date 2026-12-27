/* Lee nubes de puntos (LAS, LAZ, XYZ/CSV) y mallas ASC en el propio equipo y calcula perfiles.
 * cmd 'load': se queda con los puntos a menos de `buf` metros de la línea. cmd 'calc': perfil con ajuste local robusto. */
'use strict';
let P = null; // { x, y, z, c, n, crs, total, fmt }
const CAP = 6e6, KEEP_OUT = new Set([7, 18]); // 7 y 18: ruido
const post = (type, o, t) => postMessage({ type, ...o }, t || []);

/* máscara de celdas de 2 m alrededor de la línea: descarta casi todos los puntos con una sola consulta */
function mask(line, buf) {
  const C = 2, r = Math.ceil(buf / C) + 1;
  let x0 = 1e12, y0 = 1e12, x1 = -1e12, y1 = -1e12;
  for (const [x, y] of line) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  x0 -= buf + C * 2; y0 -= buf + C * 2; x1 += buf + C * 2; y1 += buf + C * 2;
  const nx = Math.ceil((x1 - x0) / C) + 1, ny = Math.ceil((y1 - y0) / C) + 1;
  if (nx * ny > 6e8) throw new Error('La alineación es demasiado larga para una sola nube de puntos');
  const m = new Uint8Array(nx * ny);
  const mark = (x, y) => { const i = Math.floor((x - x0) / C), j = Math.floor((y - y0) / C);
    for (let b = Math.max(0, j - r); b <= Math.min(ny - 1, j + r); b++) m.fill(1, b * nx + Math.max(0, i - r), b * nx + Math.min(nx - 1, i + r) + 1); };
  for (let k = 0; k < line.length - 1; k++) { const [ax, ay] = line[k], [bx, by] = line[k + 1], l = Math.hypot(bx - ax, by - ay), n = Math.max(1, Math.ceil(l / C)); for (let i = 0; i <= n; i++) mark(ax + (bx - ax) * i / n, ay + (by - ay) * i / n); }
  return { bb: [x0, y0, x1, y1], hit: (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1 && m[Math.floor((y - y0) / C) * nx + Math.floor((x - x0) / C)] === 1 };
}
class Bag {
  constructor() { this.cap = 65536; this.n = 0; this.x = new Float64Array(this.cap); this.y = new Float64Array(this.cap); this.z = new Float64Array(this.cap); this.c = new Uint8Array(this.cap); }
  add(x, y, z, c) {
    if (this.n === this.cap) { if (this.n >= CAP) throw new Error('Demasiados puntos junto a la línea: acorta la alineación o reduce la franja'); this.cap *= 2; for (const k of ['x', 'y', 'z', 'c']) { const a = new this[k].constructor(this.cap); a.set(this[k]); this[k] = a; } }
    const i = this.n++; this.x[i] = x; this.y[i] = y; this.z[i] = z; this.c[i] = c;
  }
}
/* huso: el de la caja del fichero que corta a la línea */
function pickCrs(lines, bb, want) {
  if (want && lines[want]) return want;
  const gap = k => { const L = lines[k]; let x0 = 1e12, y0 = 1e12, x1 = -1e12, y1 = -1e12; for (const [x, y] of L) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    return Math.hypot(Math.max(0, bb[0] - x1, x0 - bb[2]), Math.max(0, bb[1] - y1, y0 - bb[3])); };
  return Object.keys(lines).sort((a, b) => gap(a) - gap(b))[0];
}
async function loadLas(file, lines, buf, want, bag) {
  const h = new DataView(await file.slice(0, 375).arrayBuffer());
  const off = h.getUint32(96, true), raw = h.getUint8(104), fmt = raw & 0x3f, laz = raw > 127, len = h.getUint16(105, true), minor = h.getUint8(25);
  let total = h.getUint32(107, true); if (minor >= 4 && h.byteLength >= 255) total = Number(h.getBigUint64(247, true)) || total;
  const sc = [131, 139, 147].map(o => h.getFloat64(o, true)), of = [155, 163, 171].map(o => h.getFloat64(o, true));
  const bb = [h.getFloat64(187, true), h.getFloat64(203, true), h.getFloat64(179, true), h.getFloat64(195, true)];
  const crs = pickCrs(lines, bb, want), M = mask(lines[crs], buf);
  if (bb[0] > M.bb[2] || bb[2] < M.bb[0] || bb[1] > M.bb[3] || bb[3] < M.bb[1]) throw new Error(`«${file.name}» no cubre la alineación (abarca X ${Math.round(bb[0])}–${Math.round(bb[2])}, Y ${Math.round(bb[1])}–${Math.round(bb[3])}). Revisa la hoja o el huso.`);
  const cb = fmt >= 6 ? 16 : 15, wh = fmt >= 6 ? 4 : 128;
  const one = (dv, o) => {
    const x = dv.getInt32(o, true) * sc[0] + of[0], y = dv.getInt32(o + 4, true) * sc[1] + of[1];
    if (!M.hit(x, y) || (dv.getUint8(o + 15) & wh)) return;
    const c = fmt >= 6 ? dv.getUint8(o + cb) : dv.getUint8(o + cb) & 31; if (KEEP_OUT.has(c)) return;
    bag.add(x, y, dv.getInt32(o + 8, true) * sc[2] + of[2], c);
  };
  if (!laz) {
    const N = Math.max(1, Math.floor(8e6 / len));
    for (let i = 0; i < total; i += N) { const n = Math.min(N, total - i), dv = new DataView(await file.slice(off + i * len, off + (i + n) * len).arrayBuffer()), m = Math.floor(dv.byteLength / len); for (let k = 0; k < m; k++) one(dv, k * len); post('prog', { f: (i + n) / total }); }
  } else {
    if (typeof createLazPerf === 'undefined') importScripts('lib/laz-perf.js');
    const lp = self._lp || (self._lp = await createLazPerf({ locateFile: f => 'lib/' + f }));
    post('prog', { f: 0.01 });
    const ptr = lp._malloc(file.size); if (!ptr) throw new Error('No hay memoria suficiente para abrir este LAZ');
    const rec = lp._malloc(len), lz = new lp.LASZip();
    try {
      const S = 32e6; for (let o = 0; o < file.size; o += S) lp.HEAPU8.set(new Uint8Array(await file.slice(o, o + S).arrayBuffer()), ptr + o);
      lz.open(ptr, file.size); const n = lz.getCount();
      let dv = new DataView(lp.HEAPU8.buffer);
      for (let i = 0; i < n; i++) { lz.getPoint(rec); if (dv.buffer !== lp.HEAPU8.buffer) dv = new DataView(lp.HEAPU8.buffer); one(dv, rec); if (i % 500000 === 0) post('prog', { f: i / n }); }
      total = n;
    } finally { lz.delete(); lp._free(rec); lp._free(ptr); }
  }
  return { crs, total, fmt: laz ? 'LAZ' : 'LAS' };
}
async function loadText(file, lines, buf, want, bag) {
  const dec = new TextDecoder('latin1'), S = 16e6; let rest = '', M = null, crs = null, total = 0, ix = null, asc = null, row = 0, dcomma = false, sep = /[\s;,]+/;
  const setCrs = (bb) => { crs = pickCrs(lines, bb, want); M = mask(lines[crs], buf); };
  const parse = l => (dcomma ? l.replace(/,/g, '.') : l).trim().split(sep).map(Number);
  for (let o = 0; o < file.size; o += S) {
    const txt = rest + dec.decode(await file.slice(o, o + S).arrayBuffer()), L = txt.split(/\r?\n/); rest = o + S < file.size ? L.pop() : '';
    let i = 0;
    if (o === 0 && /^\s*ncols/i.test(L[0])) {
      const H = {}; while (/^\s*[a-z_]+\s/i.test(L[i])) { const [k, v] = L[i].trim().split(/\s+/); H[k.toLowerCase()] = +v.replace(',', '.'); i++; }
      const c = H.cellsize; asc = { nc: H.ncols, nr: H.nrows, c, x: H.xllcorner != null ? H.xllcorner + c / 2 : H.xllcenter, y: (H.yllcorner != null ? H.yllcorner + c / 2 : H.yllcenter) + (H.nrows - 1) * c, nd: H.nodata_value ?? -9999 };
      setCrs([asc.x, asc.y - (asc.nr - 1) * c, asc.x + (asc.nc - 1) * c, asc.y]);
    } else if (o === 0) {
      dcomma = L.slice(0, 20).some(l => /\d,\d+[;\t ]+\d+,\d/.test(l) || /\d,\d+;/.test(l)); if (dcomma) sep = /[\s;]+/;
      const t = L.slice(0, 200).map(parse).find(v => v.filter(q => !isNaN(q)).length >= 3 && v.some(q => q > 3.9e6 && q < 4.9e6));
      if (!t) throw new Error(`«${file.name}»: no encuentro columnas X Y Z en UTM (Y entre 3.900.000 y 4.900.000)`);
      const iy = t.findIndex(q => q > 3.9e6 && q < 4.9e6); ix = [iy - 1, iy, iy + 1]; if (iy < 1) throw new Error('El orden de columnas debe ser X Y Z');
      setCrs([t[ix[0]], t[iy], t[ix[0]], t[iy]]);
    }
    for (; i < L.length; i++) {
      if (!L[i]) continue;
      if (asc) { const y = asc.y - row * asc.c; row++; if (y < M.bb[1] || y > M.bb[3]) { total += asc.nc; continue; } const v = L[i].trim().split(/\s+/); for (let k = 0; k < v.length; k++) { total++; const z = +v[k].replace(',', '.'), x = asc.x + k * asc.c; if (z !== asc.nd && z > -1000 && M.hit(x, y)) bag.add(x, y, z, 2); } continue; }
      const v = parse(L[i]), x = v[ix[0]], y = v[ix[1]], z = v[ix[2]]; if (isNaN(x) || isNaN(y) || isNaN(z)) continue;
      total++; if (M.hit(x, y)) bag.add(x, y, z, 0);
    }
    post('prog', { f: Math.min(1, (o + S) / file.size) });
  }
  return { crs, total, fmt: asc ? 'malla ASC de ' + asc.c + ' m' : 'XYZ', cell: asc ? asc.c : 0 };
}
/* estación y separación de cada punto respecto a la línea */
function project(line, cor) {
  const S = [0]; for (let k = 1; k < line.length; k++) S.push(S[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
  const C = Math.max(20, cor * 2), G = new Map(), key = (i, j) => i * 1e6 + j, put = (i, j, k) => { const q = key(i, j), a = G.get(q); a ? a[a.length - 1] !== k && a.push(k) : G.set(q, [k]); };
  const [ox, oy] = line[0];
  for (let k = 0; k < line.length - 1; k++) { const [ax, ay] = line[k], [bx, by] = line[k + 1], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (C / 2)));
    for (let t = 0; t <= n; t++) { const i = Math.floor((ax + (bx - ax) * t / n - ox) / C), j = Math.floor((ay + (by - ay) * t / n - oy) / C); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) put(i + a, j + b, k); } }
  const s = [], d = [], z = [], c = [];
  for (let i = 0; i < P.n; i++) {
    const px = P.x[i], py = P.y[i], L = G.get(key(Math.floor((px - ox) / C), Math.floor((py - oy) / C))); if (!L) continue;
    let bd = cor + 1e-9, bs = 0, bo = 0, ok = false;
    for (const k of L) { const [ax, ay] = line[k], dx = line[k + 1][0] - ax, dy = line[k + 1][1] - ay, l2 = dx * dx + dy * dy; if (!l2) continue;
      const u = ((px - ax) * dx + (py - ay) * dy) / l2; if ((u < 0 && k === 0 && u * Math.sqrt(l2) < -0.5) || (u > 1 && k === line.length - 2 && (u - 1) * Math.sqrt(l2) > 0.5)) continue;
      const t = Math.max(0, Math.min(1, u)), ex = px - ax - dx * t, ey = py - ay - dy * t, dd = Math.hypot(ex, ey);
      if (dd < bd) { bd = dd; bs = S[k] + (k === 0 && u < 0 ? u : k === line.length - 2 && u > 1 ? u : t) * Math.sqrt(l2); bo = (dx * ey - dy * ex) > 0 ? -dd : dd; ok = true; } }
    if (ok) { s.push(bs); d.push(bo); z.push(P.z[i]); c.push(P.c[i]); }
  }
  const o = Uint32Array.from(s.keys()).sort((a, b) => s[a] - s[b]), f = a => Float64Array.from(o, i => a[i]);
  return { L: S[S.length - 1], s: f(s), d: f(d), z: f(z), c: Uint8Array.from(o, i => c[i]) };
}
const median = a => { const b = Array.from(a).sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
/* plano local z = a + b·ds + c·d por mínimos cuadrados ponderados; se quitan atípicos con la MAD y se evalúa en el eje */
function fit(Q, i0, i1, s0, h, cor) {
  let id = []; for (let i = i0; i < i1; i++) id.push(i);
  // arranque robusto (mínima mediana de residuos con planos por tres puntos): unos pocos atípicos no arrastran el ajuste
  const M0 = id.length; let best = Infinity, B0 = null, rnd = 12345; const R = () => (rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) % M0;
  const sub = M0 > 60 ? Array.from({ length: 60 }, (_, k) => id[Math.floor(k * M0 / 60)]) : id;
  for (let t = 0; t < 80; t++) {
    const i = id[R()], j = id[R()], k = id[R()], a1 = Q.s[j] - Q.s[i], b1 = Q.d[j] - Q.d[i], a2 = Q.s[k] - Q.s[i], b2 = Q.d[k] - Q.d[i], D = a1 * b2 - a2 * b1; if (Math.abs(D) < 0.05 * h * cor) continue;
    const z1 = Q.z[j] - Q.z[i], z2 = Q.z[k] - Q.z[i], gs = (z1 * b2 - z2 * b1) / D, gd = (a1 * z2 - a2 * z1) / D; if (Math.abs(gs) > 5 || Math.abs(gd) > 5) continue;
    const m = median(sub.map(q => Math.abs(Q.z[q] - Q.z[i] - gs * (Q.s[q] - Q.s[i]) - gd * (Q.d[q] - Q.d[i])))); if (m < best) { best = m; B0 = [i, gs, gd]; }
  }
  if (B0) { const lim = Math.max(0.12, 4 * 1.4826 * best), ok = id.filter(q => Math.abs(Q.z[q] - Q.z[B0[0]] - B0[1] * (Q.s[q] - Q.s[B0[0]]) - B0[2] * (Q.d[q] - Q.d[B0[0]])) <= lim); if (ok.length >= Math.max(4, M0 * 0.5)) id = ok; }
  let sol = null;
  for (let it = 0; it < 3; it++) {
    if (id.length < 3) return sol;
    let A = [[0, 0, 0], [0, 1e-3, 0], [0, 0, 1e-3]], B = [0, 0, 0], E = [1, 0, 0]; const zr = Q.z[id[0]];
    for (const i of id) { const ds = Q.s[i] - s0, dd = Q.d[i], w = (1 - Math.min(0.95, Math.abs(ds) / h) ** 3) * (1 - Math.min(0.9, Math.abs(dd) / cor) ** 3), v = [1, ds, dd], z = Q.z[i] - zr; for (let r = 0; r < 3; r++) { B[r] += w * v[r] * z; for (let k = 0; k < 3; k++) A[r][k] += w * v[r] * v[k]; } }
    for (let p = 0; p < 3; p++) { let m = p; for (let r = p + 1; r < 3; r++) if (Math.abs(A[r][p]) > Math.abs(A[m][p])) m = r; [A[p], A[m]] = [A[m], A[p]]; [B[p], B[m]] = [B[m], B[p]]; [E[p], E[m]] = [E[m], E[p]]; if (Math.abs(A[p][p]) < 1e-9) return sol; for (let r = p + 1; r < 3; r++) { const f = A[r][p] / A[p][p]; for (let k = p; k < 3; k++) A[r][k] -= f * A[p][k]; B[r] -= f * B[p]; E[r] -= f * E[p]; } }
    const back = b => { const q = [0, 0, 0]; for (let r = 2; r >= 0; r--) { let t = b[r]; for (let k = r + 1; k < 3; k++) t -= A[r][k] * q[k]; q[r] = t / A[r][r]; } return q; };
    const q = back(B), v0 = back(E)[0]; // v0: varianza relativa de la cota en el eje; alta si hay pocos puntos o todos a un lado
    const res = id.map(i => Q.z[i] - zr - q[0] - q[1] * (Q.s[i] - s0) - q[2] * Q.d[i]);
    sol = { v0, z: zr + q[0], n: id.length, rms: Math.sqrt(res.reduce((t, v) => t + v * v, 0) / Math.max(1, id.length - 3)) };
    const lim = Math.max(0.08, 3 * 1.4826 * median(res.map(Math.abs))), nx = id.filter((_, k) => Math.abs(res[k]) <= lim);
    if (nx.length === id.length) break; id = nx;
  }
  return sol;
}
function calc({ line, cor, step, cls, maxH }) {
  const all = project(line, cor); let Q = all;
  const hasG = all.c.some(v => v === 2);
  if (cls === 'suelo' && hasG) { const k = []; all.c.forEach((v, i) => v === 2 && k.push(i)); const f = a => Float64Array.from(k, i => a[i]); Q = { L: all.L, s: f(all.s), d: f(all.d), z: f(all.z) }; }
  const N = Q.s.length, lb = v => { let a = 0, b = N; while (a < b) { const m = (a + b) >> 1; Q.s[m] < v ? (a = m + 1) : (b = m); } return a; };
  const st = []; for (let s = 0; s < all.L - 1e-6; s += step) st.push(s); st.push(all.L);
  const out = st.map(s => {
    for (let h = Math.max(0.4, step * 0.6); ; h *= 1.4) {
      const i0 = lb(s - h), i1 = lb(s + h);
      // hace falta terreno a los dos lados del punto (salvo en los extremos), para no extrapolar
      const both = i1 > i0 && (Q.s[i0] <= s + 0.05 || s < 0.5) && (Q.s[i1 - 1] >= s - 0.05 || s > all.L - 0.5);
      if (i1 - i0 >= 8 && both) { const r = fit(Q, i0, i1, s, h, cor); if (r && (r.v0 <= 0.25 || h * 1.4 > maxH)) return { s, z: r.z, n: r.n, rms: r.rms, h }; }
      if (h > maxH) return { s, z: null, n: i1 - i0 };
    }
  });
  let prev = -1; out.forEach((p, i) => { if (p.z == null) return; if (prev >= 0 && i - prev > 1) { const a = out[prev]; for (let k = prev + 1; k < i; k++) { const t = (out[k].s - a.s) / (p.s - a.s); out[k].z = a.z + (p.z - a.z) * t; out[k].gap = Math.round((p.s - a.s) * 10) / 10; } } prev = i; });
  const every = Math.max(1, Math.ceil(all.s.length / 6000)), pts = []; for (let i = 0; i < all.s.length; i += every) pts.push([all.s[i], all.z[i], all.c[i]]);
  return { pts: out.filter(p => p.z != null), cloud: pts, used: N, inCor: all.s.length, dens: N / (all.L * cor * 2), hasG };
}
onmessage = async e => {
  const m = e.data;
  try {
    if (m.cmd === 'load') {
      const bag = new Bag(); let info = null, total = 0, cell = 0; const fm = new Set();
      for (const f of m.files) { const head = await f.slice(0, 4).text(); const r = await (head === 'LASF' ? loadLas : loadText)(f, m.lines, m.buf, info ? info.crs : m.crs, bag); total += r.total; fm.add(r.fmt); cell = Math.max(cell, r.cell || 0); info = r; }
      if (!bag.n) throw new Error('El fichero no tiene puntos junto a la alineación. Revisa que sea la hoja correcta y el huso.');
      P = bag; post('loaded', { n: bag.n, total, crs: info.crs, fmt: [...fm].join(' + '), cell });
    } else if (m.cmd === 'calc') { if (!P) throw new Error('Carga antes una nube de puntos'); post('done', { r: calc(m) }); }
  } catch (err) { post('error', { msg: err.message || String(err) }); }
};
