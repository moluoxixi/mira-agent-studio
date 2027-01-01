"""Build the searchable, vector, bookmarked edition of Mira 系统设计.

Uses ReportLab 4 and two embeddable Chinese fonts. For a custom pair pass
--regular FONT_PATH --bold FONT_PATH [--index TTC_INDEX].
"""
import argparse
from functools import lru_cache
from io import BytesIO
from math import hypot
from pathlib import Path
import re
import xml.etree.ElementTree as ET

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
import 成册 as web
from 成册 import BASE, SOURCES, TARGETS, GROUP, blocks, inline, table_widths, title

W,H=A4
PAD=36
COL=W-2*PAD
TOP=63
STOP=H-55
INK='#162c4a'
BODY='#263e5e'
SUB='#536a85'
RULE='#d5dfeb'
LIGHT='#f5f8fc'
VIOLET='#5043bb'
TEAL='#096d61'
PAPER='#ffffff'
F='MiraSC'
B='MiraSCBold'
VOLUME='技术设计'
TECHNICAL=True

@lru_cache(maxsize=30000)
def size(txt,fs,font=F):
    return pdfmetrics.stringWidth(txt,font,fs)

def wrap(value,w,fs,font=F):
    """Keep Latin words and closing Chinese punctuation together where possible."""
    lines=[]
    buf=''
    close='，。）》、：！？…」“'.replace('“','”')
    def add(part):
        nonlocal buf
        if not buf and part.isspace():return
        if size(buf+part,fs,font)>w+0.01:
            if buf and part[0] in close and len(buf)>1:
                carry=buf[-1]
                buf=buf[:-1]
                lines.append(buf.rstrip())
                buf=carry
            elif buf:
                if buf[-1] in '（《「“' and len(buf)>1:
                    lines.append(buf[:-1].rstrip())
                    buf=buf[-1]
                else:
                    lines.append(buf.rstrip())
                    buf=''
        if buf or not part.isspace():
            buf+=part
    for part in re.findall(r'[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*|.',value.strip()):
        if size(part,fs,font)>w:
            for c in part:add(c)
        else:add(part)
    if buf.strip():lines.append(buf.rstrip())
    assert all(size(s,fs,font)<=w+.1 for s in lines),(lines,w)
    return lines or ['']

def rgb(c):
    return HexColor(PAPER if c=='white' else c)

