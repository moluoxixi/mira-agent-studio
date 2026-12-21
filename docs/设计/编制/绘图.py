"""Render the chapter diagrams as standalone, script-free, accessible vector images.
The overview is a hand-drawn SVG. All other diagrams read their adjacent 图源.json.
Run with python3 docs/设计/编制/绘图.py. There are no runtime dependencies.
"""
from html import escape
import json
import re
import sys
from pathlib import Path
from unicodedata import east_asian_width

BASE = Path(__file__).resolve().parents[1]
W = 1440
INK = '#192f50'
TEXT = '#253d5c'
SUB = '#4f6581'
LINE = '#cdd9e7'
PAPER = '#f6f8fc'
PURPLE = '#5142bd'
PALETTE = [
    ('#5142bd', '#eeedff'), ('#15627c', '#e7f3fa'),
    ('#0a715c', '#e0f5ee'), ('#94540d', '#fff2da'),
    ('#7b4584', '#f9eefe'), ('#284e9c','#e7efff'),
]
def width(t):
    return sum(1 if east_asian_width(c) in 'WFA' else
               .78 if c in 'MW@%' else .32 if c in 'ilf., !·' else .62 for c in t)

def lines(t, mx):
    words = re.findall(r'[a-zA-Z0-9_.\-/]+|.',t)
    out = []
    row = ''
    for w in words:
        if row and width(row + w) > mx and w not in '，。）》、）·！：？':
            out.append(row.rstrip())
            row = ''
        if row or not w.isspace():
            row += w
    return out+[row]

class Drawing:
    def __init__(self, number, chapter, name, lead, kind, footer, height):
        self.name=name
        self.h=height
        self.nodes=[]
        self.rect(0,0,W,height,PAPER,0)
        self.rect(0,0,W,6,'#594bcd',0)
        self.label(50,47,'MIRA    /    '+chapter,17,PURPLE,'bold')
        self.label(W-50,47,kind+'    /    '+number,17,SUB,'bold','end')
        self.label(48,100,name,38,INK,'bold',maxw=1292)
        self.label(50,144,lead,21,SUB,maxw=1337)
        self.line(50,176,W-50,176,LINE,1.4)
        self.line(50,height-83,W-50,height-83,LINE,1.4)
        self.rect(50,height-55,7,24,PURPLE,3)
        self.label(76,height-36,footer,19,TEXT,maxw=1307)
    def add(self,tag,inner='',**a):
        kv = ' '.join(k.replace('_','-')+'="'+escape(str(v),quote=True)+'"' for k,v in a.items() if v is not None)
        self.nodes.append(f'<{tag} {kv}>'+escape(str(inner))+f'</{tag}>')
    def label(self,x,y,s,size=20,color=TEXT,weight='normal',align='start',maxw=None):
        if not s:return
        if maxw and width(s)*size>maxw:size=min(size,int(maxw/width(s)))
        if size<15: raise ValueError((self.name,'label too long',s,size))
        self.add('text',s,x=round(x,1),y=round(y,1),fill=color,font_size=size,font_weight=weight,text_anchor=align)
    def body(self,x,y,s,box,size=21,rows=3,color=TEXT,align='start'):
        while size>=16:
            chunks=lines(s,box/size-.5)
            if len(chunks)<=rows:break
            size-=1
        if size<16:raise ValueError((self.name,'wrap',s))
        for i,r in enumerate(chunks):self.label(x,y+i*round(size*1.56),r,size,color,'normal',align,box)
    def rect(self,x,y,w,h,fill='white',r=12,stroke=None):
        self.add('rect',x=x,y=y,width=w,height=h,rx=r,fill=fill,stroke=stroke,stroke_width=1.6 if stroke else None)
    def line(self,x,y,x1,y1,c=LINE,sw=2,dash=None):
        self.add('line',x1=x,y1=y,x2=x1,y2=y1,stroke=c,stroke_width=sw,stroke_dasharray=dash)
    def point(self,x,y,c,r=6):
        self.add('circle',cx=x,cy=y,r=r,fill=c)
    def arrow(self,x,y,x1,y1,c=SUB,dashed=False,both=False):
        self.line(x,y,x1,y1,c,2.3,'9 7' if dashed else None)
        def head(a,b,u,v):
            dx=(a-u);dy=(b-v);l=(dx*dx+dy*dy)**.5
            dx/=l;dy/=l
            self.add('polygon',points=' '.join(f'{round(s,1)},{round(t,1)}' for s,t in [(a,b),(a-13*dx+6*dy,b-13*dy-6*dx),(a-13*dx-6*dy,b-13*dy+6*dx)]),fill=c)
        head(x1,y1,x,y)
        if both:head(x,y,x1,y1)
    def svg(self,desc):
        return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{self.h}" viewBox="0 0 {W} {self.h}" role="img" aria-labelledby="title desc" font-family="PingFang SC, Noto Sans CJK SC, Microsoft YaHei, sans-serif">\n'
          f'<title id="title">{escape(self.name)}</title><desc id="desc">{escape(desc)}</desc>\n'+'\n'.join(self.nodes)+'\n</svg>\n')

