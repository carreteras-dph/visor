/* Asistente de IA del visor.
 * El modelo de lenguaje NO recibe los datos: recibe un juego de funciones (consultar PK, filtrar tramos,
 * estadísticas, mostrar en el mapa…) que se ejecutan aquí, en el navegador, sobre los datos del visor.
 * Así cada cifra de la respuesta sale de una consulta real y el mapa muestra lo que se responde.
 *
 * Conexión (ai-config.js):
 *  - proxy: URL de un intermediario propio (tools/ai-proxy) que guarda la clave del servicio de IA. Recomendado.
 *  - sin proxy: el administrador puede poner su propia clave de la API de Anthropic en Ajustes;
 *    se guarda solo en ese navegador. No usar en equipos compartidos.
 */
(() => {
'use strict';
const D = window.DPH, T = window.DPH_TOOLS;
if (!D || !T) return;
const { $, esc, fmtPK, fmtN, DATA, load, map, CLS, UTM } = D;

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* */ } }
};
const CFG = Object.assign({ proxy: '', model: 'claude-sonnet-5-5', accessCode: '', maxTurns: 8 }, window.DPH_AI_CONFIG || {});
const MODELS = [['claude-sonnet-5-5', 'Claude Sonnet 5.5 (equilibrado)'], ['claude-haiku-5-5', 'Claude Haiku 5.5 (rápido y barato)'], ['claude-opus-5-5', 'Claude Opus 5.5 (más capaz)']];
const user = () => Object.assign({ key: '', model: CFG.model, code: '' }, LS.get('dph-ai', {}));
const DEG = Math.PI / 180;

