/* Herramientas del visor: serie de planos, perfil longitudinal y mediciones.
 * Todo se calcula en el navegador a partir de los ejes (referenciación lineal por PK).
 * - Coordenadas de trabajo: ETRS89 UTM 29N (metros) → escala real en los planos.
 * - Terreno: teselas de elevación "Terrarium" (AWS Open Data, SRTM/EU-DEM, gratuitas y con CORS).
 *   El perfil usa primero el MDT05 del IGN (PNOA-LiDAR, malla de 5 m) a través de la API OGC de coberturas del IDEE;
 *   si no responde, recurre a Terrarium (SRTM/EU-DEM), que es solo orientativo.
 */
(() => {
'use strict';
const D = window.DPH;
if (!D) return;
const { $, esc, fmtPK, fmtN, toast, DATA, load, map, CLS, UTM, NET, EDIT, openPanel, closePanel, highlight, pin, geomLength, partsOf } = D;

/* ================================================================
   Utilidades: almacenamiento, descargas, números
   ================================================================ */
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } }
};
const parsePK = v => {
  v = String(v ?? '').trim().replace(/\s/g, '');
  if (!v) return NaN;
  if (v.includes('+')) { const [a, b] = v.split('+'); return (+a || 0) * 1000 + (+(b || '0').padEnd(3, '0').slice(0, 3) || 0); }
  return Math.round(parseFloat(v.replace(',', '.')));
};
const fmt2 = v => fmtN(v, 2);
function download(name, content, type = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
const today = () => new Date().toLocaleDateString('es-ES');
const DEG = Math.PI / 180;

/* ================================================================
   Referenciación lineal sobre los ejes
   ================================================================ */
const frameLayer = L.layerGroup().addTo(map), medLayer = L.layerGroup().addTo(map);
const segs = mat => (DATA.carreteras ? DATA.carreteras.features : []).filter(f => f.properties.mat === mat).sort((a, b) => a.properties.ini - b.properties.ini);
const mats = () => [...new Set(DATA.carreteras.features.map(f => f.properties.mat))].sort();
const roadEnd = mat => Math.max(...segs(mat).map(f => f.properties.fin));
const roadInfo = mat => (segs(mat)[0] || { properties: {} }).properties;
function subCoords(coords, a, b) {
  const out = []; let acc = 0;
  const at = (p, q, t) => [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
  for (let i = 0; i < coords.length - 1; i++) {
    const p = coords[i], q = coords[i + 1], k = Math.cos(p[1] * DEG) * 111320;
    const sl = Math.hypot((q[0] - p[0]) * k, (q[1] - p[1]) * 111320), s0 = acc, s1 = acc + sl;
    if (s1 >= a && s0 <= b && sl > 0) {
      if (!out.length) out.push(a <= s0 ? p : at(p, q, (a - s0) / sl));
      if (b <= s1) { out.push(at(p, q, (b - s0) / sl)); break; }
      out.push(q);
    }
    acc = s1;
  }
  return out;
}
/** Tramos del eje entre dos PK: [{a, b, coords}] (una parte por tramo de titularidad). */
function axisParts(mat, pa, pb) {
  const out = [];
  for (const s of segs(mat)) {
    const p = s.properties, lo = Math.max(pa, p.ini), hi = Math.min(pb, p.fin);
    if (hi <= lo) continue;
    const L = geomLength(s.geometry), k = L / ((p.fin - p.ini) || 1);
    const c = subCoords(partsOf(s.geometry)[0], (lo - p.ini) * k, (hi - p.ini) * k);
    if (c.length > 1) out.push({ a: lo, b: hi, coords: c });
  }
  return out;
}
function axisPoint(mat, pk) {
  const s = segs(mat).find(f => pk >= f.properties.ini - 0.5 && pk <= f.properties.fin + 0.5);
  if (!s) return null;
  const p = s.properties, L = geomLength(s.geometry);
  return D.pointAt(s.geometry, (Math.min(Math.max(pk, p.ini), p.fin) - p.ini) * L / ((p.fin - p.ini) || 1));
}
/** Puntos del eje cada `step` metros entre dos PK, con su PK. */
function axisSamples(mat, pa, pb, step) {
  const out = [];
  for (const part of axisParts(mat, pa, pb)) {
    for (let pk = part.a; pk < part.b; pk += step) { const ll = axisPoint(mat, pk); if (ll) out.push({ pk, lat: ll.lat, lng: ll.lng }); }
    const ll = axisPoint(mat, part.b); if (ll) out.push({ pk: part.b, lat: ll.lat, lng: ll.lng, gapAfter: true });
  }
  return out;
}
/** Carretera provincial más cercana a un punto: PK, distancia, margen. */
function nearest(ll) {
  let best = null;
  for (const f of DATA.carreteras.features) {
    const r = D.pkOnSegment(f, ll);
    if (!best || r.d < best.d) best = { ...r, f };
  }
  if (!best) return null;
  // margen: signo del producto vectorial dirección del eje × vector al punto
  const a = axisPoint(best.f.properties.mat, best.pk - 3), b = axisPoint(best.f.properties.mat, best.pk + 3);
  let side = null;
  if (a && b) {
    const k = Math.cos(ll.lat * DEG);
    const cross = (b.lng - a.lng) * k * (ll.lat - a.lat) - (b.lat - a.lat) * (ll.lng - a.lng) * k;
    side = cross > 0 ? 'izquierda' : 'derecha';
  }
  return { mat: best.f.properties.mat, pk: best.pk, d: best.d, side, f: best.f, at: L.latLng(best.lat, best.lng) };
}
const segAt = (name, mat, pk) => DATA[name] && DATA[name].features.filter(f => f.properties.mat === mat && pk >= f.properties.ini && pk <= f.properties.fin).pop();
/** Reparto de una capa de inventario (eventos) en un rango de PK: {valor: metros}. */
function breakdown(name, key, mat, a, b) {
  const out = {};
  if (!DATA[name]) return out;
  const seen = [];
  for (const f of DATA[name].features) {
    const p = f.properties; if (p.mat !== mat) continue;
    const lo = Math.max(a, p.ini), hi = Math.min(b, p.fin); if (hi <= lo) continue;
    if (seen.some(s => s[0] === lo && s[1] === hi)) continue; // tramos duplicados (se queda el primero en orden inverso = el más reciente)
    seen.push([lo, hi]);
    const v = p[key] ?? 'sin dato'; out[v] = (out[v] || 0) + (hi - lo);
  }
  return out;
}
const matOptions = sel => mats().map(m => `<option value="${esc(m)}" ${m === sel ? 'selected' : ''}>${esc(m)} · ${esc(roadInfo(m).den || '')}</option>`).join('');

function clearTools(keep) {
  if (keep !== 'planos') frameLayer.clearLayers();
  if (keep !== 'med') medLayer.clearLayers();
  if (pickCb) pickEnd();
}
/* ================================================================
   Captura de clics en el mapa (elegir PK, puntos, polígonos)
   ================================================================ */
let pickCb = null;
function pick(msg, cb) {
  pickCb = cb; EDIT.active = true; $('#pick-cancel').textContent = 'Cancelar';
  $('#pick-msg').textContent = msg; $('#pick-bar').hidden = false;
  map.getContainer().style.cursor = 'crosshair';
}
function pickEnd() {
  pickCb = null; EDIT.active = false; $('#pick-bar').hidden = true; map.getContainer().style.cursor = '';
}
EDIT.click = (kind, f, ll) => pickCb && pickCb(ll, f);
EDIT.mapClick = ll => pickCb && pickCb(ll, null);
$('#pick-cancel').onclick = () => { const cb = pickCb; pickEnd(); cb && cb(null); };

/* ================================================================
   Terreno (elevaciones)
   ================================================================ */
const TERRAIN_SRC = { url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', z: 14,
  name: 'Terreno orientativo (Terrarium: SRTM / EU-DEM, ~10–30 m): no se pudo usar el MDT del IGN' };
const tileCache = new Map();
function loadTile(z, x, y) {
  const key = z + '/' + x + '/' + y;
  if (!tileCache.has(key)) tileCache.set(key, new Promise(res => {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = c.height = 256;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, 256, 256).data, e = new Float32Array(65536);
      for (let i = 0; i < 65536; i++) e[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
      res(e);
    };
    img.onerror = () => res(null);
    img.src = TERRAIN_SRC.url.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  }));
  return tileCache.get(key);
}
async function elevations(points) {
  const z = TERRAIN_SRC.z;
  const px = points.map(p => L.CRS.EPSG3857.latLngToPoint(L.latLng(p.lat, p.lng), z));
  const need = new Set(px.map(p => Math.floor(p.x / 256) + '/' + Math.floor(p.y / 256)));
  const tiles = {};
  await Promise.all([...need].map(async k => { const [x, y] = k.split('/').map(Number); tiles[k] = await loadTile(z, x, y); }));
  const val = (X, Y) => {
    const t = tiles[Math.floor(X / 256) + '/' + Math.floor(Y / 256)];
    if (!t) return NaN;
    return t[(Math.floor(Y) % 256) * 256 + (Math.floor(X) % 256)];
  };
  return px.map(p => {
    const x = p.x - 0.5, y = p.y - 0.5, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const v = val(x0, y0) * (1 - fx) * (1 - fy) + val(x0 + 1, y0) * fx * (1 - fy) + val(x0, y0 + 1) * (1 - fx) * fy + val(x0 + 1, y0 + 1) * fx * fy;
    return isNaN(v) ? null : v;
  });
}
/* MDT del IGN (OGC API Coverages del IDEE, CoverageJSON). Malla de 5 m (MDT05, PNOA-LiDAR); 25 m para tramos muy largos.
 * La forma que funciona es subset=x(..),y(..) en UTM 30 (bbox da error en el servidor); se dejan otras de reserva y se usa la primera que responda. Si ninguna responde,
 * el motivo queda en IGN_DIAG y se muestra en el perfil. */
const IGN_API = 'https://api-coverages.idee.es/collections/';
const IGN_NAME = { 5: 'MDT05 del IGN (PNOA-LiDAR, malla de 5 m)', 25: 'MDT25 del IGN (malla de 25 m)' };
const IGN_VARIANTS = [
  { id: 'subset', url: (r, g) => `${IGN_API}EL.ElevationGridCoverage_25830_${r}_PB/coverage?subset=x(${Math.round(g.utm[0])}:${Math.round(g.utm[2])}),y(${Math.round(g.utm[1])}:${Math.round(g.utm[3])})&f=json`, xy: q => [q.x, q.y] },
  { id: 'geo', url: (r, g) => `${IGN_API}EL.ElevationGridCoverage_4258_${r}_PB/coverage?f=json&bbox=${g.geo.map(v => v.toFixed(6)).join(',')}`, xy: q => [q.lng, q.lat] },
  { id: 'utm', url: (r, g) => `${IGN_API}EL.ElevationGridCoverage_25830_${r}_PB/coverage?f=json&bbox-crs=${encodeURIComponent('http://www.opengis.net/def/crs/EPSG/0/25830')}&bbox=${g.utm.map(Math.round).join(',')}`, xy: q => [q.x, q.y] },
  { id: 'utm2', url: (r, g) => `${IGN_API}EL.ElevationGridCoverage_25830_${r}_PB/coverage?f=json&bbox=${g.utm.map(Math.round).join(',')}`, xy: q => [q.x, q.y] }
];
let IGN_OK = null; const IGN_DIAG = { msg: '', url: '' };
const covCache = new Map();
function parseCov(j) {
  const c = j.type === 'CoverageCollection' ? Object.assign({ domain: j.domain }, j.coverages[0]) : j;
  const dom = c.domain || j.domain, ax = dom.axes;
  const axis = a => a.values ? { s: a.values[0], e: a.values[a.values.length - 1], n: a.values.length } : { s: a.start, e: a.stop, n: a.num };
  const X = axis(ax.x || ax.E || ax.lon || ax.Lon || ax.long), Y = axis(ax.y || ax.N || ax.lat || ax.Lat);
  const R = c.ranges[Object.keys(c.ranges)[0]], names = R.axisNames || ['y', 'x'], v = R.values;
  const yFirst = /^(y|n|lat)/i.test(names[0]);
  const get = (ix, iy) => { const q = v[yFirst ? iy * X.n + ix : ix * Y.n + iy]; return q == null || q < -1000 ? NaN : q; };
  return (x, y) => {
    const fx = (x - X.s) / ((X.e - X.s) || 1) * (X.n - 1), fy = (y - Y.s) / ((Y.e - Y.s) || 1) * (Y.n - 1);
    if (fx < 0 || fy < 0 || fx > X.n - 1 || fy > Y.n - 1) return NaN;
    const x0 = Math.min(Math.floor(fx), X.n - 2), y0 = Math.min(Math.floor(fy), Y.n - 2), tx = fx - x0, ty = fy - y0;
    return get(x0, y0) * (1 - tx) * (1 - ty) + get(x0 + 1, y0) * tx * (1 - ty) + get(x0, y0 + 1) * (1 - tx) * ty + get(x0 + 1, y0 + 1) * tx * ty;
  };
}
async function fetchCov(url) {
  if (!covCache.has(url)) covCache.set(url, (async () => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 30000);
    let res;
    try { res = await fetch(url, { signal: ctl.signal }); }
    catch (e) { throw new Error(e.name === 'AbortError' ? 'el servicio tardó más de 30 s en responder' : 'el navegador no recibió respuesta (servicio caído o sin permiso CORS para leerlo desde una web)'); }
    finally { clearTimeout(t); }
    const txt = await res.text();
    if (!res.ok) throw new Error(`el servicio respondió con error HTTP ${res.status}${txt ? ': ' + txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) : ''}`);
    let j; try { j = JSON.parse(txt); } catch { throw new Error('la respuesta no es CoverageJSON: ' + txt.slice(0, 120)); }
    try { return parseCov(j); } catch { throw new Error('CoverageJSON con una estructura no prevista: ' + txt.slice(0, 160)); }
  })().catch(e => { covCache.delete(url); throw e; }));
  return covCache.get(url);
}
async function elevationsIGN(points, len) {
  const r = len > 30000 ? 25 : 5, maxBox = r === 5 ? 600 : 3000, pad = r * 3, padDeg = pad / 90000;
  const u = points.map(p => { const q = UTM.fwd(p.lat, p.lng, 30); return { x: q.x, y: q.y, lat: p.lat, lng: p.lng }; }); // MDT peninsular: huso 30 extendido
  const groups = []; let g = null;
  u.forEach((q, i) => {
    if (g && Math.max(g.bb[2], q.x) - Math.min(g.bb[0], q.x) <= maxBox && Math.max(g.bb[3], q.y) - Math.min(g.bb[1], q.y) <= maxBox) {
      g.idx.push(i); g.bb = [Math.min(g.bb[0], q.x), Math.min(g.bb[1], q.y), Math.max(g.bb[2], q.x), Math.max(g.bb[3], q.y)];
    } else groups.push(g = { idx: [i], bb: [q.x, q.y, q.x, q.y] });
  });
  if (groups.length > 120) throw new Error('tramo demasiado largo para el MDT05');
  groups.forEach(gg => {
    gg.utm = [gg.bb[0] - pad, gg.bb[1] - pad, gg.bb[2] + pad, gg.bb[3] + pad];
    const ls = gg.idx.map(i => u[i]);
    gg.geo = [Math.min(...ls.map(q => q.lng)) - padDeg * 1.3, Math.min(...ls.map(q => q.lat)) - padDeg, Math.max(...ls.map(q => q.lng)) + padDeg * 1.3, Math.max(...ls.map(q => q.lat)) + padDeg];
  });
  const out = new Array(points.length).fill(null);
  const fill = (V, gg, f) => { let n = 0; gg.idx.forEach(i => { const z = f(...V.xy(u[i])); if (!isNaN(z)) { out[i] = z; n++; } }); return n; };
  // elegir la forma de pedirlo con el primer grupo
  let V = IGN_OK; const errs = [];
  if (!V) for (const cand of IGN_VARIANTS) {
    const url = cand.url(r, groups[0]);
    try { const f = await fetchCov(url); if (fill(cand, groups[0], f)) { V = IGN_OK = cand; break; } errs.push(`${cand.id}: sin valores en la zona`); IGN_DIAG.url = IGN_DIAG.url || url; }
    catch (e) { errs.push(`${cand.id}: ${e.message}`); IGN_DIAG.url = IGN_DIAG.url || url; }
  }
  if (!V) { IGN_DIAG.msg = errs.join(' · '); throw new Error(IGN_DIAG.msg); }
  let next = 0;
  const worker = async () => { while (next < groups.length) { const gg = groups[next++]; fill(V, gg, await fetchCov(V.url(r, gg))); } };
  await Promise.all([1, 2, 3, 4].map(worker));
  IGN_DIAG.msg = ''; IGN_DIAG.url = '';
  return { z: out, src: IGN_NAME[r], precise: true };
}
/** Cotas LiDAR del eje (nube de puntos PNOA 2020-21, clase suelo), tomadas de las secciones ya calculadas cada 20 m. */
async function profileLidar(mat, a, b) {
  const sec = await loadSecciones(mat); if (!sec) return null;
  const zAx = q => { for (let i = 1; i < q.x.length; i++) if (q.x[i] >= 0) return q.z[i - 1] + (q.z[i] - q.z[i - 1]) * (0 - q.x[i - 1]) / ((q.x[i] - q.x[i - 1]) || 1); return null; };
  const s = sec.s.filter(q => q.pk >= a - 0.5 && q.pk <= b + 0.5), li = s.filter(q => q.src !== 'mdt'), L0 = b - a;
  if (li.length < 3 || li.length * 20 < L0 * 0.4) return null;
  // cada hueco > 40 m sin LiDAR se completa con el MDT05 (si responde), encajado en sus extremos
  const pts = li.map(q => ({ pk: q.pk, lat: q.ll[0], lng: q.ll[1], z: zAx(q), l: 1 })), gaps = [];
  const bound = [{ pk: a - 0.01 }, ...pts, { pk: b + 0.01 }];
  for (let i = 1; i < bound.length; i++) if (bound[i].pk - bound[i - 1].pk > 40) gaps.push([bound[i - 1], bound[i]]);
  let add = [], fail = 0;
  if (gaps.length) {
    const q = gaps.flatMap(([u, v], g) => axisSamples(mat, Math.max(a, u.pk), Math.min(b, v.pk), 20).map(p => ({ ...p, g })));
    try {
      const m = await elevationsIGN(q, 1); q.forEach((p, i) => (p.z = m.z[i]));
      gaps.forEach(([u, v], g) => { const h = q.filter(p => p.g === g && p.z != null); if (!h.length) return;
        const du = u.z != null ? u.z - h[0].z : null, dv = v.z != null ? v.z - h[h.length - 1].z : null, d0 = du ?? dv ?? 0, d1 = dv ?? du ?? 0;
        h.forEach(p => { const t = (p.pk - h[0].pk) / ((h[h.length - 1].pk - h[0].pk) || 1); if (p.pk > u.pk + 5 && p.pk < v.pk - 5) add.push({ pk: p.pk, lat: p.lat, lng: p.lng, z: p.z + d0 + (d1 - d0) * t }); }); });
    } catch { fail = gaps.length; }
  }
  const out = pts.concat(add).sort((x, y) => x.pk - y.pk), pc = Math.min(100, li.length * 20 / L0 * 100);
  out.src = `Nube de puntos PNOA-LiDAR 2020-21 (suelo), una cota cada 20 m en el ${fmtN(pc, 0)} % del tramo` + (add.length ? '; huecos con el MDT05 del IGN' : '') + (fail ? `; ${fail} hueco${fail > 1 ? 's' : ''} sin dato (línea recta)` : '');
  out.precise = true; return out;
}
/** Perfil del terreno a lo largo del eje: LiDAR; si no hay, MDT del IGN y, si no responde, Terrarium. */
async function profileData(mat, a, b) {
  const li = await profileLidar(mat, a, b).catch(() => null); if (li && li.length > 2) return li;
  const len = b - a, step = len > 20000 ? 50 : len > 5000 ? 25 : 10;
  const pts = axisSamples(mat, a, b, step);
  let r = null;
  try { r = await elevationsIGN(pts, len); if (r.z.filter(v => v != null).length < pts.length * 0.8) r = null; }
  catch (e) { console.warn('MDT del IGN no disponible:', e.message, IGN_DIAG.url); }
  if (!r) r = { z: await elevations(pts), src: TERRAIN_SRC.name, precise: false, diag: IGN_DIAG.msg || 'el MDT devolvió pocos valores para este tramo', url: IGN_DIAG.url };
  const z = r.z, ok = z.filter(v => v != null).length;
  if (ok < pts.length * 0.5) throw new Error('No se pudo descargar el terreno (sin conexión con los servicios de elevaciones)');
  // el modelo global es ruidoso: media móvil de 3; el MDT05 se usa tal cual
  const zs = r.precise ? z : z.map((v, i) => { const w = [z[i - 1], v, z[i + 1]].filter(x => x != null); return w.length ? w.reduce((s, x) => s + x, 0) / w.length : null; });
  pts.forEach((p, i) => (p.z = zs[i]));
  const res = pts.filter(p => p.z != null);
  res.src = r.src; res.precise = r.precise; res.diag = r.diag; res.diagUrl = r.url;
  return res;
}
function profileStats(pts, thr = 7) {
  let up = 0, down = 0, maxG = 0, maxAt = null;
  const grades = []; // pendientes cada ~100 m
  for (let i = 1; i < pts.length; i++) { const dz = pts[i].z - pts[i - 1].z; if (dz > 0) up += dz; else down -= dz; }
  let j = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].pk - pts[j].pk >= 100 || i === pts.length - 1) {
      const g = (pts[i].z - pts[j].z) / ((pts[i].pk - pts[j].pk) || 1) * 100;
      grades.push({ a: pts[j].pk, b: pts[i].pk, g });
      if (Math.abs(g) > Math.abs(maxG)) { maxG = g; maxAt = (pts[j].pk + pts[i].pk) / 2; }
      j = i;
    }
  }
  const zs = pts.map(p => p.z);
  return { zmin: Math.min(...zs), zmax: Math.max(...zs), up, down, maxG, maxAt, grades, steep: grades.filter(g => Math.abs(g.g) > thr) };
}

