"""Control de coherencia entre calzada y asfalto. Se pasa al final, después de agg.py y secciones.py (se puede repetir).
Uso: python3 tools/anchos/corregir.py v2/data
 - Asfalto < calzada (imposible): se descarta el valor ESTIMADO y queda «sin medida»; si los dos son estimados, se descartan los dos.
 - Medio ancho: calzada (o asfalto) entre el 42 y el 60 % de lo normal en los 500 m de alrededor. Casi siempre es una línea de borde medida contra la central.
   Se descarta salvo que el inventario diga que ahí la calzada es de menos de 5 m (entonces queda como dudoso). Los huecos de hasta 150 m entre medidas parecidas se interpolan.
 - Asfalto - calzada > 3 m: el tramo se conserva, marcado como dudoso.
 7.º campo del detalle: 1 asfalto mucho más ancho, 2 medio ancho descartado, 3 posible medio ancho sin descartar (para revisar); 8.º campo: valores originales de los descartados.
Regenera después los tramos homogéneos del mapa y las descripciones de las secciones tipo."""
import json, glob, math, re, statistics as st, sys, collections, os
V = sys.argv[1].rstrip('/') + '/'; MAXDIF = 3.0
load = lambda p: json.load(open(p, encoding='utf-8'))
def save(o, p): json.dump(o, open(p, 'w', encoding='utf-8'), separators=(',', ':'), ensure_ascii=False)
N = collections.Counter()

