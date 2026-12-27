/* Perfil libre: perfil del terreno por cualquier alineación.
 * Fuentes: nube de puntos propia (LAS/LAZ/XYZ) o malla ASC, leídas en el equipo sin subirlas; LiDAR ya calculado en las secciones; MDT02 y MDT05 del IGN. */
(() => {
'use strict';
const D = window.DPH, T = window.DPH_TOOLS;
if (!D || !T) return;
const { $, esc, fmtPK, fmtN, toast, map, UTM, openPanel, pin } = D;
const REDIAM = 'https://portalrediam.cica.es/descargas/index.php/s/mxHMWXyHfrCxyNK?dir=/01_CARACTERIZACION_TERRITORIO/03_SENSORES_AEREOTRANSPORTADOS/03_LIDAR/01_PROYECTOS_REGIONALES/2020-21_AND_PNOA_LIDAR_V226_laz/InfGeografica/InfVectorial/ETRS89_30/LAZ_2x2km';
const layer = T.medLayer; // compartida: las demás herramientas la limpian al abrirse
let st = null, W = null, seq = 0, hov = null;
const num = (v, d) => { const n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? d : n; };
const SRC = { nube: 'Nube de puntos o malla propia (LAS, LAZ, XYZ, ASC)', lidar: 'LiDAR incluido en el visor (carreteras provinciales)', mdt02: 'MDT02 del IGN (malla de 2 m)', mdt05: 'MDT05 del IGN (malla de 5 m)' };

function open(mat, pk) {
  T.clearTools();
  const m = mat || T.mats()[0];
  st = Object.assign({ mode: mat ? 'trans' : 'draw', src: 'nube', half: 25, cor: 1, step: 0.5, cls: 'suelo', ex: 'auto', crs: '', draw: [], txt: '', files: null, loaded: null, res: null }, st || {}, { mat: m });
  if (mat) { st.mode = 'trans'; st.pk = pk == null ? 0 : pk; st.a = Math.max(0, st.pk - 100); st.b = Math.min(T.roadEnd(m), st.pk + 100); }
  if (st.pk == null) st.pk = 0; if (st.a == null) { st.a = 0; st.b = Math.min(500, T.roadEnd(m)); }
  st.res = null; render(); drawLine(true);
}
/** Alineación actual: vértices { lat, lng } */
function line() {
  if (st.mode === 'draw') return st.draw;
  if (st.mode === 'eje') return T.axisParts(st.mat, st.a, st.b).flatMap(p => p.coords.map(c => ({ lat: c[1], lng: c[0] }))).filter((p, i, A) => !i || p.lat !== A[i - 1].lat || p.lng !== A[i - 1].lng);
  if (st.mode === 'trans') {
    const c = T.axisPoint(st.mat, st.pk), a = T.axisPoint(st.mat, st.pk - 4) || c, b = T.axisPoint(st.mat, st.pk + 4) || c; if (!c) return [];
    const C = UTM.fwd(c.lat, c.lng, 29), A = UTM.fwd(a.lat, a.lng, 29), B = UTM.fwd(b.lat, b.lng, 29), l = Math.hypot(B.x - A.x, B.y - A.y); if (!l) return [];
    const nx = -(B.y - A.y) / l, ny = (B.x - A.x) / l; // hacia la izquierda, en el sentido de los PK
    return [1, -1].map(s => { const q = UTM.inv(C.x + s * nx * st.half, C.y + s * ny * st.half, 29); return { lat: q.lat, lng: q.lng }; });
  }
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
function drawLine(zoom) {
  layer.clearLayers(); hov = null;
  const ln = line(); if (!ln.length) return;
  const ll = ln.map(p => [p.lat, p.lng]);
  L.polyline(ll, { color: '#fff', weight: 7, opacity: .8, interactive: false }).addTo(layer); L.polyline(ll, { color: '#d6336c', weight: 3.5, interactive: false }).addTo(layer);
  L.circleMarker(ll[0], { radius: 6, color: '#d6336c', weight: 3, fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(layer);
  if (zoom && ll.length > 1) map.fitBounds(L.latLngBounds(ll), D.isMobile() ? { padding: [30, 30], maxZoom: 19 } : { paddingTopLeft: [610, 60], paddingBottomRight: [80, 60], maxZoom: 19 });
}
function sheets(ln) { // hojas de 2×2 km (UTM 30, esquina noroeste en km), como las nombra la REDIAM
  const c = xyOf(ln, 30), S = new Set(), L0 = lenOf(c); for (let s = 0; s <= L0; s += Math.min(200, L0 / 2 || 1)) { const p = at(c, s); S.add(`${Math.floor(p[0] / 2000) * 2}-${Math.floor(p[1] / 2000) * 2 + 2}`); if (!L0) break; }
  return [...S];
}
function render() {
  const ln = line(), c29 = ln.length > 1 ? xyOf(ln, 29) : [], L0 = c29.length ? lenOf(c29) : 0, opt = (o, v) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('');
  const hs = ln.length > 1 ? sheets(ln) : [];
  openPanel(`<div class="ph"><div><h3>Perfil libre</h3><p>Perfil del terreno por cualquier alineación</p></div></div>
    <form class="ed-form" onsubmit="return false">
      <label class="ef"><span>Alineación</span><select id="pl-mode">${opt({ draw: 'Dibujar en el mapa', trans: 'Transversal a una carretera', eje: 'A lo largo de una carretera', txt: 'Coordenadas' }, st.mode)}</select></label>
      ${st.mode === 'eje' || st.mode === 'trans' ? `<div class="ef-row"><label class="ef"><span>Carretera</span><select id="pl-mat">${T.matOptions(st.mat)}</select></label></div>` : ''}
      ${st.mode === 'eje' ? `<div class="ef-row"><label class="ef"><span>Desde PK</span><input id="pl-a" value="${fmtPK(st.a)}"></label><label class="ef"><span>Hasta PK</span><input id="pl-b" value="${fmtPK(st.b)}"></label></div>` : ''}
      ${st.mode === 'trans' ? `<div class="ef-row"><label class="ef"><span>PK</span><input id="pl-pk" value="${fmtPK(st.pk)}"></label><label class="ef"><span>Metros a cada lado</span><input id="pl-half" inputmode="decimal" value="${st.half}"></label></div>` : ''}
      ${st.mode === 'txt' ? `<label class="ef"><span>Un vértice por línea: X Y (ETRS89 UTM 29N) o lat, lng</span><textarea id="pl-txt" placeholder="684622,50 4131487,20&#10;684700,00 4131530,00">${esc(st.txt)}</textarea></label>` : ''}
      ${st.mode === 'draw' ? `<div class="actions" style="margin:0"><button class="btn${ln.length < 2 ? ' primary' : ''}" type="button" id="pl-draw">${ln.length > 1 ? 'Volver a dibujar' : 'Dibujar la línea'}</button></div>` : ''}
      ${L0 ? `<p class="muted" style="margin:0;font-size:12.5px">Longitud: ${fmtN(L0, 2)} m · ${ln.length} vértices</p>` : ''}
      <label class="ef"><span>Fuente de las cotas</span><select id="pl-src">${opt(SRC, st.src)}</select></label>
      ${st.src === 'nube' ? `<label class="pl-file"><input type="file" id="pl-file" multiple accept=".las,.laz,.xyz,.txt,.csv,.pts,.asc"><b>${st.files ? esc(st.files.map(f => f.name).join(', ')) : 'Elegir fichero'}</b><br><span class="muted">Se lee en tu equipo, no se sube a ningún sitio</span><div class="pl-bar" id="pl-bar" hidden><i></i></div></label>
        ${hs.length ? `<details class="muted" style="font-size:12.5px"><summary>¿No tienes nube? Descarga el LiDAR 2020-21 de Andalucía</summary>Hoja${hs.length > 1 ? 's' : ''} que necesitas: <b>${hs.slice(0, 8).join(', ')}${hs.length > 8 ? '…' : ''}</b> (esquina noroeste en km, UTM 30). Entra en la <a href="${REDIAM}" target="_blank" rel="noopener">descarga de la REDIAM</a> y busca ese número en el nombre del fichero, en NW o SUR. Son ficheros LAZ de unos 10 a 80 MB.</details>` : ''}
        <div class="ef-row"><label class="ef"><span>Puntos</span><select id="pl-cls">${opt({ suelo: 'Solo suelo (clase 2)', todas: 'Todas las clases' }, st.cls)}</select></label><label class="ef"><span>Huso del fichero</span><select id="pl-crs">${opt({ '': 'Automático', 29: 'UTM 29', 30: 'UTM 30' }, st.crs)}</select></label></div>
        <div class="ef-row"><label class="ef"><span>Franja a cada lado (m)</span><input id="pl-cor" inputmode="decimal" value="${String(st.cor).replace('.', ',')}"></label><label class="ef"><span>Cota cada (m)</span><input id="pl-step" inputmode="decimal" value="${String(st.step).replace('.', ',')}"></label></div>` : ''}
    </form>
    <div class="actions"><button class="btn primary" id="pl-go" ${L0 ? '' : 'disabled'}>Calcular perfil</button></div>
    <div id="pl-out"></div>`, true);
  const upd = f => e => { f(e.target.value); st.res = null; render(); drawLine(true); };
  $('#pl-mode').onchange = upd(v => { st.mode = v; if ((v === 'draw' || v === 'txt') && st.src === 'lidar') st.src = 'nube'; });
  $('#pl-src').onchange = e => { st.src = e.target.value; if (st.src === 'lidar' && (st.mode === 'draw' || st.mode === 'txt')) { st.mode = 'trans'; toast('El LiDAR incluido solo cubre las carreteras provinciales'); drawLine(true); } st.res = null; render(); };
  const on = (id, f) => { const el = $('#' + id); if (el) el.onchange = upd(f); };
  on('pl-mat', v => { st.mat = v; st.pk = 0; st.a = 0; st.b = Math.min(500, T.roadEnd(v)); });
  const pkv = (v, d) => { const p = T.parsePK(v); return isNaN(p) ? d : Math.max(0, Math.min(T.roadEnd(st.mat), p)); };
  on('pl-a', v => (st.a = pkv(v, st.a))); on('pl-b', v => (st.b = pkv(v, st.b))); on('pl-pk', v => (st.pk = pkv(v, st.pk))); on('pl-half', v => (st.half = Math.max(2, Math.min(500, num(v, 25))))); on('pl-txt', v => (st.txt = v));
  const keep = (id, f) => { const el = $('#' + id); if (el) el.onchange = e => f(e.target.value); };
  keep('pl-cls', v => (st.cls = v)); keep('pl-crs', v => { st.crs = v; st.loaded = null; }); keep('pl-cor', v => (st.cor = Math.max(0.1, Math.min(20, num(v, 1))))); keep('pl-step', v => (st.step = Math.max(0.1, Math.min(100, num(v, 0.5)))));
  if ($('#pl-file')) $('#pl-file').onchange = e => { st.files = [...e.target.files]; if (!st.files.length) st.files = null; st.loaded = null; const b = document.querySelector('.pl-file b'); b.textContent = st.files ? st.files.map(f => f.name).join(', ') : 'Elegir fichero'; };
  if ($('#pl-draw')) $('#pl-draw').onclick = drawMode;
  $('#pl-go').onclick = go;
  if (st.res) show();
}
function drawMode() {
  st.draw = []; st.res = null; drawLine();
  if (D.isMobile()) D.closePanel();
  T.pick('Pulsa los vértices de la línea', ll => {
    if (!ll) { if (st.draw.length === 1) { st.draw = []; toast('Hacen falta al menos dos puntos'); } render(); drawLine(); return; }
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
  const ln = line(); if (ln.length < 2) return toast('Define antes la alineación');
  const id = ++seq, bt = $('#pl-go'), out = $('#pl-out'), c29 = xyOf(ln, 29), L0 = lenOf(c29);
  if (wait) return toast('Todavía se está leyendo el fichero');
  if (st.src === 'nube' && !st.files) return toast('Elige antes el fichero de la nube de puntos');
  bt.disabled = true; out.innerHTML = '<p class="muted"><span class="spin"></span> Calculando…</p>';
  try {
    let r;
    if (st.src === 'nube') {
      const buf = Math.max(30, st.cor + 5), key = JSON.stringify([ln, buf, st.crs]);
      const lines = { 29: c29, 30: xyOf(ln, 30) };
      if (!st.loaded || st.loaded.key !== key) { const m = await ask({ cmd: 'load', files: st.files, lines, buf, crs: st.crs }); st.loaded = { key, ...m }; }
      const M = st.loaded, cor = M.cell ? Math.max(st.cor, M.cell * 1.5) : st.cor, m = await ask({ cmd: 'calc', line: lines[M.crs], cor, step: Math.max(st.step, L0 / 20000), cls: st.cls, maxH: M.cell ? M.cell * 3 : 3 });
      r = m.r; const k = L0 / (lenOf(lines[M.crs]) || 1); // la proyección UTM 30 alarga las distancias aquí: se pasa a UTM 29
      r.pts.forEach(p => (p.s *= k)); r.cloud.forEach(p => (p[0] *= k));
      if (r.pts.length < 2) throw new Error('No hay puntos suficientes junto a la línea. Prueba con una franja mayor o con todas las clases.');
      r.src = `${st.files.map(f => f.name).join(', ')} (${M.fmt}, UTM ${M.crs})`;
      r.note = `${fmtN(M.total)} puntos leídos; ${fmtN(r.used)} usados en la franja de ±${fmtN(cor, cor % 1 ? 1 : 0)} m` + (M.cell ? '' : ` (${fmtN(r.dens, 1)} por m²)`) + (st.cls === 'suelo' && !r.hasG && !M.cell ? '. El fichero no trae puntos clasificados como suelo: se han usado todos, así que puede incluir vegetación o vehículos' : '');
    } else if (st.src === 'lidar') r = await included(c29);
    else r = await mdt(c29, L0);
    if (id !== seq) return;
    r.L = L0; r.c29 = c29; st.res = r; show();
  } catch (err) { if (id === seq && document.contains(out)) out.innerHTML = `<p class="md-warn">${esc(err.message)}</p>`; }
  finally { if (document.contains(bt)) bt.disabled = false; const b = $('#pl-bar'); if (b) b.hidden = true; }
}
async function included(c29) {
  if (st.mode === 'eje') {
    const p = await T.profileData(st.mat, st.a, st.b); return { pts: p.map(q => ({ s: q.pk - st.a, z: q.z })), src: p.src, note: p.precise ? '' : 'Cotas orientativas: no hay LiDAR en este tramo' };
  }
  const sec = await T.loadSecciones(st.mat), li = sec ? sec.s.filter(q => q.src !== 'mdt') : []; if (!li.length) throw new Error('Esta carretera no tiene secciones LiDAR');
  const q = li.reduce((m, x) => (Math.abs(x.pk - st.pk) < Math.abs(m.pk - st.pk) ? x : m)); if (Math.abs(q.pk - st.pk) > 200) throw new Error('No hay ninguna sección LiDAR a menos de 200 m de ese PK');
  const pts = q.x.map((x, i) => ({ s: st.half + x, z: q.z[i] })).filter(p => p.s >= 0 && p.s <= 2 * st.half);
  return { pts, src: `Nube de puntos PNOA-LiDAR 2020-21, sección del PK ${fmtPK(q.pk)}`, note: `Es la sección ya calculada más cercana${q.pk !== st.pk ? ' (a ' + fmtN(Math.abs(q.pk - st.pk)) + ' m del PK pedido)' : ''}; llega a unos 16 m a cada lado del eje. Para más ancho o para el PK exacto, usa la nube de puntos` };
}
async function mdt(c29, L0) {
  const two = st.src === 'mdt02', step = two ? 2 : 5, max = two ? 500 : 4000, d = Math.max(step, L0 / max);
  if (two && L0 > 1000) throw new Error('El MDT02 se consulta punto a punto: usa alineaciones de hasta 1 km, o el MDT05.');
  const S = []; for (let s = 0; s < L0; s += d) S.push(s); S.push(L0);
  const ll = S.map(s => { const p = at(c29, s), q = UTM.inv(p[0], p[1], 29); return { lat: q.lat, lng: q.lng }; });
  let z;
  if (two) { z = new Array(S.length).fill(null); let n = 0; const w = async () => { while (n < S.length) { const i = n++, u = UTM.fwd(ll[i].lat, ll[i].lng, 30); try { z[i] = await T.mdt02Z(u.x, u.y); } catch { /* sin respuesta */ } } }; await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(w)); }
  else z = (await T.elevationsIGN(ll, 1)).z;
  const pts = S.map((s, i) => ({ s, z: z[i] })).filter(p => p.z != null); if (pts.length < Math.max(2, S.length * 0.6)) throw new Error('El servicio del IGN no ha respondido para esta zona. Inténtalo más tarde o usa otra fuente.');
  return { pts, src: SRC[st.src], note: 'Modelo en malla: suaviza cunetas, bordillos y taludes cortos. Para más detalle, usa la nube de puntos' };
}
const CC = { 2: '#8d5a3b', 3: '#94d82d', 4: '#40c057', 5: '#2b8a3e', 6: '#e8590c', 9: '#339af0', 17: '#7048e8' };
function chart(r) {
  const Wd = 540, H = 250, ml = 42, mr = 10, mt = 12, mb = 24, iw = Wd - ml - mr, ih = H - mt - mb;
  const zs = r.pts.map(p => p.z); let lo = Math.min(...zs), hi = Math.max(...zs); const pad = Math.max(0.3, (hi - lo) * 0.12); lo -= pad; hi += pad;
  const sx = iw / r.L; let sz = ih / (hi - lo);
  if (st.ex === '1') { sz = Math.min(sz, sx); const mid = (lo + hi) / 2, h = ih / sz / 2; lo = mid - h; hi = mid + h; }
  const X = s => ml + s * sx, Y = z => mt + (hi - z) * sz, nice = raw => { const p = 10 ** Math.floor(Math.log10(raw)), n = raw / p; return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p; };
  const dy = nice((hi - lo) / 5), dx = nice(r.L / 6), g = [];
  for (let v = Math.ceil(lo / dy) * dy; v <= hi; v += dy) g.push(`<line x1="${ml}" x2="${Wd - mr}" y1="${Y(v)}" y2="${Y(v)}" stroke="#eef0f2"/><text x="${ml - 4}" y="${Y(v) + 3}" text-anchor="end">${fmtN(v, dy < 1 ? (dy < 0.1 ? 2 : 1) : 0)}</text>`);
  for (let v = 0; v <= r.L + 1e-6; v += dx) g.push(`<line x1="${X(v)}" x2="${X(v)}" y1="${mt}" y2="${mt + ih}" stroke="#f4f5f7"/><text x="${X(v)}" y="${H - 8}" text-anchor="middle">${fmtN(v, dx < 1 ? 1 : 0)}</text>`);
  const cl = (r.cloud || []).filter(p => p[1] >= lo && p[1] <= hi), every = Math.max(1, Math.ceil(cl.length / 3000));
  const dots = cl.filter((_, i) => i % every === 0).map(p => `<circle cx="${X(p[0]).toFixed(1)}" cy="${Y(p[1]).toFixed(1)}" r="1.1" fill="${CC[p[2]] || '#adb5bd'}" fill-opacity=".55" stroke="none"/>`).join('');
  let d1 = '', d2 = ''; r.pts.forEach((p, i) => { if (!i) return; const a = r.pts[i - 1], t = `M${X(a.s).toFixed(1)},${Y(a.z).toFixed(1)}L${X(p.s).toFixed(1)},${Y(p.z).toFixed(1)}`; p.gap || a.gap ? (d2 += t) : (d1 += t); });
  r.view = { ml, iw, X, Y, mt, ih };
  return `<svg id="pl-chart" viewBox="0 0 ${Wd} ${H}" class="an-chart" role="img" aria-label="Perfil del terreno">${g.join('')}${dots}<path d="${d1}" fill="none" stroke="#1f6feb" stroke-width="1.7" stroke-linecap="round"/><path d="${d2}" fill="none" stroke="#f08c00" stroke-width="1.7" stroke-dasharray="4 3"/>
    <g id="pl-hov"></g><text x="${Wd - mr}" y="${mt - 3}" text-anchor="end">escala vertical ×${fmtN(sz / sx, sz / sx < 10 ? 1 : 0)}</text><rect id="pl-hit" x="${ml}" y="${mt}" width="${iw}" height="${ih}" fill="transparent" stroke="none" style="cursor:crosshair"/></svg>`;
}
function show() {
  const r = st.res, z = r.pts.map(p => p.z), q = r.pts.filter(p => p.rms != null && !p.gap), rms = q.length ? q.map(p => p.rms).sort((a, b) => a - b)[Math.floor(q.length / 2)] : null;
  const gap = r.pts.reduce((s, p, i) => s + (i && (p.gap || r.pts[i - 1].gap) ? p.s - r.pts[i - 1].s : 0), 0), p0 = r.pts[0], p1 = r.pts[r.pts.length - 1];
  $('#pl-out').innerHTML = `<div class="kpis"><div class="kpi"><small>Longitud</small><b>${fmtN(r.L, 2)} m</b></div><div class="kpi"><small>Cota mín. / máx.</small><b>${fmtN(Math.min(...z), 2)} / ${fmtN(Math.max(...z), 2)}</b></div><div class="kpi"><small>Pendiente media</small><b>${fmtN((p1.z - p0.z) / ((p1.s - p0.s) || 1) * 100, 2)} %</b></div></div>
    <div class="sec">${chart(r)}<p id="pl-read" class="muted" style="font-size:12.5px;margin:4px 0">Pasa por el gráfico para leer cotas y ver el punto en el mapa.</p>
      <label class="ef" style="max-width:220px"><span>Escala vertical</span><select id="pl-ex"><option value="auto" ${st.ex === 'auto' ? 'selected' : ''}>Ajustada al gráfico</option><option value="1" ${st.ex === '1' ? 'selected' : ''}>Real (1:1)</option></select></label></div>
    <div class="sec"><h4>Fuente y calidad</h4><p style="margin:0;font-size:13px">${esc(r.src)}.${r.note ? ' ' + esc(r.note) + '.' : ''}</p>
      ${rms != null ? `<p style="margin:6px 0 0;font-size:13px">Dispersión típica de los puntos respecto al perfil: <b>±${fmtN(rms * 100, 1)} cm</b>. Mide el ajuste, no incluye el error propio del levantamiento.</p>` : ''}
      ${gap > 0.5 ? `<p class="md-warn">${fmtN(gap, 1)} m (${fmtN(gap / r.L * 100, 0)} %) sin puntos suficientes: interpolados en línea recta (trazo naranja).</p>` : ''}</div>
    <div class="actions"><button class="btn" id="pl-csv">CSV</button><button class="btn" id="pl-dxf">DXF (Civil 3D, Istram)</button></div>`;
  $('#pl-ex').onchange = e => { st.ex = e.target.value; show(); };
  $('#pl-csv').onclick = csv; $('#pl-dxf').onclick = dxf;
  const hit = $('#pl-hit'), mv = e => { const b = hit.getBoundingClientRect(), s = (e.clientX - b.left) / b.width * r.L, p = r.pts.reduce((m, x) => (Math.abs(x.s - s) < Math.abs(m.s - s) ? x : m)), V = r.view, c = at(r.c29, p.s), u = UTM.inv(c[0], c[1], 29);
    $('#pl-hov').innerHTML = `<line x1="${V.X(p.s)}" x2="${V.X(p.s)}" y1="${V.mt}" y2="${V.mt + V.ih}" stroke="#d6336c"/><circle cx="${V.X(p.s)}" cy="${V.Y(p.z)}" r="4" fill="#d6336c" stroke="none"/>`;
    $('#pl-read').innerHTML = `A ${fmtN(p.s, 2)} m${st.mode === 'eje' ? ' (PK ' + fmtPK(st.a + p.s) + ')' : st.mode === 'trans' ? ` (${fmtN(Math.abs(p.s - st.half), 2)} m a la ${p.s < st.half ? 'izquierda' : 'derecha'} del eje)` : ''}: cota <b>${fmtN(p.z, 2)} m</b>${p.gap ? ' · interpolada' : p.n ? ` · ${p.n} puntos` : ''}`;
    if (!hov) hov = L.circleMarker(u, { radius: 6, color: '#fff', weight: 3, fillColor: '#1f6feb', fillOpacity: 1, interactive: false }).addTo(layer); else hov.setLatLng(u); };
  hit.onpointermove = mv; hit.onpointerdown = mv;
}
const fname = ext => `perfil_${st.mode === 'draw' || st.mode === 'txt' ? 'libre' : st.mat + '_' + fmtPK(st.mode === 'eje' ? st.a : st.pk).replace('+', '_')}.${ext}`;
function csv() {
  const r = st.res, n = (v, d) => v.toFixed(d).replace('.', ',');
  T.download(fname('csv'), '\ufeff' + [`Fuente: ${r.src}`, 'Distancia (m);Cota (m);X UTM29;Y UTM29;Puntos usados;Dispersión (m);Origen'].concat(r.pts.map(p => { const c = at(r.c29, p.s); return [n(p.s, 3), n(p.z, 3), n(c[0], 3), n(c[1], 3), p.gap ? '' : p.n ?? '', p.gap || p.rms == null ? '' : n(p.rms, 3), p.gap ? 'interpolado' : 'medido'].join(';'); })).join('\r\n'), 'text/csv;charset=utf-8');
}
/** DXF R12: capa PERFIL_3D (polilínea 3D en ETRS89 UTM 29N) y capa PERFIL_ALZADO (distancia, cota) a escala 1:1. */
function dxf() {
  const r = st.res, o = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'], f = v => v.toFixed(4);
  const pl = (lay, flag, vf, P) => { o.push('0', 'POLYLINE', '8', lay, '66', '1', '70', String(flag), '10', '0.0', '20', '0.0', '30', '0.0'); P.forEach(p => o.push('0', 'VERTEX', '8', lay, '10', f(p[0]), '20', f(p[1]), '30', f(p[2]), '70', String(vf))); o.push('0', 'SEQEND', '8', lay); };
  // los vértices de la alineación se añaden para que la planta sea exacta
  let acc = 0; const S = r.c29.slice(1, -1).map((p, i) => (acc += Math.hypot(p[0] - r.c29[i][0], p[1] - r.c29[i][1]))), zAt = s => { let i = r.pts.findIndex(p => p.s >= s); if (i < 0) return r.pts[r.pts.length - 1].z; if (!i) return r.pts[0].z; const a = r.pts[i - 1], b = r.pts[i]; return a.z + (b.z - a.z) * (s - a.s) / ((b.s - a.s) || 1); };
  const lo = r.pts[0].s, hi = r.pts[r.pts.length - 1].s, all = [...r.pts.map(p => p.s), ...S.filter(s => s > lo && s < hi)].sort((a, b) => a - b).filter((s, i, A) => !i || s - A[i - 1] > 1e-3);
  pl('PERFIL_3D', 8, 32, all.map(s => [...at(r.c29, s), zAt(s)])); pl('PERFIL_ALZADO', 0, 0, r.pts.map(p => [p.s, p.z, 0]));
  o.push('0', 'ENDSEC', '0', 'EOF'); T.download(fname('dxf'), o.join('\r\n') + '\r\n', 'application/dxf');
}
$('#panel-close').addEventListener('click', () => { layer.clearLayers(); seq++; });
document.addEventListener('click', e => { const b = e.target.closest('[data-tool]'); if (b && b.dataset.tool !== 'perfil-libre') layer.clearLayers(); }, true);
window.DPH_PERFILES = { open, state: () => st };
})();