# Six ordered nodes with a visible turn. Each node carries an operation and its outcome.
def flow(d,data,meta):
    assert len(data)==6
    pos=[(50,219),(524,219),(998,219),(998,472),(524,472),(50,472)]
    for i,((x,y),row) in enumerate(zip(pos,data)):
        name, content=row
        c,bg=PALETTE[[0,1,1,2,2,0][i]]
        d.rect(x,y,392,194,'white',15,LINE)
        d.rect(x+22,y+25,45,37,bg,10)
        d.label(x+44,y+51,str(i+1).zfill(2),19,c,'bold','middle')
        d.label(x+81,y+53,name,24,INK,'bold',maxw=291)
        d.body(x+25,y+106,content,340,21)
        if i in [0,1]:d.arrow(x+400,y+94,x+466,y+94)
        if i==2:d.arrow(x+196,y+201,x+196,y+246)
        if i in [3,4]:d.arrow(x-9,y+94,x-74,y+94)
    d.rect(50,707,1340,76,'#e8eef9',12)
    d.label(73,753,meta[0],20,INK,'bold',maxw=176)
    d.line(271,726,271,766,'#b8c9de')
    d.label(298,753,meta[1],20,TEXT,maxw=1060)

# Every operation is placed strictly between its participants. Dashed responses go back.
def seq(d,data,meta):
    assert 2<=len(meta)<=5
    n=len(meta)
    centers=[220+i*(1030/(n-1)) for i in range(n)]
    width=min(224,1000//(n-1)-16)
    for i,x in enumerate(centers):
        c,bg=PALETTE[i]
        d.rect(x-width/2,201,width,58,bg,11)
        d.label(x,239,meta[i],22,c,'bold','middle',width-14)
        d.line(x,260,x,d.h-106,'#bdccdf',1.7,'6 7')
    for i,(src,dst,message) in enumerate(data):
        y=321+i*69
        if src==dst:
            d.rect(132,y-42,1190,56,'#e9eff8',10)
            d.label(735,y-7,message,20,INK,'bold','middle',1152)
        else:
            a,b=centers[src],centers[dst];sign=1 if b>a else -1
            c=PALETTE[src][0]
            d.point(a,y,c,5)
            d.arrow(a+5*sign,y,b-4*sign,y,c,b<a)
            mid=(a+b)/2
            w=min(abs(a-b)-9,22*globals()['width'](message)+24)
            d.rect(mid-w/2,y-37,w,31,PAPER,3)
            d.label(mid,y-13,message,20,TEXT,'normal','middle',w-10)
        d.label(65,y-7,str(i+1).zfill(2),17,SUB,'bold')
    d.label(1380,236,'',17)

def tree(d,data,meta):
    n=len(data)
    assert 2<=n<=4
    gutter=20
    w=(1340-(n-1)*gutter)/n
    d.rect(297,201,846,94,INK,13)
    d.label(720,238,meta[0],25,'#ffffff','bold','middle',795)
    d.label(720,271,meta[1],19,'#d7e4f9','normal','middle',795)
    d.line(720,295,720,330,SUB)
    d.line(50+w/2,330,1390-w/2,330,SUB)
    for i,(title,*entries) in enumerate(data):
        x=50+(w+gutter)*i
        c,bg=PALETTE[i]
        d.arrow(x+w/2,330,x+w/2,363,SUB)
        d.rect(x,370,w,d.h-479,'white',14,LINE)
        d.rect(x+10,380,w-20,60,bg,10)
        d.label(x+w/2,419,title,23,c,'bold','middle',w-32)
        for k,entry in enumerate(entries):
            base=476+k*86
            if k:d.line(x+21,base-24,x+w-21,base-24,'#e0e7f0',1.4)
            d.point(x+28,base+4,c,4)
            d.body(x+43,base+11,entry,w-64,20,2)

def grid(d,data,meta):
    assert len(meta)==3
    xs=[50,344,856];ws=[278,496,534]
    for j,val in enumerate(meta):
        d.rect(xs[j],208,ws[j],59,INK,11)
        d.label(xs[j]+22,246,val,21,'#ffffff','bold',maxw=ws[j]-36)
    for i,row in enumerate(data):
        c,bg=PALETTE[i%len(PALETTE)]
        y=282+i*92
        for j,s in enumerate(row):
            x=xs[j];w=ws[j]
            d.rect(x,y,w,80,bg if j==0 else 'white',10,None if j==0 else '#dce5f0')
            if j==0:
                d.label(x+23,y+48,s,21,c,'bold',maxw=w-43)
            else:
                d.body(x+21,y+(48 if width(s)*20<w-50 else 32),s,w-42,20,2)

# A decision diamond leads to independent paths. Each branch has its own end state.
def fork(d,data,meta):
    n=len(data)
    assert n in [2,3]
    w=(1340-(n-1)*32)/n
    d.add('polygon',points='720,192 985,254 720,316 455,254',fill=INK)
    d.label(720,262,meta[0],22,'#ffffff','bold','middle',397)
    d.line(720,316,720,345,SUB)
    d.line(50+w/2,345,1390-w/2,345,SUB)
    for i,(title,rule,nextstep,final) in enumerate(data):
        c,bg=PALETTE[[2,3,0][i]]
        x=50+i*(w+32)
        center=x+w/2
        d.arrow(center,345,center,379,SUB)
        d.rect(x,386,w,181,'white',14,LINE)
        d.rect(x+15,401,w-30,50,bg,9)
        d.label(center,434,title,22,c,'bold','middle',w-54)
        d.body(x+25,491,rule,w-50,21,3)
        d.arrow(center,575,center,616,c)
        d.rect(x,623,w,143,bg,14)
        d.label(x+24,662,nextstep,22,c,'bold',maxw=w-44)
        d.body(x+24,703,final,w-48,20,2)

# The main path reads left to right. Waiting, rejection and failure are real
# states, each with its own resume conditions. A dotted path goes back to a check.
def lifecycle(d,data,meta):
    assert len(data)==9 and len(meta)==3
    def state(i,x,y,p):
        name,code,meaning=data[i]
        c,bg=PALETTE[p]
        d.rect(x,y,260,129,'white',14,LINE)
        d.rect(x+9,y+9,242,48,bg,9)
        d.label(x+23,y+42,name,22,c,'bold',maxw=104)
        d.label(x+237,y+40,code,17,c,'normal','end',110)
        d.body(x+19,y+88,meaning,222,18,2)
    for i,(x,y,p) in enumerate([(52,451,0),(420,237,3),(420,451,1),(790,451,0),(1130,451,2),(790,701,1),(1130,701,4),(52,237,4),(52,701,4)]):
        state(i,x,y,p)
    def line(a,b,x,y,label,tx,ty,dash=False):
        d.arrow(a,b,x,y,PALETTE[0][0] if dash else SUB,dash)
        d.label(tx,ty,label,17,TEXT,'bold','middle')
    d.label(366,284,'审核结果',17,SUB,'bold','middle')
    line(415,316,315,316,'驳回',365,343)
    line(549,370,549,445,'批准且到期',606,415)
    line(433,370,293,445,'批准未到期',284,392)
    line(316,514,413,514,'到期',365,498)
    line(683,514,784,514,'领取任务',734,498)
    line(1053,514,1124,514,'交付',1088,498)
    line(919,585,919,695,'等待补充或暂停',1000,649)
    line(1054,580,1158,696,'异常',1162,626)
    d.line(920,451,920,301,PURPLE,2.3,'9 7')
    line(920,301,686,301,'提出需批准的步骤',800,284,True)
    d.line(850,701,850,648,PURPLE,2.3,'9 7')
    d.line(850,648,552,648,PURPLE,2.3,'9 7')
    line(552,648,552,585,'续办前重新检查',702,635,True)
    d.rect(1130,237,260,128,'#e8eef9',13)
    d.label(1150,276,'首次提交',22,INK,'bold')
    d.body(1150,311,meta[0],220,18,2)
    d.rect(332,729,387,83,'#e8eef9',10)
    d.body(350,762,meta[1],350,18,2)
    d.rect(52,871,1338,65,'#e8eef9',10)
    d.label(73,911,meta[2],20,INK,maxw=1293)

def entities(d,data,meta):
    assert len(data)==6 and len(meta)==7
    for i,row in enumerate(data):
        name,table,attributes,meaning=row
        x=50+(i%3)*490
        y=214+(i//3)*338
        c,bg=PALETTE[i]
        d.rect(x,y,360,220,'white',14,LINE)
        d.rect(x+9,y+9,342,52,bg,10)
        d.label(x+24,y+44,name,23,c,'bold',maxw=306)
        d.label(x+24,y+94,table,20,INK,'bold',maxw=314)
        d.label(x+24,y+131,attributes,18,TEXT,maxw=312)
        d.line(x+24,y+148,x+336,y+148,LINE,1.2)
        d.body(x+24,y+177,meaning,312,18,2)
    for i in range(4):
        if not meta[i]:continue
        x=418+490*(i%2)
        y=332+338*(i//2)
        d.arrow(x,y,x+112,y)
        d.label(x+56,y-15,meta[i],18,TEXT,'normal','middle',115)
    for i in range(3):
        if not meta[i+4]:continue
        x=230+490*i
        d.arrow(x,444,x,541)
        d.label(x+16,501,meta[i+4],18,TEXT,maxw=201)

def layout(d,data,meta):
    # A conceptual surface map. The two information regions express the
    # interaction hierarchy and do not prescribe pixel placement.
    assert len(data)==2 and len(meta)==4
    d.rect(50,203,1340,562,'white',18,LINE)
    d.rect(82,231,8,38,PALETTE[2][0],4)
    d.label(109,260,meta[0],28,INK,'bold',maxw=600)
    d.rect(1090,228,262,46,PALETTE[2][0],10)
    d.label(1221,258,meta[1],20,'white','bold','middle',235)
    d.label(84,304,meta[2],19,SUB,maxw=1240)
    d.line(81,329,1359,329,LINE,1.4)
    for j,col in enumerate(data):
        x,w=[(82,432),(541,813)][j]
        c,bg=PALETTE[[1,2][j]]
        d.label(x,371,col[0],21,c,'bold',maxw=w-18)
        assert len(col)==5
        for i,s in enumerate(col[1:]):
            y=394+i*65
            d.rect(x,y,w,54,bg if i==0 else PAPER,8)
            d.label(x+19,y+35,s,20,c if i==0 else TEXT,'bold' if i==0 else 'normal',maxw=w-36)
    d.rect(82,672,1272,61,'#f1f5fb',9)
    d.label(104,710,meta[3],20,INK,maxw=1220)

def draw(chap, key, item):
    name,lead,mode,data,meta,footer=item
    heights={'界面':876,'实体':896,'状态':1054,'流程':900,'时序':360+69*len(data),'分解':584+86*max(len(row)-1 for row in data),
        '对照':368+92*len(data),'分支':883}
    d=Drawing(chap.name[:2]+'.'+key,chap.name[3:],name,lead,mode,footer,heights[mode])
    {'界面':layout,'实体':entities,'状态':lifecycle,'流程':flow,'时序':seq,'分解':tree,'对照':grid,'分支':fork}[mode](d,data,meta)
    content=d.svg('。'.join([lead.rstrip('。'),' / '.join(filter(None,meta)), *[' → '.join(str(v) for v in r) for r in data],footer]))
    return content

def main():
    for f in sorted(BASE.glob('*设计/[0-9][0-9]-*/图源.json')):
        for dest,item in json.loads(f.read_text(encoding='utf8')).items():
            if not re.fullmatch(r'\d{2}-[一-鿿a-zA-Z0-9-]+\.svg',dest):raise ValueError(dest)
            svg=draw(f.parent, dest[:2],item)
            path=f.with_name(dest)
            if '--check' in sys.argv:
                if not path.exists() or path.read_text(encoding='utf8')!=svg:raise SystemExit(str(path)+' needs regeneration')
            else:path.write_text(svg,encoding='utf8')

if __name__=='__main__':main()