/* ================================================================
   1. Perfil longitudinal (panel inferior)
   ================================================================ */
const prof = $('#prof');
let profState = null, profMarker = null;
async function openProfile(mat, a, b) {
  await D.ready();
  mat = mat || mats()[0];
  const end = roadEnd(mat);
  a = isNaN(a) || a == null ? 0 : a; b = isNaN(b) || b == null ? end : Math.min(b, end);
  prof.hidden = false; document.body.classList.add('prof-open');
  prof.innerHTML = `<div class="prof-head"><b>Perfil longitudinal</b>
    <select id="pf-mat" aria-label="Carretera">${matOptions(mat)}</select>
    <label>PK <input id="pf-a" value="${fmtPK(a)}" size="7"></label><label>a <input id="pf-b" value="${fmtPK(b)}" size="7"></label>
    <label>Pend. &gt; <input id="pf-thr" type="number" value="${LS.get('dph-thr', 7)}" step="0.5" style="width:56px"> %</label>
    <button class="btn" id="pf-go">Calcular</button>
    <span class="prof-sp"></span>
    <button class="btn" id="pf-csv">CSV</button><button class="btn" id="pf-plan">A los planos</button>
    <button class="icon-btn" id="pf-close" aria-label="Cerrar perfil"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
    <div id="pf-info" class="prof-info"><span class="spin"></span> Preparando las cotas (LiDAR y MDT del IGN)…</div><div id="pf-chart" class="prof-chart"></div>`;
  $('#pf-close').onclick = closeProfile;
  $('#pf-go').onclick = () => openProfile($('#pf-mat').value, parsePK($('#pf-a').value), parsePK($('#pf-b').value));
  $('#pf-mat').onchange = () => openProfile($('#pf-mat').value);
  $('#pf-thr').onchange = e => { LS.set('dph-thr', +e.target.value); profState && drawProfile(); };
  $('#pf-csv').onclick = () => {
    if (!profState) return;
    download(`perfil_${mat}_${fmtPK(a)}-${fmtPK(b)}.csv`.replace(/\+/g, '_'),
      `﻿Fuente de cotas: ${profState.pts.src}\nPK;PK (m);Cota (m);X UTM29;Y UTM29\n` + profState.pts.map(p => { const u = UTM.fwd(p.lat, p.lng, 29);
        return [fmtPK(p.pk), Math.round(p.pk), p.z.toFixed(2).replace('.', ','), u.x.toFixed(2).replace('.', ','), u.y.toFixed(2).replace('.', ',')].join(';'); }).join('\n'), 'text/csv;charset=utf-8');
  };
  $('#pf-plan').onclick = () => { closeProfile(); openPlanos(mat, a, b, true); };
  highlight(axisParts(mat, a, b).map(p => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: p.coords } })));
  try {
    const pts = await profileData(mat, a, b);
    profState = { mat, a, b, pts };
    drawProfile();
  } catch (err) { $('#pf-info').textContent = err.message; }
}
function drawProfile(hoverI) {
  const { mat, a, b, pts } = profState, thr = +$('#pf-thr').value || 7, st = profileStats(pts, thr);
  $('#pf-info').innerHTML = `<b>${esc(mat)}</b> · PK ${fmtPK(a)} a ${fmtPK(b)} · cota máx. ${fmtN(st.zmax)} m · mín. ${fmtN(st.zmin)} m ·
    subida ${fmtN(st.up)} m · bajada ${fmtN(st.down)} m · pendiente máx. <b>${fmtN(Math.abs(st.maxG), 1)} %</b> (PK ${fmtPK(st.maxAt || 0)}) ·
    ${st.steep.length} tramo${st.steep.length === 1 ? '' : 's'} &gt; ${fmtN(thr, 1)} % <span class="${pts.precise ? 'muted' : 'warn'}">· ${esc(pts.src || TERRAIN_SRC.name)}</span>
    ${pts.precise ? '' : `<details class="pf-diag"><summary>¿Por qué?</summary>${esc(pts.diag || '')}${pts.diagUrl ? ` · <a href="${esc(pts.diagUrl)}" target="_blank" rel="noopener">abrir la petición al IGN en otra pestaña</a> (si ahí se ven datos, el servicio funciona pero no deja leerlos desde una web: CORS)` : ''}</details>`}`;
  const box = $('#pf-chart'), W = box.clientWidth, H = box.clientHeight, ml = 46, mr = 12, mt = 10, mb = 24;
  const z0 = Math.floor((st.zmin - 5) / 10) * 10, z1 = Math.ceil((st.zmax + 5) / 10) * 10;
  const X = pk => ml + (pk - a) / ((b - a) || 1) * (W - ml - mr), Y = z => mt + (z1 - z) / ((z1 - z0) || 1) * (H - mt - mb);
  const line = pts.map((p, i) => (i ? 'L' : 'M') + X(p.pk).toFixed(1) + ' ' + Y(p.z).toFixed(1)).join('');
  const ystep = niceStep((z1 - z0) / 4), xstep = niceStep((b - a) / Math.max(2, Math.floor(W / 120)), true);
  let grid = '';
  for (let v = Math.ceil(z0 / ystep) * ystep; v <= z1; v += ystep) grid += `<line x1="${ml}" x2="${W - mr}" y1="${Y(v)}" y2="${Y(v)}" class="pg"/><text x="${ml - 6}" y="${Y(v) + 4}" text-anchor="end" class="pt">${v}</text>`;
  for (let v = Math.ceil(a / xstep) * xstep; v <= b; v += xstep) grid += `<line x1="${X(v)}" x2="${X(v)}" y1="${mt}" y2="${H - mb}" class="pg"/><text x="${X(v)}" y="${H - 6}" text-anchor="middle" class="pt">${fmtPK(v)}</text>`;
  const steep = st.steep.map(s => { const sub = pts.filter(p => p.pk >= s.a && p.pk <= s.b);
    return `<path d="${sub.map((p, i) => (i ? 'L' : 'M') + X(p.pk).toFixed(1) + ' ' + Y(p.z).toFixed(1)).join('')}" class="psteep"/>`; }).join('');
  let hov = '';
  if (hoverI != null) {
    const p = pts[hoverI], g = st.grades.find(g => p.pk >= g.a && p.pk <= g.b);
    const tx = Math.min(X(p.pk) + 10, W - 170);
    hov = `<line x1="${X(p.pk)}" x2="${X(p.pk)}" y1="${mt}" y2="${H - mb}" class="phl"/><circle cx="${X(p.pk)}" cy="${Y(p.z)}" r="4.5" class="phc"/>
      <rect x="${tx}" y="${mt + 2}" width="160" height="36" rx="5" class="ptip"/><text x="${tx + 8}" y="${mt + 17}" class="ptt">PK ${fmtPK(p.pk)} · cota ${fmtN(p.z, 1)} m</text>
      <text x="${tx + 8}" y="${mt + 32}" class="ptt2">pendiente ${g ? fmtN(g.g, 1) : '—'} %</text>`;
  }
  box.innerHTML = `<svg width="${W}" height="${H}">${grid}<path d="${line}L${X(pts[pts.length - 1].pk)} ${H - mb}L${X(pts[0].pk)} ${H - mb}Z" class="parea"/>
    <path d="${line}" class="pline"/>${steep}${hov}</svg>`;
  const svg = box.firstChild;
  svg.onmousemove = e => {
    const r = svg.getBoundingClientRect(), pk = a + (e.clientX - r.left - ml) / (W - ml - mr) * (b - a);
    let bi = 0; for (let i = 0; i < pts.length; i++) if (Math.abs(pts[i].pk - pk) < Math.abs(pts[bi].pk - pk)) bi = i;
    drawProfile(bi);
    const p = pts[bi];
    if (!profMarker) profMarker = L.circleMarker([p.lat, p.lng], { radius: 7, color: '#fff', weight: 3, fillColor: '#1f6feb', fillOpacity: 1, interactive: false }).addTo(map);
    else profMarker.setLatLng([p.lat, p.lng]);
  };
  svg.onmouseleave = () => { profMarker && map.removeLayer(profMarker); profMarker = null; drawProfile(); };
}
function niceStep(raw, pk) {
  const p = Math.pow(10, Math.floor(Math.log10(raw || 1))), n = raw / p;
  const s = (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p;
  return pk ? Math.max(100, s) : Math.max(1, s);
}
function closeProfile() {
  prof.hidden = true; document.body.classList.remove('prof-open'); profState = null;
  profMarker && map.removeLayer(profMarker); profMarker = null; highlight(null);
}
addEventListener('resize', () => profState && !prof.hidden && drawProfile());

/* ================================================================
   2. Serie de planos
   ================================================================ */
const PAPER = { A3: [420, 297], A4: [297, 210], A2: [594, 420], A1: [841, 594] };
const BASES = {
  pnoa: { name: 'Ortofoto PNOA (IGN)', url: 'https://www.ign.es/wms-inspire/pnoa-ma', layers: 'OI.OrthoimageCoverage', fmt: 'image/jpeg' },
  ign: { name: 'Mapa base IGN', url: 'https://www.ign.es/wms-inspire/ign-base', layers: 'IGNBaseTodo', fmt: 'image/png' },
  mtn: { name: 'Mapa topográfico IGN (MTN)', url: 'https://www.ign.es/wms-inspire/mapa-raster', layers: 'mtn_rasterizado', fmt: 'image/jpeg' },
  none: { name: 'Sin fondo (solo vectorial)' }
};
const PL = Object.assign({ scale: 2000, paper: 'A3', orient: 'auto', base: 'pnoa', overlap: 5, profile: false, pk: true, context: true, index: true }, LS.get('dph-planos', {}));
let planState = null;


function layoutDims(o) {
  const [W, H] = PAPER[o.paper], m = 8, cart = 30, profH = o.profile ? Math.round(H * 0.24) : 0;
  return { W, H, m, cart, profH, mapW: W - 2 * m, mapH: H - 2 * m - cart - (profH ? profH + 4 : 0) };
}
/** Divide el eje en hojas. orient: 'north' (norte arriba) u 'auto' (cada hoja girada para aprovecharla). */
function computeSheets(mat, a, b, o) {
  const L0 = layoutDims(o), gw = L0.mapW * o.scale / 1000, gh = L0.mapH * o.scale / 1000; // metros de terreno
  const pts = axisSamples(mat, a, b, Math.max(2, o.scale / 500)).map(p => { const u = UTM.fwd(p.lat, p.lng, 29); return { pk: p.pk, x: u.x, y: u.y }; });
  if (pts.length < 2) throw new Error('Tramo demasiado corto');
  const fitW = gw * 0.92, fitH = gh * 0.82, sheets = [];
  const tryFit = (i0, j, ang) => {
    const c = Math.cos(ang), s = Math.sin(ang);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let k = i0; k <= j; k++) { const X = pts[k].x * c + pts[k].y * s, Y = -pts[k].x * s + pts[k].y * c; if (X < x0) x0 = X; if (X > x1) x1 = X; if (Y < y0) y0 = Y; if (Y > y1) y1 = Y; }
    if (x1 - x0 > fitW || y1 - y0 > fitH) return null;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    return { ang, h: y1 - y0, cx: cx * c - cy * s, cy: cx * s + cy * c };
  };
  const norm = ang => { while (ang > Math.PI / 2) ang -= Math.PI; while (ang <= -Math.PI / 2) ang += Math.PI; return ang; };
  let i0 = 0, guard = 0;
  while (i0 < pts.length - 1 && guard++ < 2000) {
    let best = null, j = i0 + 1;
    for (; j < pts.length; j++) {
      let fit = null;
      if (o.orient === 'north') fit = tryFit(i0, j, 0);
      else {
        // eje principal (PCA) del tramo + pequeños giros; se queda con el giro que deja el tramo más "plano" en la hoja
        let mx = 0, my = 0, n = j - i0 + 1;
        for (let k = i0; k <= j; k++) { mx += pts[k].x; my += pts[k].y; }
        mx /= n; my /= n; let sxx = 0, syy = 0, sxy = 0;
        for (let k = i0; k <= j; k++) { const dx = pts[k].x - mx, dy = pts[k].y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
        const base = norm(0.5 * Math.atan2(2 * sxy, sxx - syy));
        for (const d of [0, 4, -4, 8, -8]) { const f = tryFit(i0, j, norm(base + d * DEG)); if (f && (!fit || f.h < fit.h)) fit = f; }
      }
      if (!fit) break;
      best = { ...fit, j };
    }
    if (!best) best = { ...tryFit(i0, i0 + 1, 0), j: i0 + 1 };
    const j1 = best.j;
    sheets.push({ i: sheets.length + 1, a: pts[i0].pk, b: pts[j1].pk, ang: best.ang, cx: best.cx, cy: best.cy, gw, gh });
    if (j1 >= pts.length - 1) break;
    // solape: la siguiente hoja empieza un poco antes del final de esta
    const back = (pts[j1].pk - pts[i0].pk) * o.overlap / 100;
    let n = j1; while (n > i0 + 1 && pts[j1].pk - pts[n].pk < back) n--;
    i0 = Math.max(i0 + 1, n);
  }
  return sheets;
}
function sheetCorners(s) {
  const c = Math.cos(s.ang), si = Math.sin(s.ang), hw = s.gw / 2, hh = s.gh / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [s.cx + x * c - y * si, s.cy + x * si + y * c]);
}
function drawFrames(sheets, sel) {
  frameLayer.clearLayers();
  sheets.forEach(s => {
    const ll = sheetCorners(s).map(([x, y]) => UTM.inv(x, y, 29));
    L.polygon(ll, { color: '#1f6feb', weight: s.i === sel ? 2.5 : 1.5, dashArray: s.i === sel ? null : '6 4', fillColor: '#1f6feb', fillOpacity: s.i === sel ? 0.14 : 0.04, interactive: false }).addTo(frameLayer);
    L.marker(ll[3], { interactive: false, icon: L.divIcon({ className: 'lbl-ico', iconSize: [0, 0], html: `<span class="frame-n">${s.i}</span>` }) }).addTo(frameLayer);
  });
}

