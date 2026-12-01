/* Herramientas del visor: serie de planos, perfil longitudinal, mediciones y autorizaciones.
 * Todo se calcula en el navegador a partir de los ejes (referenciación lineal por PK).
 * - Coordenadas de trabajo: ETRS89 UTM 29N (metros) → escala real en los planos.
 * - Terreno: teselas de elevación "Terrarium" (AWS Open Data, SRTM/EU-DEM, gratuitas y con CORS).
 *   Para un perfil de proyecto debe sustituirse por el MDT05 del IGN (ver TERRAIN_SRC).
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
const frameLayer = L.layerGroup().addTo(map), medLayer = L.layerGroup().addTo(map), bandLayer = L.layerGroup().addTo(map), shapeLayer = L.layerGroup().addTo(map);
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
const segAt = (name, mat, pk) => DATA[name] && DATA[name].features.find(f => f.properties.mat === mat && pk >= f.properties.ini && pk <= f.properties.fin);
/** Reparto de una capa de inventario (eventos) en un rango de PK: {valor: metros}. */
function breakdown(name, key, mat, a, b) {
  const out = {};
  if (!DATA[name]) return out;
  const seen = [];
  for (const f of DATA[name].features) {
    const p = f.properties; if (p.mat !== mat) continue;
    const lo = Math.max(a, p.ini), hi = Math.min(b, p.fin); if (hi <= lo) continue;
    if (seen.some(s => s[0] === lo && s[1] === hi)) continue; // tramos duplicados
    seen.push([lo, hi]);
    const v = p[key] ?? 'sin dato'; out[v] = (out[v] || 0) + (hi - lo);
  }
  return out;
}
const matOptions = sel => mats().map(m => `<option value="${esc(m)}" ${m === sel ? 'selected' : ''}>${esc(m)} · ${esc(roadInfo(m).den || '')}</option>`).join('');

