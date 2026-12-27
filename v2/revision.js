/* Revisión de anchos: recorre los tramos dudosos sobre la ortofoto PNOA para confirmar, corregir o anular cada ancho.
 * Las revisiones se guardan en este navegador; para que las vean todos, se descarga correcciones.json y se sube a v2/data/. */
(() => {
'use strict';
const D = window.DPH, T = window.DPH_TOOLS;
if (!D || !T) return;
const { $, esc, fmtPK, fmtN, toast, map, UTM, DATA, load, openPanel, S, CORR } = D;
const UPLOAD = 'https://github.com/carreteras-dph/visor/upload/main/v2/data', layer = T.medLayer, COL = { cal: '#15aabf', asf: '#ff922b' };
let st = null, prev = null, gen = 0;
const num = v => { const n = parseFloat(String(v).replace(',', '.')); return isNaN(n) ? null : Math.round(n * 100) / 100; }, de = v => (v == null ? '' : String(v).replace('.', ','));
const WHY = { 2: 'Se midió la mitad de lo normal (de la línea de borde a la central) y se descartó.' };
/* las líneas de carretera taparían justo lo que hay que medir */
const HIDE = ['p-dph', 'p-theme', 'p-hi', 'p-lim', 'p-otras', 'p-cam', 'p-inter', 'p-pk', 'p-labels', 'p-poly'];
const hide = on => { document.body.classList.toggle('reviewing', on); HIDE.forEach(n => { const p = map.getPane(n); if (p) p.style.display = on ? 'none' : ''; }); if (D.RC._container) D.RC._container.style.display = on ? 'none' : ''; }; // RC: el lienzo donde se dibujan todas las carreteras
/** Tramos consecutivos con el mismo aviso, de 200 m como mucho. Se parte de los datos originales para que la lista no cambie al revisar. */
function build() {
  const out = []; for (const mat of Object.keys(DATA.anchos_pnoa_det.r).sort()) { let c = null;
    for (const r0 of DATA.anchos_pnoa_det.r[mat]) { const r = r0.o || r0, k = r[6]; if (!k) { c = null; continue; }
      if (c && c.k === k && Math.abs(c.b - r[0]) < 1 && r[1] - c.a <= 200) { c.b = r[1]; c.rows.push(r0); } else out.push(c = { mat, a: r[0], b: r[1], k, rows: [r0] }); } }
  out.forEach(x => (x.key = `${x.mat}|${x.a}|${x.b}`)); return out;
}
const med = a => { a = a.filter(v => v != null).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : null; };
const list = () => st.all.filter(x => (st.tab === 'dud' ? x.k !== 2 : x.k === 2) && (!st.mat || x.mat === st.mat)), done = x => CORR.all()[x.key];
async function open(mat, pk) {
  await Promise.all([D.ready(), load('anchos_pnoa_det')]); T.clearTools(); T.frameLayer.clearLayers();
  const all = build(); st = { all, tab: 'dud', mat: '', i: 0 };
  if (mat) { const x = all.find(q => q.mat === mat && pk >= q.a - 1 && pk <= q.b + 1) || all.find(q => q.mat === mat); if (x) { st.tab = x.k === 2 ? 'half' : 'dud'; st.mat = mat; st.i = list().indexOf(x); } else toast(`La ${mat} no tiene anchos por revisar`); }
  if (!mat || !st.mat) { const n = list().findIndex(x => !done(x)); st.i = Math.max(0, n); }
  if (!prev) { prev = { base: S.base, grey: S.grey }; D.setBase('pnoa'); hide(true); }
  render();
}
function close() { if (!prev) return; const p = prev; prev = null; st = null; gen++; hide(false); layer.clearLayers(); D.setBase(p.base, true); if (S.grey !== p.grey) $('#grey').click(); }
const go = n => { const L = list().length; st.i = L ? (st.i + n + L) % L : 0; render(); };
function next() { const L = list(); for (let k = 1; k <= L.length; k++) { const j = (st.i + k) % L.length; if (!done(L[j])) { st.i = j; return render(); } } toast('Lista terminada: no quedan tramos sin revisar'); render(); }
function render() {
  const g = ++gen, L = list(), x = L[st.i], all = CORR.all(), nd = L.filter(done).length, cnt = f => st.all.filter(f).length, mats = [...new Set(st.all.filter(q => (st.tab === 'dud') === (q.k !== 2)).map(q => q.mat))], nl = Object.keys(CORR.loc).length;
  let h = `<div id="rv-root"><div class="ph"><div><h3>Revisión de anchos</h3><p>Confirma o corrige cada tramo sobre la ortofoto</p></div></div>
    <div class="seg pl-tabs"><button type="button" data-rt="dud" aria-pressed="${st.tab === 'dud'}">Dudosos (${cnt(q => q.k !== 2)})</button><button type="button" data-rt="half" aria-pressed="${st.tab === 'half'}">Descartados (${cnt(q => q.k === 2)})</button></div>
    <form class="ed-form" onsubmit="return false"><label class="ef"><span>Carretera</span><select id="rv-mat"><option value="">Todas</option>${mats.map(m => `<option ${m === st.mat ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label></form>`;
  if (!x) h += '<p class="muted">No hay tramos en esta lista.</p>';
  else {
    const c = done(x), cur = i => med(x.rows.map(r => r[i])), est = i => x.rows.some(r => r[i] != null && r[5][i - 2] !== '-'), or = i => med(x.rows.map(r => { const o = r.o || r; return o[7] ? o[7][i - 2] : null; }));
    const v = { cal: cur(2), asf: cur(3) }, sub = (i, k) => (v[k] == null ? 'Sin medida' : `Ahora ${fmtN(v[k], 2)} m${est(i) ? ' (estimado)' : ''}`) + (x.k === 2 && or(i) != null && or(i) !== v[k] ? `. Se midió ${fmtN(or(i), 2)} m` : '');
    h += `<div class="rv-nav"><button type="button" class="btn" id="rv-prev" aria-label="Anterior">◀</button><span>${st.i + 1} de ${L.length} · ${nd} revisado${nd === 1 ? '' : 's'}</span><button type="button" class="btn" id="rv-next" aria-label="Siguiente">▶</button></div>
      <p style="margin:10px 0 0"><b>${esc(x.mat)}</b> · PK ${fmtPK(x.a)} – ${fmtPK(x.b)}<br><span class="${c ? 'muted' : 'warn-t'}" style="font-size:13px">${c ? (c.s === 'ok' ? 'Revisado: los valores están bien.' : 'Revisado y corregido a mano.') : esc(WHY[x.k] || 'Dudoso: ' + DATA.anchos_pnoa_det.dud[x.k] + '.')}</span></p>
      <div class="rv-w">${[['cal', 'Calzada', 2, 'entre líneas de borde'], ['asf', 'Asfalto', 3, 'todo el pavimento']].map(([k, l, i, t]) => `<div style="--c:${COL[k]}"><b>${l}</b><small>${esc(t)}. ${sub(i, k)}</small><input id="rv-${k}" inputmode="decimal" aria-label="${l} en metros" placeholder="sin medida" value="${de(v[k])}"><button type="button" class="btn" data-meas="${k}">Medir en el mapa</button></div>`).join('')}</div>
      <div class="actions"><button type="button" class="btn primary" id="rv-save">Guardar y siguiente</button>${c ? '<button type="button" class="btn" id="rv-undo">Deshacer la revisión</button>' : '<button type="button" class="btn" id="rv-none">No se puede medir</button>'}</div>
      <p class="muted" style="font-size:12.5px;margin:8px 0 0">Si los valores ya están bien, pulsa «Guardar y siguiente» sin cambiarlos. Para medir, toca un borde y luego el otro: se mide en perpendicular al eje.</p>`;
  }
  h += `<div class="sec"><h4>Publicar</h4><p style="font-size:13px;margin:0">${nl ? `Tienes <b>${nl}</b> revisi${nl === 1 ? 'ón' : 'ones'} solo en este navegador. Descarga el fichero y súbelo a GitHub, con el nombre <b>correcciones.json</b>, para que lo vean todos.` : 'No tienes revisiones pendientes de publicar.'}</p>
      ${nl ? `<div class="actions"><button type="button" class="btn" id="rv-down">1. Descargar</button><a class="btn" href="${UPLOAD}" target="_blank" rel="noopener">2. Subir a GitHub</a></div>` : ''}</div></div>`;
  const y = $('#panel').scrollTop; if (document.getElementById('rv-root')) { $('#panel-body').innerHTML = h; $('#panel').scrollTop = y; } else openPanel(h);
  document.querySelectorAll('[data-rt]').forEach(b => (b.onclick = () => { st.tab = b.dataset.rt; st.mat = ''; st.i = Math.max(0, list().findIndex(q => !done(q))); render(); }));
  $('#rv-mat').onchange = e => { st.mat = e.target.value; st.i = Math.max(0, list().findIndex(q => !done(q))); render(); };
  if (nl) $('#rv-down').onclick = () => T.download('correcciones.json', JSON.stringify({ v: 1, r: CORR.all() }, null, 1), 'application/json');
  if (!x) { layer.clearLayers(); return; }
  $('#rv-prev').onclick = () => go(-1); $('#rv-next').onclick = () => go(1);
  const today = new Date().toISOString().slice(0, 10), was = { cal: num($('#rv-cal').value), asf: num($('#rv-asf').value) }, had = done(x);
  $('#rv-save').onclick = async () => {
    const n = { cal: num($('#rv-cal').value), asf: num($('#rv-asf').value) };
    for (const k of ['cal', 'asf']) if (n[k] != null && (n[k] < 2 || n[k] > 30)) return toast('Los anchos deben estar entre 2 y 30 m');
    if (n.cal != null && n.asf != null && n.asf < n.cal) return toast('El asfalto no puede ser más estrecho que la calzada');
    const eq = n.cal === was.cal && n.asf === was.asf;
    if (eq && had) return next();
    if (eq && n.cal == null && n.asf == null) return toast('Mide al menos un ancho, o pulsa «No se puede medir»');
    await CORR.set(x.key, eq ? { s: 'ok', f: today } : { s: 'fix', ...n, f: today }); next();
  };
  if ($('#rv-none')) $('#rv-none').onclick = async () => { await CORR.set(x.key, { s: 'fix', cal: null, asf: null, f: today }); next(); };
  if ($('#rv-undo')) $('#rv-undo').onclick = async () => { if (CORR.pub[x.key]) return toast('Esta revisión ya está publicada: cambia los valores y guarda de nuevo'); await CORR.set(x.key, null); render(); };
  document.querySelectorAll('[data-meas]').forEach(b => (b.onclick = () => measure(x, b.dataset.meas)));
  ['cal', 'asf'].forEach(k => ($('#rv-' + k).oninput = () => draw(x, false)));
  draw(x, true); T.loadSecciones(x.mat).then(() => g === gen && st && draw(x, false));
}
/** Punto del eje y normal (UTM 29) en un PK. */
function frame(mat, pk) {
  const c = T.axisPoint(mat, pk), a = T.axisPoint(mat, pk - 4) || c, b = T.axisPoint(mat, pk + 4) || c; if (!c) return null;
  const C = UTM.fwd(c.lat, c.lng, 29), A = UTM.fwd(a.lat, a.lng, 29), B = UTM.fwd(b.lat, b.lng, 29), l = Math.hypot(B.x - A.x, B.y - A.y); return l ? { x: C.x, y: C.y, nx: (B.y - A.y) / l, ny: -(B.x - A.x) / l } : null; // normal hacia la derecha
}
function draw(x, zoom) {
  layer.clearLayers();
  // el eje de la capa no va siempre centrado en la calzada: se usa el centro que dan las secciones
  const sec = T.secCache[x.mat], off = pk => { const q = sec && sec.s.reduce((m, s) => { const o = s.o || s; return o.c1 == null && o.a1 == null ? m : !m || Math.abs(s.pk - pk) < Math.abs(m.pk - pk) ? s : m; }, null); if (!q || Math.abs(q.pk - pk) > 40) return 0; const o = q.o || q; return o.a1 != null ? (o.a1 + o.a2) / 2 : (o.c1 + o.c2) / 2; };
  const n = Math.max(2, Math.ceil((x.b - x.a) / 5)), F = []; for (let i = 0; i <= n; i++) { const pk = x.a + (x.b - x.a) * i / n, f = frame(x.mat, pk); if (f) F.push({ ...f, o: off(pk) }); }
  const pt = (f, d) => { const u = UTM.inv(f.x + f.nx * d, f.y + f.ny * d, 29); return [u.lat, u.lng]; };
  for (const k of ['asf', 'cal']) { const w = num(($('#rv-' + k) || {}).value); if (w == null) continue; for (const s of [-1, 1]) { const ll = F.map(f => pt(f, f.o + s * w / 2)); L.polyline(ll, { color: '#000', weight: 5, opacity: .45, interactive: false }).addTo(layer); L.polyline(ll, { color: COL[k], weight: 2.5, dashArray: k === 'asf' ? '8 5' : null, interactive: false }).addTo(layer); } }
  [F[0], F[F.length - 1]].forEach((f, i) => { if (!f) return; L.polyline([pt(f, -9), pt(f, 9)], { color: '#fff', weight: 2, interactive: false }).addTo(layer); L.marker(pt(f, 9), { interactive: false, icon: L.divIcon({ className: 'lbl-ico', iconSize: [0, 0], html: `<span class="med-pk">PK ${fmtPK(i ? x.b : x.a)}</span>` }) }).addTo(layer); });
  if (zoom && F.length > 1) { const m = F[F.length >> 1], bb = L.latLngBounds(F.map(f => pt(f, 0))), pad = D.isMobile() ? { paddingTopLeft: [20, 120], paddingBottomRight: [70, innerHeight * 0.55] } : { paddingTopLeft: [410, 70], paddingBottomRight: [80, 40] };
    map.fitBounds(bb, { ...pad, maxZoom: 20, animate: false }); if (map.getZoom() < 18) { const c = pt(m, 0); map.fitBounds(L.latLngBounds([c, c]), { ...pad, maxZoom: 19, animate: false }); } }
}
function measure(x, k) {
  let p0 = null; const nm = k === 'cal' ? 'la línea de borde' : 'el borde del asfalto';
  T.pick(`Toca ${nm} de un lado`, ll => {
    if (!ll) return;
    const u = UTM.fwd(ll.lat, ll.lng, 29);
    if (!p0) { p0 = u; L.circleMarker(ll, { radius: 5, color: '#fff', weight: 2, fillColor: COL[k], fillOpacity: 1, interactive: false }).addTo(layer); $('#pick-msg').textContent = `Ahora ${nm} del otro lado`; return; }
    // distancia perpendicular al eje, aunque los dos toques no queden enfrentados
    let best = null; for (const s of T.segs(x.mat)) { const r = D.pkOnSegment(s, ll); if (!best || r.d < best.d) best = r; }
    const f = frame(x.mat, best.pk), w = f ? Math.abs((u.x - p0.x) * f.nx + (u.y - p0.y) * f.ny) : 0; T.pickEnd();
    if (w < 2 || w > 30) { draw(x, false); return toast(`Ancho de ${fmtN(w, 2)} m: vuelve a medirlo`); }
    const inp = $('#rv-' + k); if (!inp) return; inp.value = de(Math.round(w * 100) / 100); draw(x, false);
  });
}
document.addEventListener('click', e => { const a = e.target.closest('[data-review]'); if (a) { e.preventDefault(); open(a.dataset.review || null, +a.dataset.pk || 0); } });
// al cerrar el panel o abrir otra cosa en él, vuelve el mapa que había
$('#panel-close').addEventListener('click', close);
addEventListener('pagehide', close); // si se cierra la pestaña a medias, no se queda la ortofoto como mapa base
new MutationObserver(() => { if (prev && !document.getElementById('rv-root')) close(); }).observe($('#panel-body'), { childList: true });
window.DPH_REVISION = { open, build };
})();