async function openPlanos(mat, a, b, withProfile, opts) {
  await D.ready(); await Promise.all(['ppkk', 'nucleos', 'municipios'].map(n => load(n).catch(() => null)));
  mat = mat || mats()[0];
  const end = roadEnd(mat);
  a = isNaN(a) || a == null ? 0 : a; b = isNaN(b) || b == null ? end : Math.min(b, end);
  clearTools('planos');
  if (withProfile) PL.profile = true;
  if (opts) Object.assign(PL, opts);
  const opt = (k, v, l) => `<option value="${v}" ${String(PL[k]) === String(v) ? 'selected' : ''}>${l}</option>`;
  openPanel(`<div class="ph"><div><h3>Serie de planos</h3><p>Planta a escala sobre el eje, lista para imprimir o guardar en PDF.</p></div></div>
    <form id="pl-form" class="ed-form">
      <label class="ef"><span>Carretera</span><select id="pl-mat">${matOptions(mat)}</select></label>
      <div class="ef-row"><label class="ef"><span>Desde PK</span><input id="pl-a" value="${fmtPK(a)}"></label><label class="ef"><span>Hasta PK</span><input id="pl-b" value="${fmtPK(b)}"></label></div>
      <div class="ef-row"><label class="ef"><span>Escala</span><select id="pl-scale">${[500, 1000, 2000, 5000, 10000, 25000].map(v => opt('scale', v, '1:' + fmtN(v))).join('')}</select></label>
        <label class="ef"><span>Formato</span><select id="pl-paper">${Object.keys(PAPER).map(k => opt('paper', k, k + ' apaisado')).join('')}</select></label></div>
      <label class="ef"><span>Orientación de las hojas</span><select id="pl-orient">${opt('orient', 'auto', 'Según la carretera (aprovecha mejor cada hoja)')}${opt('orient', 'north', 'Norte arriba')}</select></label>
      <div class="ef-row"><label class="ef"><span>Fondo</span><select id="pl-base">${Object.entries(BASES).map(([k, v]) => opt('base', k, v.name)).join('')}</select></label>
        <label class="ef" style="max-width:110px"><span>Solape %</span><input id="pl-ov" type="number" min="0" max="30" value="${PL.overlap}"></label></div>
      <label class="ov"><input type="checkbox" id="pl-prof" ${PL.profile ? 'checked' : ''}><span>Incluir perfil longitudinal en cada hoja</span></label>
      <label class="ov"><input type="checkbox" id="pl-pk" ${PL.pk ? 'checked' : ''}><span>PK cada 100 m (rótulo cada km)</span></label>
      <label class="ov"><input type="checkbox" id="pl-ctx" ${PL.context ? 'checked' : ''}><span>Otras carreteras, caminos y núcleos</span></label>
      <label class="ov"><input type="checkbox" id="pl-idx" ${PL.index ? 'checked' : ''}><span>Hoja de índice (plano de conjunto)</span></label>
      <div class="actions"><button class="btn" type="button" id="pl-calc">Calcular hojas</button><button class="btn primary" type="submit">Imprimir / guardar PDF</button></div>
      <div id="pl-out"></div>
    </form>`);
  const readForm = () => {
    Object.assign(PL, { scale: +$('#pl-scale').value, paper: $('#pl-paper').value, orient: $('#pl-orient').value, base: $('#pl-base').value,
      overlap: Math.max(0, Math.min(30, +$('#pl-ov').value || 0)), profile: $('#pl-prof').checked, pk: $('#pl-pk').checked, context: $('#pl-ctx').checked, index: $('#pl-idx').checked });
    LS.set('dph-planos', PL);
    const m = $('#pl-mat').value, e = roadEnd(m);
    return { mat: m, a: Math.max(0, parsePK($('#pl-a').value) || 0), b: Math.min(e, parsePK($('#pl-b').value) || e) };
  };
  const calc = () => {
    const r = readForm();
    if (!(r.b > r.a)) return toast('Rango de PK no válido');
    const sheets = computeSheets(r.mat, r.a, r.b, PL);
    planState = { ...r, sheets, o: { ...PL } };
    drawFrames(sheets);
    const all = L.latLngBounds(sheets.flatMap(s => sheetCorners(s).map(([x, y]) => UTM.inv(x, y, 29))));
    map.fitBounds(all, D.isMobile() ? { padding: [20, 20] } : { paddingTopLeft: [400, 70], paddingBottomRight: [70, 30] });
    const L0 = layoutDims(PL);
    $('#pl-out').innerHTML = `<div class="sec"><h4>${sheets.length} hoja${sheets.length > 1 ? 's' : ''}${PL.index ? ' + índice' : ''} · ${PL.paper} · 1:${fmtN(PL.scale)} · ${fmtN(L0.mapW * PL.scale / 1000)} × ${fmtN(L0.mapH * PL.scale / 1000)} m por hoja</h4>
      <ul class="list">${sheets.map(s => `<li data-sheet="${s.i}" style="cursor:pointer"><span class="pk">Hoja ${s.i}</span><span>PK ${fmtPK(s.a)} – ${fmtPK(s.b)}</span>
      <span class="muted" style="margin-left:auto">${PL.orient === 'north' ? 'N' : 'giro ' + fmtN(s.ang / DEG) + '°'}</span></li>`).join('')}</ul></div>`;
    $('#pl-out').querySelectorAll('[data-sheet]').forEach(li => (li.onclick = () => {
      const s = sheets[+li.dataset.sheet - 1]; drawFrames(sheets, s.i);
      map.fitBounds(L.latLngBounds(sheetCorners(s).map(([x, y]) => UTM.inv(x, y, 29))), { paddingTopLeft: [400, 70], paddingBottomRight: [70, 30] });
    }));
  };
  ['pl-mat', 'pl-scale', 'pl-paper', 'pl-orient', 'pl-ov', 'pl-prof'].forEach(id => $('#' + id).addEventListener('change', () => {
    if (id === 'pl-mat') { $('#pl-a').value = '0+000'; $('#pl-b').value = fmtPK(roadEnd($('#pl-mat').value)); }
    calc();
  }));
  $('#pl-calc').onclick = calc;
  $('#pl-form').addEventListener('submit', async e => { e.preventDefault(); calc(); await printPlanos(); });
  calc();
}

