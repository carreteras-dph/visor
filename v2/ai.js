/* Asistente del visor.
 * Responde SOLO con los datos del visor: cada respuesta sale de una función (consultar PK, filtrar tramos,
 * estadísticas, municipio…) que se ejecuta aquí, en el navegador, y de una plantilla de texto fija.
 *
 * Motores (Ajustes del asistente):
 *  - Automático (por defecto): reglas fijas para las preguntas habituales; si la pregunta no encaja y el navegador
 *    tiene la IA de Chrome (Gemini Nano, Prompt API), esa IA solo interpreta la pregunta (elige función y datos).
 *    Gratis y sin enviar datos fuera del equipo.
 *  - Solo modo básico: reglas fijas, sin IA. Funciona en cualquier navegador y en el móvil.
 *  - Claude (opcional): con clave propia o intermediario (tools/ai-proxy). Es el único modo en que la IA redacta.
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
const lbl = (cls, v) => { const it = CLS[cls] && CLS[cls].items.find(i => i.v === v); return it ? (cls === 'pav' ? it.d : it.d ? `${it.l} (${it.d})` : it.l) : v; };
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
/* tramos repetidos (mismo PK inicial y final): el tráfico trae dos campañas; vale el último, que es el más reciente */
const dedup = fs => { const m = new Map(); fs.forEach(f => m.set(f.properties.mat + '|' + f.properties.ini + '|' + f.properties.fin, f)); return [...m.values()]; };
const prevOf = (fs, f) => fs.filter(g => g !== f && g.properties.mat === f.properties.mat && g.properties.ini === f.properties.ini && g.properties.fin === f.properties.fin);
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
function anchoPK(mat, m) {
  const r = DATA.anchos_pnoa_det && DATA.anchos_pnoa_det.r[mat]; if (!r) return {};
  const t = r.find(q => m >= q[0] - 0.5 && m <= q[1] + 0.5); if (!t) return {};
  return { calzada_medida_m: t[2], asfalto_medido_m: t[3], tramo_medido: `${fmtPK(t[0])}–${fmtPK(t[1])}`, ...(t[6] ? { aviso: 'ancho dudoso: el asfalto supera a la calzada en más de 3 m' } : {}) };
}
function anchoResumen(mat) {
  const r = DATA.anchos_pnoa_det && DATA.anchos_pnoa_det.r[mat]; if (!r || !r.length) return null;
  const med = a => { a = a.filter(v => v != null).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; };
  const L = r.reduce((s2, t) => s2 + t[1] - t[0], 0) || 1, c = r.map(t => t[2]), a = r.map(t => t[3]);
  return { calzada_mediana_m: med(c), calzada_min_m: med(c) != null ? Math.min(...c.filter(v => v != null)) : null, calzada_max_m: med(c) != null ? Math.max(...c.filter(v => v != null)) : null,
    asfalto_mediana_m: med(a), porcentaje_medido: Math.round(r.filter(t => t[3] != null).reduce((s2, t) => s2 + t[1] - t[0], 0) / L * 100) };
}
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
        trafico: dedup(DATA.trafico.features.filter(f => f.properties.mat === mat)).sort((a, c) => a.properties.ini - c.properties.ini).map(f => ({ pk: `${fmtPK(f.properties.ini)}–${fmtPK(f.properties.fin)}`, imd: f.properties.imd, imd_pesados: f.properties.imdp, categoria: f.properties.cat, origen: f.properties.sis,
          ...(prevOf(DATA.trafico.features, f).length ? { imd_dato_anterior: prevOf(DATA.trafico.features, f).map(g => g.properties.imd) } : {}) })),
        limitaciones: ev('limitaciones', f => ({ pk: `${fmtPK(f.properties.ini)}–${fmtPK(f.properties.fin)}`, motivo: f.properties.razon, ubicacion: f.properties.ubic, masa: f.properties.masa, anchura: f.properties.anch, altura: f.properties.alt })),
        aforos: ev('aforos', f => ({ pk: fmtPK(f.properties.pk), tipo: f.properties.tipo, año: f.properties.anyo, imd: f.properties.imd, pesados_pct: f.properties.pes })),
        ancho_medido_pnoa: anchoResumen(mat) };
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
        imd: tr.imd, imd_pesados: tr.imdp, categoria_pesados: tr.cat, limitaciones_a_menos_de_1km: lim, ...anchoPK(mat, m),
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
      const rows = [];
      (capa === 'carreteras' ? G.features : dedup(G.features)).forEach(f => { const p = f.properties; if (mat && p.mat !== mat) return;
        if (cmp(p[campo], operador, valor)) rows.push(p); });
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
        const out = {};
        (ev[0] === 'carreteras' ? DATA[ev[0]].features : dedup(DATA[ev[0]].features)).forEach(f => { const p = f.properties;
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
  { name: 'perfil_longitudinal', description: 'Calcula el perfil del terreno a lo largo del eje entre dos PK (cotas, desnivel, pendiente máxima y tramos con pendiente superior a un umbral) y abre el gráfico. Cotas del LiDAR (nube de puntos) y, donde no hay, del MDT05 del IGN; si no responde, de un modelo global orientativo (lo indica fuente).',
    input_schema: { type: 'object', properties: { matricula: { type: 'string' }, pk_inicio: { type: ['string', 'number'] }, pk_fin: { type: ['string', 'number'] }, umbral_pendiente: { type: 'number', description: '% (por defecto 7)' } }, required: ['matricula'] },
    label: i => `Perfil ${normMat(i.matricula)}`,
    async run({ matricula, pk_inicio, pk_fin, umbral_pendiente = 7 }) {
      const mat = normMat(matricula); if (!roadExists(mat)) return { error: `No existe ${mat}` };
      const a = pk_inicio != null ? pkIn(pk_inicio) : 0, b = pk_fin != null ? pkIn(pk_fin) : T.roadEnd(mat);
      const pts = await T.profileData(mat, a, b), st = T.profileStats(pts, umbral_pendiente);
      T.openProfile(mat, a, b);
      return { matricula: mat, tramo: `${fmtPK(a)}–${fmtPK(b)}`, cota_max_m: Math.round(st.zmax), cota_min_m: Math.round(st.zmin), subida_m: Math.round(st.up), bajada_m: Math.round(st.down),
        pendiente_max_pct: Math.round(st.maxG * 10) / 10, en_pk: fmtPK(st.maxAt || 0),
        tramos_sobre_umbral: st.steep.slice(0, 30).map(s => ({ pk: `${fmtPK(s.a)}–${fmtPK(s.b)}`, pendiente_pct: Math.round(s.g * 10) / 10 })), fuente: pts.src, preciso: !!pts.precise };
    } },
  { name: 'abrir_herramienta', description: 'Abre una herramienta del visor ya rellenada: "planos" (serie de planos a escala para imprimir), "perfil" (perfil longitudinal) "medicion" (medición y presupuesto entre dos PK) o "anchos" (anchos medidos en la ortofoto PNOA y secciones transversales del LiDAR).',
    input_schema: { type: 'object', properties: { herramienta: { type: 'string', enum: ['planos', 'perfil', 'medicion', 'anchos'] }, matricula: { type: 'string' }, pk_inicio: { type: ['string', 'number'] }, pk_fin: { type: ['string', 'number'] }, escala: { type: 'number', description: 'solo planos: denominador, p. ej. 2000' } }, required: ['herramienta', 'matricula'] },
    label: i => `Abrir ${i.herramienta} · ${normMat(i.matricula)}`,
    run({ herramienta, matricula, pk_inicio, pk_fin, escala }) {
      const mat = normMat(matricula); if (!roadExists(mat)) return { error: `No existe ${mat}` };
      const a = pk_inicio != null ? pkIn(pk_inicio) : undefined, b = pk_fin != null ? pkIn(pk_fin) : undefined;
      const esc_ = [500, 1000, 2000, 5000, 10000, 25000].includes(+escala) ? { scale: +escala } : null;
      if (herramienta === 'planos') T.openPlanos(mat, a, b, false, esc_); else if (herramienta === 'perfil') T.openProfile(mat, a, b); else if (herramienta === 'anchos') T.openAnchos(mat, a || 0); else T.openMedicion(mat, a, b);
      return { ok: true, abierta: herramienta, matricula: mat, tramo: a != null || b != null ? `${fmtPK(a || 0)}–${fmtPK(b != null ? b : T.roadEnd(mat))}` : 'completa', escala: esc_ ? esc_.scale : undefined,
        nota: 'La herramienta se ha abierto en el panel lateral; el usuario puede ajustar las opciones.' };
    } },
  { name: 'listar_limitaciones', description: 'Lista las limitaciones (puentes, gálibos, estrechamientos) de toda la red o de una carretera, con su masa, anchura y altura máximas.',
    input_schema: { type: 'object', properties: { matricula: { type: 'string', description: 'opcional' } } },
    label: i => `Limitaciones${i.matricula ? ' de ' + normMat(i.matricula) : ''}`,
    run({ matricula }) {
      const mat = matricula ? normMat(matricula) : null; if (mat && !roadExists(mat)) return { error: `No existe ${mat}` };
      const rows = DATA.limitaciones.features.filter(f => !mat || f.properties.mat === mat).map(f => f.properties).sort((a, b) => a.mat.localeCompare(b.mat) || a.ini - b.ini);
      show(rows.flatMap(p => featOf(p.mat, Math.max(0, p.ini - 30), p.fin + 30)));
      return { total: rows.length, limitaciones: rows.map(p => ({ matricula: p.mat, pk: `${fmtPK(p.ini)}–${fmtPK(p.fin)}`, motivo: p.razon || '', ubicacion: p.ubic || '', masa: p.masa || '', anchura: p.anch || '', altura: p.alt || '' })) };
    } },
  { name: 'ranking', description: 'Ordena las carreteras provinciales por longitud, por IMD media ponderada o por IMD de pesados media, de mayor a menor o al revés.',
    input_schema: { type: 'object', properties: { criterio: { type: 'string', enum: ['longitud', 'imd', 'pesados'] }, orden: { type: 'string', enum: ['mayor', 'menor'] }, n: { type: 'number' } }, required: ['criterio'] },
    label: i => `Ranking por ${i.criterio}`,
    run({ criterio, orden = 'mayor', n = 10 }) {
      const ms = T.mats(), rows = ms.map(m => {
        const tr = dedup(DATA.trafico.features.filter(f => f.properties.mat === m)), L0 = tr.reduce((s, f) => s + (f.properties.fin - f.properties.ini), 0) || 1;
        const w = k => Math.round(tr.reduce((s, f) => s + f.properties[k] * (f.properties.fin - f.properties.ini), 0) / L0);
        return { matricula: m, denominacion: T.roadInfo(m).den, longitud_m: T.roadEnd(m), imd_media: tr.length ? w('imd') : null, imd_pesados_media: tr.length ? w('imdp') : null };
      }).filter(r => criterio === 'longitud' || r.imd_media != null);
      const key = { longitud: 'longitud_m', imd: 'imd_media', pesados: 'imd_pesados_media' }[criterio];
      rows.sort((a, b) => orden === 'menor' ? a[key] - b[key] : b[key] - a[key]);
      const top = rows.slice(0, Math.max(1, Math.min(25, +n || 10)));
      show(top.flatMap(r => featOf(r.matricula, 0, r.longitud_m)));
      return { criterio, orden, carreteras: top };
    } }
];

/* ================================================================
   Respuestas: plantillas fijas a partir del resultado de cada función.
   En los modos "básico" e "IA de Chrome" el texto de la respuesta SIEMPRE sale de aquí:
   la IA (si la hay) solo interpreta la pregunta, nunca redacta cifras.
   ================================================================ */
const kmS = v => `${fmtN(v, v < 10 ? 2 : 1)} km`;
const ul = arr => arr.length ? `<ul>${arr.map(x => `<li>${x}</li>`).join('')}</ul>` : '';
const more = (n, shown) => n > shown ? `<p class="ai-more">… y ${n - shown} más.</p>` : '';
const b = x => `<b>${esc(x)}</b>`;
const pl = (n, s, p) => `${fmtN(n)} ${n === 1 ? s : (p || s + 's')}`;
const rangeLen = pk => { const [a, c] = String(pk).split('–'); return T.parsePK(c) - T.parsePK(a); };
const SRC = {
  buscar: 'carreteras, caminos, otras redes, municipios y núcleos', ficha_carretera: 'eje e inventario de la carretera (anuario 2024) y anchos medidos en la ortofoto PNOA', consultar_pk: 'inventario de anchura, pavimento, tráfico y limitaciones, y anchos medidos en la ortofoto PNOA',
  filtrar_tramos: 'inventario del visor', estadisticas_red: 'ejes e inventario del visor', red_en_municipio: 'ejes y términos municipales', punto_mas_cercano: 'ejes de la red provincial',
  perfil_longitudinal: 'cotas del terreno sobre el eje', listar_limitaciones: 'capa de limitaciones', ranking: 'ejes y capa de tráfico'
};
const OPS = { '>': 'mayor que', '>=': 'mayor o igual que', '<': 'menor que', '<=': 'menor o igual que', '=': 'igual a', '!=': 'distinto de', contiene: 'que contiene' };
const CAMPO = { imd: 'IMD', imdp: 'IMD de pesados', int: 'intervalo de IMD', cat: 'categoría de pesados', v: 'valor', masa: 'masa máxima', anch: 'anchura máxima', alt: 'altura máxima', zona: 'zona de conservación', razon: 'motivo', ubic: 'ubicación', sis: 'origen del dato', den: 'denominación', tit: 'titular' };
const valTxt = (capa, campo, v) => capa === 'anchura' ? lbl('anch', v) : capa === 'pavimento' ? lbl('pav', v) : campo === 'cat' ? lbl('cat', v) : campo === 'imd' || campo === 'imdp' ? `${fmtN(num(v))} veh/día` : String(v);

function answer(name, input, r, focus) {
  if (!r) return '<p>Sin resultado.</p>';
  if (r.error) return `<p class="ai-err">${esc(r.error)}</p>`;
  switch (name) {
    case 'buscar': {
      const parts = [];
      if (r.carreteras.length) parts.push(`<p>Carreteras provinciales:</p>${ul(r.carreteras.filter(x => x !== '…').map(x => `${b(x.matricula)} · ${esc(x.denominacion)} (${kmS(x.longitud_m / 1000)})`))}`);
      if (r.caminos.length) parts.push(`<p>Caminos provinciales:</p>${ul(r.caminos.filter(x => x !== '…').map(x => `${b(x.matricula)} · ${esc(x.denominacion)} (${kmS(x.longitud_m / 1000)})`))}`);
      if (r.otras_redes.length) parts.push(`<p>Otras carreteras (no provinciales):</p>${ul(r.otras_redes.filter(x => x !== '…').map(x => `${b(x.matricula)} · ${esc(x.red)}${x.titular ? ' · ' + esc(x.titular) : ''}`))}`);
      if (r.municipios.length) parts.push(`<p>Municipios: ${r.municipios.filter(x => x !== '…').map(esc).join(', ')}</p>`);
      if (r.nucleos.length) parts.push(`<p>Núcleos: ${r.nucleos.filter(x => x !== '…').map(x => `${esc(x.nombre)} (${esc(x.municipio)})`).join(', ')}</p>`);
      return parts.length ? parts.join('') : `<p>No encuentro nada con «${esc(input.texto)}» en los datos del visor.</p>`;
    }
    case 'ficha_carretera': {
      const head = `<p>${b(r.matricula)} · ${esc(r.denominacion || '')}</p>`;
      const agg = (arr, k) => { const o = {}; arr.forEach(x => (o[x[k]] = (o[x[k]] || 0) + rangeLen(x.pk))); return Object.entries(o).sort((a, c) => c[1] - a[1]); };
      const imds = r.trafico.map(t => t.imd).filter(v => v != null);
      if (focus === 'longitud') return head + `<p>Mide <b>${kmS(r.longitud_m / 1000)}</b> (PK 0+000 a ${fmtPK(r.longitud_m)}), de ${esc(r.origen || '—')} a ${esc(r.final || '—')}.</p>`;
      if (focus === 'recorrido') return head + `<p>Va de <b>${esc(r.origen || '—')}</b> a <b>${esc(r.final || '—')}</b>, con ${kmS(r.longitud_m / 1000)}. Zona de conservación ${esc(r.zona_conservacion || '—')}.</p>`;
      if (focus === 'trafico') return head + `<p>Tráfico por tramos (dato más reciente):</p>${ul(r.trafico.map(t => `PK ${esc(t.pk)}: <b>${fmtN(t.imd)} veh/día</b>, ${fmtN(t.imd_pesados)} pesados (${esc(t.categoria)}, ${esc(t.origen)})${t.imd_dato_anterior ? ` · <span class="ai-more">campaña anterior: ${t.imd_dato_anterior.map(v => fmtN(v)).join(', ')} veh/día</span>` : ''}`))}`;
      if (focus === 'anchura') return head + (r.ancho_medido_pnoa ? `<p>Medido en la ortofoto PNOA: calzada entre líneas <b>${fmtN(r.ancho_medido_pnoa.calzada_mediana_m, 2)} m</b> de mediana (${fmtN(r.ancho_medido_pnoa.calzada_min_m, 2)} a ${fmtN(r.ancho_medido_pnoa.calzada_max_m, 2)} m) y asfalto <b>${fmtN(r.ancho_medido_pnoa.asfalto_mediana_m, 2)} m</b>; medido en el ${r.ancho_medido_pnoa.porcentaje_medido} % de la carretera.</p>` : '') + `<p>Anchura de calzada por tramos (inventario):</p>${ul(r.anchura.map(t => `PK ${esc(t.pk)}: <b>${esc(t.clase)}</b>`))}`;
      if (focus === 'pavimento') return head + `<p>Pavimento por tramos:</p>${ul(r.pavimento.map(t => `PK ${esc(t.pk)}: <b>${esc(t.tipo)}</b>`))}`;
      if (focus === 'limitaciones') return head + (r.limitaciones.length ? `<p>${pl(r.limitaciones.length, 'limitación', 'limitaciones')}:</p>${ul(r.limitaciones.map(l => `PK ${esc(l.pk)}: ${esc(l.motivo || 'limitación')}${l.ubicacion ? ' (' + esc(l.ubicacion) + ')' : ''}${[l.masa && 'masa ' + l.masa, l.anchura && 'anchura ' + l.anchura, l.altura && 'altura ' + l.altura].filter(Boolean).map(x => ' · <b>' + esc(x) + '</b>').join('')}`))}` : '<p>No tiene limitaciones en el inventario.</p>');
      if (focus === 'aforos') return head + (r.aforos.length ? ul(r.aforos.map(a => `PK ${esc(a.pk)} · aforo ${esc(String(a.tipo).toLowerCase())} ${a.año}: <b>${fmtN(a.imd)} veh/día</b>, ${fmtN(a.pesados_pct, 1)} % pesados`)) : '<p>No tiene estaciones de aforo.</p>');
      return head + `<p>De ${esc(r.origen || '—')} a ${esc(r.final || '—')} · <b>${kmS(r.longitud_m / 1000)}</b> · zona ${esc(r.zona_conservacion || '—')}</p>` + ul([
        `Anchura: ${agg(r.anchura, 'clase').map(([k, m]) => `${esc(k)} ${kmS(m / 1000)}`).join(' · ') || 'sin dato'}${r.ancho_medido_pnoa && r.ancho_medido_pnoa.calzada_mediana_m != null ? ` · medida en PNOA: calzada ${fmtN(r.ancho_medido_pnoa.calzada_mediana_m, 2)} m, asfalto ${fmtN(r.ancho_medido_pnoa.asfalto_mediana_m, 2)} m (medianas)` : ''}`,
        `Pavimento: ${agg(r.pavimento, 'tipo').map(([k, m]) => `${esc(k)} ${kmS(m / 1000)}`).join(' · ') || 'sin dato'}`,
        `IMD: ${imds.length ? (Math.min(...imds) === Math.max(...imds) ? fmtN(imds[0]) : `${fmtN(Math.min(...imds))} a ${fmtN(Math.max(...imds))}`) + ' veh/día' : 'sin dato'}`,
        `Limitaciones: ${r.limitaciones.length ? r.limitaciones.map(l => `PK ${esc(l.pk.split('–')[0])}${l.masa ? ' ' + esc(l.masa) : ''}`).join(', ') : 'ninguna'}`,
        `Estaciones de aforo: ${r.aforos.length || 'ninguna'}`]);
    }
    case 'consultar_pk': return `<p>${b(r.matricula + ' · PK ' + r.pk)} (${esc(r.denominacion || '')})</p>` + ul([
      `Anchura (inventario): ${esc(r.anchura || 'sin dato')}${r.tramo_medido ? ` · medida en PNOA: calzada ${r.calzada_medida_m != null ? fmtN(r.calzada_medida_m, 2) + ' m' : 'sin medida'}, asfalto ${r.asfalto_medido_m != null ? fmtN(r.asfalto_medido_m, 2) + ' m' : 'sin medida'}` : ''}`, `Pavimento: ${esc(r.pavimento || 'sin dato')}`,
      `IMD: ${r.imd != null ? `${fmtN(r.imd)} veh/día (${fmtN(r.imd_pesados)} pesados, ${esc(r.categoria_pesados)})` : 'sin dato'}`,
      r.limitaciones_a_menos_de_1km.length ? `Limitaciones a menos de 1 km: ${r.limitaciones_a_menos_de_1km.map(l => `PK ${esc(l.pk)} ${esc(l.motivo || '')}${l.masa ? ' (' + esc(l.masa) + ')' : ''}`).join('; ')}` : 'Sin limitaciones a menos de 1 km',
      `Coordenadas: ${r.coordenadas.lat}, ${r.coordenadas.lng} · UTM 29N X ${fmtN(r.coordenadas.x_utm29)} Y ${fmtN(r.coordenadas.y_utm29)}`]);
    case 'filtrar_tramos': {
      const cl = input.capa === 'anchura' ? 'anchura de calzada' : input.capa === 'pavimento' ? 'pavimento' : (CAMPO[input.campo] || input.campo);
      const unit = input.campo === 'masa' ? ' t' : ['anch', 'alt'].includes(input.campo) ? ' m' : '';
      const cond = input.operador === '=' ? `${cl} ${valTxt(input.capa, input.campo, input.valor)}` : `${cl} ${OPS[input.operador] || input.operador} ${valTxt(input.capa, input.campo, input.valor)}${unit}`;
      if (!r.tramos_encontrados) return `<p>No hay tramos con ${esc(cond)}${input.matricula ? ' en la ' + esc(normMat(input.matricula)) : ''}.</p>`;
      const numeric = ['imd', 'imdp', 'masa', 'anch', 'alt'].includes(input.campo);
      const rows = r.tramos.slice().sort((x, y) => numeric ? (['masa', 'anch', 'alt'].includes(input.campo) ? num(x.valor) - num(y.valor) : num(y.valor) - num(x.valor)) : 0);
      const per = Object.entries(r.por_carretera_km);
      return `<p>${pl(r.tramos_encontrados, 'tramo')} con ${esc(cond)} en ${pl(r.carreteras, 'carretera')}: <b>${kmS(r.longitud_total_km)}</b>. Los marco en el mapa.</p>` +
        (r.tramos_encontrados <= 10 || numeric ? ul(rows.slice(0, 10).map(t => `${b(t.matricula)} PK ${esc(t.pk)}: ${esc(valTxt(input.capa, input.campo, t.valor))}`)) + more(r.tramos_encontrados, Math.min(10, rows.length))
          : `<p>Por carretera:</p>${ul(per.slice(0, 10).map(([m, k]) => `${b(m)}: ${kmS(k)}`))}${more(per.length, 10)}`);
    }
    case 'estadisticas_red': {
      if (r.km_carreteras != null) return `<p>La red provincial tiene <b>${pl(r.carreteras_provinciales, 'carretera')}</b> con <b>${kmS(r.km_carreteras)}</b>, y <b>${pl(r.caminos, 'camino')}</b> con <b>${kmS(r.km_caminos)}</b>.</p>`;
      if (r.grupos) { const g = Object.entries(r.grupos).sort((x, y) => y[1].km - x[1].km);
        return `<p>Red provincial (${kmS(r.total_km_red)}) por ${esc(String(input.agrupar_por).replace('_', ' '))}:</p>${ul(g.map(([k, v]) => `${b(k)}: ${kmS(v.km)} en ${pl(v.carreteras, 'carretera')}`))}`; }
      const m = Object.entries(r.municipios).sort((x, y) => y[1].km_carreteras - x[1].km_carreteras);
      return `<p>Municipios con más red provincial:</p>${ul(m.slice(0, 15).map(([k, v]) => `${b(k)}: ${kmS(v.km_carreteras)} en ${pl(v.carreteras, 'carretera')}${v.km_caminos ? ` + ${kmS(v.km_caminos)} de caminos` : ''}`))}${more(m.length, 15)}`;
    }
    case 'red_en_municipio': return `<p>En el término de ${b(r.municipio)} ${r.carreteras.length ? `hay <b>${kmS(r.km_carreteras)}</b> de red provincial en ${pl(r.carreteras.length, 'carretera')}:` : 'no hay carreteras provinciales.'}</p>` +
      ul(r.carreteras.map(c => `${b(c.matricula)} · ${esc(c.denominacion || '')}: ${kmS(c.km_en_termino)}`)) +
      (r.caminos.length ? `<p>Caminos provinciales: ${r.caminos.map(c => `${esc(c.matricula)} (${kmS(c.km_en_termino)})`).join(', ')}</p>` : '') +
      (r.nucleos.length ? `<p class="ai-more">Núcleos: ${r.nucleos.map(esc).join(', ')}</p>` : '');
    case 'punto_mas_cercano': return `<p>La carretera provincial más cercana es la ${b(r.matricula)} (${esc(r.denominacion || '')}): <b>PK ${esc(r.pk)}</b>, a ${fmtN(r.distancia_al_eje_m, 1)} m del eje${r.margen ? ', margen ' + esc(r.margen) : ''}.</p>`;
    case 'mostrar_en_mapa': return `<p>Te muestro la ${b(r.matricula)} entre el PK ${esc(r.tramo.replace('–', ' y el '))} (${kmS(rangeLen(r.tramo) / 1000)}).</p>`;
    case 'cambiar_tema': return `<p>He coloreado la red por <b>${esc(r.tema)}</b>. La leyenda tiene los km de cada clase.</p>`;
    case 'capa_wms': return `<p>${input.activar ? 'He activado' : 'He quitado'} la capa <b>${esc(r.capa)}</b>${r.organismo ? ` (${esc(r.organismo)})` : ''}.</p>`;
    case 'perfil_longitudinal': return `<p>Perfil de la ${b(r.matricula)}, PK ${esc(r.tramo)}:</p>` + ul([
      `Cotas entre <b>${fmtN(r.cota_min_m)} y ${fmtN(r.cota_max_m)} m</b>; sube ${fmtN(r.subida_m)} m y baja ${fmtN(r.bajada_m)} m`,
      `Pendiente máxima: <b>${fmtN(Math.abs(r.pendiente_max_pct), 1)} %</b> en el PK ${esc(r.en_pk)}`,
      r.tramos_sobre_umbral.length ? `${pl(r.tramos_sobre_umbral.length, 'tramo')} por encima del ${fmtN(input.umbral_pendiente || 7)} %: ${r.tramos_sobre_umbral.slice(0, 6).map(s => `${esc(s.pk)} (${fmtN(s.pendiente_pct, 1)} %)`).join(', ')}${r.tramos_sobre_umbral.length > 6 ? '…' : ''}` : `Ningún tramo supera el ${fmtN(input.umbral_pendiente || 7)} %`]) +
      `<p class="ai-more">El gráfico está abajo. Cotas: ${esc(r.fuente || '')}${r.preciso ? '.' : '. Solo orientativo, no sirve como dato de proyecto.'}</p>`;
    case 'abrir_herramienta': return `<p>He abierto <b>${{ planos: 'la serie de planos', perfil: 'el perfil longitudinal', medicion: 'el presupuesto', anchos: 'el perfil transversal, con sus anchos' }[r.abierta]}</b> de la ${b(r.matricula)} (${esc(r.tramo === 'completa' ? 'completa' : 'PK ' + r.tramo)}${r.escala ? `, escala 1:${fmtN(r.escala)}` : ''}). Ajusta las opciones en el panel.</p>`;
    case 'listar_limitaciones': return r.total ? `<p>${pl(r.total, 'limitación', 'limitaciones')}${input.matricula ? ' en la ' + esc(normMat(input.matricula)) : ' en la red provincial'}:</p>` +
      ul(r.limitaciones.slice(0, 15).map(l => `${b(l.matricula)} PK ${esc(l.pk)}: ${esc(l.motivo || 'limitación')}${l.ubicacion ? ' (' + esc(l.ubicacion) + ')' : ''}${[l.masa && 'masa ' + l.masa, l.anchura && 'anchura ' + l.anchura, l.altura && 'altura ' + l.altura].filter(Boolean).map(x => ' · <b>' + esc(x) + '</b>').join('')}`)) + more(r.total, 15)
      : `<p>No hay limitaciones${input.matricula ? ' en la ' + esc(normMat(input.matricula)) : ''} en el inventario.</p>`;
    case 'ranking': {
      const k = { longitud: x => kmS(x.longitud_m / 1000), imd: x => `${fmtN(x.imd_media)} veh/día de media`, pesados: x => `${fmtN(x.imd_pesados_media)} pesados/día de media` }[r.criterio];
      return `<p>Carreteras provinciales con ${r.orden === 'menor' ? 'menos' : 'más'} ${{ longitud: 'longitud', imd: 'tráfico', pesados: 'tráfico pesado' }[r.criterio]}:</p><ol>${r.carreteras.map(x => `<li>${b(x.matricula)} · ${esc(x.denominacion || '')}: ${k(x)}</li>`).join('')}</ol>`;
    }
  }
  return '<p>Hecho.</p>';
}

/* ================================================================
   Modo básico: intérprete de preguntas con reglas fijas (sin IA)
   ================================================================ */
const parseNum = s => { s = String(s).trim(); if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); return +s.replace(',', '.'); };
const HV = () => (DATA.caminos?.features || []).map(f => f.properties.mat);
let MUNIS = null;
function muniList() {
  if (MUNIS) return MUNIS;
  MUNIS = DATA.municipios.features.map(f => ({ n: f.properties.nombre, k: norm(f.properties.nombre) }))
    .concat((DATA.nucleos?.features || []).map(f => ({ n: f.properties.mun, k: norm(f.properties.nombre), nucleo: f.properties.nombre })))
    .filter(x => x.k.length > 2).sort((a, c) => c.k.length - a.k.length);
  return MUNIS;
}
const WMS_KEYS = [
  [/parcela|referencia catastral/, 'catparc'], [/edificac|construcc/, 'catcons'], [/catastr/, 'catastro'],
  [/flujo preferente/, 'zfp'], [/deslindad/, 'dphdes'], [/dominio publico hidraulico|\bdph\b|zona de policia|cauces/, 'dph'],
  [/inundac.*costera|costera/, 'zicost'], [/inundab.*\b(t ?=? ?)?10\b|10 anos/, 'zi10'], [/inundab.*500|500 anos/, 'zi500'], [/inundab|inundac/, 'zi100'],
  [/red hidrografica|\brios\b|arroyos/, 'hred'], [/masas de agua|embalses/, 'hmasas'], [/humedales ramsar|ramsar/, 'ramsar'], [/humedal/, 'hhum'],
  [/fallas|contactos geolog/, 'magnaf'], [/geolog|litolog|magna/, 'magna'], [/curvas de nivel|curvas/, 'curvas'], [/sombreado|relieve|\bmdt\b/, 'mdt'],
  [/red natura|\blic\b|\bzepa\b|\bzec\b/, 'rn2000'], [/espacios? naturales?|\benp\b/, 'enp'], [/vias? pecuarias?|cana(da|les)/, 'vvpp'],
  [/utilidad publica/, 'mup'], [/montes/, 'montes'], [/habitat/, 'hic'], [/incendio|fuego|quemad/, 'fuego'], [/biosfera/, 'biosfera'], [/geoparque/, 'geoparques'],
  [/arqueolog/, 'zsa'], [/entornos? de proteccion/, 'bicent'], [/patrimonio|\bbic\b|bienes de interes/, 'bicpol'],
  [/servidumbre de proteccion/, 'dpmtsp'], [/maritimo|\bdpmt\b|deslinde de costas|costas/, 'dpmt'],
  [/clasificacion del suelo|urbanism|suelo urbano|planeamiento general/, 'siuclas'], [/sectores/, 'siusect']
].filter(([, id]) => D.WMS_ALL.some(w => w.id === id));
const THEME_KEYS = [[/(ancho|anchura) de(l| la)? calzada|calzada medida/, 'calmed'], [/(ancho|anchura) de(l| la)? asfalto|asfalto medido/, 'asfmed'], [/pesados|categoria/, 'pesados'], [/\bimd\b|trafico|intensidad/, 'imd'], [/pavimento|firme/, 'pavimento'], [/anchura|ancho/, 'anchura'],
  [/conservacion|zonas?/, 'conservacion'], [/limitacion/, 'limitaciones'], [/red viaria|normal|matricula/, 'red']];

