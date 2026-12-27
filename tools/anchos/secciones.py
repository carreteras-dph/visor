"""Secciones transversales de una carretera a partir de LiDAR (clase 2, suelo) y de los anchos medidos en el PNOA.
uso: python3 secciones.py MAT  carpeta_laz  salida.json"""
import json, glob, math, sys, os, collections, statistics as st
import numpy as np, laspy
from scipy.spatial import cKDTree
MAT, LAZDIR, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
STEP = 20.0; HALF = 16.0; BAND = 2.5; BIN = 0.25
V = '/home/claude/carreteras-dph/visor/v2/data/'
d = json.load(open(V + 'carreteras.json'))
src = open('/tmp/ancho/anchos.py').read(); exec(src[src.index('def fwd'):src.index('d=json.load')])
def glen(c): return sum(math.hypot((b[0]-a[0])*math.cos(math.radians(a[1]))*111320, (b[1]-a[1])*110574) for a, b in zip(c, c[1:]))
# filas de anchos (5 m) de todos los trabajos de esta carretera, con su PK
rows = []
cnt = 0
feats = [f for f in d['features'] if f['properties']['mat'] == MAT]
for fi, f in enumerate(feats):
    p = f['properties']; g = f['geometry']; c = g['coordinates'] if g['type'] == 'LineString' else g['coordinates'][0]
    L = glen(c); k = (p['fin'] - p['ini']) / L if L else 1
    for fn in glob.glob(f'/tmp/ancho/out/{MAT}_{fi}_*.json'):
        for q in json.load(open(fn))['rows']:
            if 'n' not in q: continue
            q['pk'] = p['ini'] + q['s'] * k; rows.append(q)
rows.sort(key=lambda q: q['pk'])
DET = json.load(open(V + 'anchos_pnoa_det.json'))['r'].get(MAT, [])
if not rows: print('sin filas de anchos'); sys.exit(1)
# puntos de suelo de las hojas que tocan la carretera
# las hojas LAZ de la REDIAM están en ETRS89 UTM 30: pasar centros y normales de las filas a huso 30
src2 = open('/tmp/lidar/mdt_sec.py').read(); exec(src2[src2.index('def inv'):src2.index('def glen')])
for q in rows:
    la, lo = inv(q['x'], q['y']); x30, y30 = fwd(la, lo, 30)
    la2, lo2 = inv(q['x'] + q['n'][0] * 10, q['y'] + q['n'][1] * 10); x2, y2 = fwd(la2, lo2, 30)
    nn = np.array([x2 - x30, y2 - y30]); nn /= np.hypot(*nn)
    q['x'], q['y'], q['n'] = x30, y30, [float(nn[0]), float(nn[1])]; q['ll'] = [round(la, 6), round(lo, 6)]
P = np.array([[q['x'], q['y']] for q in rows]); tree_axis = cKDTree(P)
G = []
for fn in sorted(glob.glob(os.path.join(LAZDIR, '*.la[sz]'))):
    with laspy.open(fn) as fh:
        h = fh.header
        if h.maxs[0] < P[:, 0].min() - 30 or h.mins[0] > P[:, 0].max() + 30 or h.maxs[1] < P[:, 1].min() - 30 or h.mins[1] > P[:, 1].max() + 30: continue
        for ch in fh.chunk_iterator(2_000_000):
            m = np.asarray(ch.classification) == 2
            if not m.any(): continue
            xyz = np.c_[np.asarray(ch.x)[m], np.asarray(ch.y)[m], np.asarray(ch.z)[m]]
            dd, _ = tree_axis.query(xyz[:, :2], distance_upper_bound=HALF + 8)
            xyz = xyz[np.isfinite(dd)]
            if len(xyz): G.append(xyz)