/* ---------- renderizado de hojas (SVG en milímetros) ---------- */
function mkTransform(cx, cy, ang, scale) {
  const k = 1000 / scale, c = Math.cos(ang), s = Math.sin(ang);
  // terreno (UTM) → mm de la hoja, sin girar el contenido: el giro se aplica por coordenadas
  return (x, y) => { const dx = x - cx, dy = y - cy; return [(dx * c + dy * s) * k, -(-dx * s + dy * c) * k]; };
}
const utmOf = c => { const u = UTM.fwd(c[1], c[0], 29); return [u.x, u.y]; };
function pathMM(coords, T) { return coords.map((c, i) => { const [x, y] = T(...utmOf(c)); return (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2); }).join(''); }
function featBBoxHit(f, minx, miny, maxx, maxy) {
  const b = f._utmb || (f._utmb = (() => { let a = [Infinity, Infinity, -Infinity, -Infinity];
    for (const part of (f.geometry.type === 'Polygon' ? [f.geometry.coordinates[0]] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates.map(p => p[0]) : partsOf(f.geometry)))
      for (const c of part) { const [x, y] = utmOf(c); a = [Math.min(a[0], x), Math.min(a[1], y), Math.max(a[2], x), Math.max(a[3], y)]; }
    return a; })());
  return !(b[2] < minx || b[0] > maxx || b[3] < miny || b[1] > maxy);
}
function wmsImage(base, minx, miny, maxx, maxy, wmm, hmm) {
  const B = BASES[base]; if (!B || !B.url) return '';
  const pxPerMM = 5, w = Math.min(4000, Math.round(wmm * pxPerMM)), h = Math.min(4000, Math.round(hmm * pxPerMM));
  const q = new URLSearchParams({ SERVICE: 'WMS', VERSION: '1.3.0', REQUEST: 'GetMap', LAYERS: B.layers, STYLES: '', CRS: 'EPSG:25829',
    BBOX: [minx, miny, maxx, maxy].map(v => v.toFixed(1)).join(','), WIDTH: w, HEIGHT: h, FORMAT: B.fmt });
  return B.url + '?' + q;
}
/** Contenido cartográfico de un marco (mm). */
function mapContent(s, o, mat, mmW, mmH, extra = '') {
  const T = mkTransform(s.cx, s.cy, s.ang, o.scale), k = 1000 / o.scale;
  // caja de terreno que cubre el marco girado
  const cs = sheetCornersFor(s.cx, s.cy, s.ang, mmW / k, mmH / k), xs = cs.map(c => c[0]), ys = cs.map(c => c[1]);
  const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
  let g = '';
  // fondo WMS: imagen alineada a norte, girada con el contenido
  const url = wmsImage(o.base, minx, miny, maxx, maxy, (maxx - minx) * k, (maxy - miny) * k);
  if (url) {
    const [ix, iy] = T(minx, maxy);
    g += `<image href="${esc(url)}" x="0" y="0" width="${((maxx - minx) * k).toFixed(2)}" height="${((maxy - miny) * k).toFixed(2)}" preserveAspectRatio="none"
      transform="translate(${ix.toFixed(2)} ${iy.toFixed(2)}) rotate(${(s.ang / DEG).toFixed(3)})"/>`;
  }
  const vis = f => featBBoxHit(f, minx, miny, maxx, maxy);
  const dark = o.base === 'pnoa';
  if (o.context) {
    if (DATA.municipios) DATA.municipios.features.filter(vis).forEach(f => { (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).forEach(pl => (g += `<path d="${pathMM(pl[0], T)}" class="pm-mun"/>`)); });
    if (DATA.nucleos) DATA.nucleos.features.filter(vis).forEach(f => { (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).forEach(pl => (g += `<path d="${pathMM(pl[0], T)}Z" class="pm-nuc"/>`)); });
    DATA.otras_redes.features.filter(vis).forEach(f => partsOf(f.geometry).forEach(c => (g += `<path d="${pathMM(c, T)}" class="pm-cas" style="stroke-width:${(1.6).toFixed(1)}"/><path d="${pathMM(c, T)}" class="pm-l" style="stroke:${NET[f.properties.red].fill};stroke-width:1.1"/>`)));
    DATA.caminos.features.filter(vis).forEach(f => partsOf(f.geometry).forEach(c => (g += `<path d="${pathMM(c, T)}" class="pm-cas" style="stroke-width:1.3"/><path d="${pathMM(c, T)}" class="pm-l" style="stroke:#4a9bea;stroke-width:.85"/>`)));
    DATA.carreteras.features.filter(f => f.properties.mat !== mat && vis(f)).forEach(f => partsOf(f.geometry).forEach(c => (g += `<path d="${pathMM(c, T)}" class="pm-cas" style="stroke-width:1.5"/><path d="${pathMM(c, T)}" class="pm-l" style="stroke:#ffcc1a;stroke-width:1"/>`)));
  }
  g += extra ? extra(T, k) : '';
  // eje principal
  segs(mat).filter(vis).forEach(f => partsOf(f.geometry).forEach(c => (g += `<path d="${pathMM(c, T)}" class="pm-cas" style="stroke-width:2.6"/><path d="${pathMM(c, T)}" class="pm-l" style="stroke:#ffcc1a;stroke-width:1.7"/><path d="${pathMM(c, T)}" class="pm-axis"/>`)));
  // PK cada 100 m
  if (o.pk && DATA.ppkk) {
    const mi = DATA.ppkk.mats.indexOf(mat);
    for (const p of DATA.ppkk.pts) {
      if (p[2] !== mi) continue;
      const [x, y] = utmOf(p); if (x < minx || x > maxx || y < miny || y > maxy) continue;
      const [X, Y] = T(x, y), km = p[3] % 1000 === 0;
      // tick perpendicular al eje
      const q = axisPoint(mat, p[3] + 2) || axisPoint(mat, p[3] - 2); let nx = 0, ny = -1;
      if (q) { const [X2, Y2] = T(...utmOf([q.lng, q.lat])); const dx = X2 - X, dy = Y2 - Y, l = Math.hypot(dx, dy) || 1; nx = -dy / l; ny = dx / l; }
      const L1 = km ? 3.2 : 1.8;
      g += `<line x1="${(X - nx * L1).toFixed(2)}" y1="${(Y - ny * L1).toFixed(2)}" x2="${(X + nx * L1).toFixed(2)}" y2="${(Y + ny * L1).toFixed(2)}" class="pm-tick${km ? ' km' : ''}"/>`;
      if (km || o.scale <= 2000) {
        const t = km ? `PK ${p[3] / 1000}` : fmtPK(p[3]);
        const ang = Math.atan2(ny, nx) / DEG; let ra = ang; if (ra > 90) ra -= 180; if (ra < -90) ra += 180;
        g += `<text x="${(X + nx * (L1 + 1)).toFixed(2)}" y="${(Y + ny * (L1 + 1)).toFixed(2)}" class="pm-pk${km ? ' km' : ''}${dark ? ' halo' : ''}" transform="rotate(${ra.toFixed(1)} ${(X + nx * (L1 + 1)).toFixed(2)} ${(Y + ny * (L1 + 1)).toFixed(2)})" dominant-baseline="middle">${esc(t)}</text>`;
      }
    }
  }
  return `<g transform="translate(${mmW / 2} ${mmH / 2})">${g}</g>`;
}
function sheetCornersFor(cx, cy, ang, gw, gh) { return sheetCorners({ cx, cy, ang, gw, gh }); }
function northArrow(x, y, ang) {
  return `<g transform="translate(${x} ${y}) rotate(${(ang / DEG).toFixed(2)})"><circle r="6" class="na-c"/><path d="M0 -5.2 L2.2 2.6 L0 1.4 L-2.2 2.6Z" class="na-p"/><text y="-7.2" text-anchor="middle" class="na-t">N</text></g>`;
}
function scaleBar(x, y, scale, maxmm = 60) {
  const raw = maxmm * scale / 1000, st = niceStep(raw / 4), mm = st * 1000 / scale; let g = '';
  for (let i = 0; i < 4; i++) g += `<rect x="${x + i * mm}" y="${y}" width="${mm}" height="1.6" class="${i % 2 ? 'sb-w' : 'sb-b'}"/>`;
  for (let i = 0; i <= 4; i++) g += `<text x="${x + i * mm}" y="${y - 1.2}" text-anchor="middle" class="sb-t">${fmtN(i * st)}${i === 4 ? ' m' : ''}</text>`;
  return g;
}
function situationMap(x, y, w, h, mat, frames, cur) {
  // plano de situación: provincia, carretera y hoja actual
  const prov = DATA.provincia.features[0];
  let all = []; (prov.geometry.type === 'Polygon' ? [prov.geometry.coordinates] : prov.geometry.coordinates).forEach(p => (all = all.concat(p[0].map(utmOf))));
  const xs = all.map(p => p[0]), ys = all.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const k = Math.min((w - 2) / (x1 - x0), (h - 2) / (y1 - y0)), ox = x + (w - (x1 - x0) * k) / 2, oy = y + (h - (y1 - y0) * k) / 2;
  const P = (X, Y) => [(ox + (X - x0) * k).toFixed(2), (oy + (y1 - Y) * k).toFixed(2)];
  let g = '';
  (prov.geometry.type === 'Polygon' ? [prov.geometry.coordinates] : prov.geometry.coordinates).forEach(p => (g += `<path d="${p[0].map((c, i) => (i ? 'L' : 'M') + P(...utmOf(c)).join(' ')).join('')}Z" class="sit-prov"/>`));
  segs(mat).forEach(f => partsOf(f.geometry).forEach(c => (g += `<path d="${c.filter((_, i) => i % 3 === 0 || i === c.length - 1).map((cc, i) => (i ? 'L' : 'M') + P(...utmOf(cc)).join(' ')).join('')}" class="sit-road"/>`)));
  frames.forEach(fr => { const cs = sheetCorners(fr).map(c => P(...c).join(' ')); g += `<path d="M${cs.join('L')}Z" class="${fr === cur ? 'sit-cur' : 'sit-fr'}"/>`; });
  return g;
}
/** Banda de perfil longitudinal dentro de una hoja. */
function profileBand(x, y, w, h, pts, a, b, thr) {
  const sub = pts.filter(p => p.pk >= a - 1 && p.pk <= b + 1);
  if (sub.length < 2) return `<text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle" class="pf-t">Perfil no disponible</text>`;
  const zs = sub.map(p => p.z), z0 = Math.floor((Math.min(...zs) - 3) / 5) * 5, z1 = Math.ceil((Math.max(...zs) + 3) / 5) * 5;
  const gl = 16, gb = 13, cw = w - gl - 2, ch = h - gb - 3;
  const X = pk => x + gl + (pk - a) / ((b - a) || 1) * cw, Y = z => y + 2 + (z1 - z) / ((z1 - z0) || 1) * ch;
  let g = `<rect x="${x}" y="${y}" width="${w}" height="${h}" class="pf-box"/>`;
  const ys = niceStep((z1 - z0) / 4);
  for (let v = Math.ceil(z0 / ys) * ys; v <= z1; v += ys) g += `<line x1="${x + gl}" x2="${x + w - 2}" y1="${Y(v)}" y2="${Y(v)}" class="pf-g"/><text x="${x + gl - 1.5}" y="${Y(v) + 1}" text-anchor="end" class="pf-t">${v}</text>`;
  const line = sub.map((p, i) => (i ? 'L' : 'M') + X(p.pk).toFixed(2) + ' ' + Y(p.z).toFixed(2)).join('');
  g += `<path d="${line}L${X(sub[sub.length - 1].pk).toFixed(2)} ${y + 2 + ch}L${X(sub[0].pk).toFixed(2)} ${y + 2 + ch}Z" class="pf-a"/><path d="${line}" class="pf-l"/>`;
  // guitarra: PK y cota cada 100 m, pendientes por tramos
  const st = profileStats(sub, thr);
  st.steep.forEach(s => { const ss = sub.filter(p => p.pk >= s.a && p.pk <= s.b); g += `<path d="${ss.map((p, i) => (i ? 'L' : 'M') + X(p.pk).toFixed(2) + ' ' + Y(p.z).toFixed(2)).join('')}" class="pf-s"/>`; });
  const step = (b - a) > 6000 ? 1000 : (b - a) > 2500 ? 500 : 100;
  g += `<line x1="${x}" x2="${x + w}" y1="${y + h - gb}" y2="${y + h - gb}" class="pf-g2"/><text x="${x + 1}" y="${y + h - gb + 4.5}" class="pf-t">PK</text><text x="${x + 1}" y="${y + h - 2}" class="pf-t">Cota</text>`;
  for (let pk = Math.ceil(a / step) * step; pk <= b; pk += step) {
    const p = sub.reduce((m, q) => Math.abs(q.pk - pk) < Math.abs(m.pk - pk) ? q : m, sub[0]);
    g += `<line x1="${X(pk)}" x2="${X(pk)}" y1="${y + 2}" y2="${y + h - gb}" class="pf-g"/><text x="${X(pk)}" y="${y + h - gb + 4.5}" text-anchor="middle" class="pf-t">${fmtPK(pk)}</text><text x="${X(pk)}" y="${y + h - 2}" text-anchor="middle" class="pf-t">${fmtN(p.z, 1)}</text>`;
  }
  st.grades.filter((_, i) => i % Math.max(1, Math.ceil(st.grades.length / 12)) === 0).forEach(gr => {
    const xm = X((gr.a + gr.b) / 2), zm = sub.reduce((m, q) => Math.abs(q.pk - (gr.a + gr.b) / 2) < Math.abs(m.pk - (gr.a + gr.b) / 2) ? q : m, sub[0]).z;
    g += `<text x="${xm}" y="${Y(zm) - 1.5}" text-anchor="middle" class="pf-gr${Math.abs(gr.g) > thr ? ' hi' : ''}">${fmtN(gr.g, 1)}%</text>`;
  });
  g += `<text x="${x + w - 2}" y="${y + 4.5}" text-anchor="end" class="pf-t">Perfil longitudinal${pts.src ? ' · ' + esc(pts.precise ? pts.src.replace(/ \(.*/, '') : 'terreno orientativo') : ''} · H 1:${fmtN(Math.round((b - a) * 1000 / cw / 100) * 100)} · V 1:${fmtN(Math.max(100, Math.round((z1 - z0) * 1000 / ch / 50) * 50))}</text>`;
  return g;
}
function cartouche(x, y, w, h, info) {
  const c1 = 62, c3 = 50, c4 = 42, c2 = w - c1 - c3 - c4 - h * 1.35;
  const sx = x + c1 + c2 + c3 + c4;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" class="ca-b"/>
    <line x1="${x + c1}" x2="${x + c1}" y1="${y}" y2="${y + h}" class="ca-l"/><line x1="${x + c1 + c2}" x2="${x + c1 + c2}" y1="${y}" y2="${y + h}" class="ca-l"/>
    <line x1="${x + c1 + c2 + c3}" x2="${x + c1 + c2 + c3}" y1="${y}" y2="${y + h}" class="ca-l"/><line x1="${sx}" x2="${sx}" y1="${y}" y2="${y + h}" class="ca-l"/>
    <image href="img/escudo.png" x="${x + 3}" y="${y + 3}" width="${h - 6}" height="${h - 6}"/>
    <text x="${x + h}" y="${y + 10}" class="ca-s">DIPUTACIÓN</text><text x="${x + h}" y="${y + 15}" class="ca-s">PROVINCIAL</text><text x="${x + h}" y="${y + 20}" class="ca-s">DE HUELVA</text>
    <text x="${x + c1 + 4}" y="${y + 8}" class="ca-k">Carretera</text>
    <text x="${x + c1 + 4}" y="${y + 16}" class="ca-t">${esc(info.title)}</text>
    <text x="${x + c1 + 4}" y="${y + 23}" class="ca-v">${esc(info.subtitle)}</text>
    <text x="${x + c1 + c2 + 4}" y="${y + 8}" class="ca-k">Escala</text><text x="${x + c1 + c2 + 4}" y="${y + 17}" class="ca-t">${esc(info.scale)}</text>
    <text x="${x + c1 + c2 + 4}" y="${y + 25}" class="ca-v">${esc(info.paper)}</text>
    <text x="${x + c1 + c2 + c3 + 4}" y="${y + 8}" class="ca-k">Hoja</text><text x="${x + c1 + c2 + c3 + 4}" y="${y + 17}" class="ca-t">${esc(info.sheet)}</text>
    <text x="${x + c1 + c2 + c3 + 4}" y="${y + 25}" class="ca-v">${esc(info.date)}</text>
    ${info.situation(sx + 1, y + 1, h * 1.35 - 2, h - 2)}`;
}
function sheetSVG(s, st, pts, idx) {
  const o = st.o, Ld = layoutDims(o), { W, H, m, cart, profH, mapW, mapH } = Ld, p0 = roadInfo(st.mat);
  const n = st.sheets.length;
  const clip = 'c' + Math.random().toString(36).slice(2);
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}" class="sheet-svg">
    <defs><clipPath id="${clip}"><rect width="${mapW}" height="${mapH}"/></clipPath></defs>
    <rect x="${m}" y="${m}" width="${mapW}" height="${H - 2 * m}" class="sh-fr"/>
    <svg x="${m}" y="${m}" width="${mapW}" height="${mapH}" viewBox="0 0 ${mapW} ${mapH}"><g clip-path="url(#${clip})"><rect width="${mapW}" height="${mapH}" class="sh-bg"/>
      ${mapContent(s, o, st.mat, mapW, mapH, idx ? (T, k) => st.sheets.map(f => { const cs = sheetCorners(f).map(c => T(...c)); const lab = T(f.cx, f.cy);
        return `<path d="M${cs.map(c => c.map(v => v.toFixed(2)).join(' ')).join('L')}Z" class="ix-fr"/><text x="${lab[0].toFixed(2)}" y="${lab[1].toFixed(2)}" class="ix-n" text-anchor="middle" dominant-baseline="middle">${f.i}</text>`; }).join('') : '')}
    </g></svg>
    <line x1="${m}" x2="${m + mapW}" y1="${m + mapH}" y2="${m + mapH}" class="sh-ln"/>
    ${northArrow(m + mapW - 12, m + 13, s.ang)}
    <rect x="${m + 4}" y="${m + mapH - 9}" width="${70}" height="7" class="sb-bg"/>${scaleBar(m + 8, m + mapH - 4, o.scale)}`;
  if (profH && pts && !idx) svg += profileBand(m + 2, m + mapH + 2, mapW - 4, profH, pts, s.a, s.b, LS.get('dph-thr', 7));
  const cy = H - m - cart;
  svg += `<line x1="${m}" x2="${m + mapW}" y1="${cy}" y2="${cy}" class="sh-ln"/>` + cartouche(m, cy, mapW, cart, {
    title: `${st.mat} · ${p0.den || ''}`.slice(0, 80),
    subtitle: idx ? `Plano de conjunto · PK ${fmtPK(st.a)} a ${fmtPK(st.b)} · ${n} hojas` : `Planta${profH ? ' y perfil longitudinal' : ''} · PK ${fmtPK(s.a)} a ${fmtPK(s.b)}`,
    scale: `1:${fmtN(idx ? s.scale : o.scale)}`, paper: `${o.paper} · ETRS89 UTM 29N`, sheet: idx ? 'Índice' : `${s.i} de ${n}`, date: today(),
    situation: (x, y, w, h) => situationMap(x, y, w, h, st.mat, st.sheets, idx ? null : s) });
  return svg + '</svg>';
}
async function printPlanos() {
  const st = planState; if (!st) return;
  D.busy(1);
  try {
    let pts = null;
    if (st.o.profile) {
      try { pts = await profileData(st.mat, st.a, st.b); }
      catch (err) { toast(err.message + '. Los planos saldrán sin perfil.', 5000); }
    }
    const pages = [];
    if (st.o.index) {
      // hoja índice: todo el tramo en una hoja, escala redonda que lo abarque
      const Ld = layoutDims({ ...st.o, profile: false });
      const cs = st.sheets.flatMap(sheetCorners), xs = cs.map(c => c[0]), ys = cs.map(c => c[1]);
      const need = Math.max((Math.max(...xs) - Math.min(...xs)) / Ld.mapW, (Math.max(...ys) - Math.min(...ys)) / Ld.mapH) * 1000 * 1.08;
      const scale = [2000, 5000, 10000, 15000, 20000, 25000, 50000, 100000, 200000].find(v => v >= need) || 200000;
      const s = { i: 0, a: st.a, b: st.b, ang: 0, cx: (Math.max(...xs) + Math.min(...xs)) / 2, cy: (Math.max(...ys) + Math.min(...ys)) / 2, scale };
      pages.push(sheetSVG(s, { ...st, o: { ...st.o, scale, profile: false, pk: scale <= 10000 && st.o.pk } }, null, true));
    }
    st.sheets.forEach(s => pages.push(sheetSVG(s, st, pts, false)));
    await printPages(pages, st.o.paper, `Planos ${st.mat}`);
  } finally { D.busy(-1); }
}