function entities(text) {
  let q = ' ' + norm(text).replace(/[¿?¡!"“”]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const e = { q, mats: [], others: [], pks: [], nums: [] };
  // coordenadas
  let m = q.match(/(3[6-9][.,]\d{2,})\s*[,; ]\s*(-?[6-8][.,]\d{2,})/);
  if (m) { e.lat = parseNum(m[1]); e.lng = parseNum(m[2]); if (e.lng > 0) e.lng = -e.lng; q = q.replace(m[0], ' '); }
  m = q.match(/\b([1-7]\d{5}(?:[.,]\d+)?)\s*[,; ]\s*(4[0-3]\d{5}(?:[.,]\d+)?)\b/);
  if (m) { e.x = parseNum(m[1]); e.y = parseNum(m[2]); q = q.replace(m[0], ' '); }
  // escala 1:2000
  m = q.match(/\b1\s*[:/]\s*(\d{1,2}(?:\.\d{3})|\d{3,5})\b|escala\s*(\d{3,5})/);
  if (m) { e.escala = parseNum(m[1] || m[2]); q = q.replace(m[0], ' '); }
  // matrículas
  for (const x of q.matchAll(/\b(hu|hv)\s*-?\s*(\d{3,4})\b/g)) { e.mats.push(x[1].toUpperCase() + '-' + x[2]); q = q.replace(x[0], ' '); }
  for (const x of q.matchAll(/\b(a|n|h)-?(\d{1,3})\b(?!\s*(?:km|m|%|t\b|veh|anos))/g)) if (x[0].includes('-') || /^[nh]/.test(x[1]) || /^a\d/.test(x[0])) { e.others.push(x[1].toUpperCase() + '-' + x[2]); q = q.replace(x[0], ' '); }
  for (const x of q.matchAll(/\b(?:la|el|carretera|ctra\.?|camino)\s+(\d{4})\b/g)) {
    if (roadExists('HU-' + x[1])) { e.mats.push('HU-' + x[1]); q = q.replace(x[0], ' '); } else if (HV().includes('HV-' + x[1])) { e.mats.push('HV-' + x[1]); q = q.replace(x[0], ' '); } }
  // PK
  for (const x of q.matchAll(/\b(\d{1,3})\s*\+\s*(\d{1,3})\b/g)) { e.pks.push(+x[1] * 1000 + +x[2]); q = q.replace(x[0], ' '); }
  for (const x of q.matchAll(/\b(?:pk|p\.k\.?|km|kilometro|punto kilometrico)\s*(\d{1,3})(?:[.,](\d{1,3}))?\b(?!\s*(?:km|kilometros))/g)) { e.pks.push(Math.round(parseFloat(x[1] + '.' + (x[2] || '0')) * 1000)); q = q.replace(x[0], ' '); }
  // comparaciones
  const CMP = [[/(?:mas de|mayor(?:es)? (?:que|de|a)|superior(?:es)? a|por encima de|que superen?|supera(?:n|ndo)?|>=?)\s*(\d[\d.,]*)/, '>'],
    [/(?:menos de|menor(?:es)? (?:que|de|a)|inferior(?:es)? a|por debajo de|<=?|no supera(?:n)?)\s*(\d[\d.,]*)/, '<'],
    [/(?:al menos|como minimo|minimo de)\s*(\d[\d.,]*)/, '>='], [/(?:como maximo|maximo de|hasta)\s*(\d[\d.,]*)/, '<=']];
  for (const [rx, op] of CMP) { const c = q.match(rx); if (c) { e.cmp = { op, v: parseNum(c[1]) }; break; } }
  for (const x of q.matchAll(/\b\d[\d.,]*\b/g)) e.nums.push(parseNum(x[0]));
  // municipio o núcleo
  for (const mu of muniList()) if (new RegExp(`(^|[^a-z])${mu.k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(q)) { e.muni = mu.n; e.nucleo = mu.nucleo; break; }
  e.rest = q;
  return e;
}
const has = (q, rx) => rx.test(q);
let CTX = null;

function parse(text) {
  const e = entities(text), q = e.q;
  let mat = e.mats.find(m => m.startsWith('HU-')); const hv = e.mats.find(m => m.startsWith('HV-'));
  // seguimiento: "¿y el tráfico?", "¿y sus limitaciones?" → misma carretera que la pregunta anterior
  if (!mat && !hv && !e.muni && CTX && CTX.input && CTX.input.matricula && /^\s*(y|e|tambien|y su|y sus|su|sus|de esa|de esta)\b|\b(su|sus|esa carretera|esta carretera|ahi)\b/.test(q)) mat = CTX.input.matricula;
  const range = e.pks.length >= 2 ? { pk_inicio: Math.min(e.pks[0], e.pks[1]), pk_fin: Math.max(e.pks[0], e.pks[1]) } : {};
  const R = (tool, input, focus, conf = 'alta') => ({ tool, input, focus, conf });
  if (/^\s*(hola|buenas|ayuda|que (puedes|sabes) hacer|como funciona|que preguntas)/.test(q)) return R('ayuda', {});
  if (e.lat != null) return R('punto_mas_cercano', { lat: e.lat, lng: e.lng });
  if (e.x != null) return R('punto_mas_cercano', { x_utm: e.x, y_utm: e.y });
  // capas WMS
  const off = has(q, /\b(quita|desactiva|oculta|apaga|elimina|sin la capa)/);
  if (has(q, /\b(activa|muestra|muestrame|pon|ponme|ensena|ensename|ver|veo|carga|superpon|anade|quita|desactiva|oculta|apaga|capa)/)) {
    const w = WMS_KEYS.find(([rx]) => rx.test(q)); if (w) return R('capa_wms', { id: w[1], activar: !off });
  }
  // tema del mapa
  if (has(q, /colorea|\btema\b|estilo|pinta|ver la red por|cambia el mapa|(pon|ponme|muestra|ensena|ver) (el )?mapa (de|por)/)) {
    const t = THEME_KEYS.find(([rx]) => rx.test(q)); if (t) return R('cambiar_tema', { tema: t[1] });
  }
  // herramientas
  if (has(q, /perfil|pendiente|desnivel|\bcotas?\b|rampa|altimetr/) && mat) return R('perfil_longitudinal', { matricula: mat, ...range, ...(e.cmp && has(q, /%|por ciento|pendiente/) ? { umbral_pendiente: e.cmp.v } : {}) });
  if (has(q, /\bplanos?\b|imprim|serie de planos|\bpdf\b/) && mat) return R('abrir_herramienta', { herramienta: 'planos', matricula: mat, ...range, ...(e.escala ? { escala: e.escala } : {}) });
  if (has(q, /medicion|mediciones|presupuest|\bmedir\b/) && mat) return R('abrir_herramienta', { herramienta: 'medicion', matricula: mat, ...range });
  if (has(q, /seccion(es)? (transversal|tipo)|\bsecciones\b|\bcuneta|\btalud|\bbombeo|\bperalte|\bberma/) && mat) return R('abrir_herramienta', { herramienta: 'anchos', matricula: mat, ...range });
  // rankings
  const topN = (q.match(/\b(\d{1,2}) (carreteras|primeras|mas|mayores|menores)/) || [])[1];
  const N = topN ? { n: +topN } : {};
  if (has(q, /mas larga|mas largas|mayor longitud|mas km/) && !mat) return R('ranking', { criterio: 'longitud', orden: 'mayor', ...N });
  if (has(q, /mas corta|mas cortas|menor longitud/) && !mat) return R('ranking', { criterio: 'longitud', orden: 'menor', ...N });
  if (has(q, /(mas|mayor|menos|menor) (trafico|transitad|imd|intensidad)|mas vehiculos/) && !mat && !e.cmp) return R('ranking', { criterio: has(q, /pesados|camiones/) ? 'pesados' : 'imd', orden: has(q, /menos|menor/) ? 'menor' : 'mayor', ...N });
  if (has(q, /(mas|mayor) (trafico )?(de )?(pesados|camiones)/) && !mat && !e.cmp) return R('ranking', { criterio: 'pesados', orden: 'mayor', ...N });
  // limitaciones
  const isLim = has(q, /limitac|puente|galibo|estrechamiento|tonelad|\bpeso\b|\bmasa\b|altura maxima/) || (e.cmp && has(q, /\d\s*t\b|toneladas/));
  if (isLim && e.cmp) {
    const campo = has(q, /altura|galibo/) ? 'alt' : has(q, /anchura|ancho/) && !has(q, /peso|masa|tonel/) ? 'anch' : 'masa';
    return R('filtrar_tramos', { capa: 'limitaciones', campo, operador: e.cmp.op, valor: e.cmp.v, ...(mat ? { matricula: mat } : {}) });
  }
  if (isLim) return mat ? R('ficha_carretera', { matricula: mat }, 'limitaciones') : R('listar_limitaciones', {});
  // tráfico con condición
  const isTraf = has(q, /\bimd\b|trafico|vehiculos|veh\/?dia|intensidad|coches|pesados|camiones/);
  if (isTraf && e.cmp) return R('filtrar_tramos', { capa: 'trafico', campo: has(q, /pesados|camiones|imdp/) ? 'imdp' : 'imd', operador: e.cmp.op, valor: e.cmp.v, ...(mat ? { matricula: mat } : {}) });
  const cat = q.match(/\b(t2|t31|t32|t41|t42)\b/);
  if (cat) return R('filtrar_tramos', { capa: 'trafico', campo: 'cat', operador: '=', valor: cat[1].toUpperCase(), ...(mat ? { matricula: mat } : {}) });
  // agrupaciones y totales
  const grp = has(q, /por zonas?/) ? 'zona' : has(q, /por (tipo de )?(pavimento|firme)/) ? 'pavimento' : has(q, /por anchuras?|por anchos?/) ? 'anchura'
    : has(q, /por (intervalo de )?(imd|trafico|intensidad)/) ? 'intervalo_imd' : has(q, /por categoria|por (trafico )?pesados/) ? 'categoria_pesados' : has(q, /por municipios?|por terminos?|cada municipio/) ? 'municipio' : null;
  const isStat = has(q, /cuant[oa]s? (km|kilometros|carreteras|caminos|red)|longitud total|total de (la )?red|resumen|estadistic|km de (la )?red|kilometros de (la )?red|cuanta red|tamano de la red/);
  if ((grp || isStat) && !mat) {
    if (e.muni && !grp) return R('red_en_municipio', { municipio: e.muni });
    return R('estadisticas_red', { agrupar_por: grp || 'total' });
  }
  // anchura / pavimento / zona en toda la red
  if (has(q, /anchura|ancho|estrech|anchas/) && !mat) {
    const v = has(q, /menos de 5|<\s*5|estrech|menor(es)? de 5/) ? '<5' : has(q, /mas de 7|>\s*7|anchas|mayor(es)? de 7/) ? '>7' : has(q, /5\s*(y|a|-)\s*7/) ? '5-7' : null;
    return v ? R('filtrar_tramos', { capa: 'anchura', campo: 'v', operador: '=', valor: v }) : R('estadisticas_red', { agrupar_por: 'anchura' });
  }
  if (has(q, /pavimento|firme|riego|aglomerado|tratamiento superficial|mezcla bituminosa/) && !mat) {
    const v = has(q, /riego|tratamiento superficial/) ? 'R' : has(q, /aglomerado|mezcla bituminosa/) ? 'A' : null;
    return v ? R('filtrar_tramos', { capa: 'pavimento', campo: 'v', operador: '=', valor: v }) : R('estadisticas_red', { agrupar_por: 'pavimento' });
  }
  const zona = q.match(/zona (norte|sur)/);
  if (zona && !mat) return R('filtrar_tramos', { capa: 'carreteras', campo: 'zona', operador: '=', valor: zona[1].toUpperCase() });
  // una carretera concreta
  if (mat) {
    if (e.pks.length === 1) return R('consultar_pk', { matricula: mat, pk: e.pks[0] });
    if (e.pks.length >= 2) return R('mostrar_en_mapa', { matricula: mat, ...range });
    const focus = has(q, /aforo|estacion/) ? 'aforos' : has(q, /cuanto mide|longitud|lo largo|que largo|cuantos (km|kilometros) (tiene|mide)/) ? 'longitud'
      : has(q, /\bimd\b|trafico|vehiculos|intensidad|pesados/) ? 'trafico' : has(q, /anchura|ancho/) ? 'anchura' : has(q, /pavimento|firme/) ? 'pavimento'
      : has(q, /de donde|a donde|recorrido|empieza|termina|origen|final|une|va de/) ? 'recorrido' : null;
    if (e.mats.filter(m => m.startsWith('HU-')).length > 1) return { multi: e.mats.filter(m => m.startsWith('HU-')).slice(0, 4).map(m => R('ficha_carretera', { matricula: m, mostrar_en_mapa: false }, focus)) };
    return R('ficha_carretera', { matricula: mat }, focus);
  }
  if (hv || e.others.length) return R('buscar', { texto: hv || e.others[0] });
  if (e.nucleo && has(q, /carretera|camino|acceso/)) return R('buscar', { texto: e.nucleo });
  if (e.muni) return R('red_en_municipio', { municipio: e.muni });
  // preguntas de seguimiento: "¿y la HU-3105?", "¿y en el 5+200?", "¿y en Almonte?"
  if (CTX && (e.pks.length || e.mats.length)) {
    const inp = { ...CTX.input };
    if (e.pks.length === 1 && inp.matricula) return R('consultar_pk', { matricula: inp.matricula, pk: e.pks[0] }, null, 'media');
  }
  // búsqueda libre por nombre (p. ej. "carretera de El Rocío")
  const words = e.rest.replace(/\b(la|el|los|las|de|del|a|al|en|y|que|carretera|carreteras|camino|caminos|donde|esta|hay|busca|buscar|cual|es|ir|por|para|me|muestra|ensename|llevame)\b/g, ' ').trim();
  if (words.length >= 3) return R('buscar', { texto: words }, null, 'baja');
  return null;
}
/* seguimiento con matrícula: reutiliza la última intención con la nueva carretera */
function followUp(p, text) {
  if (!CTX || !p) return p;
  const e = entities(text);
  if (/^\s*(y|e|tambien|lo mismo|igual)\b/.test(norm(text)) || norm(text).split(' ').length <= 4) {
    const mat = e.mats.find(m => m.startsWith('HU-'));
    if (mat && p.tool === 'ficha_carretera' && !p.focus && CTX.input.matricula && !['ficha_carretera'].includes(CTX.tool))
      return { ...CTX, input: { ...CTX.input, matricula: mat } };
    if (mat && p.tool === 'ficha_carretera' && !p.focus && CTX.tool === 'ficha_carretera') return { ...p, focus: CTX.focus };
    if (e.muni && p.tool === 'red_en_municipio') return p;
  }
  return p;
}

/* ================================================================
   IA de Chrome (Gemini Nano, Prompt API). Solo interpreta la pregunta:
   devuelve qué función usar y con qué datos. La respuesta la redactan las plantillas.
   ================================================================ */
const NANO_OPTS = { expectedInputs: [{ type: 'text', languages: ['es'] }], expectedOutputs: [{ type: 'text', languages: ['es'] }] };
const NANO_FUNCS = ['buscar', 'ficha_carretera', 'consultar_pk', 'filtrar_tramos', 'estadisticas_red', 'red_en_municipio', 'punto_mas_cercano', 'mostrar_en_mapa', 'cambiar_tema', 'capa_wms', 'perfil_longitudinal', 'abrir_herramienta', 'listar_limitaciones', 'ranking'];
const NANO_SCHEMA = { type: 'object', required: ['funcion'], properties: {
  funcion: { type: 'string', enum: NANO_FUNCS.concat(['responder', 'ninguna']) }, matricula: { type: 'string' }, pk: { type: 'string' }, pk_inicio: { type: 'string' }, pk_fin: { type: 'string' },
  municipio: { type: 'string' }, texto: { type: 'string' }, capa: { type: 'string', enum: Object.keys(LAYERS) }, campo: { type: 'string' },
  operador: { type: 'string', enum: ['=', '!=', '>', '>=', '<', '<=', 'contiene'] }, valor: { type: 'string' },
  agrupar_por: { type: 'string', enum: ['total', 'zona', 'pavimento', 'anchura', 'intervalo_imd', 'categoria_pesados', 'municipio'] },
  criterio: { type: 'string', enum: ['longitud', 'imd', 'pesados'] }, orden: { type: 'string', enum: ['mayor', 'menor'] }, n: { type: 'number' },
  tema: { type: 'string', enum: Object.keys(D.STYLE) }, id: { type: 'string', enum: D.WMS_ALL.map(w => w.id) }, activar: { type: 'boolean' },
  herramienta: { type: 'string', enum: ['planos', 'perfil', 'medicion', 'anchos'] }, escala: { type: 'number' }, enfoque: { type: 'string', enum: ['general', 'longitud', 'recorrido', 'trafico', 'anchura', 'pavimento', 'limitaciones', 'aforos'] } } };
const NANO_SYS = `Ayudas a consultar la red de carreteras provinciales de Huelva. En cada turno eliges el SIGUIENTE paso: una función del visor o "responder" cuando ya tengas los datos. Contesta solo con JSON.
Funciones:
- buscar {texto}: carretera, camino, municipio o núcleo por nombre.
- ficha_carretera {matricula, enfoque}: datos de una carretera HU- (enfoque: general, longitud, recorrido, trafico, anchura, pavimento, limitaciones, aforos).
- consultar_pk {matricula, pk}: qué hay en un PK (12+300).
- filtrar_tramos {capa, campo, operador, valor, matricula?}: trafico(imd, imdp, cat), anchura(v: '<5','5-7','>7'), pavimento(v: 'A' aglomerado, 'R' riego), limitaciones(masa, anch, alt), carreteras(zona: NORTE/SUR).
- estadisticas_red {agrupar_por}: total, zona, pavimento, anchura, intervalo_imd, categoria_pesados, municipio.
- red_en_municipio {municipio}.
- punto_mas_cercano {lat, lng}.
- mostrar_en_mapa {matricula, pk_inicio?, pk_fin?}.
- cambiar_tema {tema}: ${Object.keys(D.STYLE).join(', ')}.
- capa_wms {id, activar}: capas externas (catastro, zi100 inundables, rn2000 red natura, vvpp vías pecuarias, dph, dpmt, magna geología, mdt relieve…).
- perfil_longitudinal {matricula, pk_inicio?, pk_fin?}.
- abrir_herramienta {herramienta: planos|perfil|medicion, matricula, pk_inicio?, pk_fin?, escala?}.
- listar_limitaciones {matricula?}.
- ranking {criterio: longitud|imd|pesados, orden: mayor|menor, n?}.
- responder: ya hay datos suficientes (o la pregunta es un saludo o una duda general sobre el visor).
- ninguna: la pregunta no trata de la red de carreteras.
Para comparar o cruzar datos, pide una función por paso (máximo 3). No repitas una consulta ya hecha.
Ejemplos:
"¿qué carreteras tienen más de 3000 coches al día?" → {"funcion":"filtrar_tramos","capa":"trafico","campo":"imd","operador":">","valor":"3000"}
"compara la HU-3105 y la HU-3110" (sin consultas) → {"funcion":"ficha_carretera","matricula":"HU-3105","enfoque":"general"}
(tras consultar las dos fichas) → {"funcion":"responder"}
"¿qué tiempo hace?" → {"funcion":"ninguna"}`;
const NANO_WRITER = `Eres el asistente del visor de carreteras de la Diputación de Huelva. Redactas la respuesta para un técnico, en español, natural y breve (máximo 120 palabras), usando SOLO los datos que se te dan.
Reglas estrictas:
- No inventes ni calcules cifras nuevas: copia los números tal como aparecen en los datos. Si falta un dato, dilo.
- Los PK se escriben como 12+300. Las matrículas, como HU-3110.
- Si te piden una opinión o recomendación, básala solo en los datos y di que es orientativa.
- Puedes usar una lista con guiones. Sin títulos.`;
const NANO = {
  base: null, writer: null, creating: null,
  async status() {
    try { if (typeof LanguageModel === 'undefined') return 'unavailable'; return await LanguageModel.availability(NANO_OPTS); } catch { return 'unavailable'; }
  },
  async ready(onProgress) {
    if (this.base) return this.base;
    if (!this.creating) this.creating = LanguageModel.create({ ...NANO_OPTS, initialPrompts: [{ role: 'system', content: NANO_SYS }],
      monitor(m) { m.addEventListener('downloadprogress', e => onProgress && onProgress(e.loaded)); } })
      .then(s => (this.base = s)).finally(() => { this.creating = null; });
    return this.creating;
  },
  async once(base, text, opts) {
    const s = base.clone ? await base.clone() : base;
    try { return await s.prompt(text, opts); } finally { if (s !== base && s.destroy) s.destroy(); }
  },
  /* siguiente paso del plan */
  async next(question, hist, steps, onProgress) {
    const base = await this.ready(onProgress);
    const ctx = (hist.length ? 'Conversación previa:\n' + hist.map(h => `- P: ${h.q}\n  R: ${h.a}`).join('\n') + '\n' : '') +
      (steps.length ? 'Consultas ya hechas:\n' + steps.map((st, i) => `${i + 1}) ${st.tool} ${JSON.stringify(st.input)} → ${brief(st.r)}`).join('\n') + '\n' : 'Aún no hay consultas.\n');
    const out = await this.once(base, `${ctx}Pregunta: ${question}\nSiguiente paso:`, { responseConstraint: NANO_SCHEMA });
    let j; try { j = JSON.parse(String(out).replace(/^```json|```$/g, '').trim()); } catch { return { funcion: 'responder' }; }
    return j || { funcion: 'responder' };
  },
  /* redacción de la respuesta a partir de los resultados */
  async write(question, hist, steps) {
    if (!this.writer) this.writer = await LanguageModel.create({ ...NANO_OPTS, initialPrompts: [{ role: 'system', content: NANO_WRITER }] });
    const data = steps.map((st, i) => `Consulta ${i + 1} (${st.tool}${st.input.matricula ? ' ' + st.input.matricula : ''}): ${brief(st.r, 2400)}`).join('\n');
    const prev = hist.length ? 'Conversación previa:\n' + hist.map(h => `- P: ${h.q}\n  R: ${h.a}`).join('\n') + '\n' : '';
    return String(await this.once(this.writer, `${prev}Datos del visor:\n${data || '(ninguno)'}\n\nPregunta: ${question}\nRespuesta:`)).trim();
  }
};
/* resumen compacto de un resultado para el modelo pequeño */
function brief(r, max = 900) {
  const strip = o => Array.isArray(o) ? o.slice(0, 25).map(strip) : o && typeof o === 'object'
    ? Object.fromEntries(Object.entries(o).filter(([k, v]) => v != null && v !== '' && !['coordenadas', 'nota'].includes(k)).map(([k, v]) => [k, strip(v)])) : o;
  const t = JSON.stringify(strip(r)); return t.length > max ? t.slice(0, max) + '…' : t;
}
/* normaliza la propuesta del modelo con lo que se lee en la pregunta (matrículas, PK, municipios) */
function fixStep(j, text) {
  const { funcion, enfoque, ...input } = j;
  Object.keys(input).forEach(k => (input[k] === '' || input[k] == null) && delete input[k]);
  const e = entities(text), hus = e.mats.filter(x => x.startsWith('HU-'));
  if (input.matricula) input.matricula = normMat(input.matricula);
  if (!input.matricula && hus.length && ['ficha_carretera', 'consultar_pk', 'mostrar_en_mapa', 'perfil_longitudinal', 'abrir_herramienta'].includes(funcion)) input.matricula = hus[0];
  if (funcion === 'consultar_pk' && e.pks.length && !input.pk) input.pk = e.pks[0];
  if (funcion === 'red_en_municipio' && e.muni && !findMuni(input.municipio || '')) input.municipio = e.muni;
  if (funcion === 'capa_wms' && input.activar == null) input.activar = true;
  return { tool: funcion, input, focus: enfoque && enfoque !== 'general' ? enfoque : null, conf: 'ia' };
}
/* comprobación de cifras: todo número o matrícula del texto debe estar en los datos consultados o en la pregunta */
function numsIn(t) {
  const out = []; t = String(t);
  t = t.replace(/\b(?:HU|HV|A|N|H)-\d+\b/gi, ' ');
  t = t.replace(/\b(\d{1,3})\s*\+\s*(\d{3})\b/g, (_, k, m) => { out.push({ v: +k * 1000 + +m, d: 0 }); return ' '; });
  for (const m of t.matchAll(/\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:[.,]\d+)?/g)) {
    let s = m[0]; if (/^\d{1,3}(\.\d{3})+/.test(s)) s = s.replace(/\./g, '');
    const dec = (s.split(/[.,]/)[1] || '').length; out.push({ v: parseFloat(s.replace(',', '.')), d: dec });
  }
  return out;
}
function verify(text, steps, question) {
  const allowed = [];
  const walk = o => { if (o == null) return; if (typeof o === 'number') { allowed.push(o, o / 1000, o * 1000); return; }
    if (typeof o === 'string') { numsIn(o).forEach(x => allowed.push(x.v, x.v / 1000)); return; }
    if (Array.isArray(o)) { allowed.push(o.length); o.forEach(walk); return; }
    if (typeof o === 'object') { const ks = Object.keys(o); allowed.push(ks.length); ks.forEach(k => walk(o[k])); } };
  steps.forEach(st => { walk(st.r); walk(st.input); });
  numsIn(question).forEach(x => allowed.push(x.v));
  const bad = numsIn(text).filter(x => x.v > 3 && !allowed.some(a => Math.abs(a - x.v) <= 0.5 * Math.pow(10, -x.d) + 1e-9));
  const mats = (String(text).match(/\b(?:HU|HV)-\d{3,4}\b/gi) || []).map(m => m.toUpperCase());
  const known = JSON.stringify(steps.map(s => [s.r, s.input])) + ' ' + String(question).toUpperCase().replace(/\b(HU|HV)\s*-?\s*(\d)/g, '$1-$2');
  const badM = mats.filter(m => !known.includes(m));
  return { ok: !bad.length && !badM.length, bad: bad.map(x => x.v).concat(badM) };
}
const COMPLEX = /compar|diferencia|cual (es )?(mejor|peor)|cual conviene|conviene|prioriz|recomiend|por que|explica|resum|analiza|que opinas|deberia|cual de|ademas|y tambien|frente a|versus|\bvs\b|entre la hu|y la hu|y el hu/;

/* ================================================================
   Claude (opcional): el modelo redacta la respuesta con las funciones
   ================================================================ */
const SYSTEM = () => `Eres el asistente del visor de la red de carreteras y caminos de la Diputación Provincial de Huelva. Respondes en español, de forma breve y concreta, a técnicos del Servicio de Carreteras.
Reglas:
- Toda cifra (longitudes, PK, IMD, anchuras, limitaciones, cotas…) debe salir de una función. Nunca inventes ni estimes datos. Si un dato no está en el visor, dilo.
- Los PK se escriben como 12+300. Indica de qué capa sale la respuesta.
- La anchura del inventario es por clases (<5, 5–7, >7 m). Las cotas del perfil vienen del LiDAR y, donde no hay, del MDT05 del IGN; si no responde, de un modelo global orientativo (lo indica la función).
- Usa el mapa: resalta o encuadra lo que respondes. No puedes modificar datos.
- Formato: párrafos cortos y listas con guiones.
Fecha de hoy: ${new Date().toLocaleDateString('es-ES')}.`;
async function callClaude(messages) {
  const u = user();
  const body = { model: u.model || CFG.model, max_tokens: 1600, system: SYSTEM(), messages, tools: TOOLS.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema })) };
  let res;
  if (CFG.proxy) res = await fetch(CFG.proxy, { method: 'POST', headers: { 'content-type': 'application/json', ...(u.code ? { 'x-visor-code': u.code } : {}) }, body: JSON.stringify(body) });
  else if (u.key) res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', 'x-api-key': u.key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } });
  else throw Object.assign(new Error('Claude no está configurado: añade una clave o un intermediario en Ajustes.'), { setup: true });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((j.error && (j.error.message || j.error)) || `Error ${res.status} del servicio de IA`);
  return j;
}

/* ================================================================
   Interfaz
   ================================================================ */
const root = document.createElement('aside');
root.id = 'ai'; root.hidden = true; root.setAttribute('aria-label', 'Asistente');
root.innerHTML = `<div class="ai-head"><b>Asistente</b><span id="ai-mode"></span><span class="ai-sp"></span>
  <button class="icon-btn" id="ai-new" title="Nueva conversación" aria-label="Nueva conversación"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>
  <button class="icon-btn" id="ai-set" title="Ajustes" aria-label="Ajustes del asistente"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg></button>
  <button class="icon-btn" id="ai-close" aria-label="Cerrar asistente"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>
  <div class="ai-body" id="ai-body"></div>
  <form class="ai-foot" id="ai-form"><textarea id="ai-in" rows="1" placeholder="Pregunta sobre la red, un PK, un municipio…" aria-label="Pregunta"></textarea>
  <button class="ai-send" aria-label="Enviar"><svg viewBox="0 0 24 24"><path d="M5 12h13M13 6l6 6-6 6"/></svg></button></form>
  <div class="ai-note" id="ai-note"></div>`;
document.body.appendChild(root);
const fab = document.createElement('button');
fab.className = 'ai-top'; fab.id = 'b-ai'; fab.type = 'button'; fab.title = 'Pregunta al asistente'; fab.setAttribute('aria-label', 'Asistente');
fab.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M18 15l.8 2.2 2.2.8-2.2.8L18 21l-.8-2.2-2.2-.8 2.2-.8z"/></svg><span>Asistente</span>';
document.querySelector('#topbar .search').insertAdjacentElement('afterend', fab);

const body = $('#ai-body'), inp = $('#ai-in');
let VIEW = [], HIST = [], busy = false, nanoState = 'unknown';
const engine = () => user().engine || 'auto';
const SUG = ['km de red por zona de conservación', 'Tramos con más de 2.000 vehículos al día', 'PK 12+300 de la HU-4103', 'Carreteras de Almonte', 'Puentes de menos de 20 t', 'La carretera más larga', 'Perfil de la HU-3110', 'Activa las zonas inundables'];
const HELP = `<p>Respondo <b>solo con los datos del visor</b>. Puedo:</p><ul>
  <li>Dar la ficha de una carretera: <i>HU-3110</i>, <i>recorrido de la HU-5101</i>, <i>tráfico de la HU-3105</i>, <i>limitaciones de la HU-7100</i></li>
  <li>Decir qué hay en un PK: <i>PK 12+300 de la HU-4103</i></li>
  <li>Filtrar tramos: <i>IMD mayor de 2000</i>, <i>pesados de más de 100</i>, <i>anchura menor de 5</i>, <i>firme de riego</i>, <i>puentes de menos de 20 t</i>, <i>categoría T2</i></li>
  <li>Totales y repartos: <i>km de red</i>, <i>por zona</i>, <i>por pavimento</i>, <i>por municipio</i>, <i>la más larga</i>, <i>la de más tráfico</i></li>
  <li>Municipios: <i>carreteras de Aracena</i></li>
  <li>Coordenadas: <i>37.25, -6.95</i> o UTM <i>684622 4131487</i></li>
  <li>Mapa: <i>colorea por IMD</i>, <i>activa catastro</i>, <i>quita la red natura</i></li>
  <li>Herramientas: <i>perfil de la HU-3110</i>, <i>planos de la HU-5101 a 1:2000</i>, <i>presupuesto de la HU-3101 del 2+000 al 4+500</i>, <i>sección de la HU-3105 en el PK 4+000</i></li></ul>`;

function md(t) {
  const lines = esc(t).split('\n'); let html = '', list = null;
  const inline = s => s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code>$1</code>').replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s).,;:]|$)/g, '$1<i>$2</i>');
  for (const l of lines) {
    const li = l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)/);
    if (li) { if (!list) { list = /^\s*\d/.test(l) ? 'ol' : 'ul'; html += `<${list}>`; } html += `<li>${inline(li[1])}</li>`; continue; }
    if (list) { html += `</${list}>`; list = null; }
    if (l.trim()) html += `<p>${inline(l.replace(/^#+\s*/, ''))}</p>`;
  }
  return html + (list ? `</${list}>` : '');
}
async function refreshMode() {
  nanoState = engine() === 'auto' ? (nanoState === 'unavailable' ? 'unavailable' : await NANO.status()) : 'off';
  badge();
}
function badge() {
  const en = engine(), badge = $('#ai-mode');
  if (en === 'claude') { badge.className = 'ai-badge'; badge.textContent = 'Claude'; }
  else if (en === 'auto' && nanoState !== 'unavailable') { badge.className = 'ai-nano'; badge.innerHTML = 'IA de Chrome<span class="ai-x"> · en tu equipo</span>'; }
  else { badge.className = 'ai-basic'; badge.textContent = 'Modo básico'; }
  $('#ai-note').textContent = en === 'claude' ? 'Respuestas generadas por IA (Claude) con los datos del visor. Compruébalas antes de usarlas en un expediente.'
    : en === 'auto' && nanoState !== 'unavailable' ? 'Las respuestas salen solo de los datos del visor. La IA de Chrome (en este equipo) decide qué consultar y redacta; las cifras se comprueban antes de mostrarlas.'
    : 'Las respuestas salen solo de los datos del visor. Modo básico: entiende las preguntas habituales, sin IA.';
}
function welcome() {
  const en = engine();
  const st = en === 'claude' ? '' : en === 'basico' ? '<p class="ai-more">Modo básico: entiendo las preguntas habituales con reglas fijas.</p>'
    : nanoState === 'available' ? '<p class="ai-more">Las preguntas habituales las resuelvo al instante; las demás las interpreta la IA de Chrome en este equipo (gratis, sin enviar datos fuera).</p>'
    : nanoState === 'downloadable' || nanoState === 'downloading' ? '<p class="ai-more">La IA de Chrome se descargará la primera vez que la necesite (solo una vez). Mientras, resuelvo las preguntas habituales.</p>'
    : '<p class="ai-more">Este navegador no tiene la IA de Chrome (solo existe en Chrome de ordenador). Entiendo las preguntas habituales con reglas fijas.</p>';
  body.innerHTML = `<div class="ai-hello"><p>Respondo con los datos del visor y te lo muestro en el mapa.</p>${st}
    <div class="ai-sug">${SUG.map(s => `<button type="button">${esc(s)}</button>`).join('')}</div>
    <p style="margin-top:10px"><button type="button" class="ai-link" data-ai-help>¿Qué puedo preguntar?</button></p></div>`;
}
function settings() {
  const u = user(), en = engine();
  const opt = (v, t, d) => `<label class="ai-eng${en === v ? ' on' : ''}"><input type="radio" name="ai-eng" value="${v}" ${en === v ? 'checked' : ''}><span><b>${t}</b><small>${d}</small></span></label>`;
  body.innerHTML = `<form class="ed-form ai-cfg" id="ai-cfg"><h4>Motor del asistente</h4>
    ${opt('auto', 'Automático (recomendado)', 'Reglas fijas para las preguntas habituales y, si este Chrome la tiene, la IA del navegador para el resto. Gratis y sin enviar datos fuera.')}
    ${opt('basico', 'Solo modo básico', 'Sin IA. Entiende las preguntas habituales. Instantáneo, en cualquier dispositivo.')}
    ${opt('claude', 'Claude (Anthropic)', 'Máxima calidad en preguntas complejas. Necesita clave o intermediario; coste por consulta.')}
    <p class="ai-st">${nanoState === 'available' ? '✓ Este equipo tiene la IA de Chrome lista.' : nanoState === 'downloadable' || nanoState === 'downloading' ? 'Este equipo puede usar la IA de Chrome; se descargará la primera vez.' : 'Este navegador no tiene la IA de Chrome (necesita Chrome de ordenador reciente).'}</p>
    <div id="ai-claude" ${en === 'claude' ? '' : 'hidden'}>
    ${CFG.proxy ? `<label class="ef"><span>Código de acceso</span><input id="ai-code" type="password" value="${esc(u.code)}" autocomplete="off"></label>`
      : `<label class="ef"><span>Clave de API de Anthropic</span><input id="ai-key" type="password" value="${esc(u.key)}" placeholder="sk-ant-…" autocomplete="off"></label><p class="lg-note">Se guarda solo en este navegador. No la pongas en equipos compartidos.</p>`}
    <label class="ef"><span>Modelo</span><select id="ai-model">${MODELS.map(([v, l]) => `<option value="${v}" ${v === u.model ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <div class="actions"><button class="btn primary">Guardar</button><button class="btn" type="button" id="ai-back">Volver</button></div></form>`;
  body.querySelectorAll('input[name=ai-eng]').forEach(r => (r.onchange = () => { $('#ai-claude').hidden = r.value !== 'claude' || !r.checked; body.querySelectorAll('.ai-eng').forEach(l => l.classList.toggle('on', l.contains(body.querySelector('input[name=ai-eng]:checked')))); }));
  $('#ai-cfg').onsubmit = async e => {
    e.preventDefault();
    const val = body.querySelector('input[name=ai-eng]:checked').value;
    LS.set('dph-ai', { ...u, engine: val, model: $('#ai-model').value, ...(CFG.proxy ? { code: ($('#ai-code') || { value: u.code }).value.trim() } : { key: ($('#ai-key') || { value: u.key }).value.trim() }) });
    D.toast('Ajustes guardados'); await refreshMode(); VIEW.length ? redraw() : welcome();
  };
  $('#ai-back').onclick = () => (VIEW.length ? redraw() : welcome());
}
function redraw() {
  body.innerHTML = VIEW.map(v => v.role === 'user' ? `<div class="ai-u">${esc(v.text)}</div>`
    : `<div class="ai-a">${v.chips && v.chips.length ? `<div class="ai-tl">${v.chips.map(c => `<span class="${c.err ? 'err' : ''}">${esc(c.t)}</span>`).join('')}</div>` : ''}${v.html || ''}${v.meta ? `<div class="ai-meta">${v.meta}</div>` : ''}</div>`).join('');
  body.scrollTop = body.scrollHeight;
}
async function runPlan(p, cur) {
  if (p.tool === 'ayuda') { cur.html = HELP; return; }
  const tool = TOOLS.find(t => t.name === p.tool);
  let r; try { r = await tool.run({ ...p.input }); } catch (e) { r = { error: e.message }; }
  if (p.conf === 'baja' && p.tool === 'buscar' && r && !Object.values(r).some(v => Array.isArray(v) && v.length)) return false;
  cur.chips.push({ t: tool.label(p.input), err: !!(r && r.error) });
  cur.html += answer(p.tool, p.input, r, p.focus);
  if (SRC[p.tool] && !(r && r.error)) cur.src = SRC[p.tool];
  if (!(r && r.error)) CTX = p;
  return true;
}
let NHIST = []; // memoria corta para la IA de Chrome: últimas preguntas y respuestas
async function ask(text) {
  text = String(text || '').trim(); if (!text || busy) return;
  busy = true; inp.value = ''; autosize();
  VIEW.push({ role: 'user', text }); const cur = { role: 'a', chips: [], html: '' }; VIEW.push(cur);
  cur.html = '<p class="ai-wait"><span class="spin"></span> Consultando…</p>'; redraw();
  const t0 = performance.now();
  try {
    await D.ready(); await Promise.all(['anchura', 'pavimento', 'trafico', 'limitaciones', 'aforos', 'municipios', 'nucleos', 'caminos', 'otras_redes', 'anchos_pnoa_det'].map(n => load(n).catch(() => null)));
    const en = engine();
    if (en === 'claude') return await askClaude(text, cur);
    let p = followUp(parse(text), text);
    const nanoOk = en === 'auto' && nanoState !== 'unavailable' && nanoState !== 'off';
    const complex = COMPLEX.test(norm(text)) || (p && p.multi);
    // 1) IA de Chrome: preguntas que no encajan en las reglas, o que piden comparar, explicar o recomendar
    if (nanoOk && (!p || p.conf === 'baja' || complex) && p?.tool !== 'ayuda') {
      try { if (await agent(text, cur, p)) { cur.meta += ` · ${fmtN((performance.now() - t0) / 1000, 1)} s`; return; } }
      catch (e) { console.warn('IA de Chrome no disponible:', e && e.message); nanoState = 'unavailable'; badge(); }
      cur.chips = [];
    }
    // 2) reglas fijas
    cur.html = '';
    if (p && !p.multi && p.conf === 'baja') { const ok = await runPlan(p, cur); if (!ok) p = null; }
    else if (p && p.multi) { for (const s of p.multi) await runPlan(s, cur); D.highlight(p.multi.flatMap(s => roadExists(s.input.matricula) ? featOf(s.input.matricula, 0, T.roadEnd(s.input.matricula)) : [])); }
    else if (p) await runPlan(p, cur);
    if (!p) {
      cur.html = `<p>No sé responder a eso con los datos del visor${nanoOk ? '' : ' en modo básico'}. Prueba con algo como:</p><div class="ai-sug">${SUG.slice(0, 5).map(s => `<button type="button">${esc(s)}</button>`).join('')}</div>
        <p style="margin-top:8px"><button type="button" class="ai-link" data-ai-help>Ver todo lo que puedo responder</button></p>`;
    }
    if (p) cur.meta = `${cur.src ? 'Fuente: ' + esc(cur.src) + ' · ' : ''}interpretado con reglas fijas · ${fmtN((performance.now() - t0) / 1000, 1)} s`;
  } catch (e) {
    cur.html = `<p class="ai-err">${esc(e.message)}</p>${e.setup ? '<p><button class="btn" type="button" data-ai-set>Abrir ajustes</button></p>' : ''}`;
  } finally { busy = false; redraw(); }
}
/* IA de Chrome: hasta 3 consultas encadenadas y redacción comprobada. Devuelve false si no sabe resolverla. */
async function agent(text, cur, hint) {
  const wait = t => { cur.html = `<p class="ai-wait"><span class="spin"></span> ${t}</p>`; redraw(); };
  const prog = f => wait(`Descargando la IA de Chrome (solo la primera vez) · ${Math.round(f * 100)} %`);
  wait(nanoState === 'available' ? 'Pensando…' : 'Preparando la IA de Chrome…');
  const steps = [], run = async pl => {
    const tool = TOOLS.find(t => t.name === pl.tool); if (!tool) return;
    let r; try { r = await tool.run({ ...pl.input }); } catch (e) { r = { error: e.message }; }
    cur.chips.push({ t: tool.label(pl.input), err: !!(r && r.error) }); steps.push({ ...pl, r }); redraw();
  };
  // las reglas ya entienden las matrículas y PK: si han sacado algo, es el primer paso
  if (hint && hint.conf !== 'baja') { if (hint.multi) for (const h of hint.multi) await run(h); else if (hint.tool !== 'ayuda') await run(hint); }
  for (let i = steps.length; i < 4; i++) {
    const j = await NANO.next(text, NHIST, steps, prog); nanoState = 'available'; badge();
    if (!j || j.funcion === 'ninguna') { if (!steps.length) return false; break; }
    if (j.funcion === 'responder' || !NANO_FUNCS.includes(j.funcion)) break;
    const pl = fixStep(j, text);
    if (steps.some(st => st.tool === pl.tool && JSON.stringify(st.input) === JSON.stringify(pl.input))) break;
    wait('Consultando los datos…'); await run(pl);
  }
  if (steps.length > 1) D.highlight(steps.flatMap(st => st.input.matricula && roadExists(st.input.matricula) ? featOf(st.input.matricula, 0, T.roadEnd(st.input.matricula)) : []));
  wait('Redactando…');
  const tpl = steps.map(st => answer(st.tool, st.input, st.r, st.focus)).join('');
  let txt = ''; try { txt = await NANO.write(text, NHIST, steps); } catch (e) { console.warn(e); }
  const chk = txt ? verify(txt, steps, text) : { ok: false, bad: [] };
  const src = [...new Set(steps.map(st => SRC[st.tool]).filter(Boolean))].join('; ');
  if (txt && chk.ok) {
    cur.html = md(txt) + (steps.length ? `<details class="ai-det"><summary>Datos consultados</summary>${tpl}</details>` : '');
    cur.meta = `${src ? 'Fuente: ' + esc(src) + ' · ' : ''}redactado por la IA de Chrome en tu equipo · cifras comprobadas`;
  } else if (steps.length) {
    cur.html = tpl;
    cur.meta = `${src ? 'Fuente: ' + esc(src) + ' · ' : ''}${txt ? 'la redacción de la IA incluía cifras que no están en los datos y se ha descartado' : 'interpretado por la IA de Chrome en tu equipo'}`;
  } else return false;
  const last = steps[steps.length - 1]; if (last && !(last.r && last.r.error)) CTX = last;
  NHIST = NHIST.concat([{ q: text, a: (chk.ok ? txt : steps.map(st => `${st.tool} ${st.input.matricula || ''}`).join(', ')).slice(0, 300) }]).slice(-2);
  return true;
}
async function askClaude(text, cur) {
  HIST.push({ role: 'user', content: text });
  const trim = h => { const s = []; h.forEach((m, i) => { if (m.role === 'user' && typeof m.content === 'string') s.push(i); }); return s.length > 12 ? h.slice(s[s.length - 12]) : h; };
  try {
    for (let turn = 0; turn < CFG.maxTurns; turn++) {
      const r = await callClaude(trim(HIST));
      HIST.push({ role: 'assistant', content: r.content });
      const texts = r.content.filter(c => c.type === 'text').map(c => c.text).join('\n'), uses = r.content.filter(c => c.type === 'tool_use');
      cur.html = texts ? md(texts) : '';
      if (r.stop_reason !== 'tool_use' || !uses.length) break;
      cur.html += '<p class="ai-wait"><span class="spin"></span> Consultando…</p>'; redraw();
      const results = [];
      for (const u of uses) {
        const tool = TOOLS.find(t => t.name === u.name); let out, err = false;
        try { out = tool ? await tool.run(u.input || {}) : { error: 'Función desconocida' }; err = !!(out && out.error); } catch (e) { out = { error: e.message }; err = true; }
        cur.chips.push({ t: tool ? tool.label(u.input || {}) : u.name, err });
        let s = JSON.stringify(out); if (s.length > 12000) s = s.slice(0, 12000) + '…(recortado)';
        results.push({ type: 'tool_result', tool_use_id: u.id, content: s, ...(err ? { is_error: true } : {}) });
      }
      HIST.push({ role: 'user', content: results }); redraw();
    }
    cur.meta = 'Redactado por Claude a partir de las consultas indicadas';
  } catch (e) { HIST.pop(); throw e; }
}
function autosize() { inp.style.height = 'auto'; inp.style.height = Math.min(120, inp.scrollHeight) + 'px'; }
inp.addEventListener('input', autosize);
inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(inp.value); } });
$('#ai-form').onsubmit = e => { e.preventDefault(); ask(inp.value); };
body.addEventListener('click', e => {
  if (e.target.closest('[data-ai-set]')) return settings();
  if (e.target.closest('[data-ai-help]')) { VIEW.push({ role: 'a', chips: [], html: HELP }); return redraw(); }
  const s = e.target.closest('.ai-sug button'); if (s) ask(s.textContent);
});
$('#ai-new').onclick = () => { HIST = []; VIEW = []; CTX = null; NHIST = []; D.highlight(null); welcome(); };
$('#ai-set').onclick = settings;
$('#ai-close').onclick = () => { root.hidden = true; document.body.classList.remove('ai-open'); };
fab.onclick = async () => {
  root.hidden = !root.hidden; document.body.classList.toggle('ai-open', !root.hidden);
  if (!root.hidden) { await refreshMode(); if (!VIEW.length) welcome(); setTimeout(() => inp.focus(), 50); }
};
refreshMode();
window.DPH_AI = { ask, parse, entities, answer, TOOLS, NANO, open: () => { if (root.hidden) fab.click(); } };
})();