/* ================================================================
   Utilidades de datos
   ================================================================ */
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const normMat = s => { const m = String(s || '').toUpperCase().replace(/\s/g, '').match(/^([A-Z]+)-?(\d+)$/); return m ? `${m[1]}-${m[2]}` : String(s || '').toUpperCase().trim(); };
const pkIn = v => typeof v === 'number' ? v : T.parsePK(v);
const km = m => Math.round(m / 10) / 100;
const lbl = (cls, v) => { const it = CLS[cls] && CLS[cls].items.find(i => i.v === v); return it ? (it.d ? `${it.l} (${it.d})` : it.l) : v; };
const roadExists = m => DATA.carreteras.features.some(f => f.properties.mat === m);
const LAYERS = {
  trafico: { campos: { imd: 'IMD total (veh/día)', imdp: 'IMD de pesados (veh/día)', int: 'intervalo de IMD', cat: 'categoría de tráfico pesado (T2…T42)', sis: 'origen del dato (aforo/estimada)' } },
  anchura: { campos: { v: "clase de anchura de calzada: '<5', '5-7' o '>7' (metros)" } },
  pavimento: { campos: { v: "tipo de pavimento: 'A' aglomerado, 'R' riego" } },
  limitaciones: { campos: { masa: "masa máxima (texto, p. ej. '10T')", anch: 'anchura máxima (texto)', alt: 'altura máxima (texto)', razon: 'motivo', ubic: 'ubicación' } },
  carreteras: { campos: { zona: "zona de conservación: 'NORTE' o 'SUR'", tit: 'titular', den: 'denominación' } }
};
const num = v => { const m = String(v ?? '').replace(',', '.').match(/-?\d+(\.\d+)?/); return m ? +m[0] : NaN; };
function cmp(a, op, b) {
  const na = typeof a === 'number' ? a : num(a), nb = num(b);
  switch (op) {
    case '>': return na > nb; case '>=': return na >= nb; case '<': return na < nb; case '<=': return na <= nb;
    case '!=': return norm(a) !== norm(b);
    case 'contiene': return norm(a).includes(norm(b));
    default: return norm(a) === norm(b);
  }
}
const featOf = (mat, a, b) => T.axisParts(mat, a, b).map(p => ({ type: 'Feature', properties: { mat }, geometry: { type: 'LineString', coordinates: p.coords } }));
function show(features, fit = true) {
  D.highlight(features);
  if (fit && features.length) D.fitFeatures(features);
}
/* reparto de los tramos por municipio (se calcula una vez) */
let MUNI = null;
function muniIndex() {
  if (MUNI) return MUNI;
  const rings = DATA.municipios.features.map(f => ({ n: f.properties.nombre, r: (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map(p => p[0]) }));
  rings.forEach(m => { const xs = m.r.flat().map(c => c[0]), ys = m.r.flat().map(c => c[1]); m.b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; });
  const inside = (r, x, y) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
  const at = (x, y) => { for (const m of rings) if (x >= m.b[0] && x <= m.b[2] && y >= m.b[1] && y <= m.b[3] && m.r.some(r => inside(r, x, y))) return m.n; return null; };
  MUNI = {}; // municipio → { mat → metros }
  const add = (src, f) => D.partsOf(f.geometry).forEach(c => { for (let i = 0; i < c.length - 1; i++) {
    const x = (c[i][0] + c[i + 1][0]) / 2, y = (c[i][1] + c[i + 1][1]) / 2, n = at(x, y); if (!n) continue;
    const d = D.haversine(L.latLng(c[i][1], c[i][0]), L.latLng(c[i + 1][1], c[i + 1][0]));
    const o = (MUNI[n] = MUNI[n] || { carreteras: {}, caminos: {} });
    o[src][f.properties.mat] = (o[src][f.properties.mat] || 0) + d; } });
  DATA.carreteras.features.forEach(f => add('carreteras', f));
  (DATA.caminos ? DATA.caminos.features : []).forEach(f => add('caminos', f));
  return MUNI;
}
const findMuni = name => { const n = norm(name); const all = DATA.municipios.features.map(f => f.properties.nombre);
  return all.find(x => norm(x) === n) || all.find(x => norm(x).includes(n)) || all.find(x => n.includes(norm(x))); };

/* ================================================================
   Funciones que puede usar el modelo
   ================================================================ */
const TOOLS = [
  { name: 'buscar', description: 'Busca carreteras provinciales (HU-), caminos (HV-), otras carreteras (estatales, autonómicas), municipios y núcleos por matrícula o por nombre. Úsala cuando el usuario cite un lugar o una carretera de forma imprecisa.',
    input_schema: { type: 'object', properties: { texto: { type: 'string' } }, required: ['texto'] },
    label: i => `Buscar "${i.texto}"`,
    run({ texto }) {
      const q = norm(texto), m = normMat(texto), out = { carreteras: [], caminos: [], otras_redes: [], municipios: [], nucleos: [] };
      const seen = new Set();
      DATA.carreteras.features.forEach(f => { const p = f.properties; if (seen.has(p.mat)) return;
        if (p.mat === m || norm(p.mat).includes(q) || norm(p.den).includes(q) || norm(p.ori).includes(q) || norm(p.fin_).includes(q)) { seen.add(p.mat); out.carreteras.push({ matricula: p.mat, denominacion: p.den, longitud_m: T.roadEnd(p.mat) }); } });
      (DATA.caminos?.features || []).forEach(f => { const p = f.properties; if (p.mat === m || norm(p.mat).includes(q) || norm(p.den).includes(q)) out.caminos.push({ matricula: p.mat, denominacion: p.den, longitud_m: Math.round(p.lt) }); });
      (DATA.otras_redes?.features || []).forEach(f => { const p = f.properties; if (norm(p.mat) === norm(m) || norm(p.mat).includes(q)) out.otras_redes.push({ matricula: p.mat, red: p.red, titular: p.tit || '' }); });
      (DATA.municipios?.features || []).forEach(f => { if (norm(f.properties.nombre).includes(q)) out.municipios.push(f.properties.nombre); });
      (DATA.nucleos?.features || []).forEach(f => { if (norm(f.properties.nombre).includes(q)) out.nucleos.push({ nombre: f.properties.nombre, municipio: f.properties.mun }); });
      Object.keys(out).forEach(k => { if (out[k].length > 25) out[k] = out[k].slice(0, 25).concat(['…']); });
      return out;
    } },
  { name: 'ficha_carretera', description: 'Datos completos de una carretera provincial: denominación, origen y final, longitud, zona de conservación, y reparto por PK de anchura, pavimento, tráfico (IMD), limitaciones (puentes, gálibos) y estaciones de aforo.',
    input_schema: { type: 'object', properties: { matricula: { type: 'string', description: 'p. ej. HU-3110' }, mostrar_en_mapa: { type: 'boolean', description: 'resaltar y encuadrar la carretera (por defecto sí)' } }, required: ['matricula'] },
    label: i => `Ficha ${normMat(i.matricula)}`,
    run({ matricula, mostrar_en_mapa = true }) {
      const mat = normMat(matricula); if (!roadExists(mat)) return { error: `No existe la carretera provincial ${mat}. Usa "buscar".` };
      const p = T.roadInfo(mat), end = T.roadEnd(mat);
      const ev = (name, fn) => (DATA[name] ? DATA[name].features.filter(f => f.properties.mat === mat).sort((a, b) => a.properties.ini - b.properties.ini).map(fn) : []);
      if (mostrar_en_mapa) show(featOf(mat, 0, end));
      return { matricula: mat, denominacion: p.den, origen: p.ori, final: p.fin_, titular: p.tit, zona_conservacion: p.zona, longitud_m: end,
        anchura: ev('anchura', f => ({ pk: `${fmtPK(f.properties.ini)}–${fmtPK(f.properties.fin)}`, clase: lbl('anch', f.properties.v) })),
        pavimento: ev('pavimento', f => ({ pk: `${fmtPK(f.properties.ini)}–${fmtPK(f.properties.fin)}`, tipo: lbl('pav', f.properties.v) })),
        trafico: ev('trafico', f => ({ pk: `${fmtPK(f.properties.ini)}–${fmtPK(f.properties.fin)}`, imd: f.properties.imd, imd_pesados: f.properties.imdp, categoria: f.properties.cat, origen: f.properties.sis })),
        limitaciones: ev('limitaciones', f => ({ pk: `${fmtPK(f.properties.ini)}–${fmtPK(f.properties.fin)}`, motivo: f.properties.razon, ubicacion: f.properties.ubic, masa: f.properties.masa, anchura: f.properties.anch, altura: f.properties.alt })),
        aforos: ev('aforos', f => ({ pk: fmtPK(f.properties.pk), tipo: f.properties.tipo, año: f.properties.anyo, imd: f.properties.imd, pesados_pct: f.properties.pes })) };
    } },
  { name: 'consultar_pk', description: 'Qué hay en un PK concreto de una carretera provincial: anchura, pavimento, tráfico, limitaciones, coordenadas. Por defecto centra el mapa allí y abre la ficha.',
    input_schema: { type: 'object', properties: { matricula: { type: 'string' }, pk: { type: ['string', 'number'], description: "PK como '12+300' o en metros (12300)" }, ir_al_punto: { type: 'boolean' } }, required: ['matricula', 'pk'] },
    label: i => `PK ${typeof i.pk === 'number' ? fmtPK(i.pk) : i.pk} de ${normMat(i.matricula)}`,
    run({ matricula, pk, ir_al_punto = true }) {
      const mat = normMat(matricula), m = pkIn(pk); if (!roadExists(mat)) return { error: `No existe ${mat}` };
      const end = T.roadEnd(mat); if (!(m >= 0 && m <= end)) return { error: `PK fuera de rango: la ${mat} va del 0+000 al ${fmtPK(end)}` };
      const ll = T.axisPoint(mat, m), u = UTM.fwd(ll.lat, ll.lng, 29), s = n => (T.segAt(n, mat, m) || { properties: {} }).properties;
      const lim = DATA.limitaciones ? DATA.limitaciones.features.filter(f => f.properties.mat === mat && Math.abs((f.properties.ini + f.properties.fin) / 2 - m) < 1000).map(f => ({ pk: fmtPK(f.properties.ini), motivo: f.properties.razon, masa: f.properties.masa, anchura: f.properties.anch })) : [];
      if (ir_al_punto) D.gotoPK(mat, m);
      const tr = s('trafico');
      return { matricula: mat, pk: fmtPK(m), denominacion: T.roadInfo(mat).den, anchura: lbl('anch', s('anchura').v), pavimento: lbl('pav', s('pavimento').v),
        imd: tr.imd, imd_pesados: tr.imdp, categoria_pesados: tr.cat, limitaciones_a_menos_de_1km: lim,
        coordenadas: { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6), x_utm29: Math.round(u.x), y_utm29: Math.round(u.y) } };
    } },
  { name: 'filtrar_tramos', description: 'Busca en toda la red (o en una carretera) los tramos que cumplen una condición sobre una capa del inventario, y los resalta en el mapa. Capas y campos: ' +
      Object.entries(LAYERS).map(([k, v]) => `${k} → ${Object.entries(v.campos).map(([c, d]) => `${c}: ${d}`).join('; ')}`).join(' | '),
    input_schema: { type: 'object', properties: {
      capa: { type: 'string', enum: Object.keys(LAYERS) }, campo: { type: 'string' },
      operador: { type: 'string', enum: ['=', '!=', '>', '>=', '<', '<=', 'contiene'] }, valor: { type: ['string', 'number'] },
      matricula: { type: 'string', description: 'opcional: limitar a una carretera' }, resaltar: { type: 'boolean' } }, required: ['capa', 'campo', 'operador', 'valor'] },
    label: i => `Filtrar ${i.capa}: ${i.campo} ${i.operador} ${i.valor}`,
    run({ capa, campo, operador, valor, matricula, resaltar = true }) {
      const G = DATA[capa]; if (!G) return { error: 'Capa no cargada' };
      const mat = matricula ? normMat(matricula) : null;
      const seen = new Set(), rows = [];
      G.features.forEach(f => { const p = f.properties; if (mat && p.mat !== mat) return;
        const key = p.mat + '|' + p.ini + '|' + p.fin; if (seen.has(key)) return;
        if (cmp(p[campo], operador, valor)) { seen.add(key); rows.push(p); } });
      const tot = capa === 'carreteras' ? rows.reduce((s, p) => s + (p.fin - p.ini), 0) : rows.reduce((s, p) => s + (p.fin - p.ini), 0);
      if (resaltar) show(rows.flatMap(p => featOf(p.mat, p.ini, p.fin)));
      const byMat = {}; rows.forEach(p => (byMat[p.mat] = (byMat[p.mat] || 0) + (p.fin - p.ini)));
      return { tramos_encontrados: rows.length, carreteras: Object.keys(byMat).length, longitud_total_km: km(tot),
        por_carretera_km: Object.fromEntries(Object.entries(byMat).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, km(v)])),
        tramos: rows.slice(0, 60).map(p => ({ matricula: p.mat, pk: `${fmtPK(p.ini)}–${fmtPK(p.fin)}`, valor: p[campo], ...(capa === 'trafico' ? { imd: p.imd } : {}) })),
        nota: rows.length > 60 ? `Se muestran 60 de ${rows.length} tramos` : undefined };
    } },
  { name: 'estadisticas_red', description: 'Resumen de la red provincial: km y número de carreteras agrupados por zona de conservación, pavimento, anchura, intervalo de IMD, categoría de pesados o municipio. También km y número de caminos.',
    input_schema: { type: 'object', properties: { agrupar_por: { type: 'string', enum: ['total', 'zona', 'pavimento', 'anchura', 'intervalo_imd', 'categoria_pesados', 'municipio'] } }, required: ['agrupar_por'] },
    label: i => `Estadísticas por ${i.agrupar_por.replace('_', ' ')}`,
    run({ agrupar_por }) {
      const road = DATA.carreteras.features, mats = new Set(road.map(f => f.properties.mat));
      const totalKm = km([...mats].reduce((s, m) => s + T.roadEnd(m), 0));
      if (agrupar_por === 'total') return { carreteras_provinciales: mats.size, km_carreteras: totalKm, caminos: (DATA.caminos?.features || []).length, km_caminos: km((DATA.caminos?.features || []).reduce((s, f) => s + f.properties.lt, 0)) };
      const ev = { zona: ['carreteras', 'zona', null], pavimento: ['pavimento', 'v', 'pav'], anchura: ['anchura', 'v', 'anch'], intervalo_imd: ['trafico', 'int', 'imd'], categoria_pesados: ['trafico', 'cat', 'cat'] }[agrupar_por];
      if (ev) {
        const out = {}, seen = new Set();
        DATA[ev[0]].features.forEach(f => { const p = f.properties, k = p.mat + '|' + p.ini + '|' + p.fin; if (seen.has(k)) return; seen.add(k);
          const g = ev[2] ? lbl(ev[2], p[ev[1]]) : p[ev[1]]; const o = (out[g] = out[g] || { m: 0, mats: new Set() }); o.m += p.fin - p.ini; o.mats.add(p.mat); });
        return { total_km_red: totalKm, grupos: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { km: km(v.m), carreteras: v.mats.size }])) };
      }
      const M = muniIndex();
      return { nota: 'km calculados sobre la geometría de los ejes dentro de cada término', municipios: Object.fromEntries(Object.entries(M).sort((a, b) => a[0].localeCompare(b[0])).map(([n, o]) => [n, {
        km_carreteras: km(Object.values(o.carreteras).reduce((s, v) => s + v, 0)), carreteras: Object.keys(o.carreteras).length,
        km_caminos: km(Object.values(o.caminos).reduce((s, v) => s + v, 0)) }])) };
    } },
  { name: 'red_en_municipio', description: 'Carreteras provinciales y caminos que pasan por un término municipal, con los km dentro del término. Resalta el término y la red en el mapa.',
    input_schema: { type: 'object', properties: { municipio: { type: 'string' } }, required: ['municipio'] },
    label: i => `Red en ${i.municipio}`,
    run({ municipio }) {
      const n = findMuni(municipio); if (!n) return { error: `No encuentro el municipio "${municipio}"` };
      const o = muniIndex()[n] || { carreteras: {}, caminos: {} }, f = DATA.municipios.features.find(x => x.properties.nombre === n);
      const list = obj => Object.entries(obj).filter(x => x[1] > 50).sort((a, b) => b[1] - a[1]).map(([m, d]) => ({ matricula: m, km_en_termino: km(d) }));
      const roads = list(o.carreteras);
      show(roads.flatMap(r => featOf(r.matricula, 0, T.roadEnd(r.matricula))), false);
      D.fitFeatures([f]);
      return { municipio: n, carreteras: roads.map(r => ({ ...r, denominacion: T.roadInfo(r.matricula).den })), caminos: list(o.caminos),
        km_carreteras: km(roads.reduce((s, r) => s + r.km_en_termino * 1000, 0)), nucleos: (DATA.nucleos?.features || []).filter(x => x.properties.mun === n).map(x => x.properties.nombre) };
    } },
  { name: 'punto_mas_cercano', description: 'Carretera provincial más cercana a unas coordenadas (WGS84 lat/lng o UTM 29N ETRS89 x/y), con su PK y la distancia al eje. Sirve para situar un punto que da el usuario.',
    input_schema: { type: 'object', properties: { lat: { type: 'number' }, lng: { type: 'number' }, x_utm: { type: 'number' }, y_utm: { type: 'number' } } },
    label: () => 'Situar punto',
    run({ lat, lng, x_utm, y_utm }) {
      const ll = x_utm != null ? (p => L.latLng(p[0], p[1]))(UTM.inv(x_utm, y_utm, 29)) : L.latLng(lat, lng);
      if (!isFinite(ll.lat) || !isFinite(ll.lng)) return { error: 'Coordenadas no válidas' };
      const n = T.nearest(ll); if (!n) return { error: 'Sin resultado' };
      D.pin(ll); map.setView(ll, 16);
      return { matricula: n.mat, pk: fmtPK(n.pk), distancia_al_eje_m: Math.round(n.d * 10) / 10, margen: n.side, denominacion: T.roadInfo(n.mat).den };
    } },
  { name: 'mostrar_en_mapa', description: 'Resalta y encuadra en el mapa una carretera completa o un tramo entre dos PK.',
    input_schema: { type: 'object', properties: { matricula: { type: 'string' }, pk_inicio: { type: ['string', 'number'] }, pk_fin: { type: ['string', 'number'] } }, required: ['matricula'] },
    label: i => `Mostrar ${normMat(i.matricula)}`,
    run({ matricula, pk_inicio, pk_fin }) {
      const mat = normMat(matricula); if (!roadExists(mat)) return { error: `No existe ${mat}` };
      const a = pk_inicio != null ? pkIn(pk_inicio) : 0, b = pk_fin != null ? pkIn(pk_fin) : T.roadEnd(mat);
      show(featOf(mat, Math.min(a, b), Math.max(a, b))); return { ok: true, matricula: mat, tramo: `${fmtPK(Math.min(a, b))}–${fmtPK(Math.max(a, b))}` };
    } },
  { name: 'cambiar_tema', description: 'Cambia el tema con el que se colorea la red en el mapa.',
    input_schema: { type: 'object', properties: { tema: { type: 'string', enum: Object.keys(D.STYLE) } }, required: ['tema'] },
    label: i => `Tema: ${(D.STYLE[i.tema] || {}).label || i.tema}`,
    run({ tema }) { if (!D.STYLE[tema]) return { error: 'Tema no válido' }; D.applyStyle(tema); return { ok: true, tema: D.STYLE[tema].label }; } },
  { name: 'capa_wms', description: 'Activa o desactiva una capa externa (WMS) en el mapa. Identificadores disponibles: ' + D.WMS_ALL.map(w => `${w.id} (${w.label})`).join('; '),
    input_schema: { type: 'object', properties: { id: { type: 'string', enum: D.WMS_ALL.map(w => w.id) }, activar: { type: 'boolean' } }, required: ['id', 'activar'] },
    label: i => `${i.activar ? 'Activar' : 'Quitar'} capa ${(D.WMS_ALL.find(w => w.id === i.id) || {}).label || i.id}`,
    run({ id, activar }) { const it = D.WMS_ALL.find(w => w.id === id); if (!it) return { error: 'Capa desconocida' };
      D.setWms(it, activar); const cb = document.getElementById('wms-' + id); if (cb) cb.checked = activar; return { ok: true, capa: it.label, organismo: it.org }; } },
  { name: 'perfil_longitudinal', description: 'Calcula el perfil del terreno a lo largo del eje entre dos PK (cotas, desnivel, pendiente máxima y tramos con pendiente superior a un umbral) y abre el gráfico. El terreno es orientativo (modelo SRTM/EU-DEM).',
    input_schema: { type: 'object', properties: { matricula: { type: 'string' }, pk_inicio: { type: ['string', 'number'] }, pk_fin: { type: ['string', 'number'] }, umbral_pendiente: { type: 'number', description: '% (por defecto 7)' } }, required: ['matricula'] },
    label: i => `Perfil ${normMat(i.matricula)}`,
    async run({ matricula, pk_inicio, pk_fin, umbral_pendiente = 7 }) {
      const mat = normMat(matricula); if (!roadExists(mat)) return { error: `No existe ${mat}` };
      const a = pk_inicio != null ? pkIn(pk_inicio) : 0, b = pk_fin != null ? pkIn(pk_fin) : T.roadEnd(mat);
      const pts = await T.profileData(mat, a, b), st = T.profileStats(pts, umbral_pendiente);
      T.openProfile(mat, a, b);
      return { matricula: mat, tramo: `${fmtPK(a)}–${fmtPK(b)}`, cota_max_m: Math.round(st.zmax), cota_min_m: Math.round(st.zmin), subida_m: Math.round(st.up), bajada_m: Math.round(st.down),
        pendiente_max_pct: Math.round(st.maxG * 10) / 10, en_pk: fmtPK(st.maxAt || 0),
        tramos_sobre_umbral: st.steep.slice(0, 30).map(s => ({ pk: `${fmtPK(s.a)}–${fmtPK(s.b)}`, pendiente_pct: Math.round(s.g * 10) / 10 })), fuente: 'Terreno orientativo (SRTM/EU-DEM)' };
    } },
  { name: 'abrir_herramienta', description: 'Abre una herramienta del visor ya rellenada: "planos" (serie de planos a escala para imprimir), "perfil" (perfil longitudinal) o "medicion" (medición y presupuesto entre dos PK).',
    input_schema: { type: 'object', properties: { herramienta: { type: 'string', enum: ['planos', 'perfil', 'medicion'] }, matricula: { type: 'string' }, pk_inicio: { type: ['string', 'number'] }, pk_fin: { type: ['string', 'number'] } }, required: ['herramienta', 'matricula'] },
    label: i => `Abrir ${i.herramienta} · ${normMat(i.matricula)}`,
    run({ herramienta, matricula, pk_inicio, pk_fin }) {
      const mat = normMat(matricula); if (!roadExists(mat)) return { error: `No existe ${mat}` };
      const a = pk_inicio != null ? pkIn(pk_inicio) : undefined, b = pk_fin != null ? pkIn(pk_fin) : undefined;
      if (herramienta === 'planos') T.openPlanos(mat, a, b); else if (herramienta === 'perfil') T.openProfile(mat, a, b); else T.openMedicion(mat, a, b);
      return { ok: true, abierta: herramienta, nota: 'La herramienta se ha abierto en el panel lateral; el usuario puede ajustar las opciones.' };
    } }
];

