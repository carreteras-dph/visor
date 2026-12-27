"""Extrae la Base de precios ordinarios de la DGC (Anexo 5 de la OC 4/2026) del PDF oficial a JSON para el visor.
Uso: python3 tools/extraer_oc4_2026.py oc_4-2026.pdf v2/data/oc4_2026.json   (necesita pdftotext y pdftohtml, de poppler)
Comprueba en cada partida: cantidad × precio = importe, suma de importes = suma de la partida, y suma + costes indirectos = total."""
import re, json, sys, subprocess, collections, html
pdf, dst = sys.argv[1], sys.argv[2]
L = subprocess.run(['pdftotext', '-layout', pdf, '-'], capture_output=True, text=True, check=True).stdout.replace('\f', '\n').split('\n')
num = lambda s: float(s.replace('.', '').replace(',', '.'))
code_re = re.compile(r'^(\d{3,4}\.\d{4}[A-Za-z]?)\s+(\S+)\s+(.+?)\s*$')
chap_re = re.compile(r'^\s{0,12}(\d{2}(?:\.\d{2}){0,3})\s{2,}([A-ZÁÉÍÓÚÑÜ][^.]{3,}?)\.?\s*$')
comp_re = re.compile(r'^\s*(\S{4,14})\s{2,}(.*?)\s{2,}(-?[\d.]+,\d+)\s*(\S*)\s+(-?[\d.]+,\d+)\s+(-?[\d.]+,\d+)\s*$')
skip = re.compile(r'BASE DE PRECIOS ORDINARIOS DE LA D|^\s*JUSTIFICACI.N DE PRECIOS\s*$|^\s*C.DIGO\s+UD|^\s*Total folios|^FIRMADO')
# el anexo empieza en la primera partida cuyo bloque llega a «TOTAL PARTIDA»; los ejemplos del Anexo 3 no usan ese rótulo
start = next(i for i, l in enumerate(L) if code_re.match(l) and '....' not in l and any('TOTAL PARTIDA' in x for x in L[i:i + 60]))
start = next(i for i in range(start, start - 60, -1) if 'BASE DE PRECIOS ORDINARIOS' in L[i])
items, chap, cur, odd = [], {}, None, []
for l in L[start:]:
    s = l.rstrip()
    if not s.strip() or skip.search(s): continue
    m = code_re.match(s)
    if m: cur = {'c': m[1], 'u': m[2], 'ld': [m[3]], 'comp': [], 'cap': dict(chap)}; items.append(cur); continue
    if 'Suma la partida' in s: cur['suma'] = num(s.split()[-1]); continue
    if 'Costes indirectos' in s: cur['ci'] = num(s.split()[-1]); cur['pc'] = num(re.search(r'([\d,]+)\s*%', s)[1]); continue
    if 'TOTAL PARTIDA' in s: cur['p'] = num(s.split()[-1]); continue
    m = chap_re.match(s)
    if m and (cur is None or 'p' in cur):
        lv = m[1].count('.'); chap = {k: v for k, v in chap.items() if k < lv}; chap[lv] = m[1] + ' ' + re.sub(r'\s+', ' ', m[2]); last = lv; continue
    if cur is None: odd.append(s.strip()); continue
    if 'p' in cur:
        if chap and s.startswith(' ') and s.strip().isupper(): chap[max(chap)] += ' ' + s.strip()   # título de capítulo en dos líneas
        else: odd.append(s.strip())
        continue
    m = comp_re.match(s)
    if m: cur['comp'].append((m[1], num(m[3]), num(m[5]), num(m[6]))); continue
    if not cur['comp'] and 'suma' not in cur: cur['ld'].append(s.strip())
norm = lambda t: re.sub(r'\s+', ' ', t).strip()
# el texto corto va en la misma letra que el código; el largo, en otra: se lee el corto por la tipografía
X = subprocess.run(['pdftohtml', '-xml', '-i', '-stdout', pdf], capture_output=True, text=True, check=True).stdout
fam, short, now = {}, {}, None; codes = {i['c'] for i in items}
for m in re.finditer(r'<fontspec id="(\d+)" size="\d+" family="([^"]+)"|<text top="\d+" left="(\d+)"[^>]*font="(\d+)">(.*?)</text>', X):
    if m[1]: fam[m[1]] = m[2]; continue
    t = norm(html.unescape(re.sub(r'<[^>]+>', '', m[5]))); left = int(m[3])
    if not t: continue
    c = t.split(' ')[0]
    if left < 130 and c in codes and c not in short: now = (c, fam[m[4]]); short[c] = []; continue
    if now and left >= 175 and fam[m[4]] == now[1]: short[now[0]].append(t)
    elif now and left >= 175: now = None
bad = []; ok = 0; out = []; noshort = []
for it in items:
    ld = [norm(x) for x in it['ld']]; full = ' '.join(ld); d = norm(' '.join(short.get(it['c'], [])))
    if d and full.startswith(d): l = full[len(d):].strip() or d
    else:  # código y texto en un mismo bloque: el largo empieza donde se repite el principio del corto
        head = ' '.join(full.split(' ')[:2])
        k = next((j for j in range(1, len(ld)) if ' '.join(ld[j:]).startswith(head)), None)
        d, l = (' '.join(ld[:k]), ' '.join(ld[k:])) if k else (full, full)
        if not k: noshort.append(it['c'])
    if 'p' not in it: bad.append((it['c'], 'sin total')); continue
    # el PDF imprime 0,00 en el importe de algunos precios auxiliares, pero la suma sí los incluye
    it['comp'] = [c if c[3] or not c[1] * c[2] else (*c[:3], round(c[1] * c[2] + 1e-9, 2)) for c in it['comp']]
    s = sum(c[3] for c in it['comp'])
    e = []
    if abs(s - it.get('suma', -1)) > 0.011: e.append(('suma', round(s, 2), it.get('suma')))
    if abs(it.get('suma', 0) + it.get('ci', 0) - it['p']) > 0.011: e.append(('total', it.get('suma'), it.get('ci'), it['p']))
    for c in it['comp']:
        if abs(c[1] * c[2] - c[3]) > 0.0051 + abs(c[2]) * 0.00005 + abs(c[1]) * 0.005: e.append(('línea', c))
    if e: bad.append((it['c'], *e))
    else: ok += 1
    out.append({'c': it['c'], 'u': it['u'], 'd': d.rstrip(',.'), 'l': l, 'p': it['p']})
print('partidas', len(items), 'rótulos TOTAL', sum('TOTAL PARTIDA' in l for l in L[start:]), 'cuadran', ok, 'no cuadran', len(bad)); print(*bad[:40], sep='\n')
print('repetidos', [c for c, n in collections.Counter(i['c'] for i in items).items() if n > 1][:20]); print('sin texto corto', len(noshort), noshort[:20]); print('líneas sueltas', len(odd), odd[:15])
print('indirectos', collections.Counter(i.get('pc') for i in items), 'unidades', collections.Counter(i['u'] for i in items).most_common(40))
json.dump({'fuente': 'Orden Circular 4/2026, de 10 de diciembre (DGC, Ministerio de Transportes y Movilidad Sostenible). Anexo 5: Base de precios ordinarios de la DGC 2026, con costes indirectos del 6 %.',
           'n': len(out), 'items': out}, open(dst, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
