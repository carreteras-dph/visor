"""Descarga las hojas LAZ de la REDIAM que necesita cada carretera y calcula sus secciones con secciones.py."""
import json, glob, math, os, subprocess, time, threading, collections
from concurrent.futures import ThreadPoolExecutor
import numpy as np
exec(open('/tmp/ancho/anchos.py').read().split('def fwd')[0].split('MAT=sys.argv')[0])
s2 = open('/tmp/ancho/anchos.py').read(); exec(s2[s2.index('def fwd'):s2.index('d=json.load')])
s3 = open('/tmp/lidar/mdt_sec.py').read(); exec(s3[s3.index('def inv'):s3.index('def glen')])
IDX = json.load(open('/tmp/lidar/idx/index.json'))
TOK = 'mxHMWXyHfrCxyNK'
BASE = 'https://portalrediam.cica.es/descargas/public.php/dav/files/' + TOK + '/01_CARACTERIZACION_TERRITORIO/03_SENSORES_AEREOTRANSPORTADOS/03_LIDAR/01_PROYECTOS_REGIONALES/2020-21_AND_PNOA_LIDAR_V226_laz/InfGeografica/InfVectorial/ETRS89_30/LAZ_2x2km/'
CACHE = '/tmp/lidar/laz_all'; os.makedirs(CACHE, exist_ok=True)
OUTD = '/home/claude/carreteras-dph/visor/v2/data/secciones'; os.makedirs(OUTD, exist_ok=True)
LOG = open('/tmp/lidar/lidar.log', 'a')
def log(*a): LOG.write(' '.join(map(str, a)) + '\n'); LOG.flush()
# hojas por carretera
roads = collections.defaultdict(set); cx = {}
for fn in glob.glob('/tmp/ancho/out/*.json'):
    D = json.load(open(fn)); m = D['mat']
    for q in D['rows'][::4]:
        la, lo = inv(q['x'], q['y']); x, y = fwd(la, lo, 30)
        for dx in (-25, 25):
            for dy in (-25, 25):
                k = f'{int((x + dx) // 2000) * 2}-{int((y + dy) // 2000) * 2 + 2}'
                if k in IDX: roads[m].add(k)
        cx.setdefault(m, []).append(x)
order = sorted(roads, key=lambda m: np.mean(cx[m]))
done = {l.split()[1] for l in open('/tmp/lidar/lidar.log') if l.startswith('OK ')} if os.path.exists('/tmp/lidar/lidar.log') else set()
order = [m for m in order if m not in done]
log('carreteras', len(order), 'hojas', len(set().union(*roads.values())))
lock = threading.Lock(); have = {}
def fetch(k):
    p = f'{CACHE}/{k}.laz'
    if os.path.exists(p): return p
    z, name, size = IDX[k]
    for _ in range(3):
        r = subprocess.run(['curl', '-s', '--max-time', '900', '-o', p + '.part', BASE + z + '/' + name])
        if os.path.exists(p + '.part') and os.path.getsize(p + '.part') == size: os.replace(p + '.part', p); return p
    log('FALLO hoja', k); return None
pool = ThreadPoolExecutor(4); futs = {}
def want(k):
    if k not in futs: futs[k] = pool.submit(fetch, k)
# prefetch de las siguientes carreteras
for i, m in enumerate(order):
    for mm in order[i:i + 4]:
        for k in roads[mm]: want(k)
    tiles = [futs[k].result() for k in roads[m]]
    tiles = [t for t in tiles if t]
    wd = f'/tmp/lidar/work_{m}'; os.makedirs(wd, exist_ok=True)
    for t in tiles:
        dst = os.path.join(wd, os.path.basename(t))
        if not os.path.exists(dst): os.symlink(t, dst)
    r = subprocess.run(['python3', '/tmp/lidar/secciones.py', m, wd, f'{OUTD}/{m}.json'], capture_output=True, text=True, timeout=3600)
    log(('OK ' + m + ' ' + r.stdout.strip()) if r.returncode == 0 else ('ERR ' + m + ' ' + r.stdout.strip()[-200:] + r.stderr.strip()[-300:]))
    subprocess.run(['rm', '-rf', wd])
    # liberar hojas que ya no hacen falta
    need = set().union(*[roads[mm] for mm in order[i + 1:i + 6]]) if i + 1 < len(order) else set()
    future = set().union(*[roads[mm] for mm in order[i + 1:]]) if i + 1 < len(order) else set()
    for f in glob.glob(CACHE + '/*.laz'):
        k = os.path.basename(f)[:-4]
        if k not in future: os.remove(f); futs.pop(k, None)
log('FIN')
