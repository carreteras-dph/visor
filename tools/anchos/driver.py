import json, math, subprocess, os, sys
from concurrent.futures import ThreadPoolExecutor
d=json.load(open('/home/claude/carreteras-dph/visor/v2/data/carreteras.json'))
def glen(c):
    t=0
    for a,b in zip(c,c[1:]):
        t+=math.hypot((b[0]-a[0])*math.cos(math.radians(a[1]))*111320,(b[1]-a[1])*110574)
    return t
jobs=[]; cnt={}
for f in d['features']:
    m=f['properties']['mat']; i=cnt.get(m,0); cnt[m]=i+1
    g=f['geometry']; c=g['coordinates'] if g['type']=='LineString' else g['coordinates'][0]
    L=glen(c); s=0
    while s<L:
        jobs.append((m,i,s,min(L+5,s+3000))); s+=3000
print(len(jobs),'trabajos',flush=True)
def run(j):
    m,i,a,b=j; out=f'/tmp/ancho/out/{m}_{i}_{int(a)}.json'
    if os.path.exists(out): return
    r=subprocess.run(['python3','/tmp/ancho/anchos.py',m,str(i),str(a),str(b),out],capture_output=True,text=True,timeout=1500)
    with open('/tmp/ancho/driver.log','a') as lg: lg.write((r.stdout.strip() or ('ERROR '+str(j)+' '+r.stderr[-400:]))+'\n')
with ThreadPoolExecutor(3) as ex: list(ex.map(run,jobs))
print('FIN',flush=True)