const SYSTEM = () => `Eres el asistente del visor de la red de carreteras y caminos de la Diputación Provincial de Huelva. Respondes en español, de forma breve y concreta, a técnicos del Servicio de Carreteras.

Reglas:
- Toda cifra (longitudes, PK, IMD, anchuras, limitaciones, cotas…) debe salir de una función. Nunca inventes ni estimes datos de la red. Si un dato no está en el visor, dilo.
- Los PK se escriben como 12+300. Las longitudes en km con un decimal salvo que importe el detalle.
- La anchura del inventario es por clases (<5, 5–7, >7 m), no un valor medido. El terreno del perfil es orientativo.
- Usa el mapa: resalta o encuadra lo que respondes. Si abres una herramienta, dilo en una frase.
- Indica de qué capa sale la respuesta (p. ej. "según el inventario de tráfico").
- No das asesoramiento jurídico vinculante. Para preguntas legales, orienta y recomienda la comprobación del técnico o del servicio jurídico.
- No puedes modificar datos: solo consultar y mostrar.
- Formato: párrafos cortos y, si hay varias filas, una lista con guiones. Sin tablas grandes ni títulos.

Datos del visor: ${DATA.carreteras ? new Set(DATA.carreteras.features.map(f => f.properties.mat)).size : '?'} carreteras provinciales (HU-), ${DATA.caminos ? DATA.caminos.features.length : '?'} caminos provinciales (HV-), inventario de anchura y pavimento (anuario 2024), tráfico por tramos (IMD, pesados, categoría), limitaciones (puentes y gálibos), estaciones de aforo, municipios y núcleos. Fecha de hoy: ${new Date().toLocaleDateString('es-ES')}.`;

