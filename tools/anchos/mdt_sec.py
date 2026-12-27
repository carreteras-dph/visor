"""Secciones transversales aproximadas con el MDT05 del IGN (api-coverages, CoverageJSON) y los anchos del PNOA.
uso: python3 mdt_sec.py MAT salida.json"""
import json, glob, math, sys, os, subprocess, collections, statistics as st
import numpy as np
MAT, OUT = sys.argv[1], sys.argv[2]
STEP = 20.0; HALF = 20.0
V = '/home/claude/carreteras-dph/visor/v2/data/'
d = json.load(open(V + 'carreteras.json'))
src = open('/tmp/ancho/anchos.py').read(); exec(src[src.index('def fwd'):src.index('d=json.load')])
def inv(x, y, zone=29):
    a=6378137.0; f=1/298.257222101; e2=f*(2-f); k0=0.9996; ep2=e2/(1-e2)
    e1=(1-math.sqrt(1-e2))/(1+math.sqrt(1-e2)); mu=(y/k0)/(a*(1-e2/4-3*e2**2/64-5*e2**3/256))
    p1=mu+(3*e1/2-27*e1**3/32)*math.sin(2*mu)+(21*e1**2/16-55*e1**4/32)*math.sin(4*mu)+(151*e1**3/96)*math.sin(6*mu)+(1097*e1**4/512)*math.sin(8*mu)
    N1=a/math.sqrt(1-e2*math.sin(p1)**2); T1=math.tan(p1)**2; C1=ep2*math.cos(p1)**2; R1=a*(1-e2)/(1-e2*math.sin(p1)**2)**1.5; D=(x-500000)/(N1*k0)
    lat=p1-(N1*math.tan(p1)/R1)*(D*D/2-(5+3*T1+10*C1-4*C1*C1-9*ep2)*D**4/24+(61+90*T1+298*C1+45*T1*T1-252*ep2-3*C1*C1)*D**6/720)
    lon=math.radians(zone*6-183)+(D-(1+2*T1+C1)*D**3/6+(5-2*C1+28*T1-3*C1*C1+8*ep2+24*T1*T1)*D**5/120)/math.cos(p1)
    return math.degrees(lat), math.degrees(lon)
def glen(c): return sum(math.hypot((b[0]-a[0])*math.cos(math.radians(a[1]))*111320, (b[1]-a[1])*110574) for a, b in zip(c, c[1:]))
rows = []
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
if not rows: print('sin filas'); sys.exit(1)
os.makedirs('/tmp/lidar/mdtcache', exist_ok=True)
def tile(x0, y0):
    """Bloque de 500 m del MDT05 (UTM 30) en caché."""
    fn = f'/tmp/lidar/mdtcache/{x0}_{y0}.json'
    if not os.path.exists(fn):
        url = f'https://api-coverages.idee.es/collections/EL.ElevationGridCoverage_25830_5_PB/coverage?subset=x({x0-10}:{x0+510}),y({y0-10}:{y0+510})&f=json'
        subprocess.run(['curl', '-s', '--max-time', '90', '-o', fn + '.tmp', url], check=False)
        os.replace(fn + '.tmp', fn)
    j = json.load(open(fn)); ax = j['domain']['axes']; R = j['ranges'][list(j['ranges'])[0]]
    X = np.linspace(ax['x']['start'], ax['x']['stop'], ax['x']['num']); Y = np.linspace(ax['y']['start'], ax['y']['stop'], ax['y']['num'])
    A = np.array([np.nan if v is None else v for v in R['values']], float).reshape(R['shape'])
    return X, Y, A