/* ---------- impresión ---------- */
const printRoot = $('#print-root');
async function printPages(pages, paper, title, portrait) {
  const [W, H] = PAPER[paper] || PAPER.A4;
  const pw = portrait ? H : W, ph = portrait ? W : H;
  printRoot.innerHTML = `<style>@page{size:${pw}mm ${ph}mm;margin:0}</style>` + pages.map(p => `<div class="page" style="width:${pw}mm;height:${ph}mm">${p}</div>`).join('');
  // esperar a que carguen las imágenes de fondo (WMS) antes de imprimir
  const imgs = [...printRoot.querySelectorAll('image, img')];
  toast(`Preparando ${pages.length} página${pages.length > 1 ? 's' : ''}…`, 4000);
  await Promise.race([
    Promise.all(imgs.map(im => new Promise(r => {
      const src = im.getAttribute('href') || im.src; if (!src) return r();
      const pre = new Image(); pre.onload = pre.onerror = r; pre.src = src;
    }))),
    new Promise(r => setTimeout(r, 25000))
  ]);
  const old = document.title; document.title = title;
  document.body.classList.add('printing');
  await new Promise(r => setTimeout(r, 300));
  const done = () => { document.body.classList.remove('printing'); document.title = old; removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  window.print();
  setTimeout(() => { if (!matchMedia('print').matches) done(); }, 1500);
}

/* ================================================================
   3. Mediciones
   ================================================================ */
const WIDTHS = Object.assign({ '<5': 4.5, '5-7': 6.0, '>7': 7.5, 'sin dato': 6.0 }, LS.get('dph-widths', {}));
/* Catálogo de partidas: Base de precios ordinarios de la DGC, Orden Circular 4/2026 (Anexo 5), extraída del PDF oficial
 * a data/oc4_2026.json (1.867 precios, diciembre de 2026, con un 6 % de costes indirectos incluido).
 * Fórmulas de medición con: L (m de tramo), S (m² de calzada), MBC (t de mezcla bituminosa de las partidas marcadas) y PEM. */
const OCREF = { f: 'data/oc4_2026.json', n: 'OC 4/2026', full: 'Orden Circular 4/2026', fecha: 'diciembre de 2026', aviso: '' };
let OC = null, OCMAP = null;
async function loadOC() {
  if (OC) return OC;
  const r = await fetch(OCREF.f); OC = await r.json();
  OCMAP = new Map(OC.items.map(x => [x.c, x])); return OC;
}
const BASE_CAT = [
  { c: '301.0140', q: 'S*esp', esp: 4, pars: [['esp', 'Espesor de fresado (cm)']], on: true },
  { c: '531.0020', q: 'S*dot/1000000', dot: 500, pars: [['dot', 'Dotación de emulsión (g/m²)']], on: true },
  { c: '542.0010', q: 'S*esp/100*dens', esp: 5, dens: 2.40, mbc: true, pars: [['esp', 'Espesor (cm)'], ['dens', 'Densidad (t/m³)']], on: true },
  { c: '542.0050', q: 'S*esp/100*dens', esp: 6, dens: 2.40, mbc: true, pars: [['esp', 'Espesor (cm)'], ['dens', 'Densidad (t/m³)']], on: false },
  { c: '211.0020', q: 'MBC*pct/100', pct: 4.5, pars: [['pct', 'Betún (% sobre mezcla)']], on: true },
  { c: '542.0110', q: 'MBC*pct/100', pct: 1.5, pars: [['pct', 'Polvo mineral de aportación (% sobre mezcla)']], on: true },
  { c: '533.0020', q: 'S', on: false },
  { c: '700.0040', q: 'L*n', n: 3, pars: [['n', 'Nº de líneas (eje + bordes)']], on: true },
  { c: 'SYS', own: true, u: 'ud', d: 'SEGURIDAD Y SALUD (ESTIMACIÓN, % DEL PEM)', q: 'PEM*pct/100', pct: 1, pars: [['pct', '% del PEM']], pctPem: true, on: true }
];
const QMODES = { L: ['L', 'L (longitud)'], L2: ['L*2', '2·L (ambos márgenes)'], S: ['S', 'S (superficie)'], Scm: ['S*esp', 'S × espesor (cm)'], man: ['man', 'Manual'] };
let CAT = LS.get('dph-cat-oc26', null) || BASE_CAT.map(x => ({ ...x }));
let COEF = LS.get('dph-coef-oc26', 1);
const GG = 13, BI = 6, IVA = 21;
let medState = null;
const info = x => x.own ? { u: x.u, d: x.d, l: x.d, p: x.p || 0 } : (OCMAP && OCMAP.get(x.c)) || { u: '?', d: 'Partida no encontrada en la ' + OCREF.n, l: '', p: 0 };
/* descripción de la OC en minúsculas, respetando designaciones (AC16, C60B3, MBC, N2…) */
const ACR = /^(MBC|ADH|CUR|IMP|TER|MIC|PMB|NFS|SPM|BBTM|PA|AC|RW|PVC|PCI|PMV|LED|TRG|SURF|BIN|MAM|UNE|RA[123]|H|S|D|G|I|II|III|IV|PK|PEM)$/;
const niceD = t => String(t).split(/(\s+)/).map((w, i) => /\d/.test(w) || ACR.test(w.replace(/[,.;:()]/g, '')) ? w : i === 0 ? w.charAt(0) + w.slice(1).toLowerCase() : w.toLowerCase()).join('').replace(/\bkn\b/g, 'kN').replace(/\bkw\b/g, 'kW').replace(/\bkva\b/g, 'kVA');
const priceOf = x => x.pctPem ? null : x.pOver != null ? x.pOver : Math.round(info(x).p * COEF * 100) / 100;

async function openMedicion(mat, a, b) {
  await D.ready(); await Promise.all(['anchura', 'pavimento', 'trafico', 'limitaciones', 'anchos_pnoa_det'].map(n => load(n).catch(() => null)));
  try { await loadOC(); } catch { toast('No se pudo cargar la base de precios de la ' + OCREF.n); }
  mat = mat || mats()[0];
  const end = roadEnd(mat);
  if (a == null || isNaN(a)) a = 0;
  if (b == null || isNaN(b)) b = Math.min(end, a + 1000);
  if (a > b) [a, b] = [b, a];
  clearTools('med');
  medState = { mat, a, b, wmode: LS.get('dph-wmode', DATA.anchos_pnoa_det ? 'pnoa' : 'inv'), wfix: LS.get('dph-wfix', 6) };
  renderMedicion(true);
}
function medCompute() {
  const { mat, a, b, wmode, wfix } = medState, Lm = b - a;
  const anch = breakdown('anchura', 'v', mat, a, b), pav = breakdown('pavimento', 'v', mat, a, b);
  const known = Object.values(anch).reduce((s, v) => s + v, 0);
  if (Lm - known > 1) anch['sin dato'] = (anch['sin dato'] || 0) + (Lm - known);
  const pn = wmode === 'pnoa' || wmode === 'cal' ? pnoaSurface(mat, a, b, wmode === 'cal' ? 2 : 3) : null;
  const S = wmode === 'fix' ? Lm * wfix : pn ? pn.S : Object.entries(anch).reduce((s, [k, m]) => s + m * (WIDTHS[k] ?? 6), 0);
  const ctx = { L: Lm, S, MBC: 0, PEM: 0 };
  const mk = x => { const nf = info(x); return { ...x, u: nf.u, d: nf.d, l: nf.l, p: priceOf(x) }; };
  const rows = [];
  const pass = f => CAT.forEach((x, i) => { if (x.on && f(x)) rows.push({ ...mk(x), i, med: evalQ(x, ctx) }); });
  pass(x => !x.pctPem && !/MBC/.test(x.q));
  ctx.MBC = rows.filter(r => r.mbc).reduce((s2, r) => s2 + r.med, 0);
  pass(x => !x.pctPem && /MBC/.test(x.q));
  ctx.PEM = rows.reduce((s2, r) => s2 + r.med * r.p, 0);
  CAT.forEach((x, i) => { if (x.on && x.pctPem) rows.push({ ...mk(x), i, med: 1, p: Math.round(evalQ(x, ctx) * 100) / 100 }); });
  rows.sort((r1, r2) => r1.i - r2.i);
  const pem = rows.reduce((s2, r) => s2 + r.med * r.p, 0);
  return { Lm, S, wm: S / (Lm || 1), anch, pav, rows, pem, gg: pem * GG / 100, bi: pem * BI / 100, mbc: ctx.MBC, pn };
}
/** Superficie con el ancho medido sobre el PNOA (k = 3 asfalto, 2 calzada); donde no hay medida, el ancho del inventario. */
function pnoaSurface(mat, a, b, k = 3) {
  const det = DATA.anchos_pnoa_det, r = det && det.r[mat];
  let S = 0, meas = 0, est = 0, done = 0, dud = 0;
  const invW = pk => { const f = segAt('anchura', mat, pk); return WIDTHS[f ? f.properties.v : 'sin dato'] ?? 6; };
  for (const t of r || []) {
    const lo = Math.max(a, t[0]), hi = Math.min(b, t[1]); if (hi <= lo) continue;
    if (t[6]) dud += hi - lo;
    if (t[k] != null) { S += (hi - lo) * t[k]; if (!t[5] || t[5][k - 2] === '-') meas += hi - lo; else est += hi - lo; } else S += (hi - lo) * invW((lo + hi) / 2);
    done += hi - lo;
  }
  // tramos fuera de los datos medidos
  const rest = Math.max(0, (b - a) - done);
  if (rest > 0.5) S += rest * invW((a + b) / 2);
  return { S, pct: (b - a) ? meas / (b - a) * 100 : 0, pctE: (b - a) ? est / (b - a) * 100 : 0, dud };
}
function evalQ(x, ctx) {
  if (x.q === 'man') return +x.man || 0;
  const v = { ...ctx, esp: +x.esp || 0, dens: +x.dens || 0, dot: +x.dot || 0, pct: +x.pct || 0, n: +x.n || 0 };
  // fórmulas sencillas y controladas (sin eval libre)
  const f = x.q.replace(/[^LSPEMBCcespdnot0-9.*/+\-() ]/g, '');
  try { return Function('L', 'S', 'MBC', 'PEM', 'esp', 'dens', 'dot', 'pct', 'n', `return (${f});`)(v.L, v.S, v.MBC, v.PEM, v.esp, v.dens, v.dot, v.pct, v.n) || 0; } catch { return 0; }
}
/** Ancho con el que se calcula el presupuesto, tramo a tramo: [{ a, b, w, src, t }]. src: m medido, e estimado, i inventario, f fijo. */
function widthRuns(st) {
  const det = DATA.anchos_pnoa_det, rows = (det && det.r[st.mat]) || [], k = st.wmode === 'cal' ? 2 : 3, out = [];
  const invW = pk => { const f = segAt('anchura', st.mat, pk); return WIDTHS[f ? f.properties.v : 'sin dato'] ?? 6; };
  for (const part of axisParts(st.mat, st.a, st.b)) {
    for (let p = part.a; p < part.b - 0.01;) {
      const t = rows.find(q => p >= q[0] - 0.01 && p < q[1] - 0.01);
      const e = Math.min(part.b, t ? t[1] : (Math.floor(p / 25 + 0.001) + 1) * 25), mid = (p + e) / 2;
      let w, src;
      if (st.wmode === 'fix') { w = st.wfix; src = 'f'; }
      else if (st.wmode !== 'inv' && t && t[k] != null) { w = t[k]; src = !t[5] || t[5][k - 2] === '-' ? 'm' : 'e'; }
      else { w = invW(mid); src = 'i'; }
      out.push({ a: p, b: e, w, src, t }); p = e;
    }
  }
  return out;
}
const RUN_COL = { m: '#1f6feb', e: '#74a9f7', i: '#adb5bd', f: '#1f6feb' }, RUN_TXT = { m: 'medido', e: 'estimado', i: 'según inventario', f: 'ancho fijo' };
/** Planta desarrollada: la superficie del presupuesto dibujada a lo largo del tramo (ancho exagerado). */
function plantaSvg(st, runs, marks) {
  const W = 540, H = 150, ml = 30, mr = 8, mt = 16, mb = 22, iw = W - ml - mr, ih = H - mt - mb;
  const wmax = Math.max(8, ...runs.map(r => Math.max(r.w, r.t && r.t[3] || 0))) + 0.5, X = pk => ml + (pk - st.a) / ((st.b - st.a) || 1) * iw, c = mt + ih / 2, k = ih / 2 / (wmax / 2);
  const rect = r => `<rect x="${X(r.a).toFixed(1)}" width="${Math.max(0.4, X(r.b) - X(r.a) + 0.25).toFixed(1)}" y="${(c - r.w / 2 * k).toFixed(1)}" height="${(r.w * k).toFixed(1)}" fill="${RUN_COL[r.src]}" fill-opacity=".45" stroke="none"/>`;
  const edge = (i, col) => [-1, 1].map(s => { let d = '', pen = null; for (const r of runs) { const v = r.t && r.t[i]; if (v == null) { pen = null; continue; } const y = (c + s * v / 2 * k).toFixed(1); d += (pen === r.a ? 'L' : 'M') + X(r.a).toFixed(1) + ',' + y + 'L' + X(r.b).toFixed(1) + ',' + y; pen = r.b; } return `<path d="${d}" fill="none" stroke="${col}" stroke-width="1.3"/>`; }).join('');
  const dud = runs.filter(r => r.t && r.t[6]).map(r => `<rect x="${X(r.a).toFixed(1)}" width="${Math.max(1.5, X(r.b) - X(r.a)).toFixed(1)}" y="${mt}" height="${ih}" fill="none" stroke="#e03131" stroke-dasharray="3 2"/>`).join('');
  const step = niceStep((st.b - st.a) / 4, st.b - st.a >= 400), xt = [];
  for (let p = Math.ceil(st.a / step) * step; p <= st.b; p += step) xt.push(`<text x="${X(p).toFixed(1)}" y="${H - 7}" text-anchor="${X(p) > W - 28 ? 'end' : 'middle'}">${fmtPK(p)}</text>`);
  const yt = []; for (let v = 0; v <= wmax / 2; v += 2) (v ? [-v, v] : [0]).forEach(q => yt.push(`<line x1="${ml}" x2="${W - mr}" y1="${c + q * k}" y2="${c + q * k}" stroke="${q ? '#eef0f2' : '#868e96'}" ${q ? '' : 'stroke-dasharray="6 3 1 3" stroke-width=".7"'}/><text x="${ml - 4}" y="${c + q * k + 3}" text-anchor="end">${Math.abs(q)}</text>`));
  return `<svg id="md-planta" viewBox="0 0 ${W} ${H}" class="an-chart" role="img" aria-label="Planta del tramo con la superficie del presupuesto">
    ${yt.join('')}${runs.map(rect).join('')}${edge(3, '#e67700')}${edge(2, '#0b7285')}${dud}${xt.join('')}
    ${(marks || []).map(m => ({ pk: m.q.pk, n: m.n })).map(m => `<line x1="${X(m.pk)}" x2="${X(m.pk)}" y1="${mt}" y2="${mt + ih}" stroke="#d6336c" stroke-width="1.3"/><circle cx="${X(m.pk)}" cy="${mt - 7}" r="7" fill="#d6336c" stroke="none"/><text x="${X(m.pk)}" y="${mt - 3.6}" text-anchor="middle" style="fill:#fff;font-weight:700">${m.n}</text>`).join('')}
    <rect data-iw="1" x="${ml}" y="${mt}" width="${iw}" height="${ih}" fill="transparent" stroke="none" style="cursor:crosshair"/></svg>`;
}
/** Sección a escala con el ancho que entra en el presupuesto rellenado. Misma escala horizontal en todas, para compararlas. */
function medSecSvg(q, w) {
  const W = 250, H = 128, half = Math.max(7, w / 2 + 1.5, (q.asf || 0) / 2 + 1.5), s = (W - 12) / (2 * half), base = 66;
  const oc = q.a1 != null && q.a2 != null ? (q.a1 + q.a2) / 2 : q.c1 != null && q.c2 != null ? (q.c1 + q.c2) / 2 : 0;
  const xs = q.x.map(v => v - oc), zAt = o => { for (let i = 1; i < xs.length; i++) if (xs[i] >= o) { const t = (o - xs[i - 1]) / ((xs[i] - xs[i - 1]) || 1); return q.z[i - 1] + (q.z[i] - q.z[i - 1]) * t; } return q.z[q.z.length - 1]; };
  const z0 = zAt(0), X = o => W / 2 + o * s, Y = z => Math.max(44, Math.min(H - 14, base - (z - z0) * s));
  const line = (a, b, d = 0) => [a, ...xs.filter(o => o > a && o < b), b].map(o => X(o).toFixed(1) + ',' + (Y(zAt(o)) + d).toFixed(1));
  const T = line(-half, half), A = line(-w / 2, w / 2), B = line(-w / 2, w / 2, 8).reverse();
  const dim = (a, b, y, col, txt) => `<path d="M${X(a)},${y - 3}v6M${X(b)},${y - 3}v6M${X(a)},${y}H${X(b)}" stroke="${col}" stroke-width="1.4" fill="none"/><text x="${X((a + b) / 2)}" y="${y - 3}" text-anchor="middle" style="fill:${col};font-weight:600">${txt}</text>`;
  const side = (e1, e2, v) => e1 != null && e2 != null && Math.abs(e2 - e1 - v) < 0.6 ? [e1 - oc, e2 - oc] : [-v / 2, v / 2];
  return `<svg viewBox="0 0 ${W} ${H}" class="an-chart" role="img" aria-label="Sección en el PK ${fmtPK(q.pk)}">
    <polygon points="${T.join(' ')} ${W},${H} 0,${H}" fill="#f3ece6" stroke="none"/><polygon points="${A.join(' ')} ${B.join(' ')}" fill="#1f6feb" fill-opacity=".75" stroke="none"/>
    <polyline points="${T.join(' ')}" fill="none" stroke="#5c3d2e" stroke-width="1.3"/>
    ${q.asf != null ? dim(...side(q.a1, q.a2, q.asf), 13, '#c05f00', 'asfalto ' + fmtN(q.asf, 2)) : ''}${q.cal != null ? dim(...side(q.c1, q.c2, q.cal), 31, '#0b7285', 'calzada ' + fmtN(q.cal, 2)) : ''}
    <text x="${W / 2}" y="${H - 3}" text-anchor="middle" style="fill:#1f6feb;font-weight:700">se aplica ${fmtN(w, 2)} m</text></svg>`;
}
/** Secciones representativas del tramo: la más estrecha, la típica, la más ancha y la elegida. */
function pickSecs(st, runs, sec) {
  const inR = sec ? sec.s.filter(q => q.pk >= st.a - 0.5 && q.pk <= st.b + 0.5 && (q.asf != null || q.cal != null)) : [];
  if (!inR.length) return [];
  const v = q => q.asf ?? q.cal, good = inR.filter(q => !q.du && q.asf != null), L0 = (good.length ? good : inR).slice().sort((x, y) => v(x) - v(y));
  const out = [], add = (q, l) => { if (!q) return; const o = out.find(x => x.q === q); o ? (o.l += ' · ' + l.toLowerCase()) : out.push({ q, l }); };
  add(L0[0], 'Más estrecha'); add(L0[Math.floor(L0.length / 2)], 'Típica'); add(L0[L0.length - 1], 'Más ancha');
  if (st.spk != null) add(inR.reduce((m, q) => (Math.abs(q.pk - st.spk) < Math.abs(m.pk - st.spk) ? q : m)), 'Elegida');
  out.sort((x, y) => x.q.pk - y.q.pk);
  return out.map((o, i) => ({ ...o, n: i + 1, w: (runs.find(r => o.q.pk >= r.a && o.q.pk <= r.b) || { w: st.wfix }).w }));
}
/** Superficie del presupuesto en el mapa, con su ancho real. */
function drawArea(st, runs) {
  const polys = { m: [], e: [], i: [], f: [] };
  for (const r of runs) {
    const L0 = [], R0 = [], n = Math.max(1, Math.ceil((r.b - r.a) / 12.5)), P = [];
    for (let i = 0; i <= n; i++) { const ll = axisPoint(st.mat, r.a + (r.b - r.a) * i / n); if (ll) P.push(UTM.fwd(ll.lat, ll.lng, 29)); }
    if (P.length < 2) continue;
    P.forEach((p, i) => { const u = P[Math.max(0, i - 1)], v = P[Math.min(P.length - 1, i + 1)], l = Math.hypot(v.x - u.x, v.y - u.y) || 1, nx = -(v.y - u.y) / l * r.w / 2, ny = (v.x - u.x) / l * r.w / 2;
      const A = UTM.inv(p.x + nx, p.y + ny, 29), B = UTM.inv(p.x - nx, p.y - ny, 29); L0.push([A.lat, A.lng]); R0.push([B.lat, B.lng]); });
    polys[r.src].push([L0.concat(R0.reverse())]);
  }
  for (const k in polys) if (polys[k].length) L.polygon(polys[k], { stroke: false, fillColor: k === 'i' ? '#868e96' : RUN_COL[k], fillOpacity: 0.6, interactive: false }).addTo(medLayer);
}
function renderMedicion(zoom) {
  const st = medState, r = medCompute(), runs = widthRuns(st), sec = secCache[st.mat], cards = pickSecs(st, runs, sec);
  r.runs = runs; r.cards = cards;
  if (!(st.mat in secCache)) loadSecciones(st.mat).then(() => { if (medState === st && document.getElementById('md-secs')) renderMedicion(); });
  const tot = r.pem + r.gg + r.bi, iva = tot * IVA / 100;
  medLayer.clearLayers();
  axisParts(st.mat, st.a, st.b).forEach(p => L.polyline(p.coords.map(c => [c[1], c[0]]), { color: 'rgba(31,111,235,.28)', weight: 14, interactive: false }).addTo(medLayer));
  drawArea(st, runs);
  cards.forEach(c => { const ll = axisPoint(st.mat, c.q.pk); if (ll) L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'lbl-ico', iconSize: [0, 0], html: `<span class="med-n">${c.n}</span>` }) }).addTo(medLayer); });
  if (zoom) { const bb = L.latLngBounds(axisParts(st.mat, st.a, st.b).flatMap(p => p.coords.map(c => [c[1], c[0]])));
    bb.isValid() && map.fitBounds(bb, D.isMobile() ? { padding: [30, 30] } : { paddingTopLeft: [600, 80], paddingBottomRight: [80, 40] }); }
  [[st.a, 'Inicio'], [st.b, 'Fin']].forEach(([pk, t]) => { const ll = axisPoint(st.mat, pk); if (ll) L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'lbl-ico', iconSize: [0, 0], html: `<span class="med-pk">${t} · PK ${fmtPK(pk)}</span>` }) }).addTo(medLayer); });
  const pnT = r.pn ? ` <span class="muted">(medida en el ${fmtN(r.pn.pct, 0)} % del tramo${r.pn.pctE >= 0.5 ? `, estimada en el ${fmtN(r.pn.pctE, 0)} %` : ''}; el resto, según inventario)</span>` : '';
  const bar = (obj, cls) => Object.entries(obj).sort((x, y) => y[1] - x[1]).map(([k, m]) => {
    const it = cls && CLS[cls].items.find(i => i.v === k);
    return `<div class="lg"><span class="sw" style="background:${it ? it.c : '#c3c8ce'};height:8px"></span>${esc(it ? it.l + (it.d ? ' · ' + it.d : '') : k)}<span class="v">${fmtN(m)} m</span></div>`; }).join('');
  openPanel(`<div class="ph"><div><h3>Medición · ${esc(st.mat)}</h3><p>${esc(roadInfo(st.mat).den || '')}</p></div></div>
    <form id="md-form" class="ed-form">
      <div class="ef-row"><label class="ef"><span>Carretera</span><select id="md-mat">${matOptions(st.mat)}</select></label></div>
      <div class="ef-row"><label class="ef"><span>Desde PK</span><input id="md-a" value="${fmtPK(st.a)}"></label><label class="ef"><span>Hasta PK</span><input id="md-b" value="${fmtPK(st.b)}"></label></div>
      <div class="actions" style="margin-top:0"><button class="btn" type="button" id="md-pick">Elegir en el mapa</button><button class="btn" type="button" id="md-all">Toda la carretera</button></div>
    </form>
    <div class="kpis"><div class="kpi"><small>Longitud</small><b>${fmtN(r.Lm)} m</b></div><div class="kpi"><small>Anchura media</small><b>${fmtN(r.wm, 2)} m</b></div><div class="kpi"><small>Superficie</small><b>${fmtN(r.S)} m²</b></div></div>
    <div class="sec"><h4>Anchura de cálculo</h4>
      ${DATA.anchos_pnoa_det ? `<label class="ov"><input type="radio" name="md-w" value="pnoa" ${st.wmode === 'pnoa' ? 'checked' : ''}><span>Asfalto medido en la ortofoto PNOA, tramo a tramo${r.pn && st.wmode === 'pnoa' ? ` <span class="muted">(medido en el ${fmtN(r.pn.pct, 0)} % del tramo${r.pn.pctE >= 0.5 ? `, estimado en el ${fmtN(r.pn.pctE, 0)} %` : ''}; el resto, según inventario)</span>` : ''}</span></label>
      <label class="ov"><input type="radio" name="md-w" value="cal" ${st.wmode === 'cal' ? 'checked' : ''}><span>Solo la calzada entre líneas de borde, tramo a tramo${r.pn && st.wmode === 'cal' ? pnT : ''}</span></label>` : ''}
      <label class="ov"><input type="radio" name="md-w" value="inv" ${st.wmode === 'inv' ? 'checked' : ''}><span>Según inventario: &lt;5 m → <input class="mini" data-w="<5" value="${WIDTHS['<5']}">, 5–7 → <input class="mini" data-w="5-7" value="${WIDTHS['5-7']}">, &gt;7 → <input class="mini" data-w=">7" value="${WIDTHS['>7']}"> m</span></label>
      <label class="ov"><input type="radio" name="md-w" value="fix" ${st.wmode === 'fix' ? 'checked' : ''}><span>Anchura fija medida: <input class="mini" id="md-wfix" value="${String(st.wfix).replace('.', ',')}"> m</span></label></div>
    <div class="sec" id="md-secs"><h4>Superficie a la que se aplica</h4>
      ${plantaSvg(st, runs, cards)}
      <div class="lg-inline">${[...new Set(runs.map(x => x.src))].map(k => `<span><i style="background:${RUN_COL[k]};height:9px;opacity:.6"></i>Se aplica (${RUN_TXT[k]})</span>`).join('')}<span><i style="background:#e67700"></i>Borde del asfalto</span><span><i style="background:#0b7285"></i>Línea de borde de calzada</span></div>
      ${r.pn && r.pn.dud ? `<p class="md-warn">${fmtN(r.pn.dud)} m del tramo tienen un ancho dudoso (recuadros rojos): el asfalto supera a la calzada en más de 3 m. Compruébalos en la ortofoto o usa un ancho fijo.</p>` : ''}
      ${cards.length ? `<div class="md-cards">${cards.map(c => `<div class="md-card"><b>${c.n} · ${esc(c.l)}</b><small>PK ${fmtPK(c.q.pk)}${c.q.du ? ' · ancho dudoso' : ''}</small>${medSecSvg(c.q, c.w)}
          <div class="md-use">${c.q.asf != null ? `<button type="button" class="btn" data-usew="${c.q.asf}">Fijar asfalto ${fmtN(c.q.asf, 2)} m</button>` : ''}${c.q.cal != null ? `<button type="button" class="btn" data-usew="${c.q.cal}">Fijar calzada ${fmtN(c.q.cal, 2)} m</button>` : ''}</div></div>`).join('')}</div>
        <p class="muted" style="font-size:12px;margin:4px 0 0">Pulsa en la planta para ver la sección de ese PK. «Fijar» aplica ese ancho a todo el tramo; para volver al ancho tramo a tramo, elige otra opción en «Anchura de cálculo». En el mapa, la superficie está dibujada con su ancho real.</p>`
      : `<p class="muted" style="font-size:12px">${sec === undefined ? '<span class="spin"></span> Cargando las secciones…' : 'No hay secciones con anchos medidos en este tramo.'}</p>`}</div>
    <div class="sec"><h4>Inventario del tramo</h4>${bar(r.anch, 'anch')}${bar(r.pav, 'pav')}</div>
    <div class="sec"><h4>Partidas</h4>
      <div class="md-wrap"><table class="md-t"><thead><tr><th></th><th>Código</th><th>Descripción</th><th>Medición</th><th>Precio</th><th>Importe</th></tr></thead><tbody>
      ${CAT.map((x, i) => { const row = r.rows.find(y => y.i === i), nf = info(x), pr = priceOf(x);
        const pars = (x.pars || []).map(([k, l]) => `<br><small>${esc(l)}: <input class="mini" data-par="${i}" data-k="${k}" value="${String(x[k] ?? '').replace('.', ',')}"></small>`).join('');
        const mode = x.added ? `<br><small>Medición: <select class="mini-s" data-mode="${i}">${Object.entries(QMODES).map(([k, [q, l]]) => `<option value="${k}" ${x.q === q ? 'selected' : ''}>${l}</option>`).join('')}</select>${x.q === 'man' ? ` <input class="mini" data-man="${i}" value="${String(x.man ?? 0).replace('.', ',')}">` : x.q === 'S*esp' ? ` cm <input class="mini" data-par="${i}" data-k="esp" value="${x.esp ?? 4}">` : ''}</small>` : '';
        return `<tr class="${x.on ? '' : 'off'}"><td><input type="checkbox" data-on="${i}" ${x.on ? 'checked' : ''}></td><td title="${esc(nf.l)}">${esc(x.own ? '—' : x.c)}${x.added ? `<br><a href="#" class="md-del" data-del="${i}" title="Quitar">quitar</a>` : ''}</td>
          <td><span title="${esc(nf.l)}">${esc(niceD(nf.d))}</span>${pars}${mode}</td>
          <td class="n">${row ? fmtN(row.med, ['t', 'm³'].includes(nf.u) ? 2 : 0) + ' ' + esc(nf.u) : ''}</td>
          <td class="n">${x.pctPem ? '—' : `<input class="mini n${x.pOver != null ? ' over' : ''}" data-p="${i}" value="${String(pr).replace('.', ',')}" title="${x.pOver != null ? 'Precio modificado (OC: ' + fmtN(nf.p, 2) + ' €)' : 'Precio ' + OCREF.n + (COEF !== 1 ? ' × ' + COEF : '')}">`}</td>
          <td class="n">${row ? fmtN(row.med * row.p, 2) : ''}</td></tr>`; }).join('')}
      </tbody><tfoot>
        <tr><td colspan="5">Presupuesto de ejecución material (PEM)</td><td class="n"><b>${fmtN(r.pem, 2)} €</b></td></tr>
        <tr><td colspan="5">Gastos generales ${GG} % + beneficio industrial ${BI} %</td><td class="n">${fmtN(r.gg + r.bi, 2)} €</td></tr>
        <tr><td colspan="5">IVA ${IVA} %</td><td class="n">${fmtN(iva, 2)} €</td></tr>
        <tr class="tot"><td colspan="5">Presupuesto base de licitación</td><td class="n">${fmtN(tot + iva, 2)} €</td></tr>
      </tfoot></table></div>
      ${r.mbc ? `<p class="lg-note">Mezcla bituminosa total: ${fmtN(r.mbc, 2)} t (base para betún y polvo mineral).</p>` : ''}
      <div class="md-add"><input id="md-q" placeholder="Añadir partida de la ${OCREF.n}: busca por código o texto (p. ej. «barrera», «542.0020», «cuneta»)" autocomplete="off"><div id="md-res"></div></div>
      <p class="lg-note">${OCREF.aviso ? `<span class="md-warn">${esc(OCREF.aviso)}</span><br>` : ''}Precios de la <b>${OCREF.full}</b> (Base de precios ordinarios de la DGC, ${OCREF.fecha}; incluyen el 6 % de costes indirectos).
        Coeficiente de actualización: <input class="mini" id="md-coef" value="${String(COEF).replace('.', ',')}">.
        Los precios y parámetros se pueden editar y se recuerdan en este navegador. <a href="#" id="md-reset">Restaurar catálogo</a></p></div>
    <div class="actions"><button class="btn primary" id="md-bc3">Exportar BC3 (Presto)</button><button class="btn" id="md-csv">Excel (CSV)</button><button class="btn" id="md-print">Imprimir</button></div>`, true);
  const re = () => { LS.set('dph-cat-oc26', CAT); renderMedicion(); };
  $('#md-mat').onchange = e => { medState.mat = e.target.value; medState.a = 0; medState.b = roadEnd(e.target.value); medState.spk = null; renderMedicion(true); };
  ['md-a', 'md-b'].forEach(id => $('#' + id).onchange = () => {
    const a = parsePK($('#md-a').value), b = parsePK($('#md-b').value), e = roadEnd(medState.mat);
    if (isNaN(a) || isNaN(b) || b <= a) return toast('Rango de PK no válido');
    Object.assign(medState, { a: Math.max(0, a), b: Math.min(e, b) }); renderMedicion(true);
  });
  $('#md-all').onclick = () => { medState.a = 0; medState.b = roadEnd(medState.mat); renderMedicion(true); };
  $('#md-pick').onclick = () => {
    const first = [];
    pick('Pulsa el punto inicial sobre la carretera', ll => {
      if (!ll) return renderMedicion();
      const n = nearest(ll); if (!n) return;
      first.push(n);
      if (first.length === 1) { pin(n.at); $('#pick-msg').textContent = `Inicio ${n.mat} PK ${fmtPK(n.pk)} · pulsa el punto final`; return; }
      pickEnd(); pin(null);
      if (first[1].mat !== first[0].mat) return toast('Los dos puntos deben estar en la misma carretera');
      const [a, b] = [first[0].pk, first[1].pk].sort((x, y) => x - y);
      Object.assign(medState, { mat: first[0].mat, a: Math.round(a), b: Math.round(b) }); renderMedicion(true);
    });
  };
  document.querySelectorAll('input[name=md-w]').forEach(r => (r.onchange = e => { medState.wmode = e.target.value; LS.set('dph-wmode', e.target.value); renderMedicion(); }));
  document.querySelectorAll('[data-usew]').forEach(bt => (bt.onclick = () => { medState.wmode = 'fix'; medState.wfix = +bt.dataset.usew; LS.set('dph-wmode', 'fix'); LS.set('dph-wfix', medState.wfix); renderMedicion(); toast(`Ancho fijo de ${fmtN(medState.wfix, 2)} m en todo el tramo`); }));
  const pl = $('#md-planta rect[data-iw]');
  if (pl) pl.onclick = e => { const bb = pl.getBoundingClientRect(); medState.spk = st.a + (e.clientX - bb.left) / bb.width * (st.b - st.a); renderMedicion(); };
  document.querySelectorAll('[data-w]').forEach(i => (i.onchange = e => { WIDTHS[e.target.dataset.w] = +e.target.value.replace(',', '.') || 6; LS.set('dph-widths', WIDTHS); renderMedicion(); }));
  $('#md-wfix').onchange = e => { medState.wfix = +e.target.value.replace(',', '.') || 6; LS.set('dph-wfix', medState.wfix); renderMedicion(); };
  document.querySelectorAll('[data-on]').forEach(c => (c.onchange = e => { CAT[+e.target.dataset.on].on = e.target.checked; re(); }));
  const numv = v => +String(v).replace(',', '.') || 0;
  document.querySelectorAll('[data-p]').forEach(c => (c.onchange = e => { const x = CAT[+e.target.dataset.p], v = numv(e.target.value), base = Math.round(info(x).p * COEF * 100) / 100;
    if (x.own) x.p = v; else x.pOver = Math.abs(v - base) < 0.005 ? null : v; re(); }));
  document.querySelectorAll('[data-par]').forEach(c => (c.onchange = e => { CAT[+e.target.dataset.par][e.target.dataset.k] = numv(e.target.value); re(); }));
  document.querySelectorAll('[data-man]').forEach(c => (c.onchange = e => { CAT[+e.target.dataset.man].man = numv(e.target.value); re(); }));
  document.querySelectorAll('[data-mode]').forEach(c => (c.onchange = e => { const x = CAT[+e.target.dataset.mode]; x.q = QMODES[e.target.value][0]; if (x.q === 'S*esp' && x.esp == null) x.esp = 4; re(); }));
  document.querySelectorAll('[data-del]').forEach(c => (c.onclick = e => { e.preventDefault(); CAT.splice(+e.target.dataset.del, 1); re(); }));
  $('#md-coef').onchange = e => { COEF = numv(e.target.value) || 1; LS.set('dph-coef-oc26', COEF); renderMedicion(); };
  $('#md-reset').onclick = e => { e.preventDefault(); CAT = BASE_CAT.map(x => ({ ...x })); COEF = 1; LS.set('dph-coef-oc26', 1); re(); };
  // buscador de la base de precios
  const nrm = t => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  $('#md-q').oninput = e => {
    const q = nrm(e.target.value).trim(), box = $('#md-res');
    if (!OC || q.length < 2) { box.innerHTML = ''; return; }
    const words = q.split(/\s+/), sc = x => { const d = nrm(x.c + ' ' + x.d), t = d + ' ' + nrm(x.l); return words.every(w => t.includes(w)) ? (words.every(w => d.includes(w)) ? 2 : 1) : 0; };
    const hits = OC.items.map(x => [sc(x), x]).filter(h => h[0]).sort((h1, h2) => h2[0] - h1[0]).slice(0, 12).map(h => h[1]);
    box.innerHTML = hits.length ? hits.map(x => `<button type="button" data-add="${esc(x.c)}"><b>${esc(x.c)}</b> <span>${esc(niceD(x.d))}</span><em>${fmtN(x.p, 2)} €/${esc(x.u)}</em></button>`).join('') : `<p class="muted">Sin resultados en la ${OCREF.n}</p>`;
    box.querySelectorAll('[data-add]').forEach(bt => (bt.onclick = () => {
      const it = OCMAP.get(bt.dataset.add), u = it.u;
      const q0 = /^m²cm?$/.test(u) ? 'S*esp' : /^m[²2]$/.test(u) ? 'S' : u === 'm' ? 'L' : 'man';
      CAT.push({ c: it.c, q: q0, esp: 4, man: 0, on: true, added: true }); re();
      setTimeout(() => { const t = document.querySelector('.md-t tbody tr:last-child'); t && t.scrollIntoView({ block: 'center' }); }, 50);
    }));
  };
  $('#md-csv').onclick = () => exportCSV(r);
  $('#md-bc3').onclick = () => exportBC3(r);
  $('#md-print').onclick = () => printMedicion(r);
}
const nES = (v, d = 2) => Number(v).toFixed(d).replace('.', ',');
function exportCSV(r) {
  const st = medState, rows = [['Código', 'Ud', 'Descripción', 'Medición', 'Precio (€)', 'Importe (€)']];
  r.rows.forEach(x => rows.push([x.c, x.u, x.d, nES(x.med, 3), nES(x.p), nES(x.med * x.p)]));
  rows.push([], ['', '', 'PEM', '', '', nES(r.pem)], ['', '', `GG ${GG} % + BI ${BI} %`, '', '', nES(r.gg + r.bi)], ['', '', `IVA ${IVA} %`, '', '', nES((r.pem + r.gg + r.bi) * IVA / 100)]);
  rows.unshift([`Medición ${st.mat} PK ${fmtPK(st.a)} a ${fmtPK(st.b)} · L = ${r.Lm} m · S = ${Math.round(r.S)} m²`], [`Precios: Base de precios DGC, ${OCREF.n}${COEF !== 1 ? ' × ' + nES(COEF, 3) : ''}`], []);
  download(`medicion_${st.mat}_${fmtPK(st.a)}-${fmtPK(st.b)}.csv`.replace(/\+/g, '_'), '﻿' + rows.map(x => x.map(v => /[;"\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}
/** FIEBDC-3 (BC3) básico: un capítulo con sus partidas, precios y líneas de medición. */
function exportBC3(r) {
  const st = medState, d = new Date(), date = String(d.getDate()).padStart(2, '0') + String(d.getMonth() + 1).padStart(2, '0') + d.getFullYear();
  const clean = s => String(s).replace(/[|\\~]/g, ' ').replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...');
  const root = 'MED' + st.mat.replace(/\W/g, '') + '##', cap = '01#';
  const L1 = [`~V|DIPUTACION DE HUELVA|FIEBDC-3/2020|Visor Carreteras DPH||ANSI||2||||`, `~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|`,
    `~C|${root}||${clean(`Medición ${st.mat} PK ${fmtPK(st.a)} a ${fmtPK(st.b)}`)}|${r.pem.toFixed(2)}|${date}|0|`,
    `~D|${root}|${cap}\\1\\1\\|`, `~C|${cap}||${clean(`${st.mat} - ${roadInfo(st.mat).den || ''}`)}|${r.pem.toFixed(2)}|${date}|0|`,
    `~D|${cap}|${r.rows.map(x => `${clean(x.c)}\\1\\${x.med.toFixed(3)}\\`).join('')}|`];
  r.rows.forEach(x => {
    L1.push(`~C|${clean(x.c)}|${clean(x.u)}|${clean(x.d)}|${x.p.toFixed(2)}|${date}|0|`);
    if (x.l) L1.push(`~T|${clean(x.c)}|${clean(x.l + (x.own ? '' : ` (Base de precios DGC, ${OCREF.n})`))}|`);
    L1.push(`~M|${cap}\\${clean(x.c)}|1\\1\\|${x.med.toFixed(3)}|\\${clean(`${st.mat} PK ${fmtPK(st.a)}-${fmtPK(st.b)}`)}\\1\\${x.med.toFixed(3)}\\\\\\|`);
  });
  // ANSI (Windows-1252): los caracteres españoles están en Latin-1
  const txt = L1.join('\r\n') + '\r\n', bytes = new Uint8Array(txt.length);
  for (let i = 0; i < txt.length; i++) { const c = txt.charCodeAt(i); bytes[i] = c === 0x20ac ? 0x80 : c < 256 ? c : 63; }
  download(`medicion_${st.mat}_${fmtPK(st.a)}-${fmtPK(st.b)}.bc3`.replace(/\+/g, '_'), new Blob([bytes], { type: 'application/octet-stream' }));
}
function printMedicion(r) {
  const st = medState, tot = r.pem + r.gg + r.bi, iva = tot * IVA / 100;
  const html = `<div class="doc"><div class="doc-h"><img src="img/escudo.png" alt=""><div><b>Diputación Provincial de Huelva</b><br>Medición y presupuesto orientativo</div><div class="doc-d">${today()}</div></div>
    <h1>${esc(st.mat)} · ${esc(roadInfo(st.mat).den || '')}</h1><p>PK ${fmtPK(st.a)} a ${fmtPK(st.b)} · longitud ${fmtN(r.Lm)} m · superficie ${fmtN(r.S)} m² · anchura media ${fmtN(r.wm, 2)} m</p>
    <div class="doc-pl">${plantaSvg(st, r.runs, r.cards)}<p class="doc-n">Superficie a la que se aplica el presupuesto (azul: ${st.wmode === 'fix' ? 'ancho fijo de ' + fmtN(st.wfix, 2) + ' m' : 'ancho tramo a tramo'}; gris: según inventario). Naranja: borde del asfalto. Verde: línea de borde de calzada.</p></div>
    ${r.cards.length ? `<div class="doc-secs">${r.cards.map(c => `<div><b>${c.n} · ${esc(c.l)}</b> · PK ${fmtPK(c.q.pk)}${medSecSvg(c.q, c.w)}</div>`).join('')}</div>` : ''}
    <table><thead><tr><th>Código</th><th>Ud</th><th>Descripción</th><th>Medición</th><th>Precio</th><th>Importe</th></tr></thead><tbody>
    ${r.rows.map(x => `<tr><td>${esc(x.c)}</td><td>${esc(x.u)}</td><td>${esc(niceD(x.d))}</td><td class="n">${fmtN(x.med, 2)}</td><td class="n">${fmtN(x.p, 2)}</td><td class="n">${fmtN(x.med * x.p, 2)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="5">PEM</td><td class="n">${fmtN(r.pem, 2)} €</td></tr><tr><td colspan="5">GG ${GG} % + BI ${BI} %</td><td class="n">${fmtN(r.gg + r.bi, 2)} €</td></tr>
    <tr><td colspan="5">IVA ${IVA} %</td><td class="n">${fmtN(iva, 2)} €</td></tr><tr><td colspan="5"><b>Presupuesto base de licitación</b></td><td class="n"><b>${fmtN(tot + iva, 2)} €</b></td></tr></tfoot></table>
    <p class="doc-n">Medición calculada sobre el eje y el inventario de la red provincial${r.pn ? `; superficie con el ancho de ${st.wmode === 'cal' ? 'calzada' : 'asfalto'} medido sobre la ortofoto PNOA en el ${fmtN(r.pn.pct, 0)} % del tramo` : ''}. Presupuesto orientativo. Precios de la Base de precios de la DGC (${OCREF.full}, ${OCREF.fecha}${OCREF.aviso ? '; orden derogada por la OC 4/2026' : ''})${COEF !== 1 ? `, actualizados con un coeficiente ${fmtN(COEF, 3)}` : ''}${r.rows.some(x => x.pOver != null) ? '; algunos precios modificados por el usuario' : ''}.</p></div>`;
  printPages([html], 'A4', `Medición ${st.mat}`, true);
}

/* ================================================================
   Anchos medidos (PNOA) y secciones transversales (LiDAR)
   ================================================================ */
const secCache = {};
async function loadSecciones(mat) {
  if (mat in secCache) return secCache[mat];
  try { const r = await fetch('data/secciones/' + encodeURIComponent(mat) + '.json'); secCache[mat] = r.ok ? await r.json() : null; }
  catch { secCache[mat] = null; }
  return secCache[mat];
}
let anState = null;
async function openAnchos(mat, pk) {
  await D.ready(); await Promise.all(['anchos_pnoa_det', 'anchura'].map(n => load(n).catch(() => null)));
  mat = mat || mats()[0];
  clearTools();
  const sec = await loadSecciones(mat);
  anState = { mat, pk: pk == null || isNaN(pk) ? 0 : pk, sec };
  renderAnchos(true);
}
function anSummary(r) {
  const c = r.filter(t => t[2] != null).map(t => t[2]).sort((a, b) => a - b), a = r.filter(t => t[3] != null).map(t => t[3]).sort((a, b) => a - b);
  const med = v => v.length ? v[Math.floor(v.length / 2)] : null, L = r.reduce((s, t) => s + (t[1] - t[0]), 0) || 1;
  const pc = r.filter(t => t[2] != null).reduce((s, t) => s + t[1] - t[0], 0) / L * 100, pa = r.filter(t => t[3] != null).reduce((s, t) => s + t[1] - t[0], 0) / L * 100;
  return { cm: med(c), cmin: c[0], cmax: c[c.length - 1], am: med(a), amin: a[0], amax: a[a.length - 1], pc, pa };
}
function anChart(r, sel, end, sec) {
  const W = 540, H = 190, ml = 34, mr = 8, mt = 10, mb = 24, iw = W - ml - mr, ih = H - mt - mb;
  const vals = r.flatMap(t => [t[2], t[3]]).filter(v => v != null);
  const ymax = Math.max(8, Math.ceil(Math.max(...vals, 0) + 0.5)), x = pk => ml + pk / (end || 1) * iw, y = v => mt + ih - v / ymax * ih;
  const line = (k, col) => { let d = '', de = '', pen = false, prev = null;
    for (const t of r) { const v = t[k]; if (v == null) { pen = false; prev = null; continue; }
      const X = x((t[0] + t[1]) / 2), Y = y(v), est = t[5] && t[5][k - 2] !== '-';
      if (est) { if (prev) de += 'M' + prev[0].toFixed(1) + ',' + prev[1].toFixed(1) + 'L' + X.toFixed(1) + ',' + Y.toFixed(1); pen = false; }
      else { if (prev && !pen) de += 'M' + prev[0].toFixed(1) + ',' + prev[1].toFixed(1) + 'L' + X.toFixed(1) + ',' + Y.toFixed(1); d += (pen ? 'L' : 'M') + X.toFixed(1) + ',' + Y.toFixed(1); pen = true; }
      prev = [X, Y]; }
    return `<path d="${d}" fill="none" stroke="${col}" stroke-width="1.6"/><path d="${de}" fill="none" stroke="${col}" stroke-width="1.6" stroke-dasharray="3 3" opacity=".8"/>`; };
  const gaps = r.filter(t => t[2] == null && t[3] == null).map(t => `<rect x="${x(t[0]).toFixed(1)}" y="${mt}" width="${Math.max(0.6, x(t[1]) - x(t[0])).toFixed(1)}" height="${ih}" fill="#ffe3e3" stroke="none"/>`).join('');
  const yt = []; for (let v = 0; v <= ymax; v += 2) yt.push(`<line x1="${ml}" x2="${W - mr}" y1="${y(v)}" y2="${y(v)}" stroke="#e9ecef"/><text x="${ml - 4}" y="${y(v) + 3}" text-anchor="end">${v}</text>`);
  const step = end > 20000 ? 5000 : end > 8000 ? 2000 : end > 3000 ? 1000 : 500, xt = [];
  for (let p = 0; p <= end; p += step) xt.push(`<text x="${x(p)}" y="${H - 8}" text-anchor="middle">${fmtPK(p)}</text>`);
  const secTicks = sec ? sec.s.map(q => `<line x1="${x(q.pk).toFixed(1)}" x2="${x(q.pk).toFixed(1)}" y1="${mt + ih}" y2="${mt + ih + 3}" stroke="#868e96"/>`).join('') : '';
  return `<svg id="an-chart" viewBox="0 0 ${W} ${H}" class="an-chart" role="img" aria-label="Anchos medidos a lo largo de la carretera">
    ${gaps}${yt.join('')}${xt.join('')}${secTicks}${line(3, '#e67700')}${line(2, '#0b7285')}
    <line id="an-cur" x1="${x(sel)}" x2="${x(sel)}" y1="${mt}" y2="${mt + ih}" stroke="#d6336c" stroke-width="1.5"/>
    <text x="${ml}" y="${mt - 1}" font-size="9" fill="#868e96">m</text>
    <rect x="${ml}" y="${mt}" width="${iw}" height="${ih}" fill="transparent" stroke="none" data-x0="${ml}" data-iw="${iw}" data-end="${end}" style="cursor:crosshair"/></svg>`;
}
const fmtP = v => (v == null ? '—' : (v > 0 ? '+' : '') + fmtN(v, 1) + ' %');
const fmtT = v => (v == null ? '—' : v >= 20 ? 'vertical' : fmtN(v, 1) + ':1');
function secSvg(q) {
  const W = 540, H = 210, ml = 30, mr = 8, mt = 12, mb = 22, iw = W - ml - mr, ih = H - mt - mb;
  const xs = q.x, zs = q.z, xmin = -15, xmax = 15;
  const zc = zs.filter((z, i) => xs[i] >= xmin && xs[i] <= xmax), zmid = (Math.min(...zc) + Math.max(...zc)) / 2;
  // misma escala horizontal y vertical (×2 en vertical para que se lea el bombeo)
  const zr = Math.max(...zc) - Math.min(...zc), sx = iw / (xmax - xmin), ex = Math.max(0.25, Math.min(2, (ih - 24) / ((zr || 1) * sx))), sz = sx * ex, half = ih / 2 / sz;
  const X = v => ml + (v - xmin) * sx, Z = v => mt + ih / 2 - (v - zmid) * sz;
  const pts = xs.map((v, i) => X(v).toFixed(1) + ',' + Z(zs[i]).toFixed(1)).join(' ');
  const zAt = o => { for (let i = 1; i < xs.length; i++) if (xs[i] >= o) { const t = (o - xs[i - 1]) / ((xs[i] - xs[i - 1]) || 1); return zs[i - 1] + (zs[i] - zs[i - 1]) * t; } return zs[zs.length - 1]; };
  const band = (a, b, col, h) => a == null || b == null ? '' : `<line x1="${X(a)}" x2="${X(b)}" y1="${Z(Math.max(zAt(a), zAt(b))) - h}" y2="${Z(Math.max(zAt(a), zAt(b))) - h}" stroke="${col}" stroke-width="3"/>`;
  const dim = (a, b, txt, h) => a == null || b == null ? '' : `<text x="${(X(a) + X(b)) / 2}" y="${Z(Math.max(zAt(a), zAt(b))) - h - 4}" text-anchor="middle" fill="#495057">${txt}</text>`;
  const grid = []; for (let v = -15; v <= 15; v += 5) grid.push(`<line x1="${X(v)}" x2="${X(v)}" y1="${mt}" y2="${mt + ih}" stroke="#f1f3f5"/><text x="${X(v)}" y="${H - 7}" text-anchor="middle">${v}</text>`);
  for (let k = -3; k <= 3; k++) { const z = Math.round(zmid) + k; if (Math.abs(z - zmid) < half) grid.push(`<line x1="${ml}" x2="${W - mr}" y1="${Z(z)}" y2="${Z(z)}" stroke="#f1f3f5"/><text x="${ml - 3}" y="${Z(z) + 3}" text-anchor="end">${z}</text>`); }
  return `<svg viewBox="0 0 ${W} ${H}" class="an-chart" role="img" aria-label="Sección transversal">
    ${grid.join('')}<polyline points="${pts}" fill="none" stroke="#5c3d2e" stroke-width="1.8"/>
    ${band(q.a1, q.a2, '#e67700', 7)}${band(q.c1, q.c2, '#0b7285', 13)}
    ${dim(q.c1, q.c2, q.cal != null ? 'calzada ' + fmtN(q.cal, 2) + ' m' : '', 13)}
    <text x="${W - mr}" y="${mt + 8}" text-anchor="end" fill="#868e96">escala vertical ×${fmtN(ex, 1)} · cotas en m</text></svg>`;
}
function secBlock(q, fuente, tipo) {
  const m = v => (v == null ? '—' : fmtN(v, 2) + ' m');
  const tal = v => v ? (v[0] > 0 ? 'desmonte ' : 'terraplén ') + (v[1] ? '≈ ' + fmtT(v[1]) + ', ' : '') + 'h ≈ ' + fmtN(Math.abs(v[0]), 1) + ' m' : '—';
  return `${secSvg(q)}
    <dl class="kv"><dt>Tipo</dt><dd>${esc(q.tipo || '—')}</dd><dt>Calzada / asfalto</dt><dd>${m(q.cal)} / ${m(q.asf)}${q.du ? ' <span class="warn-t">(dudoso, revisar)</span>' : ''}</dd>
      ${q.pi != null || q.pd != null ? `<dt>Pendiente transversal</dt><dd>izq. ${fmtP(q.pi)} · dcha. ${fmtP(q.pd)}</dd>` : ''}
      ${q.bi != null || q.bd != null ? `<dt>Berma o arcén</dt><dd>izq. ${m(q.bi)} · dcha. ${m(q.bd)}</dd>` : ''}
      ${q.ci || q.cd ? `<dt>Cuneta</dt><dd>izq. ${q.ci ? fmtN(q.ci[0], 1) + ' × ' + fmtN(q.ci[1], 2) + ' m' : '—'} · dcha. ${q.cd ? fmtN(q.cd[0], 1) + ' × ' + fmtN(q.cd[1], 2) + ' m' : '—'}</dd>` : ''}
      <dt>Talud izquierdo</dt><dd>${tal(q.ti)}</dd><dt>Talud derecho</dt><dd>${tal(q.td)}</dd></dl>
    ${tipo ? `<div class="sec"><h4>Sección tipo del tramo · PK ${fmtPK(tipo.ini)} – ${fmtPK(tipo.fin)}</h4><p style="margin:0">${esc(tipo.desc)}</p></div>` : ''}
    <p class="muted" style="font-size:12px" id="an-src">${esc(fuente || '')}</p>`;
}
/* Sección con el MDT02 del IGN (LiDAR 2ª cobertura, malla de 2 m), consultada punto a punto al WMS del MDT (GetFeatureInfo, con CORS). */
const MDT02 = 'https://servicios.idee.es/wms-inspire/mdt';
const mdt02Cache = new Map();
async function mdt02Z(x, y) {
  const u = `${MDT02}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetFeatureInfo&LAYERS=EL.ElevationGridCoverage&QUERY_LAYERS=EL.ElevationGridCoverage&STYLES=&CRS=EPSG:25830&BBOX=${(x - 1).toFixed(2)},${(y - 1).toFixed(2)},${(x + 1).toFixed(2)},${(y + 1).toFixed(2)}&WIDTH=3&HEIGHT=3&I=1&J=1&INFO_FORMAT=application/json`;
  const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json(), v = j.features && j.features[0] && j.features[0].properties.GRAY_INDEX;
  return v == null || v < -100 ? null : v;
}
function mdtSide(xs, zs, e, sg) {
  const zp = zs[xs.indexOf(0)], pts = xs.map((o, i) => [o * sg, zs[i] - zp]).filter(p => p[0] >= Math.abs(e) + 0.5 && p[0] <= Math.abs(e) + 15);
  if (pts.length < 4) return null;
  let iMax = 0; pts.forEach((p, i) => { if (Math.abs(p[1]) > Math.abs(pts[iMax][1])) iMax = i; });
  const h = pts[iMax][1]; if (Math.abs(h) < 0.6) return null;
  let best = 0;
  for (let a = 0; a <= iMax; a++) for (let b = a + 2; b <= iMax; b++) best = Math.max(best, Math.abs(pts[b][1] - pts[a][1]) / (pts[b][0] - pts[a][0]));
  return [Math.round(h * 10) / 10, best > 0 ? Math.round(10 / best) / 10 : null];
}
async function liveMdt02(q, tipo) {
  if (!q.ll || !q.n) return;
  const key = q.ll.join(',');
  let res = mdt02Cache.get(key);
  if (!res) {
    const src = document.getElementById('an-src'); if (src) src.innerHTML = '<span class="spin"></span> Consultando el MDT02 del IGN (malla de 2 m)…';
    // normal en UTM 30 a partir de dos puntos en UTM 29
    const c29 = UTM.fwd(q.ll[0], q.ll[1], 29), p2 = UTM.inv(c29.x + q.n[0] * 10, c29.y + q.n[1] * 10, 29);
    const c = UTM.fwd(q.ll[0], q.ll[1], 30), d = UTM.fwd(p2.lat, p2.lng, 30), L0 = Math.hypot(d.x - c.x, d.y - c.y) || 1;
    const nx = (d.x - c.x) / L0, ny = (d.y - c.y) / L0, xs = [];
    for (let o = -16; o <= 16; o += 2) xs.push(o);  // una cota por celda de 2 m
    const zs = new Array(xs.length).fill(null); let next = 0;
    const worker = async () => { while (next < xs.length) { const i = next++; try { zs[i] = await mdt02Z(c.x + nx * xs[i], c.y + ny * xs[i]); } catch { zs[i] = null; } } };
    await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(worker));
    const ok = zs.filter(v => v != null).length;
    if (ok < xs.length * 0.7) { res = { error: true }; }
    else {
      for (let i = 0; i < zs.length; i++) if (zs[i] == null) { const a = zs.slice(0, i).reverse().find(v => v != null), b = zs.slice(i + 1).find(v => v != null); zs[i] = a != null && b != null ? (a + b) / 2 : (a ?? b); }
      res = { xs, zs };
    }
    mdt02Cache.set(key, res);
  }
  const box = document.getElementById('an-secbox');
  if (!box || !anState || !anState.cur || anState.cur.pk !== q.pk) return;
  if (res.error) { const src = document.getElementById('an-src'); if (src) src.textContent = 'No se pudo consultar el MDT02 del IGN; se muestra el MDT05.'; return; }
  const e1 = q.a1 ?? q.c1 ?? -2.5, e2 = q.a2 ?? q.c2 ?? 2.5;
  const ti = mdtSide(res.xs, res.zs, e1, -1), td = mdtSide(res.xs, res.zs, e2, 1);
  const hi = (ti || [0])[0], hd = (td || [0])[0];
  const q2 = { ...q, x: res.xs, z: res.zs.map(v => Math.round(v * 100) / 100), ti, td,
    tipo: !ti && !td ? 'A nivel' : hi >= 0 && hd >= 0 ? 'Desmonte' : hi <= 0 && hd <= 0 ? 'Terraplén' : 'Media ladera' };
  box.innerHTML = secBlock(q2, 'Terreno: MDT02 del IGN (LiDAR de la 2.ª cobertura, malla de 2 m), consultado ahora en su servicio WMS. Anchos: ortofoto PNOA. Sin cunetas ni bombeo, que necesitan la nube de puntos.', tipo);
}
const estTxt = (t, i, det) => (t[5] && t[5][i] !== '-' ? ` <span class="muted">(${esc((det.est || {})[t[5][i]] || 'estimado')})</span>` : '');
function renderAnchos(zoom) {
  const st = anState, det = DATA.anchos_pnoa_det, r = det && det.r[st.mat] ? det.r[st.mat] : [], end = roadEnd(st.mat);
  const t = r.find(q => st.pk >= q[0] - 0.5 && st.pk <= q[1] + 0.5);
  const sm = anSummary(r), m = v => (v == null ? '—' : fmtN(v, 2) + ' m');
  const sec = st.sec, q = sec ? sec.s.reduce((b, x) => (!b || Math.abs(x.pk - st.pk) < Math.abs(b.pk - st.pk) ? x : b), null) : null;
  const tipo = sec && sec.tipos ? sec.tipos.find(x => st.pk >= x.ini && st.pk <= x.fin) : null;
  st.cur = q;
  openPanel(`<div class="ph"><div><h3>Anchos y secciones</h3><p>Medidos sobre la ortofoto PNOA${sec ? ' y el LiDAR' : ''}</p></div></div>
    <form class="ed-form" onsubmit="return false"><div class="ef-row"><label class="ef"><span>Carretera</span><select id="an-mat">${matOptions(st.mat)}</select></label>
      <label class="ef" style="max-width:120px"><span>PK</span><input id="an-pk" value="${fmtPK(st.pk)}"></label></div></form>
    ${r.length ? `<div class="kpis"><div class="kpi"><small>Calzada (mediana)</small><b>${m(sm.cm)}</b></div><div class="kpi"><small>Asfalto (mediana)</small><b>${m(sm.am)}</b></div><div class="kpi"><small>Medido</small><b>${fmtN(sm.pa, 0)} %</b></div></div>
    <div class="sec"><h4>Ancho a lo largo de la carretera</h4>${anChart(r, st.pk, end, sec)}
      <div class="lg-inline"><span><i style="background:#0b7285"></i>Calzada entre líneas de borde</span><span><i style="background:#e67700"></i>Asfalto total</span><span><i style="background:repeating-linear-gradient(90deg,#868e96 0 3px,transparent 3px 6px)"></i>Estimado (huecos cortos o arbolado)</span><span><i style="background:#ffe3e3"></i>Sin dato</span></div>
      <p class="muted" style="font-size:12px;margin:4px 0 0">Pulsa en el gráfico para ir a ese PK. Calzada: ${m(sm.cmin)} a ${m(sm.cmax)} · asfalto: ${m(sm.amin)} a ${m(sm.amax)}.</p></div>
    <div class="sec"><h4>En el PK ${fmtPK(st.pk)}</h4><dl class="kv">
      <dt>Calzada</dt><dd>${t ? m(t[2]) + estTxt(t, 0, det) : '—'}</dd><dt>Asfalto</dt><dd>${t ? m(t[3]) + estTxt(t, 1, det) : '—'}${t ? ` <span class="muted">· tramo ${fmtPK(t[0])} – ${fmtPK(t[1])}</span>` : ''}</dd>
      ${t && t[6] ? '<dt>Aviso</dt><dd class="warn-t">Ancho dudoso, revisar: el asfalto supera a la calzada en más de 3 m</dd>' : ''}
      ${t && t[4] && (t[2] == null || t[3] == null) ? `<dt>Observación</dt><dd>${esc(det.obs[t[4]] || '')}</dd>` : ''}</dl><p class="wnote"><b>Calzada</b>: entre las líneas blancas de borde. <b>Asfalto</b>: todo el pavimento, incluido lo que queda por fuera de las líneas; por eso es igual o mayor.</p></div>`
    : '<div class="sec"><p class="muted">Todavía no hay anchos medidos para esta carretera.</p></div>'}
    <div class="sec"><h4>Sección transversal${q ? ' · PK ' + fmtPK(q.pk) : ''}</h4>
      ${q ? `<div id="an-secbox">${secBlock(q, q.src === 'mdt' ? 'Terreno: en esta sección no hay suficientes puntos LiDAR de suelo (arbolado denso, puente u obra); se usa el MDT05 del IGN mientras se consulta el MDT02.' : sec.fuente, tipo)}</div>
        <div class="actions" style="margin-top:4px"><button class="btn" id="an-prev">◀ Anterior</button><button class="btn" id="an-next">Siguiente ▶</button></div>`
      : `<p class="muted">Las secciones transversales de esta carretera todavía no están calculadas.</p>`}</div>
    <div class="actions"><button class="btn" id="an-csv">Descargar CSV</button></div>`, true);
  const chart = $('#an-chart rect[data-iw]');
  if (chart) chart.onclick = e => { const b = chart.getBoundingClientRect(), f = (e.clientX - b.left) / b.width; anState.pk = Math.round(f * end); renderAnchos(); };
  $('#an-mat').onchange = e => openAnchos(e.target.value, 0);
  $('#an-pk').onchange = e => { const v = parsePK(e.target.value); if (!isNaN(v)) { anState.pk = Math.max(0, Math.min(end, v)); renderAnchos(); } };
  const stepSec = d => { const i = sec.s.indexOf(q), n = sec.s[Math.max(0, Math.min(sec.s.length - 1, i + d))]; anState.pk = n.pk; renderAnchos(); };
  if ($('#an-prev')) { $('#an-prev').onclick = () => stepSec(-1); $('#an-next').onclick = () => stepSec(1); }
  if (q) liveMdt02(q, tipo);
  $('#an-csv').onclick = () => {
    const rows = [['PK inicio', 'PK fin', 'Calzada entre líneas (m)', 'Asfalto total (m)', 'Observación'].join(';')]
      .concat(r.map(t => [fmtPK(t[0]), fmtPK(t[1]), t[2] == null ? '' : fmt2(t[2]), t[3] == null ? '' : fmt2(t[3]), t[6] ? 'dudoso: el asfalto supera a la calzada en más de 3 m' : (t[2] == null || t[3] == null) && t[4] ? det.obs[t[4]] : ''].join(';')));
    if (sec) rows.push('', ['PK sección', 'Tipo', 'Calzada (m)', 'Asfalto (m)', 'Pte. izq. (%)', 'Pte. dcha. (%)', 'Berma izq. (m)', 'Berma dcha. (m)', 'Talud izq.', 'Talud dcha.'].join(';'),
      ...sec.s.map(x => [fmtPK(x.pk), x.tipo || '', x.cal == null ? '' : fmt2(x.cal), x.asf == null ? '' : fmt2(x.asf), x.pi == null ? '' : fmtN(x.pi, 1), x.pd == null ? '' : fmtN(x.pd, 1), x.bi == null ? '' : fmt2(x.bi), x.bd == null ? '' : fmt2(x.bd),
        x.ti ? (x.ti[0] > 0 ? 'D ' : 'T ') + fmtT(x.ti[1]) : '', x.td ? (x.td[0] > 0 ? 'D ' : 'T ') + fmtT(x.td[1]) : ''].join(';')));
    download(`anchos_${st.mat}.csv`, '\ufeff' + rows.join('\r\n'), 'text/csv;charset=utf-8');
  };
  // marcador en el mapa
  medLayer.clearLayers();
  const ll = axisPoint(st.mat, st.pk);
  if (ll) { L.circleMarker(ll, { radius: 7, color: '#d6336c', weight: 3, fillColor: '#fff', fillOpacity: 1 }).addTo(medLayer);
    highlight(segs(st.mat)); if (zoom) map.fitBounds(L.latLngBounds(segs(st.mat).flatMap(f => partsOf(f.geometry)[0].map(c => [c[1], c[0]]))), { paddingTopLeft: [610, 20], paddingBottomRight: [20, 20] });
    else if (!map.getBounds().pad(-0.1).contains(ll)) map.panTo(ll); }
}

/* ================================================================
   Menú de herramientas y enlaces desde la ficha
   ================================================================ */
function menu() {
  clearTools();
  openPanel(`<div class="ph"><div><h3>Herramientas</h3><p>Trabajan sobre los ejes y el inventario de la red provincial.</p></div></div>
    <div class="tool-grid">
      <button class="tool" data-tool="planos"><b>Serie de planos</b><span>Planta a escala de una carretera, hoja a hoja, con perfil opcional</span></button>
      <button class="tool" data-tool="perfil"><b>Perfil longitudinal</b><span>Cotas y pendientes del terreno a lo largo del eje</span></button>
      <button class="tool" data-tool="medicion"><b>Mediciones</b><span>Longitudes, superficies y presupuesto entre dos PK</span></button>
      <button class="tool" data-tool="anchos"><b>Anchos y secciones</b><span>Calzada y asfalto medidos en la ortofoto PNOA y secciones transversales del LiDAR</span></button>
      <button class="tool" data-tool="perfil-libre"><b>Perfil libre (nube de puntos)</b><span>Cualquier alineación, con tu LAS/LAZ o XYZ, el LiDAR incluido o los MDT del IGN. Exporta CSV y DXF</span></button>
    </div>`);
}
$('#b-tools').onclick = menu;
document.addEventListener('click', e => {
  const b = e.target.closest('[data-tool]'); if (!b) return;
  const t = b.dataset.tool, mat = b.dataset.mat, pk = b.dataset.pk ? +b.dataset.pk : NaN;
  if (t === 'planos') openPlanos(mat);
  else if (t === 'perfil') openProfile(mat);
  else if (t === 'perfil-libre') window.DPH_PERFILES && window.DPH_PERFILES.open(mat, isNaN(pk) ? null : pk);
  else if (t === 'anchos') openAnchos(mat, isNaN(pk) ? 0 : pk);
  else if (t === 'medicion') openMedicion(mat, isNaN(pk) ? undefined : Math.max(0, pk - 500), isNaN(pk) ? undefined : pk + 500);
});
// limpiar capas de herramientas al cerrar el panel
$('#panel-close').addEventListener('click', () => { frameLayer.clearLayers(); medLayer.clearLayers(); if (pickCb) pickEnd(); });

window.DPH_TOOLS = { pick, pickEnd, matOptions, download, niceStep, elevationsIGN, mdt02Z, medLayer, clearTools, isPicking: () => !!pickCb, openPlanos, openProfile, openMedicion, openAnchos, loadSecciones, pnoaSurface, computeSheets, profileData, profileStats, axisParts, axisPoint, nearest, breakdown, segAt, mats, roadEnd, roadInfo, segs, parsePK };
})();
