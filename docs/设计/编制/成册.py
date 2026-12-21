"""Build the offline, script-free design book. Use --check to compare instead of writing."""
from html import escape
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
VOLUMES=('技术设计','交互设计')
SOURCES=[]
TARGETS={}
GROUP={}
def select(volume):
    global BASE, TECH, ENGINEERING
    if volume not in VOLUMES:raise ValueError(volume)
    BASE=ROOT/volume
    ENGINEERING=volume==VOLUMES[0]
    SOURCES[:]=sorted(BASE.glob('[0-9][0-9]-*/README.md'))
    TECH=BASE/'00-项目全景/技术速览.md'
    if ENGINEERING:
        SOURCES.insert(1,TECH)
        SOURCES.extend(sorted(BASE.glob('22-*/*-*.md')))
    TARGETS.clear()
    TARGETS.update({p:'tech' if p==TECH else 'c'+p.parent.name[:2] if p.name=='README.md' else 'a'+p.name[:2] for p in SOURCES})
    GROUP.clear()
    GROUP.update({'c00':'系统与工程边界','c02':'身份与前端架构','c04':'资源与连接','c10':'执行与交付',
        'c16':'数据与平台运行','c21':'调用链与索引','a01':'工程附表'} if ENGINEERING else
        {'c00':'工作台与通用操作','c02':'配置和维护资源','c06':'使用与核验','c10':'协作与管理','c13':'业务实例'})
select(VOLUMES[0])
INLINE=re.compile(r'`([^`]+?)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)]+)\)')
def title(file):
    return file.read_text(encoding='utf-8').split('\n',1)[0][2:]

def inline(text,file,rich=False):
    def convert(m):
        code,bold,caption,to=m.groups()
        if not rich:
            return code or bold or caption
        if code:return '<code>'+escape(code)+'</code>'
        if bold:return '<strong>'+escape(bold)+'</strong>'
        dest=(file.parent/to).resolve()
        if not dest.exists():raise ValueError(f'{file.stem} 指向不存在的路径 {to}')
        if dest in TARGETS:
            return '<a href="#'+TARGETS[dest]+'">'+escape(caption)+'</a>'
        if not dest.is_relative_to(ROOT.parents[1]):raise ValueError(to)
        return '<span class="src" title="'+escape(str(dest.relative_to(ROOT.parents[1])))+'">'+escape(caption)+'</span>'
    out=''
    start=0
    for m in INLINE.finditer(text):
        chunk=text[start:m.start()]
        out+=(escape(chunk) if rich else chunk)+convert(m)
        start=m.end()
    return out+(escape(text[start:]) if rich else text[start:])

def blocks(source):
    lines=source.read_text(encoding='utf-8').strip().splitlines()[1:]
    i=0
    while i<len(lines):
        value=lines[i].strip()
        i+=1
        if value=='---':break
        if not value or value.startswith(('[设计目录]','[返回工程索引]')):continue
        if value.startswith('```'):
            code=[]
            while i<len(lines) and lines[i]!='```':
                code.append(lines[i])
                i+=1
            if i>=len(lines):raise ValueError('代码示例没有结束标记')
            i+=1
            yield 'code','\n'.join(code)
        elif value.startswith('## '):
            yield 'h2',value[3:]
        elif value.startswith('### '):
            yield 'h3',value[4:]
        elif value.startswith('!['):
            alt,path=re.fullmatch(r'!\[(.+?)\]\((.+?\.svg)\)',value).groups()
            yield 'figure',(alt,source.with_name(path))
        elif value.startswith('| '):
            table=[]
            while True:
                if not value.endswith('|'):raise ValueError(value)
                row=[x.strip() for x in value.split('|')[1:-1]]
                if table and len(row)!=len(table[0]):raise ValueError(value)
                if not all(re.fullmatch(':?-+:?',s) for s in row):table.append(row)
                if i>=len(lines) or not lines[i].startswith('|'):break
                value=lines[i].strip()
                i+=1
            yield 'table',table
        elif value.startswith('- ') or re.match(r'\d+\. ',value):
            prefix=r'- ' if value.startswith('- ') else r'\d+\. '
            items=[re.sub('^'+prefix,'',value)]
            while i<len(lines) and re.match(prefix,lines[i]):
                items.append(re.sub('^'+prefix,'',lines[i]))
                i+=1
            yield ('ul' if prefix=='- ' else 'ol'),items
        else:
            yield 'p',value

