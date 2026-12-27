import numpy as np, cv2
RES=0.125
def line_mask(im):
    u=im.astype(np.uint8); g=cv2.cvtColor(u,cv2.COLOR_RGB2GRAY); hsv=cv2.cvtColor(u,cv2.COLOR_RGB2HSV)
    gi=g.astype(np.int16); R=np.zeros_like(gi)
    for d in (3,4,5):
        e=round(d*.7)
        for dx,dy in ((d,0),(0,d),(e,e),(e,-e)):
            a=np.roll(gi,(dy,dx),(0,1)); b=np.roll(gi,(-dy,-dx),(0,1)); R=np.maximum(R,np.minimum(gi-a,gi-b))
    m=((R>28)&(hsv[:,:,1]<70)&(g>150)).astype(np.uint8)
    md=cv2.dilate(m,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5)))
    nlab,lab,st,_=cv2.connectedComponentsWithStats(md,8); keep=np.zeros(nlab,bool)
    for i in range(1,nlab):
        sub=(lab[st[i,1]:st[i,1]+st[i,3],st[i,0]:st[i,0]+st[i,2]]==i)
        core=sub&(m[st[i,1]:st[i,1]+st[i,3],st[i,0]:st[i,0]+st[i,2]]>0)
        a=core.sum()
        if a<10: continue
        L=(cv2.ximgproc.thinning(sub.astype(np.uint8)*255)>0).sum()*RES
        if L>=3 and a*RES*RES/L<=0.35: keep[i]=True
    return (keep[lab]&(m>0))
