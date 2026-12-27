"""Mide calzada entre líneas de borde y asfalto total sobre PNOA, secciones cada STEP m."""
import json, math, sys, os, io, subprocess
import numpy as np
from PIL import Image, ImageFile
ImageFile.LOAD_TRUNCATED_IMAGES = True
MAT=sys.argv[1]; FIDX=int(sys.argv[2]); S0=float(sys.argv[3]); S1=float(sys.argv[4]); OUT=sys.argv[5]; STEPS=5.0
RES=0.125; CH=150; PAD=20
def fwd(lat,lon,zone=29):
    a=6378137.0; f=1/298.257222101; e2=f*(2-f); k0=0.9996; ep2=e2/(1-e2)
    lat=math.radians(lat); lon0=math.radians(zone*6-183)
    N=a/math.sqrt(1-e2*math.sin(lat)**2); T=math.tan(lat)**2; C=ep2*math.cos(lat)**2; A=math.cos(lat)*(math.radians(lon)-lon0)
    M=a*((1-e2/4-3*e2**2/64-5*e2**3/256)*lat-(3*e2/8+3*e2**2/32+45*e2**3/1024)*math.sin(2*lat)+(15*e2**2/256+45*e2**3/1024)*math.sin(4*lat)-(35*e2**3/3072)*math.sin(6*lat))
    x=k0*N*(A+(1-T+C)*A**3/6+(5-18*T+T*T+72*C-58*ep2)*A**5/120)+500000
    y=k0*(M+N*math.tan(lat)*(A*A/2+(5-T+9*C+4*C*C)*A**4/24+(61-58*T+T*T+600*C-330*ep2)*A**6/720))
    return x,y
d=json.load(open('/home/claude/carreteras-dph/visor/v2/data/carreteras.json'))
fs=[f for f in d['features'] if f['properties']['mat']==MAT]
F=fs[FIDX]; g=F['geometry']; coords=g['coordinates'] if g['type']=='LineString' else g['coordinates'][0]
P=np.array([fwd(c[1],c[0]) for c in coords]); keep=np.r_[True,np.hypot(*np.diff(P,axis=0).T)>0.01]; P=P[keep]
seg=np.hypot(*np.diff(P,axis=0).T); cum=np.r_[0,np.cumsum(seg)]; Ltot=cum[-1]
PROPS=F['properties']
def P_at(s):
    s=min(max(s,0),Ltot); i=min(np.searchsorted(cum,s,side='right')-1,len(seg)-1); t=(s-cum[i])/seg[i]; return P[i]+(P[i+1]-P[i])*t
def at(s):
    a=P_at(s-6); b=P_at(s+6); dv=b-a; dv/=np.hypot(*dv); return P_at(s),dv
def wms(bb,w,h,path):
    if not os.path.exists(path):
        url=("https://www.ign.es/wms-inspire/pnoa-ma?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=OI.OrthoimageCoverage&STYLES=&CRS=EPSG:25829"
             f"&BBOX={bb[0]},{bb[1]},{bb[2]},{bb[3]}&WIDTH={w}&HEIGHT={h}&FORMAT=image/jpeg")
        subprocess.run(['curl','-s','--max-time','120','-o',path,url],check=True)
    return np.asarray(Image.open(path).convert('RGB'))
import cv2
sys.path.insert(0,'/tmp/ancho'); from lm import line_mask
def sample_mask(ch,xs,ys):
    m=ch['lm']; H,W=m.shape; bb=ch['bb']
    px=np.clip(np.round((xs-bb[0])/RES).astype(int),0,W-1); py=np.clip(np.round((bb[3]-ys)/RES).astype(int),0,H-1)
    return m[py,px]
# trozos
chunks=[]
for s0 in np.arange(max(0,S0-CH*0.1),min(Ltot,S1+CH*0.1),CH):
    ss=np.linspace(s0,min(Ltot,s0+CH),30); pts=np.array([P_at(s) for s in ss])
    bb=[math.floor(pts[:,0].min()-PAD),math.floor(pts[:,1].min()-PAD),math.ceil(pts[:,0].max()+PAD),math.ceil(pts[:,1].max()+PAD)]
    w,h=int((bb[2]-bb[0])/RES),int((bb[3]-bb[1])/RES)
    img=wms(bb,w,h,f'/tmp/ancho/cache/{MAT}_{FIDX}_{int(s0)}.jpg')
    chunks.append(dict(s0=s0,s1=min(Ltot,s0+CH),bb=bb,img=img,lm=line_mask(img)))