# The overview uses groups and simple H/V strokes. All the other images use
# rect, circle, line, polygon and text primitives. Draw them directly in PDF.
def draw_svg(c,filename,x0,y0,scale):
    svg=ET.parse(filename).getroot()
    c.saveState()
    c.translate(x0,H-y0)
    c.scale(scale,-scale)
    rules={'box':{'fill':'white','stroke':'#cad6e7','stroke-width':'1.7'},
           'path':{'fill':'none','stroke':'#476180','stroke-width':'2.2'},
           'line':{'stroke':'#dce4ee','stroke-width':'1.5'},
           'k':{'font-size':'16','font-weight':'bold','fill':'#5244bb'},
           'title':{'font-size':'38','font-weight':'bold'},
           'h':{'font-size':'24','font-weight':'bold'},
           't':{'font-size':'20','fill':'#314969'},
           'small':{'font-size':'17','fill':'#506380'},
           'inv':{'fill':PAPER},'ice':{'fill':'#d2dff7'},
           'muted':{'font-size':'16','fill':'#9fb7dc'},
           'tag':{'font-size':'17','font-weight':'bold','fill':'#117464'}}
    def arrow(a,b):
        dx=b[0]-a[0]
        dy=b[1]-a[1]
        length=hypot(dx,dy)
        dx,dy=dx/length,dy/length
        for sign in (1,-1):
            c.line(b[0],b[1],b[0]-12*dx+sign*6*dy,b[1]-12*dy-sign*6*dx)
    def path(data,classes,fill,stroke):
        pts=[]
        a=b=0.
        p=c.beginPath()
        for op,nums in re.findall(r'([a-zA-Z])([^a-zA-Z]*)',data):
            values=[float(v) for v in re.findall(r'-?[0-9.]+',nums)]
            if op=='M':
                a,b=values
                p.moveTo(a,b)
            elif op in ('H','h'):
                a=values[0]+(a if op=='h' else 0)
                p.lineTo(a,b)
            elif op in ('V','v'):
                b=values[0]+(b if op=='v' else 0)
                p.lineTo(a,b)
            elif op=='Q':
                q,r,u,v=values
                p.curveTo((a+2*q)/3,(b+2*r)/3,(u+2*q)/3,(v+2*r)/3,u,v)
                a,b=u,v
            elif op=='Z':p.close()
            else:raise ValueError(op)
            pts.append((a,b))
        c.drawPath(p,stroke=stroke,fill=fill)
        if 'path' in classes:arrow(pts[-2],pts[-1])
        if 'two' in classes:arrow(pts[1],pts[0])
    def paint(node):
        tag=node.tag.rsplit('}',1)[-1]
        if tag in ['title','desc','defs','style']:return
        c.saveState()
        classes=node.get('class','').split()
        attrs={}
        for name in classes:attrs.update(rules.get(name,{}))
        attrs.update(node.attrib)
        def num(field,default=0):
            return float(attrs.get(field,default))
        x,y=num('x'),num('y')
        fill=attrs.get('fill','none')!='none'
        stroke=attrs.get('stroke','none')!='none'
        if fill:c.setFillColor(rgb(attrs['fill']))
        if stroke:
            c.setStrokeColor(rgb(attrs['stroke']))
            c.setLineWidth(num('stroke-width',1))
        if 'stroke-dasharray' in attrs:c.setDash([float(v) for v in attrs['stroke-dasharray'].split()])
        if tag=='g':
            c.translate(*[float(a) for a in re.findall(r'\d+',attrs['transform'])])
            for child in node:paint(child)
        elif tag=='text':
            font=B if attrs.get('font-weight')=='bold' else F
            text=node.text or ''
            fs=num('font-size',20)
            if not fill:c.setFillColor(rgb(INK))
            c.translate(x,y)
            c.scale(1,-1)
            c.setFont(font,fs)
            align=attrs.get('text-anchor','start')
            margin={'start':0,'middle':.5,'end':1}[align]
            c.drawString(-margin*size(text,fs,font),0,text)
        elif tag=='rect':
            c.roundRect(x,y,num('width'),num('height'),num('rx'),stroke=int(stroke),fill=int(fill))
        elif tag=='line':
            c.line(num('x1'),num('y1'),num('x2'),num('y2'))
        elif tag=='circle':
            c.circle(num('cx'),num('cy'),num('r'),stroke=int(stroke),fill=int(fill))
        elif tag=='polygon':
            poly=c.beginPath()
            for i,pair in enumerate(attrs['points'].split()):
                fn=poly.moveTo if i==0 else poly.lineTo
                fn(*(float(a) for a in pair.split(',')))
            poly.close()
            c.drawPath(poly,stroke=int(stroke),fill=int(fill))
        elif tag=='path':
            path(attrs['d'],classes,int(fill),int(stroke))
        else:raise ValueError(tag)
        c.restoreState()
    for element in svg:paint(element)
    c.restoreState()

def dimensions(pic):
    root=ET.parse(pic).getroot()
    scale=COL/float(root.get('width'))
    return float(root.get('height'))*scale,scale

def name(source):
    return title(source).split('　',1)[1]

def label(source):
    key=TARGETS[source]
    return '速览' if key=='tech' else ('附' if key.startswith('a') else '')+key[1:]

def summary():
    values={}
    for path,text in re.findall(r'^- \[[^\]]+\]\(([^)]+/README.md)\)　(.+)$',(BASE/'README.md').read_text(encoding='utf-8'),re.M):
        values[(BASE/path).resolve()]=text
    if not TECHNICAL:return values
    values[SOURCES[1]]='技术栈、代码调用链、接口报文、执行权与断线恢复'
    for src,desc in zip(SOURCES[-5:],['页面、弹层、资源选择、共享控件与前端状态','工作台 HTTP 路径、双端入口及保留业务操作','表的初始列、显式主键、共享类型与计算','变量名、用途与代码中的使用位置','命令组合、前置条件和用例文件']):
        values[src]=desc
    return values