TILES = {}
def z_at(x30, y30):
    k = (int(x30 // 500 * 500), int(y30 // 500 * 500))
    if k not in TILES:
        try: TILES[k] = tile(*k)
        except Exception as e: TILES[k] = None
    t = TILES[k]
    if t is None: return np.nan
    X, Y, A = t
    fx = (x30 - X[0]) / (X[1] - X[0]); fy = (y30 - Y[0]) / (Y[1] - Y[0])
    i0, j0 = int(math.floor(fx)), int(math.floor(fy))
    if i0 < 0 or j0 < 0 or i0 >= len(X) - 1 or j0 >= len(Y) - 1: return np.nan
    tx, ty = fx - i0, fy - j0
    return A[j0, i0]*(1-tx)*(1-ty) + A[j0, i0+1]*tx*(1-ty) + A[j0+1, i0]*(1-tx)*ty + A[j0+1, i0+1]*tx*ty
offs = np.arange(-HALF, HALF + 0.01, 1.0)
secs = []
for pk in np.arange(math.ceil(rows[0]['pk'] / STEP) * STEP, rows[-1]['pk'] + 0.1, STEP):
    q = min(rows, key=lambda r: abs(r['pk'] - pk))
    if abs(q['pk'] - pk) > 6: continue
    p = np.array([q['x'], q['y']]); n = np.array(q['n'])
    zs = []
    for o in offs:
        x, y = p + n * o; la, lo = inv(x, y); x30, y30 = fwd(la, lo, 30); zs.append(z_at(x30, y30))
    zs = np.array(zs)
    if np.isnan(zs).sum() > 3: continue
    ok = ~np.isnan(zs); zs = np.interp(offs, offs[ok], zs[ok])
    e1 = q.get('l') if q.get('pav') else (q.get('c1') if q.get('cal') else -2.5)
    e2 = q.get('r') if q.get('pav') else (q.get('c2') if q.get('cal') else 2.5)
    e1 = e1 if e1 is not None else -2.5; e2 = e2 if e2 is not None else 2.5
    zp = float(np.interp(0, offs, zs))
    la_, lo_ = inv(*p)
    tb = next((t for t in DET if t[0] - 0.5 <= pk <= t[1] + 0.5), None)
    cal_ = tb[2] if tb else q.get('cal'); asf_ = tb[3] if tb else q.get('pav')
    mc = (q['c1'] + q['c2']) / 2 if q.get('cal') and q.get('c1') is not None else 0.0
    ma = (q['l'] + q['r']) / 2 if q.get('pav') and q.get('l') is not None else mc
    rec = {'pk': int(round(pk)), 'cal': cal_, 'asf': asf_, 'll': [round(la_, 6), round(lo_, 6)], 'n': [round(float(n[0]), 4), round(float(n[1]), 4)]}
    def side(sg, e):
        o = np.arange(abs(e) + 1, HALF + 0.01, 1.0); zz = np.interp(o * sg, offs, zs) - zp
        if len(zz) < 5: return None
        # mayor desnivel respecto a la plataforma en 15 m y pendiente media del tramo más inclinado (≥ 4 m)
        i = int(np.argmax(np.abs(zz[:15]))); h = float(zz[i])
        if abs(h) < 1.0: return None
        best = 0
        for a in range(0, i + 1):
            for b in range(a + 4, i + 2):
                if b - a >= 4 and b <= len(zz) - 1: best = max(best, abs(zz[b] - zz[a]) / (o[b] - o[a]))
        return [round(h, 1), round(1 / best, 1) if best > 0 else None]
    ti, td = side(-1, e1), side(1, e2)
    if ti: rec['ti'] = ti
    if td: rec['td'] = td
    hi_, hd_ = (ti or [0])[0], (td or [0])[0]
    rec['tipo'] = 'A nivel' if not ti and not td else 'Desmonte' if hi_ >= 0 and hd_ >= 0 else 'Terraplén' if hi_ <= 0 and hd_ <= 0 else 'Media ladera'
    rec['x'] = [float(v) for v in offs[::2]]; rec['z'] = [round(float(v), 2) for v in zs[::2]]
    if cal_: rec['c1'], rec['c2'] = round(mc - cal_ / 2, 2), round(mc + cal_ / 2, 2)
    if asf_: rec['a1'], rec['a2'] = round(ma - asf_ / 2, 2), round(ma + asf_ / 2, 2)
    secs.append(rec)
def desc(g):
    f2 = lambda v, n=2: f'{v:.{n}f}'.replace('.', ',')
    med = lambda k: st.median([s[k] for s in g if s.get(k) is not None]) if any(s.get(k) is not None for s in g) else None
    parts = []
    c, a = med('cal'), med('asf')
    if c: parts.append(f'calzada {f2(c)} m entre líneas')
    if a: parts.append(f'asfalto {f2(a)} m')
    for nm, k in (('izq.', 'ti'), ('dcha.', 'td')):
        ts = [s[k] for s in g if s.get(k)]
        if len(ts) >= len(g) * 0.5:
            h = st.median([x[0] for x in ts]); rr = [x[1] for x in ts if x[1]]
            parts.append(f'{"desmonte" if h > 0 else "terraplén"} {nm}' + (f' ≈ {f2(st.median(rr), 1)}:1' if rr else '') + f', h ≈ {f2(abs(h), 1)} m')
    return g[0]['tipo'] + ': ' + '; '.join(parts) + '.'
grp = []; g = []
for s_ in secs:
    if g and (s_['tipo'] != g[-1]['tipo'] or s_['pk'] - g[-1]['pk'] > STEP * 2.5): grp.append(g); g = []
    g.append(s_)
if g: grp.append(g)
merged = []
for g in grp:
    if merged and g[-1]['pk'] - g[0]['pk'] < 100 and g[0]['pk'] - merged[-1][-1]['pk'] <= STEP * 2.5: merged[-1] += g
    else: merged.append(g)
tipos = []
for g in merged:
    t = collections.Counter(s['tipo'] for s in g).most_common(1)[0][0]
    tipos.append({'ini': g[0]['pk'], 'fin': g[-1]['pk'], 'tipo': t, 'desc': desc([dict(s, tipo=t) for s in g])})
json.dump({'mat': MAT, 'paso': STEP, 'origen': 'mdt05',
    'fuente': 'Terreno: MDT05 del IGN (malla de 5 m), solo orientativo: da desmonte o terraplén y taludes aproximados, no cunetas ni bombeo; se sustituirá por la nube de puntos LiDAR. Anchos: ortofoto PNOA.',
    's': secs, 'tipos': tipos}, open(OUT, 'w'), separators=(',', ':'), ensure_ascii=False)
print(MAT, len(secs), 'secciones', len(tipos), 'tramos', collections.Counter(s['tipo'] for s in secs))