function clearTools(keep) {
  if (keep !== 'planos') frameLayer.clearLayers();
  if (keep !== 'med') medLayer.clearLayers();
  if (keep !== 'auth') { bandLayer.clearLayers(); shapeLayer.clearLayers(); }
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
  name: 'Terreno orientativo (Terrarium: SRTM / EU-DEM, ~10–30 m)' };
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
/** Perfil del terreno a lo largo del eje. */
async function profileData(mat, a, b) {
  const len = b - a, step = len > 20000 ? 50 : len > 5000 ? 25 : 10;
  const pts = axisSamples(mat, a, b, step);
  const z = await elevations(pts);
  const ok = z.filter(v => v != null).length;
  if (ok < pts.length * 0.5) throw new Error('No se pudo descargar el terreno (sin conexión con el servicio de elevaciones)');
  // suavizado ligero (media móvil de 3) para quitar ruido del modelo
  const zs = z.map((v, i) => { const w = [z[i - 1], v, z[i + 1]].filter(x => x != null); return w.length ? w.reduce((s, x) => s + x, 0) / w.length : null; });
  pts.forEach((p, i) => (p.z = zs[i]));
  return pts.filter(p => p.z != null);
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
    <div id="pf-info" class="prof-info"><span class="spin"></span> Descargando el terreno…</div><div id="pf-chart" class="prof-chart"></div>`;
  $('#pf-close').onclick = closeProfile;
  $('#pf-go').onclick = () => openProfile($('#pf-mat').value, parsePK($('#pf-a').value), parsePK($('#pf-b').value));
  $('#pf-mat').onchange = () => openProfile($('#pf-mat').value);
  $('#pf-thr').onchange = e => { LS.set('dph-thr', +e.target.value); profState && drawProfile(); };
  $('#pf-csv').onclick = () => {
    if (!profState) return;
    download(`perfil_${mat}_${fmtPK(a)}-${fmtPK(b)}.csv`.replace(/\+/g, '_'),
      '﻿PK;PK (m);Cota (m);X UTM29;Y UTM29\n' + profState.pts.map(p => { const u = UTM.fwd(p.lat, p.lng, 29);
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
    ${st.steep.length} tramo${st.steep.length === 1 ? '' : 's'} &gt; ${fmtN(thr, 1)} % <span class="muted">· ${esc(TERRAIN_SRC.name)}</span>`;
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

async function openPlanos(mat, a, b, withProfile) {
  await D.ready(); await Promise.all(['ppkk', 'nucleos', 'municipios'].map(n => load(n).catch(() => null)));
  mat = mat || mats()[0];
  const end = roadEnd(mat);
  a = isNaN(a) || a == null ? 0 : a; b = isNaN(b) || b == null ? end : Math.min(b, end);
  clearTools('planos');
  if (withProfile) PL.profile = true;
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
  g += `<text x="${x + w - 2}" y="${y + 4.5}" text-anchor="end" class="pf-t">Perfil longitudinal · H 1:${fmtN(Math.round((b - a) * 1000 / cw / 100) * 100)} · V 1:${fmtN(Math.max(100, Math.round((z1 - z0) * 1000 / ch / 50) * 50))}</text>`;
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
// Catálogo de partidas (precios de EJEMPLO: sustituir por la base de precios de la Diputación)
const BASE_CAT = [
  { c: 'FRE04', u: 'm2', d: 'Fresado de firme de mezcla bituminosa, hasta 4 cm de espesor', q: 'S', p: 1.85, on: true },
  { c: 'RAD01', u: 't', d: 'Riego de adherencia con emulsión C60B3 ADH', q: 'S*dot/1000000', dot: 500, p: 410, on: true, par: 'dot', parL: 'Dotación (g/m²)' },
  { c: 'MBC16', u: 't', d: 'Mezcla bituminosa AC16 surf 50/70 S, árido porfídico', q: 'S*esp/100*dens', esp: 4, dens: 2.40, p: 58.5, on: true, par: 'esp', parL: 'Espesor (cm)' },
  { c: 'MBC22', u: 't', d: 'Mezcla bituminosa AC22 bin 50/70 S (capa intermedia)', q: 'S*esp/100*dens', esp: 6, dens: 2.40, p: 52.0, on: false, par: 'esp', parL: 'Espesor (cm)' },
  { c: 'TSD01', u: 'm2', d: 'Tratamiento superficial doble con emulsión', q: 'S', p: 2.95, on: false },
  { c: 'MV10', u: 'm', d: 'Marca vial longitudinal continua/discontinua 10 cm (eje)', q: 'L', p: 0.42, on: true },
  { c: 'MV15', u: 'm', d: 'Marca vial longitudinal 15 cm (bordes)', q: 'L*2', p: 0.55, on: true },
  { c: 'CUN01', u: 'm', d: 'Limpieza y reperfilado de cuneta de tierra', q: 'L*2', p: 1.20, on: false },
  { c: 'BRM01', u: 'm2', d: 'Recrecido de berma con zahorra artificial (0,5 m por margen)', q: 'L*2*0.5', p: 4.60, on: false },
  { c: 'SEG01', u: 'ud', d: 'Seguridad y salud (estimación 1 %)', q: 'PEM*0.01', p: 1, on: true, pct: true }
];
let CAT = LS.get('dph-cat', null) || BASE_CAT.map(x => ({ ...x }));
const GG = 13, BI = 6, IVA = 21;
let medState = null;


async function openMedicion(mat, a, b) {
  await D.ready(); await Promise.all(['anchura', 'pavimento', 'trafico', 'limitaciones'].map(n => load(n).catch(() => null)));
  mat = mat || mats()[0];
  const end = roadEnd(mat);
  if (a == null || isNaN(a)) a = 0;
  if (b == null || isNaN(b)) b = Math.min(end, a + 1000);
  if (a > b) [a, b] = [b, a];
  clearTools('med');
  medState = { mat, a, b, wmode: LS.get('dph-wmode', 'inv'), wfix: LS.get('dph-wfix', 6) };
  renderMedicion(true);
}
function medCompute() {
  const { mat, a, b, wmode, wfix } = medState, Lm = b - a;
  const anch = breakdown('anchura', 'v', mat, a, b), pav = breakdown('pavimento', 'v', mat, a, b);
  const known = Object.values(anch).reduce((s, v) => s + v, 0);
  if (Lm - known > 1) anch['sin dato'] = (anch['sin dato'] || 0) + (Lm - known);
  const S = wmode === 'fix' ? Lm * wfix : Object.entries(anch).reduce((s, [k, m]) => s + m * (WIDTHS[k] ?? 6), 0);
  const ctx = { L: Lm, S };
  const rows = CAT.filter(x => x.on && !x.pct).map(x => ({ ...x, med: evalQ(x, ctx) }));
  let pem = rows.reduce((s, r) => s + r.med * r.p, 0);
  CAT.filter(x => x.on && x.pct).forEach(x => { const r = { ...x, med: 1, p: Math.round(evalQ(x, { ...ctx, PEM: pem }) * 100) / 100 }; rows.push(r); });
  pem = rows.reduce((s, r) => s + r.med * r.p, 0);
  return { Lm, S, wm: S / (Lm || 1), anch, pav, rows, pem, gg: pem * GG / 100, bi: pem * BI / 100 };
}
function evalQ(x, ctx) {
  const v = { ...ctx, esp: +x.esp || 0, dens: +x.dens || 0, dot: +x.dot || 0 };
  // fórmulas sencillas y controladas (sin eval libre)
  return Function('L', 'S', 'esp', 'dens', 'dot', 'PEM', `return (${x.q.replace(/[^LSPEMespdnot0-9.*/+\-() ]/g, '')});`)(v.L, v.S, v.esp, v.dens, v.dot, v.PEM || 0);
}
function renderMedicion(zoom) {
  const st = medState, r = medCompute(), tot = r.pem + r.gg + r.bi, iva = tot * IVA / 100;
  medLayer.clearLayers();
  axisParts(st.mat, st.a, st.b).forEach(p => L.polyline(p.coords.map(c => [c[1], c[0]]), { color: 'rgba(31,111,235,.45)', weight: 16, interactive: false }).addTo(medLayer));
  if (zoom) { const bb = L.latLngBounds(axisParts(st.mat, st.a, st.b).flatMap(p => p.coords.map(c => [c[1], c[0]])));
    bb.isValid() && map.fitBounds(bb, D.isMobile() ? { padding: [30, 30] } : { paddingTopLeft: [420, 80], paddingBottomRight: [80, 40] }); }
  [[st.a, 'Inicio'], [st.b, 'Fin']].forEach(([pk, t]) => { const ll = axisPoint(st.mat, pk); if (ll) L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'lbl-ico', iconSize: [0, 0], html: `<span class="med-pk">${t} · PK ${fmtPK(pk)}</span>` }) }).addTo(medLayer); });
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
      <label class="ov"><input type="radio" name="md-w" value="inv" ${st.wmode === 'inv' ? 'checked' : ''}><span>Según inventario: &lt;5 m → <input class="mini" data-w="<5" value="${WIDTHS['<5']}">, 5–7 → <input class="mini" data-w="5-7" value="${WIDTHS['5-7']}">, &gt;7 → <input class="mini" data-w=">7" value="${WIDTHS['>7']}"> m</span></label>
      <label class="ov"><input type="radio" name="md-w" value="fix" ${st.wmode === 'fix' ? 'checked' : ''}><span>Anchura fija medida: <input class="mini" id="md-wfix" value="${st.wfix}"> m</span></label></div>
    <div class="sec"><h4>Inventario del tramo</h4>${bar(r.anch, 'anch')}${bar(r.pav, 'pav')}</div>
    <div class="sec"><h4>Partidas</h4>
      <div class="md-wrap"><table class="md-t"><thead><tr><th></th><th>Código</th><th>Descripción</th><th>Medición</th><th>Precio</th><th>Importe</th></tr></thead><tbody>
      ${CAT.map((x, i) => { const row = r.rows.find(y => y.c === x.c);
        return `<tr class="${x.on ? '' : 'off'}"><td><input type="checkbox" data-on="${i}" ${x.on ? 'checked' : ''}></td><td>${esc(x.c)}</td>
          <td>${esc(x.d)}${x.par ? `<br><small>${esc(x.parL)}: <input class="mini" data-par="${i}" value="${x[x.par]}"></small>` : ''}</td>
          <td class="n">${row ? fmtN(row.med, x.u === 't' ? 2 : 0) + ' ' + esc(x.u.replace('m2', 'm²')) : ''}</td><td class="n"><input class="mini n" data-p="${i}" value="${x.pct ? '—' : String(x.p).replace('.', ',')}" ${x.pct ? 'disabled' : ''}></td>
          <td class="n">${row ? fmtN(row.med * row.p, 2) : ''}</td></tr>`; }).join('')}
      </tbody><tfoot>
        <tr><td colspan="5">Presupuesto de ejecución material (PEM)</td><td class="n"><b>${fmtN(r.pem, 2)} €</b></td></tr>
        <tr><td colspan="5">Gastos generales ${GG} % + beneficio industrial ${BI} %</td><td class="n">${fmtN(r.gg + r.bi, 2)} €</td></tr>
        <tr><td colspan="5">IVA ${IVA} %</td><td class="n">${fmtN(iva, 2)} €</td></tr>
        <tr class="tot"><td colspan="5">Presupuesto base de licitación</td><td class="n">${fmtN(tot + iva, 2)} €</td></tr>
      </tfoot></table></div>
      <p class="lg-note">Precios de ejemplo: edítalos (se recuerdan en este navegador) o carga la base de precios de la Diputación. <a href="#" id="md-reset">Restaurar catálogo</a></p></div>
    <div class="actions"><button class="btn primary" id="md-bc3">Exportar BC3 (Presto)</button><button class="btn" id="md-csv">Excel (CSV)</button><button class="btn" id="md-print">Imprimir</button></div>`);
  const re = () => { LS.set('dph-cat', CAT); renderMedicion(); };
  $('#md-mat').onchange = e => { medState.mat = e.target.value; medState.a = 0; medState.b = roadEnd(e.target.value); renderMedicion(true); };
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
  document.querySelectorAll('[data-w]').forEach(i => (i.onchange = e => { WIDTHS[e.target.dataset.w] = +e.target.value.replace(',', '.') || 6; LS.set('dph-widths', WIDTHS); renderMedicion(); }));
  $('#md-wfix').onchange = e => { medState.wfix = +e.target.value.replace(',', '.') || 6; LS.set('dph-wfix', medState.wfix); renderMedicion(); };
  document.querySelectorAll('[data-on]').forEach(c => (c.onchange = e => { CAT[+e.target.dataset.on].on = e.target.checked; re(); }));
  document.querySelectorAll('[data-p]').forEach(c => (c.onchange = e => { CAT[+e.target.dataset.p].p = +e.target.value.replace(',', '.') || 0; re(); }));
  document.querySelectorAll('[data-par]').forEach(c => (c.onchange = e => { const x = CAT[+e.target.dataset.par]; x[x.par] = +e.target.value.replace(',', '.') || 0; re(); }));
  $('#md-reset').onclick = e => { e.preventDefault(); CAT = BASE_CAT.map(x => ({ ...x })); re(); };
  $('#md-csv').onclick = () => exportCSV(r);
  $('#md-bc3').onclick = () => exportBC3(r);
  $('#md-print').onclick = () => printMedicion(r);
}
const nES = (v, d = 2) => Number(v).toFixed(d).replace('.', ',');
function exportCSV(r) {
  const st = medState, rows = [['Código', 'Ud', 'Descripción', 'Medición', 'Precio (€)', 'Importe (€)']];
  r.rows.forEach(x => rows.push([x.c, x.u, x.d, nES(x.med, 3), nES(x.p), nES(x.med * x.p)]));
  rows.push([], ['', '', 'PEM', '', '', nES(r.pem)], ['', '', `GG ${GG} % + BI ${BI} %`, '', '', nES(r.gg + r.bi)], ['', '', `IVA ${IVA} %`, '', '', nES((r.pem + r.gg + r.bi) * IVA / 100)]);
  rows.unshift([`Medición ${st.mat} PK ${fmtPK(st.a)} a ${fmtPK(st.b)} · L = ${r.Lm} m · S = ${Math.round(r.S)} m²`], []);
  download(`medicion_${st.mat}_${fmtPK(st.a)}-${fmtPK(st.b)}.csv`.replace(/\+/g, '_'), '﻿' + rows.map(x => x.map(v => /[;"\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}
/** FIEBDC-3 (BC3) básico: un capítulo con sus partidas, precios y líneas de medición. */
function exportBC3(r) {
  const st = medState, d = new Date(), date = String(d.getDate()).padStart(2, '0') + String(d.getMonth() + 1).padStart(2, '0') + d.getFullYear();
  const clean = s => String(s).replace(/[|\\~]/g, ' ');
  const root = 'MED' + st.mat.replace(/\W/g, '') + '##', cap = '01#';
  const L1 = [`~V|DIPUTACION DE HUELVA|FIEBDC-3/2020|Visor Carreteras DPH||ANSI||2||||`, `~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|`,
    `~C|${root}||${clean(`Medición ${st.mat} PK ${fmtPK(st.a)} a ${fmtPK(st.b)}`)}|${r.pem.toFixed(2)}|${date}|0|`,
    `~D|${root}|${cap}\\1\\1\\|`, `~C|${cap}||${clean(`${st.mat} - ${roadInfo(st.mat).den || ''}`)}|${r.pem.toFixed(2)}|${date}|0|`,
    `~D|${cap}|${r.rows.map(x => `${clean(x.c)}\\1\\${x.med.toFixed(3)}\\`).join('')}|`];
  r.rows.forEach(x => {
    L1.push(`~C|${clean(x.c)}|${clean(x.u)}|${clean(x.d)}|${x.p.toFixed(2)}|${date}|0|`);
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
    <table><thead><tr><th>Código</th><th>Ud</th><th>Descripción</th><th>Medición</th><th>Precio</th><th>Importe</th></tr></thead><tbody>
    ${r.rows.map(x => `<tr><td>${esc(x.c)}</td><td>${esc(x.u)}</td><td>${esc(x.d)}</td><td class="n">${fmtN(x.med, 2)}</td><td class="n">${fmtN(x.p, 2)}</td><td class="n">${fmtN(x.med * x.p, 2)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td colspan="5">PEM</td><td class="n">${fmtN(r.pem, 2)} €</td></tr><tr><td colspan="5">GG ${GG} % + BI ${BI} %</td><td class="n">${fmtN(r.gg + r.bi, 2)} €</td></tr>
    <tr><td colspan="5">IVA ${IVA} %</td><td class="n">${fmtN(iva, 2)} €</td></tr><tr><td colspan="5"><b>Presupuesto base de licitación</b></td><td class="n"><b>${fmtN(tot + iva, 2)} €</b></td></tr></tfoot></table>
    <p class="doc-n">Medición calculada sobre el eje y el inventario de la red provincial. Presupuesto orientativo; precios según catálogo configurado.</p></div>`;
  printPages([html], 'A4', `Medición ${st.mat}`, true);
}

/* ================================================================
   4. Autorizaciones (zonas de protección, Ley 8/2001 de Carreteras de Andalucía)
   ================================================================ */
const ZDEF = { dp: 3, serv: 8, afec: 25, noed: 25, extra: 1.5 };
const Z = Object.assign({ ...ZDEF }, LS.get('dph-zonas', {}));
const ZONES = () => [
  { k: 'noed', l: 'Zona de no edificación', w: Z.noed, ref: 'calzada', c: '#f59f00' },
  { k: 'afec', l: 'Zona de afección', w: Z.afec, ref: 'expl', c: '#ffa8a8' },
  { k: 'serv', l: 'Zona de servidumbre legal', w: Z.serv, ref: 'expl', c: '#fa5252' },
  { k: 'dp', l: 'Zona de dominio público adyacente', w: Z.dp, ref: 'expl', c: '#c92a2a' }];

let authState = null;
function halfWidth(mat, pk) { const s = segAt('anchura', mat, pk); return (WIDTHS[s ? s.properties.v : 'sin dato'] ?? 6) / 2; }
function drawBands(mat, pkc) {
  bandLayer.clearLayers();
  const end = roadEnd(mat), a = Math.max(0, pkc - 1500), b = Math.min(end, pkc + 1500), hw = halfWidth(mat, pkc);
  const parts = axisParts(mat, a, b), lat = (axisPoint(mat, pkc) || map.getCenter()).lat;
  const mpp = () => 156543.03 * Math.cos(lat * DEG) / 2 ** map.getZoom();
  const items = [];
  // de fuera a dentro; no edificación se mide desde la calzada, el resto desde la explanación
  for (const zz of ZONES()) {
    const off = (zz.ref === 'calzada' ? hw : hw + Z.extra) + zz.w;
    parts.forEach(p => items.push([L.polyline(p.coords.map(c => [c[1], c[0]]), { color: zz.c, opacity: zz.k === 'noed' ? 0.25 : 0.38, lineCap: 'butt', lineJoin: 'round', interactive: false }), off, zz.k === 'noed']));
  }
  parts.forEach(p => items.push([L.polyline(p.coords.map(c => [c[1], c[0]]), { color: '#495057', opacity: 0.55, lineCap: 'butt', interactive: false }), hw + Z.extra, false]));
  const style = () => items.forEach(([l, off, dash]) => l.setStyle({ weight: Math.max(2, 2 * off / mpp()), dashArray: null }));
  items.forEach(([l]) => l.addTo(bandLayer)); style();
  bandLayer._style = style;
}
map.on('zoomend', () => bandLayer._style && bandLayer.getLayers().length && bandLayer._style());
function zoneOf(dExpl, dCalz) {
  const out = [];
  if (dExpl < 0) out.push('Explanación de la carretera (calzada, arcén, cuneta o talud)');
  else if (dExpl <= Z.dp) out.push('Zona de dominio público adyacente');
  else if (dExpl <= Z.serv) out.push('Zona de servidumbre legal');
  else if (dExpl <= Z.afec) out.push('Zona de afección');
  if (dCalz <= Z.noed) out.push('Zona de no edificación');
  return out.length ? out : ['Fuera de las zonas de protección'];
}
function openAutorizacion(ll) {
  clearTools('auth');
  authState = authState || { pts: [], exp: '', sol: '', tipo: 'Acceso a finca' };
  if (ll) { authState.pts = [ll]; analyse(); } else renderAuth();
}
function analyse() {
  const st = authState; if (!st.pts.length) return renderAuth();
  // punto más desfavorable (más cerca de la carretera) y más alejado
  const samples = [];
  st.pts.forEach((p, i) => { samples.push(p); const q = st.pts[(i + 1) % st.pts.length]; if (st.pts.length > 2 || (st.pts.length === 2 && i === 0))
    for (let t = 0.1; t < 1; t += 0.1) samples.push(L.latLng(p.lat + (q.lat - p.lat) * t, p.lng + (q.lng - p.lng) * t)); });
  let near = null, far = null;
  samples.forEach(s => { const n = nearest(s); if (!near || n.d < near.d) near = { ...n, p: s }; if (!far || n.d > far.d) far = { ...n, p: s }; });
  const hw = halfWidth(near.mat, near.pk);
  st.res = { near, far, hw, dCalz: near.d - hw, dExpl: near.d - hw - Z.extra, dCalzFar: far.d - hw, dExplFar: far.d - hw - Z.extra };
  drawBands(near.mat, near.pk);
  renderAuth();
}

function renderAuth() {
  const st = authState, r = st.res;
  shapeLayer.clearLayers();
  if (st.pts.length > 2) L.polygon(st.pts, { color: '#5f3dc4', weight: 2, fillOpacity: 0.15, interactive: false }).addTo(shapeLayer);
  else if (st.pts.length === 2) L.polyline(st.pts, { color: '#5f3dc4', weight: 3, interactive: false }).addTo(shapeLayer);
  st.pts.forEach(p => L.circleMarker(p, { radius: 5, color: '#fff', weight: 2, fillColor: '#5f3dc4', fillOpacity: 1, interactive: false }).addTo(shapeLayer));
  if (r) L.polyline([r.near.p, r.near.at], { color: '#5f3dc4', weight: 2, dashArray: '5 4', interactive: false }).addTo(shapeLayer);
  const zones = r ? zoneOf(r.dExpl, r.dCalz) : [], zonesFar = r ? zoneOf(r.dExplFar, r.dCalzFar) : [];
  const affected = r && !(zones.length === 1 && zones[0].startsWith('Fuera'));
  openPanel(`<div class="ph"><div><h3>Autorización · zonas de protección</h3><p>Ley 8/2001 de Carreteras de Andalucía · red provincial</p></div></div>
    <form id="au-form" class="ed-form">
      <div class="ef-row"><label class="ef"><span>Nº de expediente</span><input id="au-exp" value="${esc(st.exp)}" placeholder="2026/154"></label>
      <label class="ef"><span>Tipo de actuación</span><select id="au-tipo">${['Acceso a finca', 'Vallado o cerramiento', 'Edificación', 'Cruce o paralelismo de servicios', 'Cartel o publicidad', 'Plantación o tala', 'Otras obras'].map(t => `<option ${t === st.tipo ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
      <label class="ef"><span>Solicitante</span><input id="au-sol" value="${esc(st.sol)}"></label>
      <div class="actions" style="margin-top:0"><button class="btn" type="button" id="au-pt">Situar punto</button><button class="btn" type="button" id="au-poly">Dibujar actuación / parcela</button></div>
    </form>
    ${r ? `<div class="sec"><h4>Situación</h4><dl class="kv">
      <dt>Carretera</dt><dd><b>${esc(r.near.mat)}</b> · PK ${fmtPK(r.near.pk)} · margen ${esc(r.near.side || '—')}</dd>
      <dt>Distancia al eje</dt><dd>${fmt2(r.near.d)} m${st.pts.length > 1 ? ` (punto más cercano) · ${fmt2(r.far.d)} m (más lejano)` : ''}</dd>
      <dt>A la arista de calzada</dt><dd>${fmt2(r.dCalz)} m</dd>
      <dt>A la arista de explanación</dt><dd>${fmt2(r.dExpl)} m <span class="muted">(estimada)</span></dd></dl></div>
    <div class="sec"><h4>Resultado</h4><ul class="list">${zones.map(z => `<li class="${affected ? 'hit' : ''}"><span>${esc(z)}</span></li>`).join('')}
      ${st.pts.length > 1 && zonesFar.join() !== zones.join() ? `<li><span class="muted">Parte más alejada: ${esc(zonesFar.join(' · '))}</span></li>` : ''}</ul>
      <p class="lg-note">${affected ? 'La actuación se sitúa en zona de protección de la carretera: requiere autorización previa de la Diputación como titular.' : 'La actuación queda fuera de las zonas de protección de la carretera.'}</p></div>` :
      '<p class="muted">Sitúa un punto o dibuja la actuación en el mapa.</p>'}
    <details class="sec"><summary><b>Anchos de las zonas</b> <span class="muted">(editables)</span></summary>
      <div class="ef-row" style="margin-top:8px"><label class="ef"><span>Dominio público hasta (m)</span><input class="zw" data-z="dp" value="${Z.dp}"></label><label class="ef"><span>Servidumbre hasta (m)</span><input class="zw" data-z="serv" value="${Z.serv}"></label></div>
      <div class="ef-row"><label class="ef"><span>Afección hasta (m)</span><input class="zw" data-z="afec" value="${Z.afec}"></label><label class="ef"><span>No edificación hasta (m)</span><input class="zw" data-z="noed" value="${Z.noed}"></label></div>
      <label class="ef"><span>De la arista de calzada a la de explanación (m)</span><input class="zw" data-z="extra" value="${Z.extra}"></label>
      <p class="lg-note">Dominio público, servidumbre y afección se miden desde la arista exterior de la explanación. La no edificación se mide desde la arista exterior de la calzada. La semianchura de la calzada sale del inventario de anchura. Valores por defecto para carreteras convencionales de la red provincial: compruébalos con el servicio jurídico. <a href="#" id="au-def">Restaurar</a></p>
    </details>
    <div class="sec"><h4>Leyenda</h4>${ZONES().slice().reverse().map(z => `<div class="lg"><span class="sw" style="background:${z.c};height:10px;opacity:.8"></span>${z.l} · ${z.w} m</div>`).join('')}</div>
    <div class="actions"><button class="btn primary" id="au-print" ${r ? '' : 'disabled'}>Generar informe</button><button class="btn" id="au-clear">Limpiar</button></div>`);
  const keep = () => Object.assign(st, { exp: $('#au-exp').value, sol: $('#au-sol').value, tipo: $('#au-tipo').value });
  ['au-exp', 'au-sol', 'au-tipo'].forEach(id => $('#' + id).addEventListener('change', keep));
  $('#au-pt').onclick = () => { keep(); pick('Pulsa la situación de la actuación', ll => { pickEnd(); if (ll) { st.pts = [ll]; analyse(); } else renderAuth(); }); };
  $('#au-poly').onclick = () => {
    keep(); const pts = [];
    pick('Pulsa los vértices; pulsa de nuevo el primero (o Terminar) para cerrar', ll => {
      if (!ll) { if (pts.length >= 2) { st.pts = pts; analyse(); } else renderAuth(); return; }
      if (pts.length > 2 && map.latLngToContainerPoint(ll).distanceTo(map.latLngToContainerPoint(pts[0])) < 14) { pickEnd(); st.pts = pts; analyse(); return; }
      pts.push(ll); shapeLayer.clearLayers();
      L.polyline(pts, { color: '#5f3dc4', weight: 2, dashArray: '5 4', interactive: false }).addTo(shapeLayer);
      pts.forEach(p => L.circleMarker(p, { radius: 4, color: '#fff', weight: 2, fillColor: '#5f3dc4', fillOpacity: 1, interactive: false }).addTo(shapeLayer));
    });
    $('#pick-cancel').textContent = 'Terminar';
  };
  document.querySelectorAll('.zw').forEach(i => (i.onchange = e => { Z[e.target.dataset.z] = +e.target.value.replace(',', '.') || 0; LS.set('dph-zonas', Z); st.pts.length ? analyse() : renderAuth(); }));
  $('#au-def').onclick = e => { e.preventDefault(); Object.assign(Z, ZDEF); LS.set('dph-zonas', Z); st.pts.length ? analyse() : renderAuth(); };
  $('#au-clear').onclick = () => { authState = null; bandLayer.clearLayers(); shapeLayer.clearLayers(); openAutorizacion(); };
  $('#au-print').onclick = () => { keep(); printAuth(); };
}
function printAuth() {
  const st = authState, r = st.res; if (!r) return;
  const zones = zoneOf(r.dExpl, r.dCalz), affected = !(zones.length === 1 && zones[0].startsWith('Fuera'));
  // plano de situación vectorial a 1:1000 sobre ortofoto, centrado en la actuación
  const c = UTM.fwd(r.near.p.lat, r.near.p.lng, 29), o = { scale: 1000, base: 'pnoa', pk: true, context: true };
  const mmW = 180, mmH = 120, s = { cx: c.x, cy: c.y, ang: 0 };
  const extra = (T, k) => {
    let g = ''; const hw = r.hw;
    const parts = axisParts(r.near.mat, Math.max(0, r.near.pk - 400), Math.min(roadEnd(r.near.mat), r.near.pk + 400));
    for (const zz of ZONES()) {
      const off = (zz.ref === 'calzada' ? hw : hw + Z.extra) + zz.w;
      parts.forEach(p => (g += `<path d="${pathMM(p.coords, T)}" style="fill:none;stroke:${zz.c};stroke-opacity:${zz.k === 'noed' ? .25 : .4};stroke-width:${(2 * off * k).toFixed(2)};stroke-linejoin:round"/>`));
    }
    const P = st.pts.map(p => T(...utmOf([p.lng, p.lat])));
    if (P.length > 2) g += `<path d="M${P.map(q => q.map(v => v.toFixed(2)).join(' ')).join('L')}Z" style="fill:rgba(95,61,196,.2);stroke:#5f3dc4;stroke-width:.6"/>`;
    else P.forEach(q => (g += `<circle cx="${q[0].toFixed(2)}" cy="${q[1].toFixed(2)}" r="1.6" style="fill:#5f3dc4;stroke:#fff;stroke-width:.5"/>`));
    return g;
  };
  const clip = 'ca' + Date.now();
  const plan = `<svg width="${mmW}mm" height="${mmH}mm" viewBox="0 0 ${mmW} ${mmH}" class="sheet-svg"><defs><clipPath id="${clip}"><rect width="${mmW}" height="${mmH}"/></clipPath></defs>
    <g clip-path="url(#${clip})"><rect width="${mmW}" height="${mmH}" class="sh-bg"/>${mapContent(s, o, r.near.mat, mmW, mmH, extra)}</g>
    <rect width="${mmW}" height="${mmH}" class="sh-fr"/>${northArrow(mmW - 10, 11, 0)}<rect x="4" y="${mmH - 9}" width="70" height="7" class="sb-bg"/>${scaleBar(8, mmH - 4, 1000)}</svg>`;
  const html = `<div class="doc"><div class="doc-h"><img src="img/escudo.png" alt=""><div><b>Diputación Provincial de Huelva</b><br>Informe sobre zonas de protección de carreteras</div><div class="doc-d">${today()}</div></div>
    <h1>Expediente ${esc(st.exp || 's/n')} · ${esc(st.tipo)}</h1>
    <table class="kv2"><tr><td>Solicitante</td><td>${esc(st.sol || '—')}</td></tr><tr><td>Carretera</td><td>${esc(r.near.mat)} · ${esc(roadInfo(r.near.mat).den || '')}</td></tr>
    <tr><td>Situación</td><td>PK ${fmtPK(r.near.pk)} · margen ${esc(r.near.side || '—')}</td></tr>
    <tr><td>Coordenadas (ETRS89 UTM 29N)</td><td>X ${fmtN(c.x, 1)} · Y ${fmtN(c.y, 1)}</td></tr>
    <tr><td>Distancia mínima al eje</td><td>${fmt2(r.near.d)} m · a la arista de calzada ${fmt2(r.dCalz)} m · a la arista de explanación ${fmt2(r.dExpl)} m (estimada)</td></tr>
    <tr><td>Zonas afectadas</td><td><b>${esc(zones.join(' · '))}</b></td></tr></table>
    ${plan}
    <p class="doc-n">Zonas consideradas: dominio público adyacente ${Z.dp} m, servidumbre legal ${Z.serv} m y afección ${Z.afec} m desde la arista exterior de la explanación; no edificación ${Z.noed} m desde la arista exterior de la calzada (Ley 8/2001, de Carreteras de Andalucía). La arista de explanación se ha estimado a partir del inventario (${fmt2(r.hw * 2)} m de calzada + ${fmt2(Z.extra)} m); debe comprobarse en campo.</p>
    <p>${affected ? 'La actuación se sitúa en zona de protección de la carretera, por lo que requiere autorización previa de la Diputación Provincial de Huelva como titular de la vía, con las condiciones que se establezcan.' : 'La actuación se sitúa fuera de las zonas de protección de la carretera.'}</p>
    <div class="doc-sig">El técnico,<br><br><br>Fdo.: ____________________</div></div>`;
  printPages([html], 'A4', `Informe ${st.exp || ''}`, true);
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
      <button class="tool" data-tool="autorizacion"><b>Autorizaciones</b><span>Zonas de protección y afección de una actuación</span></button>
    </div>`);
}
$('#b-tools').onclick = menu;
document.addEventListener('click', e => {
  const b = e.target.closest('[data-tool]'); if (!b) return;
  const t = b.dataset.tool, mat = b.dataset.mat, pk = b.dataset.pk ? +b.dataset.pk : NaN;
  if (t === 'planos') openPlanos(mat);
  else if (t === 'perfil') openProfile(mat);
  else if (t === 'medicion') openMedicion(mat, isNaN(pk) ? undefined : Math.max(0, pk - 500), isNaN(pk) ? undefined : pk + 500);
  else if (t === 'autorizacion') openAutorizacion(b.dataset.lat ? L.latLng(+b.dataset.lat, +b.dataset.lng) : null);
});
// limpiar capas de herramientas al cerrar el panel
$('#panel-close').addEventListener('click', () => { frameLayer.clearLayers(); medLayer.clearLayers(); bandLayer.clearLayers(); shapeLayer.clearLayers(); if (pickCb) pickEnd(); });

window.DPH_TOOLS = { openPlanos, openProfile, openMedicion, openAutorizacion, computeSheets, profileData };
})();
