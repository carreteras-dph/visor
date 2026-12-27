import json, glob, math, collections, statistics as st
V='/home/claude/carreteras-dph/visor/v2/data/'
d=json.load(open(V+'carreteras.json'))
feats={}; cnt={}
for f in d['features']:
    m=f['properties']['mat']; i=cnt.get(m,0); cnt[m]=i+1; feats[(m,i)]=f
def glen(c):
    return sum(math.hypot((b[0]-a[0])*math.cos(math.radians(a[1]))*111320,(b[1]-a[1])*110574) for a,b in zip(c,c[1:]))
def sub(c,a,b):
    out=[]; acc=0
    for p,q in zip(c,c[1:]):
        l=math.hypot((q[0]-p[0])*math.cos(math.radians(p[1]))*111320,(q[1]-p[1])*110574)
        if l==0: continue
        s0,s1=acc,acc+l
        if s1>=a and s0<=b:
            t0=max(0,(a-s0)/l); t1=min(1,(b-s0)/l)
            P=[p[0]+(q[0]-p[0])*t0,p[1]+(q[1]-p[1])*t0]; Q=[p[0]+(q[0]-p[0])*t1,p[1]+(q[1]-p[1])*t1]
            if not out: out.append(P)
            out.append(Q)
        acc=s1
    return [[round(x,6),round(y,6)] for x,y in out]
NOTA={'sombra':'a','límite':'b','pareja':'l','incoherente':'i','fuera':'f'}
def code(n):
    for k,v in NOTA.items():
        if k in n: return v
    return ''
rows=collections.defaultdict(list)
for fn in glob.glob('/tmp/ancho/out/*.json'):
    D=json.load(open(fn)); key=(D['mat'],D['fidx']); rows[key]+=D['rows']
def cls(v):
    if v is None: return 'sd'
    return '<4.5' if v<4.5 else '4.5-5.5' if v<5.5 else '5.5-6.5' if v<6.5 else '6.5-7.5' if v<7.5 else '>7.5'
det={}; feat_out=[]; STEP=25
for key,rr in sorted(rows.items()):
    f=feats[key]; p=f['properties']; g=f['geometry']; c=g['coordinates'] if g['type']=='LineString' else g['coordinates'][0]
    L=glen(c); k=(p['fin']-p['ini'])/L if L else 1
    bins=collections.defaultdict(list)
    for q in rr:
        # calzada que coincide con la mitad del asfalto: casi seguro una línea de borde con la central
        if q['cal'] and q['pav'] and q['pav']>5 and abs(q['cal']-q['pav']/2)<0.5: q['cal']=None
        pk=p['ini']+q['s']*k; b=int((pk-p['ini'])//STEP)
        bins[b].append(q)
    arr=[]
    for b in sorted(bins):
        qs=bins[b]; ca=[q['cal'] for q in qs if q['cal']]; pa=[q['pav'] for q in qs if q['pav']]
        cv=round(st.median(ca),2) if len(ca)>=2 else None; pv=round(st.median(pa),2) if len(pa)>=2 else None
        if cv and pv and pv<cv: pv=cv
        nt=collections.Counter(code(q['nota']) for q in qs if (not q['cal'] or not q['pav']) and q['nota']).most_common(1)
        arr.append([round(p['ini']+b*STEP), round(min(p['fin'],p['ini']+(b+1)*STEP)), cv, pv, nt[0][0] if nt else ''])
    det.setdefault(p['mat'],[]).extend([[a[0],a[1],a[2],a[3],a[4]] for a in arr])
    # tramos homogéneos
    CC=[cls(a[2]) for a in arr]; CP=[cls(a[3]) for a in arr]
    for seq in (CC,CP):
        for _ in range(2):
            for i in range(1,len(seq)-1):
                if seq[i-1]==seq[i+1]!=seq[i]: seq[i]=seq[i-1]
    cur=None
    for ai,a in enumerate(arr):
        cc,cp=CC[ai],CP[ai]
        if cur and cur['cc']==cc and cur['cp']==cp and abs(cur['fin']-a[0])<1:
            cur['fin']=a[1]; cur['vc'].append(a[2]); cur['vp'].append(a[3])
        else:
            if cur: feat_out.append(cur)
            cur={'mat':p['mat'],'ini':a[0],'fin':a[1],'cc':cc,'cp':cp,'vc':[a[2]],'vp':[a[3]],'_c':c,'_k':k,'_i':p['ini']}
    if cur: feat_out.append(cur)
fc=[]
for t in feat_out:
    vc=[v for v in t['vc'] if v]; vp=[v for v in t['vp'] if v]
    geom=sub(t['_c'],(t['ini']-t['_i'])/t['_k'],(t['fin']-t['_i'])/t['_k'])
    if len(geom)<2: continue
    fc.append({'type':'Feature','properties':{'mat':t['mat'],'ini':t['ini'],'fin':t['fin'],'cc':t['cc'],'cp':t['cp'],
        'cal':round(st.median(vc),2) if vc else None,'pav':round(st.median(vp),2) if vp else None},
        'geometry':{'type':'LineString','coordinates':geom}})
meta={'fuente':'Ortofoto PNOA de máxima actualidad (IGN), medición automática de líneas de borde y borde del asfalto','fecha':'2026-12','paso':STEP}
json.dump({'type':'FeatureCollection','meta':meta,'features':fc},open(V+'anchos_pnoa.json','w'),separators=(',',':'),ensure_ascii=False)
json.dump({'meta':meta,'cols':['ini','fin','calzada','asfalto','obs'],'obs':{'a':'sombra o arbolado sobre la calzada','b':'borde del asfalto sin límite claro (cruce, explanada, sombra)','l':'sin líneas de borde','i':'valor incoherente con los vecinos (descartado)','f':'fuera de imagen'},'r':det},open(V+'anchos_pnoa_det.json','w'),separators=(',',':'),ensure_ascii=False)
import os
print(len(rows),'tramos-proc',len(fc),'feats',os.path.getsize(V+'anchos_pnoa.json')//1024,'KB',os.path.getsize(V+'anchos_pnoa_det.json')//1024,'KB')
