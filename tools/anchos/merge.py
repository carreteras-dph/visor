import json, glob, os
OUT='/home/claude/carreteras-dph/visor/v2/data/secciones'
tot=add=0
for f in sorted(glob.glob(OUT+'/*.json')):
    D=json.load(open(f)); m=D['mat']; fm=f'/tmp/lidar/mdt_out/{m}.json'
    D['s']=[s for s in D['s'] if s.get('src')!='mdt']
    if os.path.exists(fm):
        M=json.load(open(fm)); have={s['pk'] for s in D['s']}
        extra=[dict(s,src='mdt') for s in M['s'] if not any(abs(s['pk']-h)<10 for h in have)]
        D['s']=sorted(D['s']+extra,key=lambda s:s['pk']); add+=len(extra)
    tot+=len(D['s'])
    json.dump(D,open(f,'w'),separators=(',',':'),ensure_ascii=False)
print('secciones',tot,'de MDT',add)