CSS="""
:root{--ink:#172f50;--body:#233b59;--muted:#556b86;--stroke:#d8e1ed;--wash:#f6f8fc;--accent:#5142bd;--soft:#edebff;--green:#086f5f;--toc:264px;color-scheme:light}
*{box-sizing:border-box}html{scroll-padding:24px 0}body{margin:0;color:var(--body);background:white;font:16px/1.9 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;overflow-wrap:anywhere}
a{color:var(--accent);text-decoration:underline;text-underline-offset:.23em;text-decoration-color:#b9b2eb}a:hover{text-decoration-color:currentColor}a:focus-visible,summary:focus-visible{outline:3px solid #7869e0;outline-offset:2px;border-radius:3px}
.wrap{max-width:1560px;margin:auto;display:grid;grid-template-columns:var(--toc) minmax(0,1fr)}
aside{position:sticky;top:0;height:100vh;overflow-y:auto;background:var(--wash);border-right:1px solid var(--stroke);scrollbar-width:thin;padding:22px 17px 32px}
.brand{display:flex;align-items:center;gap:10px;font-size:18px;color:var(--ink);font-weight:680;text-decoration:none;line-height:1.35}
.mark{display:grid;place-items:center;border-radius:10px;color:white;background:var(--accent);font:700 21px/1 system-ui;width:35px;height:35px}
aside .brand{margin:0 8px 21px}aside h2,.compact h2{font-size:12px;letter-spacing:.06em;font-weight:650;color:var(--muted);margin:17px 10px 5px}
.toc a{display:flex;align-items:center;gap:10px;color:var(--ink);padding:6px 10px;font-size:14px;line-height:1.6;text-decoration:none;border-radius:6px}
.toc a:hover,.toc a:focus-visible{background:#e6e8f7;color:var(--accent)}.toc b{color:var(--muted);font:550 12px/1.3 ui-monospace,monospace;letter-spacing:-.03em;min-width:22px}
main{width:min(100%,1110px);padding:38px clamp(32px,5vw,80px) 70px;margin:0 auto;min-width:0}
header{flex-wrap:wrap;display:flex;align-items:center;justify-content:space-between;gap:20px;padding:0 0 24px;border-bottom:1px solid var(--stroke)}
header .brand{display:none}.label,header small{font-weight:600;letter-spacing:.08em;color:var(--accent);font-size:13px}
header small{color:var(--muted);letter-spacing:.02em}.pdf{font-size:14px;padding:7px 15px;background:var(--accent);color:white;border-radius:7px;text-decoration:none;white-space:nowrap}.pdf:hover{background:#4032a2}
.switch{display:inline-flex;align-items:center;gap:3px;border-radius:8px;padding:4px;background:var(--wash);border:1px solid var(--stroke)}
.switch a,.switch span{font-size:14px;font-weight:630;border-radius:5px;line-height:1.75;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);padding:4px 13px;white-space:nowrap;text-decoration:none}.switch a:hover{background:#eaedf6;color:var(--ink)}.switch span{color:#fff;background:var(--accent)}
body.ui{--accent:#066454;--soft:#e3f5ee}body.ui .toc a:hover,body.ui .toc a:focus-visible{color:var(--green);background:var(--soft)}
body.ui .pdf:hover{background:#0a5046}
.home-link{color:var(--muted);font-size:14px;white-space:nowrap;text-decoration:none}.home-link:hover{color:var(--accent)}
.quick{display:flex;flex-wrap:wrap;gap:8px;margin-left:auto;align-items:center}.quick a.guide{background:var(--soft);color:var(--accent);font-weight:650}.quick a.guide:hover{background:#dfdcfc}
.toc a[href="#tech"]{background:#e9e7fd;color:#4234ad;font-weight:650}.toc a[href="#tech"] b{color:inherit}
.fast{margin:0 0 22px;display:flex;flex-wrap:wrap;font-size:14px;column-gap:22px;row-gap:6px}.fast a{white-space:nowrap}
pre{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;background:#192f50;color:#eff4ff;font:14px/1.78 ui-monospace,"SFMono-Regular",Consolas,monospace;margin:18px 0 24px;border-radius:9px;padding:18px 21px}
pre code{font:inherit;line-break:auto;padding:0;background:transparent;color:inherit}
.compact{display:none}article{border-bottom:1px solid var(--stroke);padding:41px 0 8px;margin:0 0 24px}
h1,h2,h3,h4{margin:0;color:var(--ink);font-weight:660;line-height:1.48;letter-spacing:-.018em}h1{font-size:clamp(28px,4vw,42px);margin:5px 0 20px}
article h2{margin:45px 0 17px;font-size:25px}article h3{margin:33px 0 14px;font-size:19px}
strong{color:var(--ink)}p{margin:14px 0}h1+p{font-size:17px;line-height:1.92}
ul,ol{padding-left:1.45em;margin:12px 0 22px}li{padding-left:5px;margin:7px 0}li::marker{color:var(--accent);font-weight:640}
figure{margin:0 0 24px}figure a{display:block;background:var(--wash);color:var(--muted);text-decoration:none}img{display:block;max-width:100%;width:100%;height:auto}
figcaption{font-size:13px;color:var(--muted);margin:6px 0;text-align:right}a:hover figcaption{color:var(--accent)}
.table{overflow:auto;margin:15px 0 23px;border:1px solid var(--stroke);border-radius:9px}
table{width:100%;border-collapse:collapse;font-size:14.5px;line-height:1.78;text-align:left;min-width:540px}
th,td{border-bottom:1px solid var(--stroke);padding:12px 15px;vertical-align:top}tbody tr:last-child td{border:none}
th{color:var(--ink);font-weight:650;white-space:nowrap;background:#eef2fa}td:first-child{width:21%;min-width:120px;color:var(--ink);font-weight:570}
tr:nth-child(even){background:#fafbfd}tr:hover{background:#f2f3fc}code{font: .9em/1.55 ui-monospace,"SFMono-Regular",Consolas,monospace;color:#364878;background:#eff2f9;border-radius:4px;padding:2px 4px;line-break:anywhere}
.src{color:#285b73}article[id^=a] table{font-size:14px;min-width:625px;table-layout:fixed}article[id^=a] .src{font-family:ui-monospace,monospace;font-size:.95em}
.pager{margin:42px 0 16px;display:flex;justify-content:space-between;gap:16px;font-size:14px}.pager a:last-child{text-align:right}
.jump{position:fixed;bottom:12px;right:8px;border:1px solid var(--stroke);background:white;font-size:12px;border-radius:7px;color:var(--body);padding:5px 7px;text-decoration:none;box-shadow:0 2px 7px #18275912}
.jump:hover{color:var(--accent)}@media(max-width:1480px){.jump{display:none}}article:target .label{color:var(--green)}
@media(max-width:1020px){
.wrap{display:block}aside,.jump,header small{display:none}header .brand{display:flex}main{padding:22px 5vw 54px}header{padding-bottom:18px;flex-wrap:wrap;gap:12px}.compact{display:block;border-bottom:1px solid var(--stroke);padding:11px 0}.compact summary{font-size:14px;font-weight:600;cursor:pointer;color:var(--accent)}
.compact .toc{columns:2;column-gap:16px;padding-bottom:9px}.compact h2{break-after:avoid}.compact .toc a{break-inside:avoid}article{padding-top:24px}article h2{margin:31px 0 13px;font-size:22px}
}
@media(max-width:560px){header{align-items:flex-start}.quick{width:100%;margin:0}.switch{width:100%}.switch a,.switch span{flex:1}.home-link{display:none}.quick a{text-align:center;flex:1}.fast{column-gap:16px}pre{padding:14px 16px;font-size:13px}body{font-size:15px}h1+p{font-size:16px}.compact .toc{columns:1}.pdf{padding:6px 10px}.brand{font-size:17px}.mark{width:30px;height:30px;font-size:18px}.pager{font-size:13px}.table{border-radius:6px}td,th{padding:9px}.table table{font-size:14px}.label{font-size:12px}}
@media print{aside,header,nav,.compact,.jump,.pager,figcaption{display:none}.wrap{display:block}main{width:100%;padding:0}body{font-size:10pt}article{break-before:page;margin:0;padding:0;border:0}article:first-of-type{break-before:auto}h1,h2,h3{break-after:avoid}h1{font-size:21pt}article h2{font-size:15pt}article h3{font-size:12pt}figure,tr{break-inside:avoid}.table{overflow:visible}table,article[id^=a] table{min-width:0;font-size:8pt}td,th{padding:5pt}a{color:inherit;text-decoration:none}}
"""