def sample(ch,xs,ys):
    im=ch['img']; H,W,_=im.shape; bb=ch['bb']
    px=(xs-bb[0])/RES; py=(bb[3]-ys)/RES
    inside=(px>=0)&(py>=0)&(px<W-1)&(py<H-1)
    x0=np.clip(np.floor(px).astype(int),0,W-2); y0=np.clip(np.floor(py).astype(int),0,H-2); tx=(px-x0)[:,None]; ty=(py-y0)[:,None]
    im=im.astype(np.float32) if False else im
    c=im[y0,x0].astype(np.float32)*(1-tx)*(1-ty)+im[y0,x0+1]*tx*(1-ty)+im[y0+1,x0]*(1-tx)*ty+im[y0+1,x0+1]*tx*ty
    c[~inside]=np.nan; return c
HALF=12.0; ST=0.05; off=np.arange(-HALF,HALF+1e-9,ST); NC=len(off)//2
def runs(mask):
    idx=np.where(mask)[0]
    if not len(idx): return []
    return [(g[0],g[-1]) for g in np.split(idx,np.where(np.diff(idx)>1)[0]+1)]
def close_gaps(mask,gap):
    m=mask.copy(); rr=runs(mask)
    for (a0,a1),(b0,b1) in zip(rr,rr[1:]):
        if b0-a1-1<=gap: m[a1:b0+1]=True
    return m
def medfilt(v,w):
    pad=np.pad(v,(w,w),mode='edge'); return np.array([np.median(pad[i:i+2*w+1]) for i in range(len(v))])
def lstd(v,w):
    c1=np.convolve(v,np.ones(w)/w,'same'); c2=np.convolve(v*v,np.ones(w)/w,'same'); return np.sqrt(np.maximum(c2-c1*c1,0))
def chunk_for(p):
    for c in chunks:
        bb=c['bb']
        if bb[0]+HALF<p[0]<bb[2]-HALF and bb[1]+HALF<p[1]<bb[3]-HALF: return c
    return min(chunks,key=lambda c:abs((c['bb'][0]+c['bb'][2])/2-p[0])+abs((c['bb'][1]+c['bb'][3])/2-p[1]))
def peaks(p,n):
    c=sample(chunk_for(p),p[0]+n[0]*off,p[1]+n[1]*off)
    if np.isnan(c).any(): return []
    mx=c.max(1); mn=c.min(1); sat=(mx-mn)/(mx+1); bri=c.mean(1); th=bri-medfilt(bri,14)
    ref=np.median(bri[abs(off)<1.5])
    out=[]
    for i in range(1,len(off)-1):
        if th[i]>11 and th[i]>=th[i-1] and th[i]>=th[i+1] and sat[i]<0.2 and bri[i]>ref+10:
            # anchura a media altura
            h=th[i]/2; a=i; b=i
            while a>0 and th[a-1]>h: a-=1
            while b<len(off)-1 and th[b+1]>h: b+=1
            if (b-a+1)*ST<=0.5: out.append(float(off[i]))
    return out