det = load(V + 'anchos_pnoa_det.json')
det['cols'] = ['ini', 'fin', 'calzada', 'asfalto', 'obs', 'estimado (calzada, asfalto): i interpolado, t valor típico de la carretera, - medido', 'aviso: 1 el asfalto supera a la calzada en más de 3 m, 2 medio ancho descartado, 3 posible medio ancho', 'original [calzada, asfalto, obs, estimado] si se descartó']
det['obs']['x'] = 'valor estimado descartado: el asfalto salía más estrecho que la calzada'
det['obs']['m'] = 'medida descartada: salía la mitad de lo normal (línea de borde a línea central)'
det['dud'] = {'1': 'el asfalto supera a la calzada en más de 3 m', '3': 'el ancho es casi la mitad que en los tramos vecinos o en el inventario'}
inv = collections.defaultdict(list)
for f in load(V + 'anchura.json')['features']: q = f['properties']; inv[q['mat']].append((q['ini'], q['fin'], q['v']))
mid = lambda r: (r[0] + r[1]) / 2
def ref(rows, k, i):
    # mediana de la mitad superior de las medidas a ±500 m: no la arrastran los propios medios anchos
    loc = sorted(r[k] for j, r in enumerate(rows) if j != i and r[k] and r[5][k - 2] == '-' and abs(mid(r) - mid(rows[i])) <= 500)
    return st.median(loc[len(loc) // 2:]) if len(loc) >= 6 else None
half = {}
for mat, rows in det['r'].items():
    for r in rows:
        if len(r) > 7: r[2], r[3], r[4], r[5] = r[7]
        del r[6:]
    R_ = [(ref(rows, 2, i), ref(rows, 3, i)) for i in range(len(rows))]; hit = []
    for i, r in enumerate(rows):
        rc, ra = R_[i]; iv = next((x[2] for x in reversed(inv[mat]) if x[0] <= mid(r) <= x[1]), None)
        bc = r[2] and ((rc and .42 <= r[2] / rc <= .60) or (iv == '>7' and r[2] < 4.2))
        ba = r[3] and ((bc and rc and r[3] < .85 * rc) or (ra and r[3] / ra < .60) or (iv == '>7' and r[3] < 4.2))
        # estrecho y largo, y no cuadra con el inventario: puede ser real, así que se conserva para revisarlo
        odd = not bc and not ba and iv == '5-7' and r[2] and r[2] < 3.9
        if bc or ba or odd: hit.append((i, bc, ba, iv == '<5' or odd))
    for i, bc, ba, keep in hit:
        r = rows[i]
        if keep: r.append(3); N['posible medio ancho'] += 1; continue
        half[(mat, r[0])] = r[2:6]; o = r[2:6]
        if bc: r[2] = None
        if ba: r[3] = None
        r[5] = ('-' if bc else r[5][0]) + ('-' if ba else r[5][1]); r[4] = 'm'; r += [2, o]; N['medio ancho descartado'] += 1
    # huecos cortos entre medidas parecidas
    for i, bc, ba, keep in hit:
        if keep: continue
        r = rows[i]
        for k, was, tol in ((2, bc, .6), (3, ba, 1.0)):
            if not was: continue
            ok = lambda q: q[k] and q[5][k - 2] == '-'
            a = next((q for q in reversed(rows[:i]) if ok(q)), None); b = next((q for q in rows[i + 1:] if ok(q)), None)
            if a and b and b[0] - a[1] <= 150 and abs(a[k] - b[k]) <= tol:
                r[k] = round(a[k] + (b[k] - a[k]) * (mid(r) - mid(a)) / (mid(b) - mid(a)), 2); r[5] = r[5][:k - 2] + 'i' + r[5][k - 1:]; N['reestimados'] += 1
for mat, rows in det['r'].items():
    for r in rows:
        c, a, e = r[2], r[3], r[5]
        if c is None or a is None: continue
        if a < c - 0.005:
            ec, ea = e[0] != '-', e[1] != '-'
            if not ec and not ea: r[3] = None          # no ocurre con agg.py; por seguridad
            if ec: r[2] = None
            if ea: r[3] = None
            r[4] = 'm' if len(r) > 7 else 'x'; r[5] = ('-' if ec else e[0]) + ('-' if ea else e[1]); N['tramos corregidos'] += 1
        elif a - c > MAXDIF and len(r) == 6: r.append(1); N['tramos dudosos'] += 1
save(det, V + 'anchos_pnoa_det.json')

# secciones transversales
f2 = lambda v: f'{v:.2f}'.replace('.', ',')
for fn in sorted(glob.glob(V + 'secciones/*.json')):
    d = load(fn); rows = det['r'].get(d['mat'], [])
    for s in d['s']:
        s.pop('du', None)
        # medio ancho: la sección toma los valores corregidos del tramo con el que se calculó
        t = next((r for r in rows if len(r) > 7 and r[0] - .5 <= s['pk'] <= r[1] + .5 and (s.get('cal'), s.get('asf')) == (r[7][0], r[7][1]) and (r[2], r[3]) != (r[7][0], r[7][1])), None)
        if t:
            s['cal'], s['asf'] = t[2], t[3]; N['secciones con medio ancho'] += 1
            for k in ('c1', 'c2', 'a1', 'a2', 'pi', 'pd', 'bi', 'bd'): s.pop(k, None)
        if any(len(r) > 6 and r[6] == 3 and r[0] <= s['pk'] < r[1] for r in rows): s['du'] = 1
        c, a = s.get('cal'), s.get('asf')
        if c is None or a is None: continue
        if a < c - 0.005:
            # el tramo de 25 m con el que se calculó la sección (en un límite puede haber dos)
            t = next((r for r in rows if r[0] - .5 <= s['pk'] <= r[1] + .5 and (r[2] == c) != (r[3] == a)), None)
            keep = 'cal' if t and t[2] == c else 'asf' if t and t[3] == a else None
            if keep != 'cal': s['cal'] = None; s.pop('c1', None); s.pop('c2', None)
            if keep != 'asf': s['asf'] = None; s.pop('a1', None); s.pop('a2', None)
            N['secciones corregidas'] += 1
        elif a - c > MAXDIF: s['du'] = 1; N['secciones dudosas'] += 1
    for t in d.get('tipos', []):
        g = [s for s in d['s'] if t['ini'] <= s['pk'] <= t['fin']]
        # medianas solo con las secciones que tienen los dos anchos, para que sean comparables
        both = [s for s in g if s.get('cal') and s.get('asf') and not s.get('du')]
        def med(k):
            v = [s[k] for s in (both or g) if s.get(k)]
            return st.median(v) if v else None
        c, a = med('cal'), med('asf'); a = None if c and a and a < c else a
        head, rest = t['desc'].rstrip('.').split(': ', 1)
        rest = [p for p in rest.split('; ') if not re.match(r'(calzada|asfalto) ', p)]
        t['desc'] = head + ': ' + '; '.join(([f'calzada {f2(c)} m entre líneas'] if c else []) + ([f'asfalto {f2(a)} m'] if a else []) + rest) + '.'
    save(d, fn)

# tramos homogéneos del mapa (misma lógica que agg.py)
glen = lambda c: sum(math.hypot((b[0]-a[0])*math.cos(math.radians(a[1]))*111320, (b[1]-a[1])*110574) for a, b in zip(c, c[1:]))
def sub(c, a, b):
    out = []; acc = 0
    for p, q in zip(c, c[1:]):
        l = math.hypot((q[0]-p[0])*math.cos(math.radians(p[1]))*111320, (q[1]-p[1])*110574)
        if l == 0: continue
        s0, s1 = acc, acc + l
        if s1 >= a and s0 <= b:
            t0 = max(0, (a-s0)/l); t1 = min(1, (b-s0)/l)
            if not out: out.append([p[0]+(q[0]-p[0])*t0, p[1]+(q[1]-p[1])*t0])
            out.append([p[0]+(q[0]-p[0])*t1, p[1]+(q[1]-p[1])*t1])
        acc = s1
    return [[round(x, 6), round(y, 6)] for x, y in out]
def cls(v):
    return 'sd' if v is None else '<4.5' if v < 4.5 else '4.5-5.5' if v < 5.5 else '5.5-6.5' if v < 6.5 else '6.5-7.5' if v < 7.5 else '>7.5'
fc = []
for f in sorted(load(V + 'carreteras.json')['features'], key=lambda f: f['properties']['mat']):
    p = f['properties']; g = f['geometry']; c = g['coordinates'] if g['type'] == 'LineString' else g['coordinates'][0]
    L = glen(c); k = (p['fin'] - p['ini']) / L if L else 1
    arr = [r for r in det['r'].get(p['mat'], []) if r[0] >= p['ini'] - 1 and r[1] <= p['fin'] + 1]
    CC = [cls(a[2]) for a in arr]; CP = [cls(a[3]) for a in arr]
    for seq in (CC, CP):
        for _ in range(2):
            for i in range(1, len(seq) - 1):
                if seq[i-1] == seq[i+1] != seq[i]: seq[i] = seq[i-1]
    cur = None; tr = []
    for a, cc, cp in zip(arr, CC, CP):
        if cur and cur['cc'] == cc and cur['cp'] == cp and abs(cur['fin'] - a[0]) < 1: cur['fin'] = a[1]; cur['r'].append(a)
        else: cur = {'ini': a[0], 'fin': a[1], 'cc': cc, 'cp': cp, 'r': [a]}; tr.append(cur)
    for t in tr:
        vc = [a[2] for a in t['r'] if a[2]]; vp = [a[3] for a in t['r'] if a[3]]
        geom = sub(c, (t['ini'] - p['ini']) / k, (t['fin'] - p['ini']) / k)
        if len(geom) < 2: continue
        fc.append({'type': 'Feature', 'properties': {'mat': p['mat'], 'ini': t['ini'], 'fin': t['fin'], 'cc': t['cc'], 'cp': t['cp'],
                   'cal': round(st.median(vc), 2) if vc else None, 'pav': round(st.median(vp), 2) if vp else None},
                   'geometry': {'type': 'LineString', 'coordinates': geom}})
old = load(V + 'anchos_pnoa.json'); old['features'] = fc; save(old, V + 'anchos_pnoa.json')
print(dict(N), len(fc), 'tramos en el mapa')