def table_widths(source,header):
    group=TARGETS[source]
    if group=='tech' and len(header)==3:return (23,39,38)
    if group=='a02' and len(header)==4:return (27,16,26,31)
    if group=='a03' and len(header)==4:return (22,39,18,21)
    if group=='a01' and len(header)==3:return (21,20,59)
    if group=='a04':return (33,37,30)
    if group=='a02':return (17,25,58)
    if group=='a05' and len(header)==3:return (28,36,36)
    if len(header)==2:return (29,71)
    if len(header)==4:return (18,27,27,28)
    return (21,39,40)

def page():
    toc=[]
    captions=[]
    for src,key in TARGETS.items():
        if key in GROUP:toc.append(f'<h2>{GROUP[key]}</h2>')
        name=title(src).split('　',1)[1]
        tag='↳' if key=='tech' else ('附' if key[0]=='a' else '')+key[1:]
        captions.append(tag+' '+name)
        toc.append(f'<a href="#{key}"><b>{tag}</b>{name}</a>')
    nav='<nav class="toc" aria-label="章节目录">'+'\n'.join(toc)+'</nav>'
    brand=f'<a class="brand" href="#top"><span class="mark">M</span>Mira {BASE.name}</a>'
    switch='<nav class="switch" aria-label="切换设计分卷">'+''.join(
        f'<span aria-current="page">{v}</span>' if BASE.name==v else f'<a href="../{v}/index.html">{v}</a>' for v in VOLUMES)+'</nav>'
    quick='<a class="pdf guide" href="#tech">技术速览 ↓</a>' if ENGINEERING else ''
    used=[]
    variant='tech' if ENGINEERING else 'ui'
    data=[f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mira {BASE.name}</title>',
          '<style>'+CSS+f'</style></head><body class="{variant}" id="top"><div class="wrap">',
          '<aside>'+brand+nav+'</aside><main>',
          '<header>'+brand+switch+'<a class="home-link" href="../index.html">设计总览</a>'+f'<div class="quick">{quick}<a class="pdf" href="./Mira-{BASE.name}.pdf">{BASE.name} PDF ↗</a></div></header>',
          '<details class="compact"><summary>章节目录</summary>'+nav+'</details>']
    for pos,(src,key) in enumerate(TARGETS.items()):
        fmt=lambda s:inline(s,src,rich=True)
        label='工程导读' if key=='tech' else ('第 '+key[1:]+' 章' if key[0]=='c' else '附表 '+key[1:])
        data.append(f'<article id="{key}"><div class="label">MIRA　/　{label}</div><h1>{escape(title(src).split("　",1)[1])}</h1>')
        if key=='tech':
            heads=[(k,v) for k,v in blocks(src) if k in ('h2','h3')]
            data.append('<nav class="fast" aria-label="技术速览分节">'+''.join(f'<a href="#tech-{n}">{v.split("　",1)[1]}</a>' for n,(k,v) in enumerate(heads,1) if k=='h2')+'</nav>')
        idx=0
        for kind,body in blocks(src):
            if kind=='p':
                data.append('<p>'+fmt(body)+'</p>')
            elif kind in ['h2','h3']:
                idx+=1
                data.append(f'<{kind} id="{key}-{idx}">'+fmt(body)+f'</{kind}>')
            elif kind=='code':
                data.append('<pre><code>'+escape(body).replace(',',',<wbr>')+'</code></pre>')
            elif kind=='figure':
                alt,path=body
                if path in used:raise ValueError(path)
                used.append(path)
                svg=ET.parse(path).getroot()
                w,h=svg.get('width'),svg.get('height')
                url='./'+str(path.relative_to(BASE))
                loading='eager' if len(used)==1 else 'lazy'
                data.append(f'<figure><a href="{url}" target="_blank" rel="noopener"><img alt="{escape(alt)}" loading="{loading}" src="{url}" width="{w}" height="{h}"><figcaption>图 {path.parent.name[:2]}.{path.name[:2]}　打开矢量原图 ↗</figcaption></a></figure>')
            elif kind=='table':
                data.append('<div class="table" tabindex="0" role="region" aria-label="'+escape(body[0][0])+'"><table><colgroup>')
                for width in table_widths(src,body[0]):
                    data.append(f'<col style="width:{width}%">')
                data.append('</colgroup><thead><tr>'+''.join('<th scope="col">'+fmt(s)+'</th>' for s in body[0])+'</tr></thead><tbody>')
                for row in body[1:]:
                    data.append('<tr>'+''.join('<td>'+fmt(s)+'</td>' for s in row)+'</tr>')
                data.append('</tbody></table></div>')
            elif kind in ('ul','ol'):
                data.append(f'<{kind}>'+''.join('<li>'+fmt(t)+'</li>' for t in body)+f'</{kind}>')
            else:raise ValueError(kind)
        tail='<a href="#top">↑ 返回目录</a>'
        if pos<len(SOURCES)-1:
            tail+=f'<a href="#{TARGETS[SOURCES[pos+1]]}">下一节　{captions[pos+1]} →</a>'
        data.append('<div class="pager">'+tail+'</div></article>')
    if set(used)!=set(BASE.rglob('*.svg')):raise ValueError('存在未引用的图')
    data.append('</main></div><a class="jump" href="#top">↑ 目录</a></body></html>')
    return '\n'.join(data)+'\n'



