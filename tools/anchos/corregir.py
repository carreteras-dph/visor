"""Control de coherencia entre calzada y asfalto. Se pasa al final, después de agg.py y secciones.py (se puede repetir).
Uso: python3 tools/anchos/corregir.py v2/data
 - Asfalto < calzada (imposible): se descarta el valor ESTIMADO y queda «sin medida»; si los dos son estimados, se descartan los dos.
 - Asfalto - calzada > 3 m: el tramo se conserva, marcado como dudoso (7.º campo = 1 en el detalle; 'du': 1 en las secciones).
Regenera después los tramos homogéneos del mapa y las descripciones de las secciones tipo."""
import json, glob, math, re, statistics as st, sys, collections, os
V = sys.argv[1].rstrip('/') + '/'; MAXDIF = 3.0
load = lambda p: json.load(open(p, encoding='utf-8'))
def save(o, p): json.dump(o, open(p, 'w', encoding='utf-8'), separators=(',', ':'), ensure_ascii=False)
N = collections.Counter()

det = load(V + 'anchos_pnoa_det.json')
det['cols'] = ['ini', 'fin', 'calzada', 'asfalto', 'obs', 'estimado (calzada, asfalto): i interpolado, t valor típico de la carretera, - medido', 'dudoso (1): el asfalto supera a la calzada en más de 3 m']
det['obs']['x'] = 'valor estimado descartado: el asfalto salía más estrecho que la calzada'
for mat, rows in det['r'].items():
    for r in rows:
        del r[6:]
        c, a, e = r[2], r[3], r[5]
        if c is None or a is None: continue
        if a < c - 0.005:
            ec, ea = e[0] != '-', e[1] != '-'
            if not ec and not ea: r[3] = None          # no ocurre con agg.py; por seguridad
            if ec: r[2] = None
            if ea: r[3] = None
            r[4] = 'x'; r[5] = ('-' if ec else e[0]) + ('-' if ea else e[1]); N['tramos corregidos'] += 1
        elif a - c > MAXDIF: r.append(1); N['tramos dudosos'] += 1
save(det, V + 'anchos_pnoa_det.json')

# secciones transversales
f2 = lambda v: f'{v:.2f}'.replace('.', ',')
for fn in sorted(glob.glob(V + 'secciones/*.json')):
    d = load(fn); rows = det['r'].get(d['mat'], [])
    for s in d['s']:
        s.pop('du', None); c, a = s.get('cal'), s.get('asf')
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
