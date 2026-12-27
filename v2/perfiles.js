/* Perfiles: una sola herramienta con tres pestañas (longitudinal, transversal y línea libre) y el mismo gráfico para todas.
 * Fuente automática: LiDAR ya calculado en las secciones; donde no hay, los MDT del IGN. En «Opciones avanzadas» se puede cargar
 * una nube de puntos propia (LAS/LAZ/XYZ) o una malla ASC, que se leen en el equipo sin subirlas. */
(() => {
'use strict';
const D = window.DPH, T = window.DPH_TOOLS;
if (!D || !T) return;
const { $, esc, fmtPK, fmtN, toast, map, UTM, DATA, load, openPanel, highlight } = D;
const REDIAM = 'https://portalrediam.cica.es/descargas/index.php/s/mxHMWXyHfrCxyNK?dir=/01_CARACTERIZACION_TERRITORIO/03_SENSORES_AEREOTRANSPORTADOS/03_LIDAR/01_PROYECTOS_REGIONALES/2020-21_AND_PNOA_LIDAR_V226_laz/InfGeografica/InfVectorial/ETRS89_30/LAZ_2x2km';
const layer = T.medLayer; // compartida: las demás herramientas la limpian al abrirse
let st = null, W = null, seq = 0, hov = null;
const num = (v, d) => { const n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? d : n; };
const SRC = { auto: 'Automática (la mejor disponible)', nube: 'Mi nube de puntos o malla (LAS, LAZ, XYZ, ASC)', mdt02: 'MDT02 del IGN (malla de 2 m)', mdt05: 'MDT05 del IGN (malla de 5 m)' };
const TABS = { long: 'Longitudinal', trans: 'Transversal', libre: 'Línea libre' };

async function open(o = {}) {
  await D.ready();
  T.clearTools(); T.frameLayer.clearLayers();
  st = Object.assign({ tab: 'long', src: 'auto', half: 16, cor: 1, step: 0.5, cls: 'suelo', ex: 'auto', crs: '', thr: 7, libre: 'draw', draw: [], txt: '', files: null, loaded: null, pk: 0 }, st || {}, { tab: o.tab || 'long', adv: false });
  const mat = o.mat || st.mat || T.mats()[0], end = T.roadEnd(mat), same = mat === st.mat;
  st.mat = mat; st.src = 'auto'; st.half = 16; // el fichero cargado se conserva en «Opciones avanzadas»
  if (o.pk != null) st.pk = o.pk; else if (!same) st.pk = 0;
  if (o.tab === 'long' || !same || st.a == null) { st.a = o.a == null || isNaN(o.a) ? 0 : Math.max(0, o.a); st.b = o.b == null || isNaN(o.b) ? end : Math.min(end, o.b); }
  update(true);
}
/** Alineación actual: vértices { lat, lng } */
function line() {
  if (st.tab === 'long') return T.axisParts(st.mat, st.a, st.b).flatMap(p => p.coords.map(c => ({ lat: c[1], lng: c[0] }))).filter((p, i, A) => !i || p.lat !== A[i - 1].lat || p.lng !== A[i - 1].lng);
  if (st.tab === 'trans') {
    const c = T.axisPoint(st.mat, st.pk), a = T.axisPoint(st.mat, st.pk - 4) || c, b = T.axisPoint(st.mat, st.pk + 4) || c; if (!c) return [];
    const C = UTM.fwd(c.lat, c.lng, 29), A = UTM.fwd(a.lat, a.lng, 29), B = UTM.fwd(b.lat, b.lng, 29), l = Math.hypot(B.x - A.x, B.y - A.y); if (!l) return [];
    const nx = -(B.y - A.y) / l, ny = (B.x - A.x) / l; // de izquierda a derecha, en el sentido de los PK
    return [1, -1].map(s => { const q = UTM.inv(C.x + s * nx * st.half, C.y + s * ny * st.half, 29); return { lat: q.lat, lng: q.lng }; });
  }
  if (st.libre === 'draw') return st.draw;
  return st.txt.split(/\n/).map(l => { l = l.trim(); if (!l) return null;
    const v = (/[;\t]/.test(l) || /\d\s+-?\d/.test(l) ? l.replace(/,(?=\d)/g, '.').split(/[;\t\s]+/) : l.split(',')).map(x => parseFloat(x)).filter(x => !isNaN(x)); if (v.length < 2) return null;
    if (Math.abs(v[0]) <= 90 && Math.abs(v[1]) <= 180) return { lat: v[0], lng: v[1] };
    const q = UTM.inv(v[0], v[1], 29); return { lat: q.lat, lng: q.lng }; }).filter(Boolean);
}
const xyOf = (ln, zone) => ln.map(p => { const u = UTM.fwd(p.lat, p.lng, zone); return [u.x, u.y]; });
const lenOf = c => c.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - c[i][0], p[1] - c[i][1]), 0);
/** Punto de la alineación a s metros del origen (UTM 29). */
function at(c, s) {
  for (let i = 1; i < c.length; i++) { const l = Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]); if (s <= l || i === c.length - 1) { const t = l ? Math.min(1, s / l) : 0; return [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * t, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t]; } s -= l; }
  return c[0];
}
/** UTM 29 de un punto del perfil: su posición propia, si la trae, o la de la alineación. */
const xy = (r, p) => { if (p.lat != null) { const u = UTM.fwd(p.lat, p.lng, 29); return [u.x, u.y]; } return at(r.c29, p.s); };
function drawLine(zoom) {
  layer.clearLayers(); hov = null; highlight(st.tab === 'trans' ? T.segs(st.mat) : null);
  const ln = line(); if (!ln.length) return;
  const ll = ln.map(p => [p.lat, p.lng]);
  L.polyline(ll, { color: '#fff', weight: 7, opacity: .8, interactive: false }).addTo(layer); L.polyline(ll, { color: '#d6336c', weight: 3.5, interactive: false }).addTo(layer);
  L.circleMarker(ll[0], { radius: 6, color: '#d6336c', weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(layer);
  if (ll.length < 2) return;
  const bb = L.latLngBounds(ll), pad = D.isMobile() ? { paddingTopLeft: [30, 120], paddingBottomRight: [30, innerHeight * 0.55], maxZoom: 18 } : { paddingTopLeft: [620, 60], paddingBottomRight: [80, 60], maxZoom: 18 };
  if (zoom) map.fitBounds(bb, pad); else if (st.tab === 'trans' && !map.getBounds().pad(-0.1).contains(bb.getCenter())) map.panTo(bb.getCenter());
}
function sheets(ln) { // hojas de 2×2 km (UTM 30, esquina noroeste en km), como las nombra la REDIAM
  const c = xyOf(ln, 30), S = new Set(), L0 = lenOf(c); for (let s = 0; s <= L0; s += Math.min(200, L0 / 2 || 1)) { const p = at(c, s); S.add(`${Math.floor(p[0] / 2000) * 2}-${Math.floor(p[1] / 2000) * 2 + 2}`); if (!L0) break; }
  return [...S];
}

const opts = (o, v) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === String(v) ? 'selected' : ''}>${l}</option>`).join('');
/** Redibuja la herramienta y recalcula. */
function update(zoom) { render(); drawLine(zoom); go(); }
function render() {
  const ln = line(), hs = ln.length > 1 && st.src === 'nube' ? sheets(ln) : [], de = n => String(n).replace('.', ',');
  const html = `<div id="pr-root"><div class="ph"><div><h3>Perfiles</h3><p>${st.tab === 'libre' ? 'Terreno por cualquier línea' : esc(st.mat + ' · ' + (T.roadInfo(st.mat).den || ''))}</p></div></div>
    <div class="seg pl-tabs" role="tablist">${Object.entries(TABS).map(([k, l]) => `<button type="button" role="tab" id="pr-t-${k}" data-tab="${k}" aria-selected="${k === st.tab}">${l}</button>`).join('')}</div>
    <form class="ed-form" onsubmit="return false">
      ${st.tab !== 'libre' ? `<div class="ef-row"><label class="ef"><span>Carretera</span><select id="pr-mat">${T.matOptions(st.mat)}</select></label></div>` : ''}
      ${st.tab === 'long' ? `<div class="ef-row"><label class="ef"><span>Desde PK</span><input id="pr-a" value="${fmtPK(st.a)}"></label><label class="ef"><span>Hasta PK</span><input id="pr-b" value="${fmtPK(st.b)}"></label></div>` : ''}
      ${st.tab === 'trans' ? `<div class="pl-nav"><button type="button" class="btn" id="pr-prev" aria-label="Sección anterior" title="20 m atrás">◀</button><label class="ef"><span>PK</span><input id="pr-pk" value="${fmtPK(st.pk)}"></label><button type="button" class="btn" id="pr-next" aria-label="Sección siguiente" title="20 m adelante">▶</button></div>` : ''}
      ${st.tab === 'libre' ? `<div class="seg">${[['draw', 'Dibujar'], ['txt', 'Coordenadas']].map(([k, l]) => `<button type="button" data-libre="${k}" aria-pressed="${k === st.libre}">${l}</button>`).join('')}</div>
        ${st.libre === 'draw' ? `<div class="actions" style="margin:0"><button class="btn${ln.length < 2 ? ' primary' : ''}" type="button" id="pr-draw">${ln.length > 1 ? 'Volver a dibujar' : 'Dibujar la línea en el mapa'}</button></div>`
          : `<label class="ef"><span>Un vértice por línea: X Y (ETRS89 UTM 29N) o lat, lng</span><textarea id="pr-txt" placeholder="684622,50 4131487,20&#10;684700,00 4131530,00">${esc(st.txt)}</textarea></label>`}` : ''}
    </form>
    <div id="pr-out"></div>
    <details class="pl-adv" id="pr-adv" ${st.adv || st.src !== 'auto' ? 'open' : ''} style="margin-top:14px"><summary>Opciones avanzadas: fuente de las cotas y nube de puntos propia</summary>
      <form class="ed-form" onsubmit="return false">
      <label class="ef"><span>Fuente de las cotas</span><select id="pr-src">${opts(SRC, st.src)}</select></label>
      ${st.tab === 'trans' ? `<label class="ef"><span>Metros a cada lado del eje</span><input id="pr-half" inputmode="decimal" value="${de(st.half)}"></label>` : ''}
      ${st.src === 'nube' ? `<label class="pl-file"><input type="file" id="pr-file" multiple accept=".las,.laz,.xyz,.txt,.csv,.pts,.asc"><b>${st.files ? esc(st.files.map(f => f.name).join(', ')) : 'Elegir fichero'}</b><br><span class="muted">Se lee en tu equipo, no se sube a ningún sitio</span><div class="pl-bar" id="pl-bar" hidden><i></i></div></label>
        ${hs.length ? `<details class="muted" style="font-size:12.5px"><summary>¿No tienes nube? Descarga el LiDAR 2020-21 de Andalucía</summary>Hoja${hs.length > 1 ? 's' : ''} que necesitas: <b>${hs.slice(0, 8).join(', ')}${hs.length > 8 ? '…' : ''}</b> (esquina noroeste en km, UTM 30). Entra en la <a href="${REDIAM}" target="_blank" rel="noopener">descarga de la REDIAM</a> y busca ese número en el nombre del fichero, en NW o SUR. Son ficheros LAZ de unos 10 a 80 MB.</details>` : ''}
        <div class="ef-row"><label class="ef"><span>Puntos</span><select id="pr-cls">${opts({ suelo: 'Solo suelo (clase 2)', todas: 'Todas las clases' }, st.cls)}</select></label><label class="ef"><span>Huso del fichero</span><select id="pr-crs">${opts({ '': 'Automático', 29: 'UTM 29', 30: 'UTM 30' }, st.crs)}</select></label></div>
        <div class="ef-row"><label class="ef"><span>Franja a cada lado (m)</span><input id="pr-cor" inputmode="decimal" value="${de(st.cor)}"></label><label class="ef"><span>Cota cada (m)</span><input id="pr-step" inputmode="decimal" value="${de(st.step)}"></label></div>` : ''}
      </form></details></div>`;
  // si ya está abierta, se cambia el contenido sin mover el panel ni perder el foco
  const old = document.getElementById('pr-root'), panel = $('#panel');
  if (old && !panel.hidden) { const y = panel.scrollTop, f = document.activeElement && document.activeElement.id, out = $('#pr-out').innerHTML; $('#panel-body').innerHTML = html; if (st.keep) $('#pr-out').innerHTML = out; panel.scrollTop = y; const e = f && document.getElementById(f); if (e) e.focus({ preventScroll: true }); }
  else openPanel(html, true);
  st.keep = false;
  const on = (id, f, z) => { const el = $('#' + id); if (el) el.onchange = e => { f(e.target.value); update(z); }; };
  const pkv = (v, d) => { const p = T.parsePK(v); if (isNaN(p)) { toast('PK no válido'); return d; } return Math.max(0, Math.min(T.roadEnd(st.mat), p)); };
  document.querySelectorAll('[data-tab]').forEach(b => (b.onclick = () => { if (b.dataset.tab === st.tab) return; if (st.tab === 'long' && b.dataset.tab === 'trans' && (st.pk < st.a || st.pk > st.b)) st.pk = st.a; st.tab = b.dataset.tab; $('#panel').scrollTop = 0; update(true); }));
  document.querySelectorAll('[data-libre]').forEach(b => (b.onclick = () => { st.libre = b.dataset.libre; update(true); }));
  on('pr-mat', v => { st.mat = v; st.pk = 0; st.a = 0; st.b = T.roadEnd(v); }, true);
  on('pr-a', v => { const a = pkv(v, st.a); a < st.b ? (st.a = a) : toast('El PK inicial debe ser menor que el final'); }, true);
  on('pr-b', v => { const b = pkv(v, st.b); b > st.a ? (st.b = b) : toast('El PK final debe ser mayor que el inicial'); }, true);
  on('pr-pk', v => (st.pk = pkv(v, st.pk))); on('pr-txt', v => (st.txt = v), true);
  on('pr-half', v => { st.half = Math.max(3, Math.min(500, num(v, 16))); st.adv = true; }, true);
  on('pr-src', v => { st.src = v; st.adv = true; });
  on('pr-cls', v => (st.cls = v)); on('pr-crs', v => { st.crs = v; st.loaded = null; });
  on('pr-cor', v => (st.cor = Math.max(0.1, Math.min(20, num(v, 1))))); on('pr-step', v => (st.step = Math.max(0.1, Math.min(100, num(v, 0.5)))));
  $('#pr-adv').ontoggle = e => (st.adv = e.target.open);
  if ($('#pr-file')) $('#pr-file').onchange = e => { const f = [...e.target.files]; if (!f.length) return; st.files = f; st.loaded = null; update(); };
  if ($('#pr-draw')) $('#pr-draw').onclick = drawMode;
  if ($('#pr-prev')) { $('#pr-prev').onclick = () => stepPk(-1); $('#pr-next').onclick = () => stepPk(1); }
}
function stepPk(d) {
  const sec = st.src === 'auto' && st.sec && st.sec.mat === st.mat ? st.sec.s : null, end = T.roadEnd(st.mat);
  if (sec) { const n = d > 0 ? sec.find(q => q.pk > st.pk + 0.5) : [...sec].reverse().find(q => q.pk < st.pk - 0.5); st.pk = n ? n.pk : st.pk; }
  else st.pk = Math.max(0, Math.min(end, (d > 0 ? Math.floor(st.pk / 20) + 1 : Math.ceil(st.pk / 20) - 1) * 20));
  st.keep = true; update();
}
function drawMode() {
  st.draw = []; seq++; drawLine();
  if (D.isMobile()) D.closePanel();
  T.pick('Pulsa los vértices de la línea', ll => {
    if (!ll) { if (st.draw.length === 1) { st.draw = []; toast('Hacen falta al menos dos puntos'); } update(); return; }
    st.draw.push({ lat: ll.lat, lng: ll.lng }); drawLine();
    $('#pick-msg').textContent = st.draw.length < 2 ? 'Pulsa el punto siguiente' : `${st.draw.length} vértices · ${fmtN(lenOf(xyOf(st.draw, 29)), 1)} m`;
  });
  $('#pick-cancel').textContent = 'Terminar';
}
/* worker: una sola petición a la vez */
let wait = null;
function ask(msg) {
  if (!W) { W = new Worker('perfiles-worker.js');
    W.onmessage = e => { const m = e.data; if (m.type === 'prog') { const b = $('#pl-bar'); if (b) { b.hidden = false; b.firstChild.style.width = (m.f * 100).toFixed(0) + '%'; } return; } const w = wait; wait = null; w && (m.type === 'error' ? w.no(new Error(m.msg)) : w.ok(m)); };
    W.onerror = e => { const w = wait; wait = null; W = null; w && w.no(new Error('No se pudo leer el fichero: ' + (e.message || 'memoria insuficiente'))); }; }
  return new Promise((ok, no) => { wait = { ok, no }; W.postMessage(msg); });
}
async function go() {
  const id = ++seq, out = $('#pr-out'), ln = line(), live = () => id === seq && document.contains(out);
  if (ln.length < 2) { out.innerHTML = st.tab === 'libre' ? `<p class="muted">${st.libre === 'draw' ? 'Dibuja una línea para ver su perfil.' : 'Escribe al menos dos vértices.'}</p>` : '<p class="md-warn">No hay eje en ese PK.</p>'; return; }
  if (st.src === 'nube' && !st.files) { out.innerHTML = '<p class="muted">Elige tu fichero en «Opciones avanzadas».</p>'; return; }
  if (!out.firstChild) out.innerHTML = '<p class="muted"><span class="spin"></span> Preparando el perfil…</p>'; else out.style.opacity = .5;
  const c29 = xyOf(ln, 29), L0 = lenOf(c29);
  try {
    if (st.tab === 'trans') { await Promise.all([load('anchos_pnoa_det').catch(() => null), T.loadSecciones(st.mat).then(s => (st.sec = s))]); if (!live()) return; }
    let r;
    if (st.src === 'nube') r = await cloud(ln, c29, L0, live);
    else if (st.src !== 'auto') r = await mdt(c29, L0, st.src);
    else if (st.tab === 'long') { const p = await T.profileData(st.mat, st.a, st.b); r = { pts: p.map(q => ({ s: q.pk - st.a, pk: q.pk, z: q.z, lat: q.lat, lng: q.lng })), L: st.b - st.a, src: p.src, warn: p.precise ? '' : `Cotas solo orientativas: el MDT del IGN no ha respondido${p.diag ? ' (' + p.diag + ')' : ''}` }; }
    else if (st.tab === 'trans') r = await autoTrans(c29, L0);
    else { const first = L0 <= 1000 ? 'mdt02' : 'mdt05', other = first === 'mdt02' ? 'mdt05' : 'mdt02'; r = await mdt(c29, L0, first).catch(e => (L0 <= 1000 ? mdt(c29, L0, other) : Promise.reject(e))); }
    if (!r || !live()) return;
    r.L = r.L || L0; r.c29 = c29;
    if (st.tab === 'long') r.pts.forEach(p => { if (p.pk == null) p.pk = st.a + p.s * (st.b - st.a) / r.L; });
    if (st.tab === 'trans') { r.x0 = st.half; r.q = r.q || near(st.pk, 10); }
    st.res = r; show();
  } catch (err) { if (live()) out.innerHTML = `<p class="md-warn">${esc(err.message)}</p>`; }
  finally { if (document.contains(out) && id === seq) out.style.opacity = ''; const b = $('#pl-bar'); if (b) b.hidden = true; }
}
const near = (pk, max) => { const s = st.sec && st.sec.s; if (!s || !s.length) return null; const q = s.reduce((m, x) => (Math.abs(x.pk - pk) < Math.abs(m.pk - pk) ? x : m)); return Math.abs(q.pk - pk) <= max ? q : null; };
/** Transversal automática: la sección LiDAR más cercana; si no hay puntos de suelo o se pide más ancho, el MDT02. */
async function autoTrans(c29, L0) {
  const q = near(st.pk, 10.5);
  if (q && q.src !== 'mdt' && st.half <= 16) return { q, L: 2 * st.half, pts: q.x.map((x, i) => ({ s: st.half + x, z: q.z[i] })).filter(p => p.s >= 0 && p.s <= 2 * st.half),
    src: `Nube de puntos PNOA-LiDAR 2020-21 (suelo)${q.pk !== Math.round(st.pk) ? ', sección del PK ' + fmtPK(q.pk) : ''}` };
  const r = await mdt(c29, L0, 'mdt02').catch(() => mdt(c29, L0, 'mdt05'));
  if (q && q.src === 'mdt') { // sin LiDAR de suelo: los taludes se sacan del mismo MDT que se dibuja
    r.src += '. Aquí no hay puntos LiDAR de suelo suficientes (arbolado, puente u obra)';
    if (st.half === 16 && /MDT02/.test(r.src) && r.pts.length > 14) { const xs = r.pts.map(p => Math.round((p.s - 16) * 10) / 10), zs = r.pts.map(p => p.z);
      if (xs.includes(0)) { const ti = T.mdtSide(xs, zs, q.a1 ?? q.c1 ?? -2.5, -1), td = T.mdtSide(xs, zs, q.a2 ?? q.c2 ?? 2.5, 1), hi = (ti || [0])[0], hd = (td || [0])[0]; r.q = { ...q, ti, td, tipo: !ti && !td ? 'A nivel' : hi >= 0 && hd >= 0 ? 'Desmonte' : hi <= 0 && hd <= 0 ? 'Terraplén' : 'Media ladera' }; } }
  }
  return r;
}
async function cloud(ln, c29, L0, live) {
  if (wait) { toast('Todavía se está leyendo el fichero'); return null; }
  const buf = Math.max(30, st.cor + 5), lines = { 29: c29, 30: xyOf(ln, 30) }, key = JSON.stringify([ln, buf, st.crs]);
  if (!st.loaded || st.loaded.key !== key) { const files = st.files, m = await ask({ cmd: 'load', files, lines, buf, crs: st.crs }); if (files !== st.files) return null; st.loaded = { key, ...m }; }
  if (!live()) return null;
  const M = st.loaded, cor = M.cell ? Math.max(st.cor, M.cell * 1.5) : st.cor, m = await ask({ cmd: 'calc', line: lines[M.crs], cor, step: Math.max(st.step, L0 / 20000), cls: st.cls, maxH: M.cell ? M.cell * 3 : 3 });
  const r = m.r, k = L0 / (lenOf(lines[M.crs]) || 1); // la proyección UTM 30 alarga las distancias aquí: se pasa a UTM 29
  r.pts.forEach(p => (p.s *= k)); r.cloud.forEach(p => (p[0] *= k)); r.L = L0;
  if (r.pts.length < 2) throw new Error('No hay puntos suficientes junto a la línea. Prueba con una franja mayor o con todas las clases.');
  r.src = `${st.files.map(f => f.name).join(', ')} (${M.fmt}, UTM ${M.crs})`;
  r.note = `${fmtN(M.total)} puntos leídos; ${fmtN(r.used)} usados en la franja de ±${fmtN(cor, cor % 1 ? 1 : 0)} m` + (M.cell ? '' : ` (${fmtN(r.dens, 1)} por m²)`);
  if (st.cls === 'suelo' && !r.hasG && !M.cell) r.warn = 'El fichero no trae puntos clasificados como suelo: se han usado todos, así que puede incluir vegetación o vehículos';
  return r;
}
async function mdt(c29, L0, src) {
  const two = src === 'mdt02', step = two ? 2 : 5, d = Math.max(step, L0 / (two ? 500 : 4000));
  if (two && L0 > 1000) throw new Error('El MDT02 se consulta punto a punto: usa líneas de hasta 1 km, o el MDT05.');
  const S = []; for (let s = 0; s < L0 - 0.01; s += d) S.push(s); S.push(L0);
  const ll = S.map(s => { const p = at(c29, s), q = UTM.inv(p[0], p[1], 29); return { lat: q.lat, lng: q.lng }; });
  let z;
  if (two) { z = new Array(S.length).fill(null); let n = 0; const w = async () => { while (n < S.length) { const i = n++, u = UTM.fwd(ll[i].lat, ll[i].lng, 30); try { z[i] = await T.mdt02Z(u.x, u.y); } catch { /* sin respuesta */ } } }; await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(w)); }
  else z = (await T.elevationsIGN(ll, 1)).z;
  const pts = S.map((s, i) => ({ s, z: z[i] })).filter(p => p.z != null); if (pts.length < Math.max(2, S.length * 0.6)) throw new Error('El servicio del IGN no ha respondido para esta zona. Inténtalo más tarde o usa otra fuente.');
  return { pts, src: SRC[src], note: 'Es una malla: suaviza cunetas y taludes cortos' };
}
const CC = { 2: '#8d5a3b', 3: '#94d82d', 4: '#40c057', 5: '#2b8a3e', 6: '#e8590c', 9: '#339af0', 17: '#7048e8' };
function chart(r) {
  const q = st.tab === 'trans' ? r.q : null, bands = [];
  if (q) { const side = (e1, e2, v) => (e1 != null && e2 != null && Math.abs(e2 - e1 - v) < 0.6 ? [e1, e2] : [-v / 2, v / 2]); if (q.asf != null) bands.push([...side(q.a1, q.a2, q.asf), '#c05f00', 'asfalto ' + fmtN(q.asf, 2) + ' m']); if (q.cal != null) bands.push([...side(q.c1, q.c2, q.cal), '#0b7285', 'calzada ' + fmtN(q.cal, 2) + ' m']); }
  const Wd = 540, H = 250, ml = 42, mr = 10, mt = 14 + bands.length * 20, mb = 24, iw = Wd - ml - mr, ih = H - mt - mb;
  const zs = r.pts.map(p => p.z); let lo = Math.min(...zs), hi = Math.max(...zs); const pad = Math.max(0.3, (hi - lo) * 0.12); lo -= pad; hi += pad;
  const sx = iw / r.L; let sz = ih / (hi - lo); const cap = st.ex === '1' ? sx : st.tab === 'trans' ? sx * 3 : Infinity;
  if (sz > cap) { sz = cap; const mid = (lo + hi) / 2, h = ih / sz / 2; lo = mid - h; hi = mid + h; }
  const X = s => ml + s * sx, Y = z => mt + (hi - z) * sz, nice = raw => { const p = 10 ** Math.floor(Math.log10(raw)), n = raw / p; return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p; };
  const o = st.tab === 'long' ? st.a : st.tab === 'trans' ? -r.x0 : 0, dy = nice((hi - lo) / 5), dx = st.tab === 'long' ? T.niceStep(r.L / 5, r.L >= 300) : nice(r.L / 7), g = [], lab = v => (st.tab === 'long' ? fmtPK(v) : fmtN(Math.abs(v), dx < 1 ? 1 : 0));
  for (let v = Math.ceil(lo / dy) * dy; v <= hi; v += dy) g.push(`<line x1="${ml}" x2="${Wd - mr}" y1="${Y(v)}" y2="${Y(v)}" stroke="#eef0f2"/><text x="${ml - 4}" y="${Y(v) + 3}" text-anchor="end">${fmtN(v, dy < 1 ? (dy < 0.1 ? 2 : 1) : 0)}</text>`);
  for (let v = Math.ceil((o - 1e-6) / dx) * dx; v <= o + r.L + 1e-6; v += dx) { const x = X(v - o); g.push(`<line x1="${x}" x2="${x}" y1="${mt}" y2="${mt + ih}" stroke="${st.tab === 'trans' && Math.abs(v) < 1e-6 ? '#adb5bd' : '#f4f5f7'}"/><text x="${x}" y="${H - 8}" text-anchor="${x > Wd - 26 ? 'end' : 'middle'}">${lab(v)}</text>`); }
  const cl = (r.cloud || []).filter(p => p[1] >= lo && p[1] <= hi), every = Math.max(1, Math.ceil(cl.length / 3000));
  const dots = cl.filter((_, i) => i % every === 0).map(p => `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="1.1" fill="${CC[p[2]] || '#adb5bd'}" fill-opacity=".55" stroke="none"/>`).join('');
  const P = p => X(p.s).toFixed(1) + ',' + Y(p.z).toFixed(1), path = (f, col, w, dash) => { let d = '', pen = false; r.pts.forEach((p, i) => { if (!i) return; if (f(r.pts[i - 1], p)) { d += (pen ? '' : 'M' + P(r.pts[i - 1])) + 'L' + P(p); pen = true; } else pen = false; }); return d && `<path d="${d}" fill="none" stroke="${col}" stroke-width="${w}" ${dash || ''} stroke-linejoin="round"/>`; };
  const area = `<path d="M${r.pts.map(P).join('L')}L${X(r.pts[r.pts.length - 1].s).toFixed(1)},${mt + ih}L${X(r.pts[0].s).toFixed(1)},${mt + ih}Z" fill="#f3ece6" stroke="none"/>`;
  const steep = (r.stats ? r.stats.steep : []).map(t => path((a, b) => a.pk >= t.a - 0.01 && b.pk <= t.b + 0.01, '#e03131', 3)).join('');
  const bd = bands.map(([a, b, col, txt], i) => { const y = 16 + i * 20, xa = X(a + r.x0), xb = X(b + r.x0); return `<path d="M${xa},${y - 4}v8M${xb},${y - 4}v8M${xa},${y}H${xb}" stroke="${col}" stroke-width="1.6" fill="none"/><path d="M${xa},${y + 4}V${mt + ih}M${xb},${y + 4}V${mt + ih}" stroke="${col}" stroke-width=".7" stroke-dasharray="3 3" fill="none"/><text x="${(xa + xb) / 2}" y="${y - 4}" text-anchor="middle" style="fill:${col};font-weight:600">${txt}</text>`; }).join('');
  r.view = { X, Y, mt, ih }; const ev = sz / sx;
  return `<svg id="pr-chart" viewBox="0 0 ${Wd} ${H}" class="an-chart" role="img" aria-label="Perfil del terreno">${area}${g.join('')}${dots}${path((a, b) => !a.gap && !b.gap, '#5c3d2e', 1.9)}${path((a, b) => a.gap || b.gap, '#f08c00', 1.9, 'stroke-dasharray="4 3"')}${steep}${bd}
    ${st.tab === 'trans' ? `<text x="${ml + 3}" y="${mt + ih - 5}">izquierda</text><text x="${Wd - mr - 3}" y="${mt + ih - 5}" text-anchor="end">derecha</text>` : ''}
    <g id="pr-hov"></g><text x="${Wd - mr}" y="${bands.length ? 10 : mt - 4}" text-anchor="end">vertical ×${fmtN(ev, ev < 10 ? 1 : 0)}</text><rect id="pr-hit" x="${ml}" y="${mt}" width="${iw}" height="${ih}" fill="transparent" stroke="none" style="cursor:crosshair;touch-action:pan-y"/></svg>`;
}
const INFO = '<button type="button" class="i-btn" data-info aria-label="Qué es cada ancho">i</button><span class="wnote" hidden><b>Calzada</b>: entre las líneas blancas de borde. <b>Asfalto</b>: todo el pavimento, incluido lo que queda por fuera de las líneas; por eso es igual o mayor. Medidos en la ortofoto PNOA.</span>';
function show() {
  const r = st.res, z = r.pts.map(p => p.z), rm = r.pts.filter(p => p.rms != null && !p.gap).map(p => p.rms).sort((a, b) => a - b), rms = rm.length ? rm[rm.length >> 1] : null;
  const gap = r.pts.reduce((s, p, i) => s + (i && (p.gap || r.pts[i - 1].gap) ? p.s - r.pts[i - 1].s : 0), 0), p0 = r.pts[0], p1 = r.pts[r.pts.length - 1], kpi = (l, v) => `<div class="kpi"><small>${l}</small><b>${v}</b></div>`;
  r.stats = st.tab === 'long' ? T.profileStats(r.pts, st.thr) : null;
  const S = r.stats, q = st.tab === 'trans' ? r.q : null, det = DATA.anchos_pnoa_det, rows = (st.tab === 'trans' && det && det.r[st.mat]) || [], t = rows.find(x => st.pk >= x[0] - 0.5 && st.pk <= x[1] + 0.5), m = v => (v == null ? '—' : fmtN(v, 2) + ' m');
  let h = '';
  if (st.tab === 'long') h = `<div class="kpis">${kpi('Longitud', fmtN(r.L) + ' m')}${kpi('Cota mín. / máx.', fmtN(S.zmin) + ' / ' + fmtN(S.zmax) + ' m')}${kpi('Pendiente máx.', fmtN(Math.abs(S.maxG), 1) + ' %')}</div>`;
  else if (st.tab === 'trans') h = `<div class="kpis">${kpi('Calzada', m(t ? t[2] : q && q.cal))}${kpi('Asfalto', m(t ? t[3] : q && q.asf))}${kpi('Sección', esc((q && q.tipo) || '—'))}</div>`;
  else h = `<div class="kpis">${kpi('Longitud', fmtN(r.L, 1) + ' m')}${kpi('Cota mín. / máx.', fmtN(Math.min(...z), 1) + ' / ' + fmtN(Math.max(...z), 1))}${kpi('Pendiente media', fmtN((p1.z - p0.z) / ((p1.s - p0.s) || 1) * 100, 1) + ' %')}</div>`;
  if (st.tab === 'trans' && t) { const est = [0, 1].filter(i => t[5] && t[5][i] !== '-').map(i => ['calzada', 'asfalto'][i]), why = t[4] && (t[2] == null || t[3] == null) ? det.obs[t[4]] : '';
    h += `<p style="font-size:12.5px;margin:4px 0" class="muted">Anchos del tramo ${fmtPK(t[0])} – ${fmtPK(t[1])}${est.length ? ' (' + est.join(' y ') + ': valor estimado)' : ''}${why ? '. Sin medida: ' + esc(why) : ''} ${INFO}</p>${t[8] ? '<p class="muted" style="font-size:12.5px;margin:4px 0">Anchos revisados a mano.</p>' : D.isDud(t) ? `<p class="md-warn">Ancho dudoso: ${esc(det.dud[t[6]])}. <a href="#" data-review="${esc(st.mat)}" data-pk="${Math.round(st.pk)}">Revisar en la ortofoto</a></p>` : ''}`; }
  h += `<div style="margin-top:8px">${chart(r)}<p id="pr-read" class="muted" style="font-size:12.5px;margin:4px 0">Pasa por el gráfico para leer cotas y ver el punto en el mapa.</p></div>`;
  if (S) h += `<p style="font-size:13px;margin:6px 0">Sube ${fmtN(S.up)} m y baja ${fmtN(S.down)} m. La pendiente máxima está en el PK ${fmtPK(S.maxAt || 0)}. ${S.steep.length} tramo${S.steep.length === 1 ? ' supera' : 's superan'} el <input class="mini" id="pr-thr" inputmode="decimal" value="${String(st.thr).replace('.', ',')}" aria-label="Umbral de pendiente"> % (en rojo).</p>`;
  if (rows.length) { const sm = T.anSummary(rows);
    h += `<div class="sec"><h4>Ancho a lo largo de la carretera</h4>${T.anChart(rows, st.pk, T.roadEnd(st.mat), null)}
      <div class="lg-inline"><span><i style="background:#0b7285"></i>Calzada (mediana ${m(sm.cm)})</span><span><i style="background:#e67700"></i>Asfalto (mediana ${m(sm.am)})</span><span><i style="background:repeating-linear-gradient(90deg,#868e96 0 3px,transparent 3px 6px)"></i>Estimado</span><span><i style="background:#ffe3e3"></i>Sin dato</span></div>
      <p class="muted" style="font-size:12px;margin:4px 0 0">Pulsa en el gráfico para ir a ese PK.</p></div>`; }
  if (q) h += `<div class="sec"><h4>Datos de la sección</h4>${T.secInfo(q, st.sec && st.sec.tipos ? st.sec.tipos.find(x => st.pk >= x.ini && st.pk <= x.fin) : null)}</div>`;
  h += `<p class="muted" style="font-size:12.5px;margin:12px 0 0"><b>Cotas:</b> ${esc(r.src)}.${r.note ? ' ' + esc(r.note) + '.' : ''}${rms != null ? ` Dispersión de los puntos respecto al perfil: ±${fmtN(rms * 100, 1)} cm, sin contar el error del levantamiento.` : ''}</p>
    ${r.warn ? `<p class="md-warn">${esc(r.warn)}.</p>` : ''}${gap > 0.5 ? `<p class="md-warn">${fmtN(gap, 1)} m (${fmtN(gap / r.L * 100, 0)} %) sin puntos suficientes: interpolados en línea recta (trazo naranja).</p>` : ''}
    <div class="actions"><button class="btn" id="pr-csv">CSV</button><button class="btn" id="pr-dxf">DXF (Civil 3D, Istram)</button><button class="btn" id="pr-ex">${st.ex === '1' ? 'Ajustar escala' : 'Escala real 1:1'}</button>${st.tab === 'long' ? '<button class="btn" id="pr-plan">Llevar a planos</button>' : ''}${rows.length ? '<button class="btn" id="pr-csva">Anchos de toda la carretera (CSV)</button>' : ''}</div>`;
  $('#pr-out').innerHTML = h;
  $('#pr-ex').onclick = () => { st.ex = st.ex === '1' ? 'auto' : '1'; show(); };
  $('#pr-csv').onclick = csv; $('#pr-dxf').onclick = dxf;
  if ($('#pr-thr')) $('#pr-thr').onchange = e => { st.thr = Math.max(0.1, num(e.target.value, 7)); show(); };
  if ($('#pr-plan')) $('#pr-plan').onclick = () => T.openPlanos(st.mat, st.a, st.b, true);
  if ($('#pr-csva')) $('#pr-csva').onclick = () => T.csvAnchos(st.mat);
  const wc = document.querySelector('#an-chart rect[data-iw]'); if (wc) wc.onclick = e => { const b = wc.getBoundingClientRect(); st.pk = Math.round((e.clientX - b.left) / b.width * T.roadEnd(st.mat)); st.keep = true; update(); };
  const hit = $('#pr-hit'), mv = e => { const b = hit.getBoundingClientRect(), s = (e.clientX - b.left) / b.width * r.L, p = r.pts.reduce((a, x) => (Math.abs(x.s - s) < Math.abs(a.s - s) ? x : a)), V = r.view, c = xy(r, p), u = UTM.inv(c[0], c[1], 29), off = p.s - (r.x0 || 0), gr = S && S.grades.find(g => p.pk >= g.a && p.pk <= g.b);
    $('#pr-hov').innerHTML = `<line x1="${V.X(p.s)}" x2="${V.X(p.s)}" y1="${V.mt}" y2="${V.mt + V.ih}" stroke="#d6336c"/><circle cx="${V.X(p.s)}" cy="${V.Y(p.z)}" r="4" fill="#d6336c" stroke="none"/>`;
    $('#pr-read').innerHTML = `${st.tab === 'long' ? 'PK ' + fmtPK(p.pk) : st.tab === 'trans' ? (Math.abs(off) < 0.05 ? 'En el eje' : `A ${fmtN(Math.abs(off), 2)} m a la ${off < 0 ? 'izquierda' : 'derecha'} del eje`) : `A ${fmtN(p.s, 2)} m del inicio`}: cota <b>${fmtN(p.z, 2)} m</b>${gr ? ` · pendiente ${fmtN(gr.g, 1)} %` : ''}${p.gap ? ' · interpolada' : p.n ? ` · ${p.n} puntos` : ''}`;
    if (!hov) hov = L.circleMarker(u, { radius: 6, color: '#fff', weight: 3, fillColor: '#1f6feb', fillOpacity: 1, interactive: false }).addTo(layer); else hov.setLatLng(u); };
  hit.onpointermove = mv; hit.onpointerdown = mv;
}
const fname = ext => (st.tab === 'libre' ? 'perfil_libre' : `perfil_${st.tab === 'long' ? 'longitudinal' : 'transversal'}_${st.mat}_${fmtPK(st.tab === 'long' ? st.a : st.pk).replace('+', '_')}`) + '.' + ext;
function csv() {
  const r = st.res, n = (v, d) => v.toFixed(d).replace('.', ','), first = { long: 'PK;PK (m)', trans: 'Distancia al eje (m, - izquierda)', libre: 'Distancia (m)' }[st.tab];
  T.download(fname('csv'), '\ufeff' + [`Fuente: ${r.src}`, first + ';Cota (m);X UTM29;Y UTM29;Puntos usados;Dispersión (m);Origen'].concat(r.pts.map(p => { const c = xy(r, p); return [...(st.tab === 'long' ? [fmtPK(p.pk), n(p.pk, 1)] : [n(p.s - (r.x0 || 0), 3)]), n(p.z, 3), n(c[0], 3), n(c[1], 3), p.gap ? '' : p.n ?? '', p.gap || p.rms == null ? '' : n(p.rms, 3), p.gap ? 'interpolado' : 'medido'].join(';'); })).join('\r\n'), 'text/csv;charset=utf-8');
}
/** DXF R12: capa PERFIL_3D (polilínea 3D en ETRS89 UTM 29N) y capa PERFIL_ALZADO (distancia, cota) a escala 1:1. */
function dxf() {
  const r = st.res, o = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'], f = v => v.toFixed(4);
  const pl = (lay, flag, vf, P) => { o.push('0', 'POLYLINE', '8', lay, '66', '1', '70', String(flag), '10', '0.0', '20', '0.0', '30', '0.0'); P.forEach(p => o.push('0', 'VERTEX', '8', lay, '10', f(p[0]), '20', f(p[1]), '30', f(p[2]), '70', String(vf))); o.push('0', 'SEQEND', '8', lay); };
  let P3;
  if (r.pts[0].lat != null) P3 = r.pts.map(p => [...xy(r, p), p.z]);
  else { // los vértices de la alineación se añaden para que la planta sea exacta
    let acc = 0; const S = r.c29.slice(1, -1).map((p, i) => (acc += Math.hypot(p[0] - r.c29[i][0], p[1] - r.c29[i][1]))), zAt = s => { const i = r.pts.findIndex(p => p.s >= s); if (i < 0) return r.pts[r.pts.length - 1].z; if (!i) return r.pts[0].z; const a = r.pts[i - 1], b = r.pts[i]; return a.z + (b.z - a.z) * (s - a.s) / ((b.s - a.s) || 1); };
    const lo = r.pts[0].s, hi = r.pts[r.pts.length - 1].s; P3 = [...r.pts.map(p => p.s), ...S.filter(s => s > lo && s < hi)].sort((a, b) => a - b).filter((s, i, A) => !i || s - A[i - 1] > 1e-3).map(s => [...at(r.c29, s), zAt(s)]);
  }
  pl('PERFIL_3D', 8, 32, P3); pl('PERFIL_ALZADO', 0, 0, r.pts.map(p => [st.tab === 'long' ? p.pk : p.s - (r.x0 || 0), p.z, 0]));
  o.push('0', 'ENDSEC', '0', 'EOF'); T.download(fname('dxf'), o.join('\r\n') + '\r\n', 'application/dxf');
}
$('#panel-close').addEventListener('click', () => { layer.clearLayers(); seq++; });
window.DPH_PERFILES = { open, state: () => st };
})();