def entrance():
    # The landing page gives engineering first priority. Both publications
    # remain directly accessible, even from a local file without a web server.
    select('技术设计')
    intro="""
<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mira 系统设计</title><style>"""+CSS+"""
body{background:#f7f9fc}.home{width:min(1176px,100%);padding:0 clamp(20px,5vw,62px) 66px}
.home header{padding:23px 0;gap:16px}.home .brand{display:flex}.home .switch{background:#eef1f8}.home .switch a{min-width:108px}.home .switch a:first-child{color:var(--accent)}
.home section{padding:36px 0 0}.home h1{font-size:clamp(29px,3.5vw,40px);margin:6px 0 10px}.home h2{font-size:25px}
.home .lead{font-size:16px;line-height:1.95;max-width:880px;font-weight:400;margin:0 0 23px}
.links{display:flex;gap:14px;align-items:center;flex-wrap:wrap}.links a{text-decoration:none;font-size:15px;font-weight:570;padding:8px 16px;border:1px solid #cdd5e6;background:white;border-radius:8px;line-height:1.65}
.links a:hover{border-color:#7064c2}.links a.primary{background:var(--accent);border-color:var(--accent);color:white}.links a.primary:hover{background:#4232a5}.links a.text{color:var(--green);padding:8px 3px;background:none;border-color:transparent}.links a.text:hover{text-decoration:underline}
.home figure{margin:25px 0 0;border:1px solid var(--stroke);border-radius:12px;overflow:hidden;background:white}.home figure img{display:block}.home figcaption{padding:8px 15px;margin:0;background:white}
.home .shortcuts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin:18px 0 6px}.shortcuts a{display:block;background:white;min-width:0;border:1px solid var(--stroke);padding:18px 22px;border-radius:10px;text-decoration:none}.shortcuts a:hover{border-color:var(--accent)}
.shortcuts span{display:block;color:var(--muted);font-size:14px;margin-top:3px}.home .book{background:white;border:1px solid var(--stroke);border-radius:11px;margin-top:17px;padding:13px 24px}.home .book a{display:grid;grid-template-columns:33px minmax(180px,1fr) 2.65fr;align-items:center;gap:10px;border-bottom:1px solid #e4e9f2;font-size:15px;text-decoration:none;padding:12px 0}.home .book a:last-child{border:0}.home .book a:hover strong{color:var(--accent);text-decoration:underline}
.book small{font-size:14px;color:var(--muted)}.book b{font:600 13px/1.6 ui-monospace,monospace}.home .row{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap}
.home .row a{font-size:14px}.home .ui{--accent:#066454}.home .ui h2{color:var(--green)}
@media(max-width:730px){.home .shortcuts{grid-template-columns:1fr;gap:10px}.home .book{padding:8px 16px}.home .book a{grid-template-columns:25px 1fr;gap:0 8px}.home small{grid-column:2}.home section{padding-top:25px}.home .links{gap:8px}.home .links a{font-size:14px;padding:7px 10px}.home header{padding:17px 0}.home .switch a{min-width:auto}.home .row{gap:10px}.home .row a{font-size:13px}}
</style></head><body id="top"><main class="home">
<header><a class="brand" href="#top"><span class="mark">M</span>Mira 系统设计</a>
<nav class="switch" aria-label="阅读分卷"><a href="./技术设计/index.html">技术设计</a><a href="./交互设计/index.html">交互设计</a></nav></header>
<section id="tech"><div class="label">MIRA　/　技术设计</div><h1>项目技术全景</h1>
<p class="lead">Vue 工作台把请求交给 NestJS 与 Fastify。控制进程管理身份、任务和数据，沙箱中的 Harness 推进执行。模型和业务系统由控制端按权限调用，任务进度通过 SSE 回到页面。</p>
<div class="links"><a class="primary" href="./技术设计/index.html#tech">技术速览 →</a><a href="./技术设计/index.html">阅读技术设计</a><a href="./技术设计/Mira-技术设计.pdf">技术设计 PDF ↗</a><a class="text" href="./交互设计/index.html">看交互设计 →</a></div>
<figure><a href="./技术设计/00-项目全景/01-系统全景.svg"><img width="1520" height="1060" alt="系统技术全景" src="./技术设计/00-项目全景/01-系统全景.svg"><figcaption>图 00.01　打开矢量原图 ↗</figcaption></a></figure></section>
<section><h2>沿一条消息看实现</h2>
<div class="shortcuts">
<a href="./技术设计/index.html#tech-2">发送与入库 →<span>请求样例、去重、会话和任务的事务边界</span></a>
<a href="./技术设计/index.html#tech-4">沙箱与模型 →<span>Harness 交换哪些消息，谁负责访问业务系统</span></a>
<a href="./技术设计/index.html#tech-5">进度与恢复 →<span>区分 SSE 心跳、任务进度和执行权续期</span></a>
<a href="./技术设计/index.html#tech-8">从哪里读代码 →<span>从 Vue 组件到控制器、调度器和持久化</span></a>
</div></section>"""
    sections=[]
    for idx,volume in enumerate(VOLUMES):
        select(volume)
        name='技术' if not idx else '交互'
        items=[]
        for file,desc in re.findall(r'^- \[[^\]]+\]\(([^)]+/README.md)\)　(.+)$',(BASE/'README.md').read_text(encoding='utf-8'),re.M):
            src=BASE/file
            key=TARGETS[src]
            items.append(f'<a href="./{volume}/index.html#{key}"><b>{key[1:]}</b><strong>{title(src).split("　",1)[1]}</strong><small>{escape(desc)}</small></a>')
        if len(items)!=len(list(BASE.glob('[0-9]*'))):raise ValueError(volume)
        variant='ui' if idx else 'engineering'
        sections.append(f'<section class="{variant}"><div class="row"><h2>{volume}目录</h2><div><a href="./{volume}/index.html">阅读全文</a>　<a href="./{volume}/Mira-{volume}.pdf">打开{name}卷 PDF ↗</a></div></div><div class="book">'+''.join(items)+'</div></section>')
    return intro.strip()+'\n'+'\n'.join(sections)+'\n</main></body></html>\n'

def publish(path,result):
    if '--check' in sys.argv:
        if not path.exists() or path.read_text(encoding='utf-8')!=result:raise SystemExit(str(path)+' 需要重新生成')
    else:path.write_text(result,encoding='utf-8')

if __name__=='__main__':
    for volume in VOLUMES:
        select(volume)
        publish(BASE/'index.html',page())
    publish(ROOT/'index.html',entrance())