/* ================================================================
   Conexión con el modelo
   ================================================================ */
async function callModel(messages) {
  const u = user();
  const body = { model: u.model || CFG.model, max_tokens: 1600, system: SYSTEM(), messages,
    tools: TOOLS.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema })) };
  let res;
  if (CFG.proxy) {
    res = await fetch(CFG.proxy, { method: 'POST', headers: { 'content-type': 'application/json', ...(u.code || CFG.accessCode ? { 'x-visor-code': u.code || CFG.accessCode } : {}) }, body: JSON.stringify(body) });
  } else if (u.key) {
    res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-api-key': u.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
  } else throw Object.assign(new Error('El asistente no está configurado.'), { setup: true });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((j.error && (j.error.message || j.error)) || `Error ${res.status} del servicio de IA`);
  return j;
}

/* ================================================================
   Interfaz
   ================================================================ */
const root = document.createElement('aside');
root.id = 'ai'; root.hidden = true; root.setAttribute('aria-label', 'Asistente de IA');
root.innerHTML = `<div class="ai-head"><b>Asistente</b><span class="ai-badge">IA</span><span class="ai-sp"></span>
  <button class="icon-btn" id="ai-new" title="Nueva conversación" aria-label="Nueva conversación"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
  <button class="icon-btn" id="ai-set" title="Ajustes" aria-label="Ajustes del asistente"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg></button>
  <button class="icon-btn" id="ai-close" aria-label="Cerrar asistente"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
  <div class="ai-body" id="ai-body"></div>
  <form class="ai-foot" id="ai-form"><textarea id="ai-in" rows="1" placeholder="Pregunta sobre la red, un PK, un municipio…" aria-label="Pregunta"></textarea>
  <button class="ai-send" aria-label="Enviar"><svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button></form>
  <div class="ai-note">Respuestas generadas por IA con los datos del visor. Compruébalas antes de usarlas en un expediente.</div>`;