if not G: print('sin puntos LiDAR en la zona'); sys.exit(1)
G = np.vstack(G); TG = cKDTree(G[:, :2])
def dp(xs, zs, tol=0.03):
    keep = np.zeros(len(xs), bool); keep[0] = keep[-1] = True; stack = [(0, len(xs) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1: continue
        x0, z0, x1, z1 = xs[a], zs[a], xs[b], zs[b]; t = np.arange(a + 1, b)
        dz = np.abs(zs[t] - (z0 + (z1 - z0) * (xs[t] - x0) / ((x1 - x0) or 1)))
        i = int(np.argmax(dz))
        if dz[i] > tol: keep[t[i]] = True; stack += [(a, t[i]), (t[i], b)]
    return keep
def side(prof_x, prof_z, edge, sgn):
    """Analiza un lado desde el borde del asfalto hacia fuera (sgn=-1 izq., +1 dcha.)."""
    out = {}
    xs = prof_x * sgn; m = xs >= edge * sgn - 0.01
    X = xs[m]; Z = prof_z[m]
    if len(X) < 6: return out
    o = np.argsort(X); X, Z = X[o], Z[o]
    z0 = Z[0]
    sl = np.array([np.polyfit(X[max(0,i-2):i+3], Z[max(0,i-2):i+3], 1)[0] if min(i+3,len(X))-max(0,i-2) >= 3 else 0 for i in range(len(X))])
    # arista de la plataforma: primer punto donde la pendiente supera el 20 %
    i_a = next((i for i in range(1, len(X)) if abs(sl[i]) > 0.25), None)
    if i_a is None: return out
    out['berma'] = round(float(X[i_a] - X[0]), 2)
    # cuneta: mínimo local en los 3 m siguientes, 0,15 m por debajo de la arista, y vuelve a subir
    j = i_a; za = Z[i_a]
    win = (X > X[i_a]) & (X < X[i_a] + 3.5)
    if win.any():
        k = np.where(win)[0]; km = k[np.argmin(Z[k])]
        depth = za - Z[km]
        after = np.where((X > X[km]) & (Z > Z[km] + depth * 0.7))[0]
        wcun = float(X[after[0]] - X[i_a]) if len(after) else 99
        if depth >= 0.15 and wcun <= 3.0 and depth <= 1.2:
            out['cuneta'] = [round(wcun, 1), round(float(depth), 2)]; j = km
    # talud: desde la cuneta (o la arista) hasta que la pendiente baja del 12 % durante 1,5 m
    k0 = j; k1 = k0
    for i in range(k0 + 1, len(X)):
        seg = (X >= X[i]) & (X < X[i] + 1.5)
        if seg.sum() >= 2 and abs(np.polyfit(X[seg], Z[seg], 1)[0]) < 0.12: break
        k1 = i
    if k1 > k0 and X[k1] - X[k0] >= 0.8:
        h = Z[k1] - Z[k0]; w = X[k1] - X[k0]
        if abs(h) >= 0.4: out['talud'] = [round(float(h), 1), round(float(w / abs(h)), 1)]
    return out
secs = []
pk0, pk1 = rows[0]['pk'], rows[-1]['pk']
for pk in np.arange(math.ceil(pk0 / STEP) * STEP, pk1 + 0.1, STEP):
    q = min(rows, key=lambda r: abs(r['pk'] - pk))
    if abs(q['pk'] - pk) > 6: continue
    p = np.array([q['x'], q['y']]); n = np.array(q['n']); t = np.array([-n[1], n[0]])
    ids = TG.query_ball_point(p, math.hypot(HALF, BAND) + 0.5)
    if len(ids) < 30: continue
    V_ = G[ids, :2] - p; lat = V_ @ n; alo = V_ @ t; z = G[ids, 2]
    m = (np.abs(alo) <= BAND) & (np.abs(lat) <= HALF)
    if m.sum() < 30: continue
    lat, z = lat[m], z[m]
    edges = np.arange(-HALF, HALF + BIN, BIN); cx = (edges[:-1] + edges[1:]) / 2
    idx = np.digitize(lat, edges) - 1
    zb = np.array([np.median(z[idx == i]) if (idx == i).sum() else np.nan for i in range(len(cx))])
    ok = ~np.isnan(zb)
    if ok.sum() < len(cx) * 0.6: continue
    zb = np.interp(cx, cx[ok], zb[ok])
    zp = np.pad(zb, 1, mode='edge'); zb = np.median(np.c_[zp[:-2], zp[1:-1], zp[2:]], axis=1)
    c1, c2, a1, a2 = q.get('c1'), q.get('c2'), q.get('l'), q.get('r')
    if q.get('cal') is None: c1 = c2 = None
    if q.get('pav') is None: a1 = a2 = None
    e1 = a1 if a1 is not None else (c1 if c1 is not None else -2.5); e2 = a2 if a2 is not None else (c2 if c2 is not None else 2.5)
    tb = next((t for t in DET if t[0] - 0.5 <= pk <= t[1] + 0.5), None)
    rec = {'pk': int(round(pk)), 'cal': tb[2] if tb else q.get('cal'), 'asf': tb[3] if tb else q.get('pav'), 'll': q['ll']}
    # pendientes transversales de cada mitad de la calzada (% respecto a la horizontal, negativo = cae hacia fuera)
    for nm, lo, hi, sg in (('pi', e1, 0, -1), ('pd', 0, e2, 1)):
        mm = (cx >= min(lo, hi) + 0.3) & (cx <= max(lo, hi) - 0.3)
        if mm.sum() >= 3: rec[nm] = round(float(np.polyfit(cx[mm] * sg, zb[mm], 1)[0] * 100), 1)
    L_ = side(cx, zb, e1, -1); R_ = side(cx, zb, e2, 1)
    rec['bi'], rec['bd'] = L_.get('berma'), R_.get('berma')
    if 'cuneta' in L_: rec['ci'] = L_['cuneta']
    if 'cuneta' in R_: rec['cd'] = R_['cuneta']
    if 'talud' in L_: rec['ti'] = L_['talud']
    if 'talud' in R_: rec['td'] = R_['talud']
    hi_, hd_ = (L_.get('talud') or [0])[0], (R_.get('talud') or [0])[0]
    if abs(hi_) < 0.5 and abs(hd_) < 0.5: tipo = 'A nivel'
    elif hi_ >= 0 and hd_ >= 0: tipo = 'Desmonte'
    elif hi_ <= 0 and hd_ <= 0: tipo = 'Terraplén'
    else: tipo = 'Media ladera'
    rec['tipo'] = tipo
    keep = dp(cx, zb)
    rec['x'] = [round(float(v), 2) for v in cx[keep]]; rec['z'] = [round(float(v), 2) for v in zb[keep]]
    for k_, v_ in (('c1', c1), ('c2', c2), ('a1', a1), ('a2', a2)):
        if v_ is not None: rec[k_] = round(float(v_), 2)
    secs.append(rec)
# secciones tipo: tramos consecutivos con el mismo tipo y calzada parecida (≥ 100 m)
def desc(g):
    med = lambda k: st.median([s[k] for s in g if s.get(k) is not None]) if any(s.get(k) is not None for s in g) else None
    f2 = lambda v: f'{v:.2f}'.replace('.', ',')
    parts = []
    c, a = med('cal'), med('asf')
    if c: parts.append(f'calzada {f2(c)} m entre líneas')
    if a: parts.append(f'asfalto {f2(a)} m')
    bi, bd = med('bi'), med('bd')
    if bi is not None or bd is not None: parts.append(f'bermas {f2(bi) if bi is not None else "—"} / {f2(bd) if bd is not None else "—"} m')
    for nm, k in (('izq.', 'ci'), ('dcha.', 'cd')):
        cs = [s[k] for s in g if s.get(k)]
        if len(cs) >= len(g) * 0.5: parts.append(f'cuneta {nm} {f2(st.median([x[0] for x in cs]))[:-1]} × {f2(st.median([x[1] for x in cs]))} m')
    for nm, k in (('izq.', 'ti'), ('dcha.', 'td')):
        ts = [s[k] for s in g if s.get(k)]
        if len(ts) >= len(g) * 0.5:
            h = st.median([x[0] for x in ts]); r = st.median([x[1] for x in ts])
            parts.append(f'{"desmonte" if h > 0 else "terraplén"} {nm} {f2(r)[:-1]}:1, h ≈ {f2(abs(h))[:-1]} m')
    pi, pd = med('pi'), med('pd')
    if pi is not None and pd is not None: parts.append(f'pendiente transversal {f2(pi)[:-1]} % / {f2(pd)[:-1]} %')
    return g[0]['tipo'] + ': ' + '; '.join(parts) + '.'
tipos = []; g = []
for s_ in secs:
    if g and (s_['tipo'] != g[-1]['tipo'] or s_['pk'] - g[-1]['pk'] > STEP * 2.5): tipos.append(g); g = []
    g.append(s_)
if g: tipos.append(g)
# fundir tramos cortos (< 100 m) con el anterior
merged = []
for g in tipos:
    if merged and (g[-1]['pk'] - g[0]['pk'] < 100) and g[0]['pk'] - merged[-1][-1]['pk'] <= STEP * 2.5: merged[-1] += g
    else: merged.append(g)
out_t = []
for g in merged:
    cnt_ = collections.Counter(s['tipo'] for s in g).most_common(1)[0][0]
    for s in g: pass
    gg = [dict(s, tipo=cnt_) for s in g]
    out_t.append({'ini': g[0]['pk'], 'fin': g[-1]['pk'], 'tipo': cnt_, 'desc': desc(gg)})
json.dump({'mat': MAT, 'paso': STEP, 'origen': 'lidar', 'fuente': 'Terreno: nube de puntos PNOA-LiDAR 2020-21 de Andalucía (clase suelo; REDIAM, Junta de Andalucía). Anchos: ortofoto PNOA (IGN). Cálculo automático: valores orientativos.',
           's': secs, 'tipos': out_t}, open(OUT, 'w'), separators=(',', ':'), ensure_ascii=False)
print(MAT, len(secs), 'secciones', len(out_t), 'tramos tipo', collections.Counter(s['tipo'] for s in secs))
