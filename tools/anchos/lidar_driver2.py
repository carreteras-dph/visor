import json, glob, os, subprocess, threading, collections, time
from concurrent.futures import ThreadPoolExecutor
import numpy as np
src = open('/tmp/lidar/lidar_driver.py').read()
exec(src[:src.index("pool = ThreadPoolExecutor(4)")])   # índice, carreteras, orden, log
fut_lock = threading.Lock(); futs = {}; pending = set(order)
def want(k):
    with fut_lock:
        if k not in futs: futs[k] = dl.submit(fetch, k)
        return futs[k]
dl = ThreadPoolExecutor(5)
def prefetcher():
    for m in order:
        while len(glob.glob(CACHE + '/*.laz')) > 140: time.sleep(5)
        for k in roads[m]: want(k)
threading.Thread(target=prefetcher, daemon=True).start()
def run(m):
    tiles = [want(k).result() for k in roads[m]]
    wd = f'/tmp/lidar/work_{m}'; os.makedirs(wd, exist_ok=True)
    for t in tiles:
        if t and not os.path.exists(os.path.join(wd, os.path.basename(t))): os.symlink(t, os.path.join(wd, os.path.basename(t)))
    r = subprocess.run(['python3', '/tmp/lidar/secciones.py', m, wd, f'{OUTD}/{m}.json'], capture_output=True, text=True, timeout=3600)
    log(('OK ' + m + ' ' + r.stdout.strip()) if r.returncode == 0 else ('ERR ' + m + ' ' + r.stdout.strip()[-200:] + r.stderr.strip()[-300:]))
    subprocess.run(['rm', '-rf', wd])
    with fut_lock:
        pending.discard(m)
        need = set().union(*[roads[x] for x in pending]) if pending else set()
        for f in glob.glob(CACHE + '/*.laz'):
            k = os.path.basename(f)[:-4]
            if k not in need and k in futs and futs[k].done(): os.remove(f); futs.pop(k, None)
with ThreadPoolExecutor(2) as ex: list(ex.map(run, order))
log('FIN')