document.body.appendChild(root);
const fab = document.createElement('button');
fab.className = 'fab'; fab.id = 'b-ai'; fab.title = 'Asistente de IA'; fab.setAttribute('aria-label', 'Asistente de IA');
fab.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M18 15l.8 2.2 2.2.8-2.2.8L18 21l-.8-2.2-2.2-.8 2.2-.8z"/></svg>';
$('#tools').insertBefore(fab, $('#b-layers'));

const body = $('#ai-body'), inp = $('#ai-in');
let HIST = [], busy = false;
const SUG = ['¿Cuántos km de red provincial hay por zona de conservación?', '¿Qué tramos tienen más de 2.000 vehículos al día?', 'Llévame al PK 12+300 de la HU-4103', '¿Qué carreteras pasan por Almonte?', '¿Hay puentes limitados a menos de 20 t?', 'Perfil longitudinal de la HU-3110'];

function md(t) {
  const lines = esc(t).split('\n'); let html = '', list = null;
  const inline = s => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>').replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:]|$)/g, '$1<i>$2</i>');
  for (const l of lines) {
    const li = l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
    if (li) { if (!list) { list = /^\s*\d/.test(l) ? 'ol' : 'ul'; html += `<${list}>`; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (list) { html += `</${list}>`; list = null; }
    if (l.trim()) html += `<p>${inline(l.replace(/^#+\s*/, ''))}</p>`;
  }
  if (list) html += `</${list}>`;
  return html;
}
function welcome() {
  body.innerHTML = `<div class="ai-hello"><p>Puedo consultar el inventario de la red, situar PK y municipios, filtrar tramos, sacar estadísticas y abrir las herramientas de planos, perfil y medición. Lo que encuentre te lo muestro en el mapa.</p>
    <div class="ai-sug">${SUG.map(s => `<button type="button">${esc(s)}</button>`).join('')}</div></div>`;
  body.querySelectorAll('.ai-sug button').forEach(b => (b.onclick = () => ask(b.textContent)));
}
function settings() {
  const u = user();
  body.innerHTML = `<form class="ed-form ai-cfg" id="ai-cfg"><h4>Conexión con el servicio de IA</h4>
    ${CFG.proxy ? `<p class="lg-note">Este visor usa el intermediario de la Diputación (<code>${esc(CFG.proxy)}</code>); la clave del servicio no está en el navegador.</p>
      <label class="ef"><span>Código de acceso</span><input id="ai-code" type="password" value="${esc(u.code)}" autocomplete="off"></label>` :
    `<p class="lg-note">No hay intermediario configurado. Como administrador puedes usar tu propia clave de la API de Anthropic: se guarda <b>solo en este navegador</b> y viaja directamente a Anthropic. No la pongas en equipos compartidos. Para el uso por el personal, configura el intermediario (ver README).</p>
      <label class="ef"><span>Clave de API</span><input id="ai-key" type="password" value="${esc(u.key)}" placeholder="sk-ant-…" autocomplete="off"></label>`}
    <label class="ef"><span>Modelo</span><select id="ai-model">${MODELS.map(([v, l]) => `<option value="${v}" ${v === u.model ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <div class="actions"><button class="btn primary">Guardar</button>${u.key ? '<button class="btn" type="button" id="ai-forget">Borrar clave</button>' : ''}<button class="btn" type="button" id="ai-back">Volver</button></div></form>`;
  $('#ai-cfg').onsubmit = e => { e.preventDefault(); LS.set('dph-ai', { ...u, model: $('#ai-model').value, ...(CFG.proxy ? { code: $('#ai-code').value.trim() } : { key: $('#ai-key').value.trim() }) }); D.toast('Ajustes guardados'); HIST.length ? redraw() : welcome(); };
  $('#ai-back').onclick = () => (HIST.length ? redraw() : welcome());
  const f = $('#ai-forget'); if (f) f.onclick = () => { LS.set('dph-ai', { ...u, key: '' }); settings(); };
}
/* conversación visible: lista de {role, html} */
let VIEW = [];
function redraw() {
  body.innerHTML = VIEW.map(v => v.role === 'user' ? `<div class="ai-u">${esc(v.text)}</div>` : `<div class="ai-a">${v.chips && v.chips.length ? `<div class="ai-tl">${v.chips.map(c => `<span class="${c.err ? 'err' : ''}">${esc(c.t)}</span>`).join('')}</div>` : ''}${v.html || ''}</div>`).join('');
  body.scrollTop = body.scrollHeight;
}
async function ask(text) {
  text = String(text || '').trim(); if (!text || busy) return;
  busy = true; inp.value = ''; autosize();
  VIEW.push({ role: 'user', text }); const cur = { role: 'a', chips: [], html: '<p class="ai-wait"><span class="spin"></span> Pensando…</p>' }; VIEW.push(cur); redraw();
  HIST.push({ role: 'user', content: text });
  try {
    await D.ready(); await Promise.all(['anchura', 'pavimento', 'trafico', 'limitaciones', 'aforos', 'municipios', 'nucleos'].map(n => load(n).catch(() => null)));
    for (let turn = 0; turn < CFG.maxTurns; turn++) {
      const r = await callModel(trimHistory(HIST));
      HIST.push({ role: 'assistant', content: r.content });
      const texts = r.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
      const uses = r.content.filter(c => c.type === 'tool_use');
      if (texts) cur.html = md(texts);
      if (r.stop_reason !== 'tool_use' || !uses.length) break;
      cur.html = (texts ? md(texts) : '') + '<p class="ai-wait"><span class="spin"></span> Consultando…</p>'; redraw();
      const results = [];
      for (const u of uses) {
        const tool = TOOLS.find(t => t.name === u.name); let out, err = false;
        try { out = tool ? await tool.run(u.input || {}) : { error: 'Función desconocida' }; if (out && out.error) err = true; }
        catch (e) { out = { error: e.message }; err = true; }
        cur.chips.push({ t: tool ? tool.label(u.input || {}) : u.name, err });
        let s = JSON.stringify(out); if (s.length > 12000) s = s.slice(0, 12000) + '…(recortado)';
        results.push({ type: 'tool_result', tool_use_id: u.id, content: s, ...(err ? { is_error: true } : {}) });
      }
      HIST.push({ role: 'user', content: results }); redraw();
    }
  } catch (e) {
    cur.html = `<p class="ai-err">${esc(e.message)}</p>${e.setup ? '<p><button class="btn" type="button" data-ai-set>Configurar el asistente</button></p>' : ''}`;
    HIST.pop();
  }
  busy = false; redraw();
}
/* mantener la conversación acotada: últimas ~12 intervenciones del usuario, sin cortar pares herramienta/resultado */
function trimHistory(h) {
  let starts = []; h.forEach((m, i) => { if (m.role === 'user' && typeof m.content === 'string') starts.push(i); });
  return starts.length > 12 ? h.slice(starts[starts.length - 12]) : h;
}
function autosize() { inp.style.height = 'auto'; inp.style.height = Math.min(120, inp.scrollHeight) + 'px'; }
inp.addEventListener('input', autosize);
inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(inp.value); } });
$('#ai-form').onsubmit = e => { e.preventDefault(); ask(inp.value); };
body.addEventListener('click', e => { if (e.target.closest('[data-ai-set]')) settings(); });
$('#ai-new').onclick = () => { HIST = []; VIEW = []; D.highlight(null); welcome(); };
$('#ai-set').onclick = settings;
$('#ai-close').onclick = () => { root.hidden = true; document.body.classList.remove('ai-open'); };
fab.onclick = () => { root.hidden = !root.hidden; document.body.classList.toggle('ai-open', !root.hidden); if (!root.hidden) { if (!VIEW.length) welcome(); setTimeout(() => inp.focus(), 50); } };
welcome();
window.DPH_AI = { ask, TOOLS, open: () => { if (root.hidden) fab.click(); } };
})();