def measure(s,p,n,force=None,pair=None):
    ch=chunk_for(p)
    c=sample(ch,p[0]+n[0]*off,p[1]+n[1]*off)
    q={'s':round(float(s),1),'x':round(float(p[0]),2),'y':round(float(p[1]),2),'pav':None,'cal':None,'conf':'baja','nota':''}
    if np.isnan(c).any(): q['nota']='fuera de imagen'; return q
    mx=c.max(1); mn=c.min(1); sat=(mx-mn)/(mx+1); bri=c.mean(1)
    th=bri-medfilt(bri,14)
    if force is None:
        cand=sample_mask(ch,p[0]+n[0]*off,p[1]+n[1]*off)|((th>22)&(sat<0.16)&(bri>140))
        lines=[]
        for r0,r1 in runs(cand):
            if 0.05<=(r1-r0+1)*ST<=0.5: lines.append(float(off[(r0+r1)//2]))
    else: lines=list(force)
    lin=np.zeros(len(off),bool)
    for v in lines: lin[abs(off-v)<=0.2]=True
    # brillo sin las líneas (interpolado) para medir textura
    bz=bri.copy(); 
    if lin.any(): bz[lin]=np.interp(np.where(lin)[0],np.where(~lin)[0],bri[~lin])
    tex=lstd(bz,10)
    cz=c.copy()
    if lin.any():
        for j in range(3): cz[lin,j]=np.interp(np.where(lin)[0],np.where(~lin)[0],c[~lin,j])
    k=np.ones(6)/6; cs=np.stack([np.convolve(cz[:,j],k,'same') for j in range(3)],1)
    # pareja de líneas de borde: separación 3-8 m, interior liso y homogéneo, cerca del eje
    best=None
    for i,a1 in enumerate(lines):
        for a2 in lines[i+1:]:
            wd=a2-a1
            if not 3.0<=wd<=8.0: continue
            if any(abs((c-a2)-wd)<0.7 for c in lines if c>a2) or any(abs((a1-c)-wd)<0.7 for c in lines if c<a1): continue
            ins=(off>a1+0.25)&(off<a2-0.25)&~lin
            if ins.sum()<20: continue
            t=np.median(tex[ins]); spread=np.percentile(np.sqrt(((cs[ins]-np.median(cs[ins],0))**2).sum(1)),80)
            if t>14 or spread>30 or np.median(bz[ins])<70: continue
            dax=0 if a1<=0<=a2 else min(abs(a1),abs(a2))
            if dax>4: continue
            sc=-t-spread*0.3-dax*2+wd*0.5
            if best is None or sc>best[0]: best=(sc,a1,a2)
    if pair is not None: best=(0,pair[0],pair[1])
    if best:
        a1,a2=best[1],best[2]; q['cal']=round(a2-a1,2); core=(off>a1+0.25)&(off<a2-0.25)&~lin; edges=(a1,a2)
    else:
        sm=(tex<12)&(bz>70)
        gm=close_gaps(sm,int(0.4/ST)); rr=[r for r in runs(gm) if (r[1]-r[0])*ST>=2.5 and off[r[0]]-3.5<=0<=off[r[1]]+3.5]
        if not rr: q['nota']='sin asfalto reconocible junto al eje (sombra/arbolado)'; q.update(lines=lines); return q
        r=min(rr,key=lambda r:0 if off[r[0]]<=0<=off[r[1]] else min(abs(off[r[0]]),abs(off[r[1]])))
        core=np.zeros(len(off),bool); core[r[0]+5:r[1]-4]=True; edges=(off[r[0]],off[r[1]])
        if core.sum()<10: q['nota']='sin asfalto reconocible junto al eje (sombra/arbolado)'; q.update(lines=lines); return q
    ref=np.median(cs[core],0); dref=np.sqrt(((cs[core]-ref)**2).sum(1)); thr=max(14,np.percentile(dref,90)*1.6); tref=np.median(tex[core])
    dist=np.sqrt(((cs-ref)**2).sum(1)); ok=((dist<thr)&(tex<max(9,tref*2.2)))|lin
    def edge(start,step,maxd):
        i=int(round((start+HALF)/ST)); bad=0; last=i; lim=int(maxd/ST)
        for kk in range(1,lim+1):
            j=i+step*kk
            if j<0 or j>=len(off): return None
            if ok[j]: last=j; bad=0
            else:
                bad+=1
                if bad>=4: return off[last]
        return None
    lim=2.0 if best else 12.0
    L=edge(edges[0],-1,lim); R=edge(edges[1],1,lim)
    q.update(lines=lines,c1=best[1] if best else None,c2=best[2] if best else None)
    if L is None or R is None: q['nota']='borde del asfalto sin límite claro (cruce, explanada, sombra o arcén de color parecido)'
    else:
        q.update(l=float(L),r=float(R)); pav=R-L
        if 2.5<pav<12: q['pav']=round(float(pav),2)
    if q['cal'] and q['pav']: q['conf']='alta'
    elif q['pav'] or q['cal']: q['conf']='media'; q['nota']=q['nota'] or 'sin pareja de líneas de borde: solo asfalto'
    return q
rows=[]
base=[]
for s_ in np.arange(S0,min(S1,Ltot+0.01),STEPS):
    p,dv=at(s_); n=np.array([dv[1],-dv[0]]); base.append((s_,p,n)); rows.append(measure(s_,p,n))
# 2ª pasada: eje corregido con el centro de las parejas de líneas (o del asfalto) y normales recalculadas
co=np.array([((q['c1']+q['c2'])/2) if q.get('c1') is not None else ((q['l']+q['r'])/2 if q['pav'] else np.nan) for q in rows])
ss=np.array([b[0] for b in base]); okc=~np.isnan(co)
if okc.sum()>=3:
    coi=np.interp(ss,ss[okc],co[okc])
    # no inventar lejos de medidas reales (>25 m)
    far=np.array([np.min(np.abs(ss[okc]-x)) for x in ss])>25; coi[far]=0
    coi=medfilt(coi,2); coi=np.convolve(np.pad(coi,(2,2),mode='edge'),np.ones(5)/5,'valid')
    P2=np.array([b[1]+b[2]*o for b,o in zip(base,coi)])
    N2=[]
    for i in range(len(base)):
        a=P2[max(0,i-1)]; b=P2[min(len(P2)-1,i+1)]; dv=b-a; dv/=np.hypot(*dv); N2.append(np.array([dv[1],-dv[0]]))
    PK=[[] for _ in base]
    # seguimiento longitudinal: una línea es continua; los picos sueltos son ruido
    tracks=[]; last={}
    for i,pk in enumerate(PK):
        for v in pk:
            best=None
            for t in tracks:
                j,u=t[-1]
                if 1<=i-j<=3 and abs(u-v)<=0.3*(i-j) and (best is None or abs(u-v)<abs(best[-1][1]-v)): best=t
            if best is not None and best[-1][0]!=i: best.append((i,v))
            else: tracks.append([(i,v)])
    keep_lines=[[] for _ in base]
    for t in tracks:
        if len(t)>=4:
            for i,v in t: keep_lines[i].append(v)
    rows2=[]
    for i,(s_,p,n) in enumerate(base):
        n2=n  # orientación del eje original (geometría fiable); solo se desplaza el punto
        q=measure(s_,P2[i],n2); q['x'],q['y']=round(float(P2[i][0]),2),round(float(P2[i][1]),2); q['n']=[float(n2[0]),float(n2[1])]; rows2.append(q)
    rows=rows2
# 3a) calzada a partir de las líneas en 2D (independiente de la orientación de la sección)
from scipy.spatial import cKDTree
LP=[]
for ch in chunks:
    sk=cv2.ximgproc.thinning(ch['lm'].astype(np.uint8)*255)
    yy,xx=np.where(sk>0); bb=ch['bb']
    LP.append(np.c_[bb[0]+xx*RES, bb[3]-yy*RES])
LP=np.unique(np.round(np.vstack(LP),2),axis=0) if LP else np.zeros((0,2))
treeL=cKDTree(LP)
rows3=[]; DBG={}
for i,q in enumerate(rows):
    if 'n' not in q: rows3.append(q); continue
    p=np.array([q['x'],q['y']]); n=np.array(q['n']); t=np.array([-n[1],n[0]])
    ids=treeL.query_ball_point(p,9.0)
    if len(ids)<10: rows3.append(q); continue
    V=LP[ids]-p; lat=V@n; alo=V@t
    sel=np.abs(alo)<=3.0
    # agrupar las líneas por su posición transversal (bordes, eje central, bordillos...)
    sm=sel&(np.abs(lat)<9.5)
    if sm.sum()<8: rows3.append(q); continue
    ls=np.sort(lat[sm]); cut=np.where(np.diff(ls)>0.5)[0]+1
    groups=[g for g in np.split(ls,cut) if len(g)>=4]
    cl=[float(np.median(g)) for g in groups]
    DBG[q['s']]=(len(cl),)
    best=None
    for i in range(len(cl)):
        for j in range(i+1,len(cl)):
            w0=cl[j]-cl[i]
            if not 3.0<=w0<=8.5: continue
            # si hay otra línea fuera a la misma distancia, una de las dos es el eje central: no es pareja de bordes
            if any(abs((c-cl[j])-w0)<0.7 for c in cl[j+1:]) or any(abs((cl[i]-c)-w0)<0.7 for c in cl[:i]): continue
            mid=(cl[i]+cl[j])/2
            inner=[c for c in cl[i+1:j] if abs(c-mid)>0.6]   # líneas interiores que no son el eje central
            if inner: continue
            if not (cl[i]-1.0<=0<=cl[j]+1.0) and min(abs(cl[i]),abs(cl[j]))>3.5: continue
            sc=w0-0.15*abs(mid)
            if best is None or sc>best[0]: best=(sc,cl[i],cl[j])
    if best is None: rows3.append(q); continue
    pts_=LP[ids]
    Lp=pts_[sel&(np.abs(lat-best[1])<0.35)]; Rp=pts_[sel&(np.abs(lat-best[2])<0.35)]
    if len(Lp)<4 or len(Rp)<4: rows3.append(q); continue
    aL=(Lp-p)@t; aR=(Rp-p)@t
    lo=max(aL.min(),aR.min())-0.3; hi=min(aL.max(),aR.max())+0.3
    Lp=Lp[(aL>=lo)&(aL<=hi)]; Rp=Rp[(aR>=lo)&(aR<=hi)]
    if len(Lp)<4 or len(Rp)<4 or hi-lo<1.5: rows3.append(q); continue
    def fit(P_):
        c=P_.mean(0); u,sv,vt=np.linalg.svd(P_-c); d_=vt[0]
        if d_@t<0: d_=-d_
        return c,d_
    cL,dL=fit(Lp); cR,dR=fit(Rp)
    if abs(dL@dR)<0.97: rows3.append(q); continue   # bordes no paralelos: cruce o línea mal detectada
    dm=dL+dR; dm/=np.hypot(*dm); nt=np.array([dm[1],-dm[0]])
    if nt@n<0: nt=-nt
    w=float(abs((cR-cL)@nt))
    DBG[q['s']]+=(round(w,2),)
    if not 3.0<=w<=8.5: rows3.append(q); continue
    DBG[q['s']]+=(round(float(nt@n),2),)
    if nt@n<0.8: rows3.append(q); continue   # orientación incoherente
    mid=(cL+cR)/2; mid=mid-dm*((mid-p)@dm)  # centro de la calzada en la sección
    q2=measure(q['s'],mid,nt,pair=(-w/2,w/2))
    q2['x'],q2['y']=round(float(mid[0]),2),round(float(mid[1]),2); q2['n']=[float(nt[0]),float(nt[1])]
    q2['cal']=round(w,2); q2['metodo']='lineas2D'; rows3.append(q2)
rows=rows3
# 3b) anchura independiente de la oblicuidad de la sección: distancia de cada borde a la polilínea del borde opuesto
def seg_dist(pt,poly):
    if len(poly)<2: return None
    A=poly[:-1]; B=poly[1:]; AB=B-A; t=np.clip(((pt-A)*AB).sum(1)/np.maximum((AB*AB).sum(1),1e-9),0,1)
    return float(np.min(np.hypot(*(A+AB*t[:,None]-pt).T)))
def true_width(f1,f2,fw):
    idx=[i for i,q in enumerate(rows) if q.get(fw) is not None and q.get(f1) is not None]
    if len(idx)<3: return
    pts={i:(np.array([rows[i]['x'],rows[i]['y']])+np.array(rows[i]['n'])*rows[i][f1], np.array([rows[i]['x'],rows[i]['y']])+np.array(rows[i]['n'])*rows[i][f2]) for i in idx}
    for i in idx:
        nb=[j for j in idx if abs(rows[j]['s']-rows[i]['s'])<=15]
        if len(nb)<2: continue
        Lpoly=np.array([pts[j][0] for j in nb]); Rpoly=np.array([pts[j][1] for j in nb])
        d1=seg_dist(pts[i][0],Rpoly); d2=seg_dist(pts[i][1],Lpoly)
        w=(d1+d2)/2
        rows[i][fw+'_secc']=rows[i][fw]; rows[i][fw]=round(w,2)
if rows and 'n' in rows[0]:
    pass
# 4) coherencia longitudinal: descartar saltos aislados respecto a vecinos (±15 m)
for f,tol in (('cal',0.45),('pav',0.7)):
    vals=[q[f] for q in rows]
    for i,q in enumerate(rows):
        if vals[i] is None: continue
        prv=[v for v in vals[max(0,i-3):i] if v is not None]; nxt=[v for v in vals[i+1:i+4] if v is not None]
        if not prv and not nxt: continue
        # pico aislado: se separa de los dos lados en el mismo sentido (o de un lado si solo hay uno)
        dp=vals[i]-np.median(prv) if prv else None; dn=vals[i]-np.median(nxt) if nxt else None
        if dp is not None and dn is not None: spike=abs(dp)>tol and abs(dn)>tol and dp*dn>0
        else: spike=abs(dp if dp is not None else dn)>tol*1.5
        if spike:
            q[f+'_desc']=q[f]; q[f]=None; q['nota']=(q['nota']+'; ' if q['nota'] else '')+('calzada' if f=='cal' else 'asfalto')+' incoherente con los vecinos'
    for q in rows:
        q['conf']='alta' if q['cal'] and q['pav'] else 'media' if (q['pav'] or q['cal']) else 'baja'
json.dump({'mat':MAT,'fidx':FIDX,'props':PROPS,'L':Ltot,'rows':rows,'chunks':[{k:v for k,v in c.items() if k not in ('img','lm')} for c in chunks]},open(OUT,'w'),default=float)
import collections; print(MAT,FIDX,S0,S1,len(rows),collections.Counter(r["conf"] for r in rows))