class Book:
    def __init__(self,c=None,pages=None):
        self.c=c
        self.pages=pages or {}
        self.n=0
        self.src=None
        self.y=0
        self.pages_used=[]
        self.focus=''
        self.bottoms=[]

    def ink(self,x,y,t,fs=10,color=BODY,font=F,align='left'):
        if self.c is None:return
        a={'right':1,'center':.5,'left':0}[align]
        x-=a*size(t,fs,font)
        if x<0 or x+size(t,fs,font)>W or y>H-10:raise ValueError((t,x,y,self.n))
        self.c.setFont(font,fs)
        self.c.setFillColor(rgb(color))
        self.c.drawString(x,H-y,t)

    def box(self,x,y,w,h,col,rounding=0):
        if self.c is None:return
        self.c.setFillColor(rgb(col))
        self.c.roundRect(x,H-y-h,w,h,rounding,stroke=0,fill=1)

    def link(self,to,x,y,w,h):
        if self.c is not None:
            self.c.linkRect('',to,Rect=(x,H-y-h,x+w,H-y),relative=0,thickness=0)

    def mark(self,key,text,depth=0):
        if self.c is not None:
            self.c.bookmarkPage(key)
            self.c.addOutlineEntry(text,key,level=depth,closed=True)

    def addpage(self,mode='text'):
        if self.n:
            self.bottoms.append(round(self.y))
            if self.c:self.c.showPage()
        self.n+=1
        self.y=TOP
        if mode=='cover':return
        self.box(PAD,44,COL,.65,RULE)
        self.ink(PAD,33,'MIRA',11,VIOLET,'Helvetica-Bold')
        self.ink(PAD+39,33,'/   '+VOLUME,9,SUB,B)
        head='章节目录' if mode=='toc' else label(self.src)+'　'+name(self.src)
        self.ink(W-PAD,33,head,9,SUB,B,'right')
        self.box(PAD,H-41,COL,.65,RULE)
        self.ink(PAD,H-24,'章节目录',9,VIOLET,B)
        self.link('toc',PAD,H-39,55,25)
        if mode=='text':
            self.ink(PAD+68,H-24,self.focus[:43],8,SUB)
        self.ink(W-PAD,H-24,str(self.n).zfill(3),10,INK,'Helvetica-Bold','right')

    def cover(self):
        self.addpage('cover')
        self.mark('front','Mira '+VOLUME)
        self.box(0,0,W,H,LIGHT)
        self.box(0,0,W,11,VIOLET)
        self.ink(PAD,72,'Mira',30,INK,'Helvetica-Bold')
        self.ink(W-PAD,70,'TECHNICAL   DESIGN' if TECHNICAL else 'INTERACTION   DESIGN',10,VIOLET,'Helvetica-Bold','right')
        self.box(PAD,95,COL,.8,RULE)
        self.ink(PAD,181,VOLUME,45,INK,B)
        self.ink(PAD,222,'进程边界、协议、数据与执行链路' if TECHNICAL else '从入口、选择和确认到结果与异常恢复',16,BODY)
        self.box(PAD,260,COL,248,INK,15)
        self.ink(PAD+24,295,'一条消息怎样执行' if TECHNICAL else '一次商品查询怎样完成',15,PAPER,B)
        self.ink(W-PAD-21,295,'见技术速览与第 21 章' if TECHNICAL else '见第 06 章与第 13 章',10,'#c2cffd',B,'right')
        nodes=[('01','Vue 工作台','提交版本与请求编号'),('02','控制进程','持久化与调度'),('03','隔离执行','Harness 交换消息')] if TECHNICAL else [('01','团队成员','选择已发布 Agent'),('02','平台','核对身份与配置'),('03','业务系统','按授权返回字段')]
        width=(COL-100)/3
        self.box(PAD+50,371,COL-100,1.5,'#b1c9e1')
        for i,(number,t1,t2) in enumerate(nodes):
            x=PAD+24+i*(width+26)
            self.box(x,322,width,95,['#edebff','#e4f1fc','#e2f6ef'][i],9)
            self.ink(x+14,345,number,10,[VIOLET,'#246289',TEAL][i],'Helvetica-Bold')
            self.ink(x+14,371,t1,15,INK,B)
            self.ink(x+14,397,t2,10,BODY)
            if i<2:self.ink(x+width+13,366,'→',15,'#c2cffd',B,'center')
        self.ink(PAD+24,452,'正式任务先返回受理编号，浏览器再按序号订阅 SSE 事件。' if TECHNICAL else '核对查询参数，查看返回来源与缺少的字段。',12,PAPER)
        self.ink(PAD+24,481,'业务回执、任务进度和模型输出分别记录。' if TECHNICAL else '遇到权限变化、需要审批或结果不明时，沿原任务继续处理。',11,'#b7c8e2')
        group=[('00 — 03','系统与工程边界','c00'),('04 — 09','角色、资源与连接','c04'),('10 — 15','从执行到交付','c10'),('16 — 20','分发、运营与部署','c16'),('21 — 22','调用链与工程索引','c21'),('附表一至五','从设计回查实现','a01')]
        if not TECHNICAL:
            group=[('00 — 01','全景与通用交互','c00'),('02 — 05','资源配置与维护','c02'),('06 — 07','对话与数字员工','c06'),('08 — 09','审批和质量核验','c08'),('10 — 12','共享与平台管理','c10'),('第 13 章','完整业务实例','c13')]
        for i,(nr,section,key) in enumerate(group):
            x=PAD+(i%2)*(COL/2+10)
            y=564+45*(i//2)
            self.ink(x,y,nr,10,VIOLET,B)
            self.ink(x+80,y,section,12,INK,B)
            self.box(x,y+17,COL/2-14,.6,RULE)
            self.link(key,x,y-22,COL/2-10,40)
        self.ink(PAD,H-85,'打开目录  →',13,VIOLET,B)
        self.ink(PAD+122,H-85,'技术速览  →' if TECHNICAL else '业务实例  →',13,TEAL,B)
        self.link('tech' if TECHNICAL else 'c13',PAD+122,H-110,96,45)
        self.link('toc',PAD,H-110,100,45)
        self.ink(W-PAD,H-85,str(len(list(BASE.glob('[0-9]*'))))+' 章    /    '+str(len(list(BASE.glob('[0-9]*/*.svg'))))+' 张图'+('    /    5 份附表' if TECHNICAL else ''),11,SUB,B,'right')

    def contents(self):
        leads=summary()
        batches=list(range(0,len(SOURCES),15))
        for k,start in enumerate(batches):
            self.addpage('toc')
            self.mark('toc' if not k else 'toc2','章节目录　'+str(k+1))
            self.ink(PAD,92,'章节目录',25,INK,B)
            self.ink(W-PAD,91,f'{k+1:02d}   /   {len(batches):02d}',11,VIOLET,'Helvetica-Bold','right')
            self.ink(PAD,119,'点击章节可直接跳转。页脚可返回目录，阅读器书签可展开每一章的分节。',10,SUB)
            for i,source in enumerate(SOURCES[start:start+15]):
                y=140+(42.65 if len(SOURCES)-start>=15 else 45.9)*i
                key=TARGETS[source]
                if key in GROUP:self.box(PAD,y,2.6,35,VIOLET)
                self.ink(PAD+10,y+19,label(source),12,VIOLET,B)
                self.ink(PAD+55,y+15,name(source),12.5,INK,B)
                lead=leads[source]
                self.ink(PAD+55,y+31,lead,min(9.5,406/size(lead,1,F)),SUB)
                if self.c:self.ink(W-PAD-6,y+21,str(self.pages[key]).zfill(3),11,INK,'Helvetica-Bold','right')
                self.box(PAD,y+40,COL,.6,RULE)
                self.link(key,PAD,y,COL,43)

    def ensure(self,height):
        if self.y+height>STOP:self.addpage()

    def paragraph(self,s,indent=0,marker=None,fs=10.7,leading=18.1,gap=9,shade=BODY):
        rows=wrap(s,COL-indent,fs)
        self.ensure(leading*min(2,len(rows)))
        if marker:
            self.ink(PAD+2,self.y+fs,marker,fs,VIOLET,B)
        elif indent:
            self.box(PAD+3,self.y+fs-5,4.3,4.3,VIOLET,1.5)
        for k,r in enumerate(rows):
            self.ensure(leading*(2 if k==len(rows)-2 else 1))
            self.ink(PAD+indent,self.y+fs,r,fs,shade)
            self.y+=leading
        self.y+=gap

    def table(self,rows):
        cells=[COL*v/100 for v in table_widths(self.src,rows[0])]
        pad=6.3
        fs=9.25 if self.is_extra else (9.7 if TECHNICAL else 9.5)
        lead=fs*(1.56 if TECHNICAL else 1.48)
        def layout(row,h=False):
            columns=[wrap(inline(s,self.src),w-2*pad,fs,B if h or (i==0 and not self.is_extra) else F) for i,(w,s) in enumerate(zip(cells,row))]
            return columns, max(len(lines) for lines in columns)*lead+(10 if TECHNICAL else 8)
        def output(row,height,head=False,stripe=False):
            self.box(PAD,self.y,COL,height,'#e9effa' if head else (LIGHT if stripe else PAPER))
            x=PAD
            for i,items in enumerate(row):
                font=B if head or (i==0 and not self.is_extra) else F
                for k,v in enumerate(items):
                    self.ink(x+pad,self.y+fs+4+k*lead,v,fs,INK if head or i==0 else BODY,font)
                x+=cells[i]
            self.y+=height
            self.box(PAD,self.y-.5,COL,.5,RULE)
        th,thh=layout(rows[0],True)
        for k,r in enumerate(rows[1:]):
            cells_rows,h=layout(r)
            if h+thh>STOP-TOP:raise ValueError(r)
            if k==0 or self.y+h>STOP:
                self.ensure(h+thh)
                output(th,thh,True)
            output(cells_rows,h,stripe=k%2==1)
        self.y+=(14 if TECHNICAL else 9)

    def references(self,items):
        # Keep the file locator together, including on chapters with a long final table.
        self.y+=4
        def layout(columns,fs):
            width=(COL-14*(columns-1))/columns
            groups=[]
            for i in range(0,len(items),columns):
                row=[]
                for ref in items[i:i+columns]:
                    text=inline(ref,self.src)
                    row.append(wrap(text,width-5,fs))
                groups.append((row,4+max(len(lines) for lines in row)*fs*1.48))
            return width,groups,24+sum(h for _,h in groups)
        for cols,font in [(1,9.6),(2,9.35),(2,8.85),(2,8.4),(2,8.1)]:
            w,groups,h=layout(cols,font)
            if self.y+h<=STOP:break
        else:
            self.addpage()
            font=9.6
            w,groups,h=layout(1,font)
        self.ink(PAD,self.y+12,'实现入口',12.3,TEAL,B)
        self.y+=24
        for parts,height in groups:
            for i,lines in enumerate(parts):
                x=PAD+(w+14)*i
                for j,text in enumerate(lines):
                    self.ink(x,self.y+font+font*1.48*j,text,font,SUB)
            self.y+=height

    def chapter(self,src):
        self.src=src
        self.focus=''
        key=TARGETS[src]
        self.is_extra=key.startswith('a')
        self.addpage()
        self.mark(key,title(src))
        if self.c:assert self.pages[key]==self.n
        self.pages[key]=self.n
        self.box(PAD,self.y,43,28,VIOLET if not self.is_extra else TEAL,5)
        self.ink(PAD+21.5,self.y+19,label(src),13,PAPER,B,'center')
        self.ink(PAD+56,self.y+22,name(src),23,INK,B)
        self.y+=46
        parts=list(blocks(src))
        seq=0
        for i,(kind,source) in enumerate(parts):
            after,value=parts[i+1] if i+1<len(parts) else (None,None)
            if kind=='h3' and source=='实现入口' and after=='ul':
                assert i+2==len(parts)
                self.references(value)
                break
            if kind in ('h2','h3'):
                h2=kind=='h2'
                hh=34 if h2 else 27
                reserve=72
                if after=='figure':reserve=dimensions(value[1])[0]+65
                if after=='table':reserve=210 if i+2==len(parts) else 110
                if after=='p':reserve=min(84,18.1*len(wrap(inline(value,src),COL,10.7)))
                if after=='ul':reserve=48
                if key=='tech' and after=='p' and i+4==len(parts):reserve=435
                # Allow the final two long design sections to start with their code references.
                if source in ('服务版本怎样影响使用方','首页待办、交接表和通知') and self.y>TOP+255:
                    self.addpage()
                if self.y>TOP:self.y+=(6 if TECHNICAL else 4)
                if h2:self.focus=source
                self.ensure(hh+reserve)
                if h2:
                    seq+=1
                    self.mark(key+'s'+str(seq),source,1)
                    self.box(PAD,self.y+1,3.7,16,VIOLET,1)
                self.ink(PAD+(12 if h2 else 0),self.y+(15 if h2 else 12),source,14.6 if h2 else 12.3,INK if h2 else TEAL,B)
                self.y+=hh
            elif kind=='code':
                sample=[]
                for line in source.split('\n'):
                    indent=len(line)-len(line.lstrip())
                    prefix=' '*indent
                    rows=wrap(line.strip(),COL-32-size(prefix,9.2,'Courier'),9.2,'Courier') if not re.search('[一-鿿]',line) else wrap(line.strip(),COL-32-size(prefix,9.2),9.2)
                    sample.extend([prefix+t for t in rows])
                h=16+len(sample)*14.7
                self.ensure(h)
                self.box(PAD,self.y,COL,h,'#eaf0f9',6)
                for j,text in enumerate(sample):
                    font=F if re.search('[一-鿿]',text) else 'Courier'
                    self.ink(PAD+11,self.y+18+j*14.7,text,9.2,INK,font)
                self.y+=h+12
            elif kind=='figure':
                h,scale=dimensions(source[1])
                self.ensure(h+12)
                if self.c:draw_svg(self.c,source[1],PAD,self.y,scale)
                self.y+=h+13
            elif kind=='p':
                if i+3==len(parts) and value=='实现入口' and self.y>STOP-122:
                    self.addpage()
                self.paragraph(inline(source,src))
            elif kind in ('ol','ul'):
                for n,item in enumerate(source):
                    ref='../../../' in item
                    self.paragraph(inline(item,src),20 if kind=='ol' else 14,str(n+1)+'.' if kind=='ol' else None,
                                   9.6 if ref else 10.4,15.8 if ref else 17.3,4.7 if ref else 6,SUB if ref else BODY)
                self.y+=4
            elif kind=='table':self.table(source)
            else:raise ValueError(kind)
            if self.y>STOP+16:raise ValueError((self.n,self.y,source))
        self.pages_used.append((key,self.n-self.pages[key]+1))

    def build(self):
        self.cover()
        self.contents()
        for src in SOURCES:self.chapter(src)
        self.bottoms.append(round(self.y))
        if self.c:self.c.save()

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--regular',default='/System/Library/Fonts/STHeiti Light.ttc')
    parser.add_argument('--bold',default='/System/Library/Fonts/STHeiti Medium.ttc')
    parser.add_argument('--index',type=int,default=None)
    parser.add_argument('--check',action='store_true')
    parser.add_argument('--volume',choices=web.VOLUMES)
    args=parser.parse_args()
    for key,path in [(F,args.regular),(B,args.bold)]:
        index=args.index if args.index is not None else int('STHeiti' in path and path.endswith('.ttc'))
        pdfmetrics.registerFont(TTFont(key,path,subfontIndex=index))
    for selected in ([args.volume] if args.volume else web.VOLUMES):
        render(args,selected)

def render(args,selected):
    global BASE,VOLUME,TECHNICAL,VIOLET
    web.select(selected)
    BASE=web.BASE
    VOLUME=selected
    TECHNICAL=web.ENGINEERING
    VIOLET='#5043bb' if TECHNICAL else TEAL
    dest=BASE/('Mira-'+VOLUME+'.pdf')
    plan=Book()
    plan.build()
    output=BytesIO()
    c=Canvas(output,pagesize=A4,invariant=1,pageCompression=1,lang='zh-CN')
    c.setAuthor('Mira')
    c.setCreator('Mira '+VOLUME)
    c.setTitle('Mira '+VOLUME)
    c.setSubject('项目全景、技术架构与工程索引' if TECHNICAL else '工作台、交互规则与业务实例')
    c.showOutline()
    full=Book(c,plan.pages)
    full.build()
    assert plan.n==full.n
    if args.check:
        if not dest.exists() or output.getvalue()!=dest.read_bytes():raise SystemExit('打印版需要重新生成。请核对字体和 ReportLab 版本。')
    else:dest.write_bytes(output.getvalue())
    print(f'{VOLUME} · {full.n} 页 · {len(SOURCES)} 篇')

if __name__=='__main__':main()
