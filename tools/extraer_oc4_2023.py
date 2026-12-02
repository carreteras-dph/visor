"""Extrae la Base de precios de apoyo de la DGC (Anexo 5 de la OC 4/2023) del PDF oficial a JSON para el visor.
Uso: python3 tools/extraer_oc4_2023.py oc_4-2023.pdf v2/data/oc4_2023.json   (necesita pdftotext, de poppler)"""
import re, json, sys, subprocess
pdf, dst = sys.argv[1], sys.argv[2]
L = subprocess.run(['pdftotext', '-layout', pdf, '-'], capture_output=True, text=True, check=True).stdout.split('\n')
start = next(i for i, l in enumerate(L) if i > 5700 and l.strip().startswith('01') and 'EXPLANACIONES' in l and '....' not in l)
code_re = re.compile(r'^(\d{3,4}\.\d{4}[A-Z]?)\s{2,}(\S+)\s+(.+?)\s*$')
chap_re = re.compile(r'^(\d{2}(?:\.\d{2}){0,2})\s{2,}([A-ZÁÉÍÓÚÑÜ][^.]{3,}?)\s*$')
comp_re = re.compile(r'^([A-Z]{1,3}[0-9A-Z]{5,12})\s{2,}(.+?)\s{2,}([\d.,]+)\s+(\S+)\s+([\d.,]+)\s+([\d.,]+)\s*$')
num = lambda s: float(s.replace('.', '').replace(',', '.'))
skip = re.compile(r'SECRETAR|TRANSPORTES, MOVILIDAD|AGENDA URBANA|INFRAESTRUCTURAS|DIRECCI.N GENERAL DE|^\s*CARRETERAS\s*$|BASE DE PRECIOS DE APOYO DE LA DGC|JUSTIFICACI.N DE PRECIOS|^C.DIGO\s+UD|^\s*\d{1,3}\s*$')
items, chap = [], {}
cur = None
for l in L[start:]:
    s = l.rstrip()
    if not s.strip() or skip.search(s): continue
    m = code_re.match(s)
    if m and not s.startswith(' '):
        cur = {'c': m.group(1), 'u': m.group(2), 'd': m.group(3), 'ld': [], 'comp': [], 'cap': dict(chap)}
        items.append(cur); continue
    m = chap_re.match(s.strip()) if not s.startswith('    ') or True else None
    if m and re.match(r'^\d{2}(\.\d{2}){0,2}\s', s.strip()) and not s.startswith(' ' * 10):
        lvl = m.group(1).count('.')
        chap = {k: v for k, v in chap.items() if k < lvl}; chap[lvl] = m.group(1) + ' ' + m.group(2).strip()
        continue
    if cur is None: continue
    if 'TOTAL PARTIDA' in s:
        cur['p'] = num(s.split()[-1]); cur = None if False else cur; continue
    if 'Suma la partida' in s: cur['suma'] = num(s.split()[-1]); continue
    if 'Costes indirectos' in s: cur['ci'] = num(s.split()[-1]); continue
    m = comp_re.match(s.strip())
    if m: cur['comp'].append({'c': m.group(1), 'd': m.group(2), 'q': num(m.group(3)), 'u': m.group(4), 'pu': num(m.group(5)), 'imp': num(m.group(6))}); continue
    if not cur['comp'] and 'p' not in cur: cur['ld'].append(s.strip())
ok = bad = 0; bads = []
for it in items:
    # la descripción corta puede seguir en las líneas siguientes hasta que empieza la larga (que repite el inicio)
    head = it['d'][:18]
    fw = it['d'].split()[0]
    k = next((j for j, t in enumerate(it['ld']) if t.startswith(head) or (j > 0 and t.split()[0] == fw)), None)
    if k:
        it['d'] = (it['d'] + ' ' + ' '.join(it['ld'][:k])).strip(); it['ld'] = it['ld'][k:]
    it['ld'] = ' '.join(it['ld'])
    if 'p' not in it: bads.append((it['c'], 'sin total')); bad += 1; continue
    s = sum(c['imp'] for c in it['comp'])
    good = abs(it.get('suma', -1) - s) < 0.05 + 0.002 * s and abs(it['suma'] + it.get('ci', 0) - it['p']) < 0.02
    if good: ok += 1
    else: bad += 1; bads.append((it['c'], round(s, 2), it.get('suma'), it.get('ci'), it['p']))
print('items', len(items), 'ok', ok, 'bad', bad)
print(bads[:25])
out = [{'c': i['c'], 'u': i['u'], 'd': re.sub(r'(\w)- (\w)', r'\1\2', i['d']).rstrip(','), 'l': re.sub(r'(\w)- (\w)', r'\1\2', i['ld']).strip(),
        'p': i['p'], 'k': i['cap'].get(0, ''), 'k2': i['cap'].get(1, '')} for i in items]
json.dump({'fuente': 'Orden Circular 4/2023 (DGC, Ministerio de Transportes). Anexo 5: Base de precios de apoyo. Precios de julio de 2023, con costes indirectos del 6 %.',
           'n': len(out), 'items': out}, open(dst, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('guardado', dst)
