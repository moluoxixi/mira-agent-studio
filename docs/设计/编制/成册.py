"""Build the offline, script-free design book. Use --check to compare instead of writing."""
from html import escape
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
VOLUMES = ('技术设计', '交互设计')
SOURCES = []
TARGETS = {}
GROUP = {}


def select(volume):
    global BASE, TECH, ENGINEERING
    if volume not in VOLUMES:
        raise ValueError(volume)
    BASE = ROOT / volume
    ENGINEERING = volume == VOLUMES[0]
    SOURCES[:] = sorted(BASE.glob('[0-9][0-9]-*/README.md'))
    TECH = BASE / '00-项目全景/技术速览.md'
    if ENGINEERING:
        SOURCES.insert(1, TECH)
        SOURCES.extend(sorted(BASE.glob('22-*/*-*.md')))
    TARGETS.clear()
    TARGETS.update({
        p: 'tech' if p == TECH else 'c' + p.parent.name[:2] if p.name == 'README.md' else 'a' + p.name[:2]
        for p in SOURCES
    })
    GROUP.clear()
    GROUP.update(
        {
            'c00': '系统与工程边界',
            'c02': '身份与前端架构',
            'c04': '资源与连接',
            'c10': '执行与交付',
            'c16': '数据与平台运行',
            'c21': '调用链与索引',
            'a01': '工程附表',
        }
        if ENGINEERING
        else {
            'c00': '工作台与通用操作',
            'c02': '配置和维护资源',
            'c06': '使用与核验',
            'c10': '协作与管理',
            'c13': '业务实例',
        }
    )


select(VOLUMES[0])
INLINE = re.compile(r'`([^`]+?)`|\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)]+)\)')
BADGE_RE = re.compile(
    r'(（(?:设计提案|拟议，规则待定|拟议|提案|待定|待实现|交互设计)）|「未验证」)'
)


def decorate_badges(html_chunk):
    def repl(m):
        token = m.group(1)
        if '交互设计' in token:
            cls = 'badge badge-ux'
        elif any(k in token for k in ('待定', '待实现', '未验证')):
            cls = 'badge badge-pending'
        else:
            cls = 'badge badge-proposal'
        return f'<span class="{cls}">{token}</span>'

    return BADGE_RE.sub(repl, html_chunk)


def resolve_cross_volume(dest):
    if not dest.is_relative_to(ROOT):
        return None
    rel = dest.relative_to(ROOT).parts
    if not rel or rel[0] not in VOLUMES:
        if dest == ROOT / 'README.md':
            return '../index.html'
        return None
    vol = rel[0]
    if len(rel) == 2 and rel[1] == 'README.md':
        return f'../{vol}/index.html'
    if len(rel) == 3 and rel[2] == '技术速览.md':
        return f'../{vol}/index.html#tech'
    if len(rel) == 3 and rel[2] == 'README.md' and re.match(r'^\d{2}-', rel[1]):
        return f'../{vol}/index.html#c{rel[1][:2]}'
    if len(rel) == 3 and rel[1].startswith('22-') and re.match(r'^\d{2}-.+\.md$', rel[2]):
        return f'../{vol}/index.html#a{rel[2][:2]}'
    return None


def title(file):
    return file.read_text(encoding='utf-8').split('\n', 1)[0][2:]


def inline(text, file, rich=False, linked_svgs=None):
    def convert(m):
        code, bold, caption, to = m.groups()
        if not rich:
            return code or bold or caption
        if code:
            return '<code>' + escape(code) + '</code>'
        if bold:
            return '<strong>' + decorate_badges(escape(bold)) + '</strong>'
        if to.startswith(('http://', 'https://')):
            return f'<a href="{escape(to, quote=True)}" target="_blank" rel="noopener">{decorate_badges(escape(caption))}</a>'
        path_part, _, _frag = to.partition('#')
        dest = file if not path_part else (file.parent / path_part).resolve()
        if not dest.exists():
            raise ValueError(f'{file.stem} 指向不存在的路径 {to}')
        if dest.suffix == '.svg' and dest.is_relative_to(BASE):
            if linked_svgs is not None:
                linked_svgs.append(dest)
            rel_svg = './' + dest.relative_to(BASE).as_posix()
            return f'<a href="{escape(rel_svg, quote=True)}" target="_blank" rel="noopener">{decorate_badges(escape(caption))}</a>'
        if dest in TARGETS:
            return '<a href="#' + TARGETS[dest] + '">' + decorate_badges(escape(caption)) + '</a>'
        cross = resolve_cross_volume(dest)
        if cross:
            return '<a class="xvol" href="' + cross + '">' + decorate_badges(escape(caption)) + '</a>'
        if not dest.is_relative_to(ROOT.parents[1]):
            raise ValueError(to)
        rel_src = escape(str(dest.relative_to(ROOT.parents[1])))
        return f'<span class="src" tabindex="0" title="{rel_src}" data-path="{rel_src}">{escape(caption)}</span>'

    out = ''
    start = 0
    for m in INLINE.finditer(text):
        chunk = text[start:m.start()]
        out += (decorate_badges(escape(chunk)) if rich else chunk) + convert(m)
        start = m.end()
    tail = text[start:]
    return out + (decorate_badges(escape(tail)) if rich else tail)


def blocks(source):
    lines = source.read_text(encoding='utf-8').strip().splitlines()[1:]
    i = 0
    while i < len(lines):
        value = lines[i].strip()
        i += 1
        if value == '---':
            break
        if not value or value.startswith(('[系统设计总入口]', '[设计目录]', '[返回工程索引]')):
            continue
        if value.startswith('```'):
            code = []
            while i < len(lines) and lines[i] != '```':
                code.append(lines[i])
                i += 1
            if i >= len(lines):
                raise ValueError('代码示例没有结束标记')
            i += 1
            yield 'code', '\n'.join(code)
        elif value.startswith('## '):
            yield 'h2', value[3:]
        elif value.startswith('### '):
            yield 'h3', value[4:]
        elif value.startswith('!['):
            alt, path = re.fullmatch(r'!\[(.+?)\]\((.+?\.svg)\)', value).groups()
            yield 'figure', (alt, source.with_name(path))
        elif value.startswith('| '):
            table = []
            while True:
                if not value.endswith('|'):
                    raise ValueError(value)
                row = [x.strip() for x in value.split('|')[1:-1]]
                if table and len(row) != len(table[0]):
                    raise ValueError(value)
                if not all(re.fullmatch(':?-+:?', s) for s in row):
                    table.append(row)
                if i >= len(lines) or not lines[i].startswith('|'):
                    break
                value = lines[i].strip()
                i += 1
            yield 'table', table
        elif value.startswith('- ') or re.match(r'\d+\. ', value):
            prefix = r'- ' if value.startswith('- ') else r'\d+\. '
            items = [re.sub('^' + prefix, '', value)]
            while i < len(lines) and re.match(prefix, lines[i]):
                items.append(re.sub('^' + prefix, '', lines[i]))
                i += 1
            yield ('ul' if prefix == '- ' else 'ol'), items
        else:
            yield 'p', value


def extract_cross_links(source):
    lines = source.read_text(encoding='utf-8').splitlines()
    if len(lines) < 3:
        return ''
    nav = lines[2]
    for marker in ('交互对应 ', '技术对应 '):
        if marker in nav:
            segment = nav.split(marker, 1)[1].strip()
            return f'<span class="xvol-bar"><b>⇄ {marker.strip()}</b>{inline(segment, source, rich=True)}</span>'
    return ''


def chapter_categories(key, raw_text):
    cats = ['all']
    if ENGINEERING:
        if key in ('c00', 'tech', 'c01', 'c21'):
            cats.append('core')
        if key in ('c04', 'c05', 'c06', 'c07', 'c08', 'c09'):
            cats.append('resource')
        if key in ('c10', 'c11', 'c12', 'c13', 'c14', 'c15'):
            cats.append('runtime')
        if key in ('c02', 'c03', 'c16', 'c17', 'c18', 'c19', 'c20'):
            cats.append('ops')
        if key == 'c22' or key.startswith('a'):
            cats.append('appendix')
    else:
        if key in ('c00', 'c01', 'c13'):
            cats.append('core')
        if key in ('c02', 'c03', 'c04', 'c05'):
            cats.append('resource')
        if key in ('c06', 'c07', 'c08', 'c09'):
            cats.append('runtime')
        if key in ('c10', 'c11', 'c12'):
            cats.append('ops')
    if any(k in raw_text for k in ('设计提案', '（拟议', '（提案）', '（交互设计）', '待实现', '「未验证」')):
        cats.append('proposal')
    return ' '.join(cats)


CSS = """
:root{--ink:#172f50;--body:#233b59;--muted:#556b86;--stroke:#d8e1ed;--wash:#f6f8fc;--accent:#5142bd;--soft:#edebff;--green:#086f5f;--amber-ink:#8a4b08;--amber-bg:#fff5e4;--amber-bd:#f2d19b;--toc:286px;color-scheme:light}
*{box-sizing:border-box}html{scroll-padding:28px 0;scroll-behavior:smooth}body{margin:0;color:var(--body);background:white;font:16px/1.9 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;overflow-wrap:anywhere}
a{color:var(--accent);text-decoration:underline;text-underline-offset:.23em;text-decoration-color:#b9b2eb}a:hover{text-decoration-color:currentColor}a:focus-visible,summary:focus-visible,button:focus-visible{outline:3px solid #7869e0;outline-offset:2px;border-radius:4px}
body.ui{--accent:#066454;--soft:#e3f5ee}body.ui a{text-decoration-color:#9bd3c4}body.ui a:hover{text-decoration-color:currentColor}
.read-progress{position:fixed;top:0;left:0;right:0;height:3px;z-index:80;background:linear-gradient(90deg,var(--accent),#2a9d8f);transform-origin:0 50%;transform:scaleX(0);pointer-events:none}
@supports(animation-timeline:scroll()){.read-progress{animation:progress-grow linear both;animation-timeline:scroll(root)}}
@keyframes progress-grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}
.wrap{max-width:1600px;margin:auto;display:grid;grid-template-columns:var(--toc) minmax(0,1fr)}
aside{position:sticky;top:0;height:100vh;overflow-y:auto;background:var(--wash);border-right:1px solid var(--stroke);scrollbar-width:thin;padding:20px 14px 36px}
.brand{display:flex;align-items:center;gap:10px;font-size:18px;color:var(--ink);font-weight:680;text-decoration:none;line-height:1.35}
.mark{display:grid;place-items:center;border-radius:10px;color:white;background:var(--accent);font:700 21px/1 system-ui;width:35px;height:35px;flex:none}
aside .brand{margin:0 8px 14px}
.toc-filter{margin:0 6px 12px;padding:10px;background:white;border:1px solid var(--stroke);border-radius:9px}
.toc-filter-head{display:flex;align-items:center;justify-content:space-between;font-size:11.5px;font-weight:650;color:var(--muted);margin-bottom:7px;letter-spacing:.03em}
.toc-filter-head kbd{font:500 11px/1.3 ui-monospace,monospace;background:var(--wash);border:1px solid var(--stroke);border-radius:4px;padding:1px 5px;color:var(--muted)}
.filter-pills{display:flex;flex-wrap:wrap;gap:5px}
.filter-pills input{position:absolute;opacity:0;pointer-events:none}
.filter-pills label{font-size:12px;line-height:1.45;padding:3px 8px;border-radius:99px;background:var(--wash);border:1px solid var(--stroke);color:var(--body);cursor:pointer;user-select:none;transition:background .15s,color .15s,border-color .15s}
.filter-pills label:hover{border-color:var(--accent);color:var(--accent)}
.filter-pills input:checked+label{background:var(--accent);border-color:var(--accent);color:white;font-weight:620}
aside:has(#tf-core:checked) .toc-item:not([data-cat~="core"]),
aside:has(#tf-resource:checked) .toc-item:not([data-cat~="resource"]),
aside:has(#tf-runtime:checked) .toc-item:not([data-cat~="runtime"]),
aside:has(#tf-ops:checked) .toc-item:not([data-cat~="ops"]),
aside:has(#tf-proposal:checked) .toc-item:not([data-cat~="proposal"]),
aside:has(#tf-appendix:checked) .toc-item:not([data-cat~="appendix"]){display:none}
aside:has(#tf-core:checked) .toc-group:not(:has(.toc-item[data-cat~="core"])),
aside:has(#tf-resource:checked) .toc-group:not(:has(.toc-item[data-cat~="resource"])),
aside:has(#tf-runtime:checked) .toc-group:not(:has(.toc-item[data-cat~="runtime"])),
aside:has(#tf-ops:checked) .toc-group:not(:has(.toc-item[data-cat~="ops"])),
aside:has(#tf-proposal:checked) .toc-group:not(:has(.toc-item[data-cat~="proposal"])),
aside:has(#tf-appendix:checked) .toc-group:not(:has(.toc-item[data-cat~="appendix"])){display:none}
.toc-group{margin:8px 0 10px;border:0}
.toc-group>summary{list-style:none;cursor:pointer;display:flex;align-items:center;justify-content:space-between;font-size:12px;letter-spacing:.05em;font-weight:660;color:var(--muted);padding:5px 8px;border-radius:6px;user-select:none}
.toc-group>summary::-webkit-details-marker{display:none}
.toc-group>summary:hover{background:#eaeff8;color:var(--ink)}
.toc-group>summary::after{content:"▾";font-size:11px;transition:transform .15s}
.toc-group:not([open])>summary::after{transform:rotate(-90deg)}
.toc-item{margin:2px 0}
.toc-row{display:flex;align-items:center;gap:2px}
.toc-link{flex:1;min-width:0;display:flex;align-items:center;gap:8px;color:var(--ink);padding:5px 8px;font-size:13.8px;line-height:1.55;text-decoration:none;border-radius:6px}
.toc-link:hover,.toc-link:focus-visible{background:#e6e8f7!important;color:var(--accent)!important}
body.ui .toc-link:hover,body.ui .toc-link:focus-visible{color:var(--green)!important;background:var(--soft)!important}
.toc-link b{color:var(--muted);font:560 12px/1.3 ui-monospace,monospace;letter-spacing:-.03em;min-width:24px;flex:none}
.toc-link .toc-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toc-dot{font-size:10.5px;line-height:1.2;padding:1px 5px;border-radius:4px;background:var(--amber-bg);color:var(--amber-ink);border:1px solid var(--amber-bd);flex:none;font-weight:600}
@supports(animation-timeline:view()){.toc-link{animation:toc-spy linear both;animation-range:cover 0% cover 100%}}
@keyframes toc-spy{0%,100%{background:transparent;color:var(--ink);font-weight:430;box-shadow:none}0.2%,99.8%{background:var(--soft);color:var(--accent);font-weight:660;box-shadow:inset 3px 0 0 var(--accent)}}
.toc-sub{margin:0}
.toc-sub>summary{list-style:none;cursor:pointer;font-size:11.5px;color:var(--muted);padding:2px 8px 3px 38px;user-select:none;border-radius:5px}
.toc-sub>summary::-webkit-details-marker{display:none}
.toc-sub>summary:hover{color:var(--accent);background:#eef1fa}
.toc-sub-list{padding:2px 0 5px 34px;display:flex;flex-direction:column;gap:1px;border-left:1px solid var(--stroke);margin-left:19px}
.toc-sub-list a{font-size:12.5px;line-height:1.5;color:var(--muted);text-decoration:none;padding:3px 7px;border-radius:5px}
.toc-sub-list a:hover{color:var(--accent);background:white}
main{width:min(100%,1120px);padding:34px clamp(28px,5vw,76px) 84px;margin:0 auto;min-width:0}
header{flex-wrap:wrap;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:0 0 22px;border-bottom:1px solid var(--stroke)}
header .brand{display:none}.label,header small{font-weight:600;letter-spacing:.08em;color:var(--accent);font-size:13px}
header small{color:var(--muted);letter-spacing:.02em}.pdf{font-size:14px;padding:7px 15px;background:var(--accent);color:white;border-radius:7px;text-decoration:none;white-space:nowrap}.pdf:hover{background:#4032a2}
body.ui .pdf:hover{background:#0a5046}
.switch{display:inline-flex;align-items:center;gap:3px;border-radius:8px;padding:4px;background:var(--wash);border:1px solid var(--stroke)}
.switch a,.switch span{font-size:14px;font-weight:630;border-radius:5px;line-height:1.75;display:inline-flex;align-items:center;justify-content:center;color:var(--muted);padding:4px 13px;white-space:nowrap;text-decoration:none}.switch a:hover{background:#eaedf6;color:var(--ink)}.switch span{color:#fff;background:var(--accent)}
.home-link{color:var(--muted);font-size:14px;white-space:nowrap;text-decoration:none;font-weight:560}.home-link:hover{color:var(--accent)}
.quick{display:flex;flex-wrap:wrap;gap:8px;margin-left:auto;align-items:center}.quick a.guide{background:var(--soft);color:var(--accent);font-weight:650}.quick a.guide:hover{background:#dfdcfc}
.toc-link[href="#tech"]{font-weight:620}
.sec-bar{margin:0 0 22px;padding:10px 14px;background:var(--wash);border:1px solid var(--stroke);border-radius:9px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 18px;font-size:13.5px}
.fast{margin:0;display:flex;flex-wrap:wrap;font-size:13.5px;column-gap:14px;row-gap:6px;align-items:center}.fast b{color:var(--muted);font-size:12px;font-weight:650;letter-spacing:.03em}.fast a{white-space:nowrap;text-decoration:none;padding:2px 7px;border-radius:5px;background:white;border:1px solid var(--stroke);color:var(--ink)}.fast a:hover{border-color:var(--accent);color:var(--accent)}
.xvol-bar{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:13px;color:var(--muted)}.xvol-bar b{color:var(--green);font-weight:650}
.xvol{font-weight:580}
.appendix-nav{margin:14px 0 22px;padding:11px 14px;background:#f1f5fb;border:1px solid var(--stroke);border-radius:9px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:13.5px}
.appendix-nav b{color:var(--ink);font-size:12.5px;margin-right:4px}
.appendix-nav a{text-decoration:none;padding:3px 10px;border-radius:6px;background:white;border:1px solid var(--stroke);color:var(--ink);font-weight:550}
.appendix-nav a:hover,.appendix-nav a[aria-current="page"]{background:var(--accent);border-color:var(--accent);color:white}
.badge{display:inline-block;font-size:.82em;line-height:1.4;padding:1px 7px;margin:0 2px;border-radius:99px;font-weight:640;vertical-align:baseline}
.badge-proposal{background:var(--amber-bg);color:var(--amber-ink);border:1px solid var(--amber-bd)}
.badge-pending{background:#f3f4f8;color:#4a5568;border:1px solid #cbd5e1}
.badge-ux{background:#e3f5ee;color:#066454;border:1px solid #a8dfd0}
.callout{padding:12px 16px;border-radius:9px;border-left:4px solid var(--accent);background:var(--wash);margin:16px 0}
.callout-proposal{border-left-color:#d97706;background:#fffaf0}
pre{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;background:#192f50;color:#eff4ff;font:14px/1.78 ui-monospace,"SFMono-Regular",Consolas,monospace;margin:18px 0 24px;border-radius:9px;padding:18px 21px}
pre code{font:inherit;line-break:auto;padding:0;background:transparent;color:inherit}
.compact{display:none}article{border-bottom:1px solid var(--stroke);padding:40px 0 12px;margin:0 0 24px}
h1,h2,h3,h4{margin:0;color:var(--ink);font-weight:660;line-height:1.48;letter-spacing:-.018em}h1{font-size:clamp(28px,4vw,40px);margin:5px 0 16px}
article h2{margin:42px 0 16px;font-size:24px}article h3{margin:30px 0 13px;font-size:19px}
strong{color:var(--ink)}p{margin:14px 0}h1+p,.sec-bar+p{font-size:16.5px;line-height:1.92}
ul,ol{padding-left:1.45em;margin:12px 0 22px}li{padding-left:5px;margin:7px 0}li::marker{color:var(--accent);font-weight:640}
figure{margin:0 0 26px;border:1px solid var(--stroke);border-radius:11px;overflow:hidden;background:var(--wash)}
.fig-trigger{display:block;width:100%;padding:0;margin:0;border:0;background:var(--wash);cursor:zoom-in;text-align:left}
.fig-trigger:hover img{filter:brightness(.99)}
img{display:block;max-width:100%;width:100%;height:auto}
figcaption{font-size:13px;color:var(--muted);padding:8px 14px;background:white;border-top:1px solid var(--stroke);display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.fig-actions{display:inline-flex;align-items:center;gap:12px}
.fig-btn{border:1px solid var(--stroke);background:var(--wash);color:var(--ink);font:580 12.5px/1.4 inherit;padding:3px 10px;border-radius:6px;cursor:pointer}
.fig-btn:hover{border-color:var(--accent);color:var(--accent);background:var(--soft)}
.lightbox{border:1px solid var(--stroke);border-radius:13px;padding:0;width:min(95vw,1480px);max-height:92vh;background:white;color:var(--ink);box-shadow:0 24px 70px rgba(15,27,46,.38);margin:auto;overflow:hidden}
.lightbox:popover-open{display:flex;flex-direction:column}
.lightbox::backdrop{background:rgba(15,27,46,.72);backdrop-filter:blur(3px)}
.lb-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 16px;background:var(--wash);border-bottom:1px solid var(--stroke);font-size:13.5px}
.lb-tools{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px}
.lb-tools input{position:absolute;opacity:0;pointer-events:none}
.lb-tools label,.lb-raw,.lb-close{font:580 12.5px/1.4 inherit;padding:4px 10px;border-radius:6px;border:1px solid var(--stroke);background:white;color:var(--ink);cursor:pointer;text-decoration:none}
.lb-tools input:checked+label{background:var(--accent);border-color:var(--accent);color:white}
.lb-close{background:var(--ink);border-color:var(--ink);color:white}
.lb-close:hover{opacity:.9}
.lb-stage{overflow:auto;padding:18px;background:#eef2f8;flex:1;min-height:0}
.lb-stage img{width:100%;max-width:1440px;height:auto;margin:0 auto;background:white;border-radius:8px;box-shadow:0 4px 18px rgba(15,27,46,.1)}
.lightbox:has(.zm2:checked) .lb-stage img{width:160%;max-width:none}
.lightbox:has(.zm3:checked) .lb-stage img{width:220%;max-width:none}
.table-fold{margin:15px 0 24px;border:1px solid var(--stroke);border-radius:10px;background:white;overflow:hidden}
.table-fold>summary{list-style:none;cursor:pointer;padding:9px 15px;background:#f4f7fc;border-bottom:1px solid var(--stroke);font-size:13px;font-weight:620;color:var(--muted);display:flex;align-items:center;justify-content:space-between;user-select:none}
.table-fold>summary::-webkit-details-marker{display:none}
.table-fold>summary:hover{color:var(--accent);background:#edf1fa}
.table-fold>summary::after{content:"点击折叠 ▲";font-size:12px}
.table-fold:not([open])>summary{border-bottom:0}
.table-fold:not([open])>summary::after{content:"点击展开 ▼"}
.table-fold .table{margin:0;border:0;border-radius:0}
.table{overflow-x:auto;margin:15px 0 23px;border:1px solid var(--stroke);border-radius:9px;background:white}
table{width:100%;border-collapse:collapse;font-size:14.5px;line-height:1.78;text-align:left;min-width:560px}
th,td{border-bottom:1px solid var(--stroke);padding:12px 15px;vertical-align:top}tbody tr:last-child td{border:none}
th{color:var(--ink);font-weight:650;white-space:nowrap;background:#eef2fa}
body.ui th{background:#e7f3ef}
td:first-child{width:21%;min-width:120px;color:var(--ink);font-weight:570}
tr:nth-child(even){background:#fafbfd}tr:hover{background:#f1f4fc}
body.ui tr:hover{background:#edf8f4}
code{font:.9em/1.55 ui-monospace,"SFMono-Regular",Consolas,monospace;color:#364878;background:#eff2f9;border-radius:4px;padding:2px 5px;line-break:anywhere}
.src{color:#235770;border-bottom:1px dashed #8fb0c4;cursor:help;position:relative}
.src[data-path]:hover::after,.src[data-path]:focus-visible::after{content:attr(data-path);position:absolute;left:0;bottom:calc(100% + 5px);z-index:30;background:#172f50;color:#fff;font:12px/1.45 ui-monospace,"SFMono-Regular",Consolas,monospace;padding:4px 8px;border-radius:6px;white-space:nowrap;box-shadow:0 4px 14px rgba(15,27,46,.22);pointer-events:none}
.chip-list{display:flex;flex-wrap:wrap;gap:5px 7px}
.chip-item{display:inline-flex;align-items:center;background:#f3f6fb;border:1px solid #dfe7f2;border-radius:5px;padding:1px 7px;font-size:13px;line-height:1.55}
article[id^=a] table{font-size:14px;min-width:640px;table-layout:fixed}article[id^=a] .src{font-family:ui-monospace,monospace;font-size:.94em}
.pager{margin:40px 0 14px;padding-top:16px;border-top:1px dashed var(--stroke);display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;font-size:14px}.pager a{text-decoration:none;font-weight:560}.pager a:hover{text-decoration:underline}
.float-dock{position:fixed;bottom:16px;right:16px;z-index:40;display:flex;align-items:center;gap:6px;background:rgba(255,255,255,.95);backdrop-filter:blur(6px);border:1px solid var(--stroke);border-radius:99px;padding:5px 10px;box-shadow:0 4px 16px rgba(23,47,80,.12)}
.float-dock a{font-size:12.5px;font-weight:600;color:var(--ink);text-decoration:none;padding:3px 8px;border-radius:99px;white-space:nowrap}
.float-dock a:hover{background:var(--soft);color:var(--accent)}
article:target .label{color:var(--green)}
@media(max-width:1060px){
.wrap{display:block}aside,header small{display:none}header .brand{display:flex}main{padding:22px 5vw 72px}header{padding-bottom:18px;flex-wrap:wrap;gap:12px}.compact{display:block;border-bottom:1px solid var(--stroke);padding:11px 0}.compact>summary{font-size:14px;font-weight:630;cursor:pointer;color:var(--accent)}
.compact .toc-mobile{columns:2;column-gap:16px;padding:10px 0}.compact .toc-mobile a{display:flex;gap:8px;padding:4px 6px;font-size:13.5px;text-decoration:none;color:var(--ink);break-inside:avoid}.compact .toc-mobile b{color:var(--muted);min-width:24px;font-family:ui-monospace,monospace}article{padding-top:24px}article h2{margin:31px 0 13px;font-size:22px}
}
@media(max-width:560px){header{align-items:flex-start}.quick{width:100%;margin:0}.switch{width:100%}.switch a,.switch span{flex:1}.home-link{display:none}.quick a{text-align:center;flex:1}pre{padding:14px 16px;font-size:13px}body{font-size:15px}h1+p{font-size:15.5px}.compact .toc-mobile{columns:1}.pdf{padding:6px 10px}.brand{font-size:17px}.mark{width:30px;height:30px;font-size:18px}.pager{font-size:13px}.table{border-radius:6px}td,th{padding:9px}.table table{font-size:13.5px}.label{font-size:12px}.float-dock{bottom:10px;right:10px;padding:4px 8px}}
@media print{aside,header,nav,.compact,.float-dock,.pager,.fig-actions,.read-progress,.sec-bar,.appendix-nav,.table-fold>summary{display:none!important}.wrap{display:block}main{width:100%;padding:0}body{font-size:10pt}article{break-before:page;margin:0;padding:0;border:0}article:first-of-type{break-before:auto}h1,h2,h3{break-after:avoid}h1{font-size:21pt}article h2{font-size:15pt}article h3{font-size:12pt}figure,tr{break-inside:avoid}.table,.table-fold{overflow:visible;border:0}table,article[id^=a] table{min-width:0;font-size:8pt}td,th{padding:5pt}a{color:inherit;text-decoration:none}}
"""


def table_widths(source, header):
    group = TARGETS[source]
    if group == 'tech' and len(header) == 3:
        return (23, 39, 38)
    if group == 'a02' and len(header) == 4:
        return (27, 16, 26, 31)
    if group == 'a03' and len(header) == 4:
        return (22, 39, 18, 21)
    if group == 'a01' and len(header) == 3:
        return (21, 20, 59)
    if group == 'a04':
        return (33, 37, 30)
    if group == 'a02':
        return (50, 50) if len(header) == 2 else (17, 25, 58)
    if group == 'a05' and len(header) == 3:
        return (28, 36, 36)
    if len(header) == 2:
        return (29, 71)
    if len(header) == 4:
        return (18, 27, 27, 28)
    return (21, 39, 40)


def format_cell(cell_text, src, is_appendix):
    if is_appendix and cell_text.count('、') >= 4 and '[' in cell_text:
        parts = [inline(part.strip(), src, rich=True) for part in cell_text.split('、') if part.strip()]
        return '<div class="chip-list">' + ''.join(f'<span class="chip-item">{p}</span>' for p in parts) + '</div>'
    return inline(cell_text, src, rich=True)


def render_lightbox(fig_id, num_label, alt, url, w, h):
    esc_alt = escape(alt)
    return (
        f'<div id="lb-{fig_id}" popover="auto" class="lightbox" role="dialog" aria-label="图 {num_label} {esc_alt}">'
        f'<div class="lb-bar"><strong>图 {num_label}　{esc_alt}</strong>'
        f'<div class="lb-tools">'
        f'<input type="radio" name="zm-{fig_id}" id="zm1-{fig_id}" class="zm1" checked><label for="zm1-{fig_id}">适应窗口</label>'
        f'<input type="radio" name="zm-{fig_id}" id="zm2-{fig_id}" class="zm2"><label for="zm2-{fig_id}">放大 1.6×</label>'
        f'<input type="radio" name="zm-{fig_id}" id="zm3-{fig_id}" class="zm3"><label for="zm3-{fig_id}">放大 2.2×</label>'
        f'<a class="lb-raw" href="{url}" target="_blank" rel="noopener">新窗口原图 ↗</a>'
        f'<button type="button" class="lb-close" popovertarget="lb-{fig_id}" popovertargetaction="hide">关闭 Esc ✕</button>'
        f'</div></div>'
        f'<div class="lb-stage"><img alt="{esc_alt}" loading="lazy" src="{url}" width="{w}" height="{h}"></div></div>'
    )


def page():
    captions = []
    parsed_Chapters = []
    for src, key in TARGETS.items():
        raw = src.read_text(encoding='utf-8')
        name = title(src).split('　', 1)[1]
        tag = '↳' if key == 'tech' else ('附' if key[0] == 'a' else '') + key[1:]
        captions.append((key, tag + ' ' + name))
        item_blocks = list(blocks(src))
        h2_list = []
        sub_idx = 0
        for kind, body in item_blocks:
            if kind in ('h2', 'h3'):
                sub_idx += 1
                if kind == 'h2':
                    short_h2 = body.split('　', 1)[1] if '　' in body else body
                    h2_list.append((f'{key}-{sub_idx}', body, short_h2))
        cats = chapter_categories(key, raw)
        has_prop = 'proposal' in cats.split()
        parsed_Chapters.append((src, key, name, tag, item_blocks, h2_list, cats, has_prop))

    if ENGINEERING:
        filters = [
            ('all', '全部'),
            ('core', '全景必读'),
            ('resource', 'Agent·资源'),
            ('runtime', '任务·执行'),
            ('ops', '数据·运维'),
            ('proposal', '含提案'),
            ('appendix', '索引附表'),
        ]
    else:
        filters = [
            ('all', '全部'),
            ('core', '全景与实例'),
            ('resource', '配置资源'),
            ('runtime', '办理与核验'),
            ('ops', '共享与管理'),
            ('proposal', '含提案'),
        ]

    filter_html = (
        '<div class="toc-filter" role="region" aria-label="目录筛选">'
        '<div class="toc-filter-head"><span>目录快速筛选</span><kbd title="按 Cmd+F 或 Ctrl+F 搜索全文">⌘F 搜全文</kbd></div>'
        '<div class="filter-pills">'
        + ''.join(
            f'<input type="radio" name="tf" id="tf-{fid}"{" checked" if not idx else ""}><label for="tf-{fid}">{flabel}</label>'
            for idx, (fid, flabel) in enumerate(filters)
        )
        + '</div></div>'
    )

    groups_html = []
    mobile_links = []
    cur_group_items = None
    cur_group_title = None

    def flush_group():
        if cur_group_items is not None:
            groups_html.append(
                f'<details class="toc-group" open><summary>{cur_group_title}</summary>'
                + ''.join(cur_group_items)
                + '</details>'
            )

    for src, key, name, tag, _, h2_list, cats, has_prop in parsed_Chapters:
        if key in GROUP:
            flush_group()
            cur_group_title = GROUP[key]
            cur_group_items = []
        dot = '<span class="toc-dot" title="包含演进设计提案或待确认项">提案</span>' if has_prop else ''
        sub_html = ''
        if h2_list:
            sub_links = ''.join(f'<a href="#{hid}">{escape(hlabel)}</a>' for hid, hlabel, _ in h2_list)
            sub_html = f'<details class="toc-sub"><summary>展开 {len(h2_list)} 个分节 ▾</summary><div class="toc-sub-list">{sub_links}</div></details>'
        cur_group_items.append(
            f'<div class="toc-item" data-cat="{cats}">'
            f'<div class="toc-row"><a class="toc-link" href="#{key}" style="animation-timeline:--v-{key}">'
            f'<b>{tag}</b><span class="toc-title">{escape(name)}</span>{dot}</a></div>'
            f'{sub_html}</div>'
        )
        mobile_links.append(f'<a href="#{key}"><b>{tag}</b><span>{escape(name)}</span></a>')
    flush_group()

    nav = '<nav class="toc" aria-label="章节目录">' + '\n'.join(groups_html) + '</nav>'
    mobile_nav = '<nav class="toc-mobile" aria-label="移动端章节目录">' + ''.join(mobile_links) + '</nav>'
    brand = f'<a class="brand" href="#top"><span class="mark">M</span>Mira {BASE.name}</a>'
    other_vol = VOLUMES[1] if ENGINEERING else VOLUMES[0]
    switch = '<nav class="switch" aria-label="切换设计分卷">' + ''.join(
        f'<span aria-current="page">{v}</span>' if BASE.name == v else f'<a href="../{v}/index.html">{v}</a>'
        for v in VOLUMES
    ) + '</nav>'
    quick = '<a class="pdf guide" href="#tech">技术速览 ↓</a>' if ENGINEERING else '<a class="pdf guide" href="#c13">业务全流程 ↓</a>'
    used = []
    variant = 'tech' if ENGINEERING else 'ui'
    scope_vars = ','.join(f'--v-{key}' for _, key, *_ in parsed_Chapters)

    appendix_bar_items = [
        ('c22', '22 工程索引导读'),
        ('a01', '附01 页面与组件'),
        ('a02', '附02 接口与操作'),
        ('a03', '附03 数据与契约'),
        ('a04', '附04 部署参数'),
        ('a05', '附05 测试入口'),
    ]

    data = [
        f'<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Mira {BASE.name}</title>',
        '<style>' + CSS + f'</style></head><body class="{variant}" id="top"><div class="read-progress" aria-hidden="true"></div><div class="wrap" style="timeline-scope:{scope_vars}">',
        '<aside>' + brand + filter_html + nav + '</aside><main>',
        '<header>' + brand + switch + '<a class="home-link" href="../index.html">← 系统设计总览</a>'
        + f'<div class="quick">{quick}<a class="pdf" href="./Mira-{BASE.name}.pdf">{BASE.name} PDF ↗</a></div></header>',
        '<details class="compact"><summary>章节目录（点击展开）</summary>' + mobile_nav + '</details>',
    ]

    for pos, (src, key, name, tag, item_blocks, h2_list, cats, _) in enumerate(parsed_Chapters):
        fmt = lambda s: inline(s, src, rich=True, linked_svgs=used)
        is_appendix = key.startswith('a')
        label = '工程导读' if key == 'tech' else ('第 ' + key[1:] + ' 章' if key[0] == 'c' else '附表 ' + key[1:])
        data.append(
            f'<article id="{key}" style="view-timeline:--v-{key} block;view-timeline-inset:20% 74%">'
            f'<div class="label">MIRA　/　{label}</div><h1>{decorate_badges(escape(name))}</h1>'
        )

        xlinks = extract_cross_links(src)
        if h2_list or xlinks:
            fast_links = ''
            if h2_list:
                fast_links = '<nav class="fast" aria-label="本章分节"><b>本章分节</b>' + ''.join(
                    f'<a href="#{hid}">{escape(short)}</a>' for hid, _, short in h2_list
                ) + '</nav>'
            data.append(f'<div class="sec-bar">{fast_links}{xlinks}</div>')

        if ENGINEERING and (key == 'c22' or is_appendix):
            cur_attr = ' aria-current="page"'
            abar = ''.join(
                f'<a href="#{ak}"{cur_attr if ak == key else ""}>{albl}</a>'
                for ak, albl in appendix_bar_items
            )
            data.append(f'<nav class="appendix-nav" aria-label="工程附表快捷切换"><b>附表速跳</b>{abar}</nav>')

        idx = 0
        fig_seq = 0
        for kind, body in item_blocks:
            if kind == 'p':
                p_html = fmt(body)
                p_cls = ''
                if any(
                    body.startswith(k)
                    for k in (
                        '**待本人决定。**',
                        '**仅为设计，未开发或联调真实模型与 MCP。**',
                        '**隔离未验证时，仅限本人私有预览。**',
                        '**已确认允许 AI 自由编写整页代码，隔离方案另行评估。**',
                    )
                ):
                    p_cls = ' class="callout callout-proposal"'
                data.append(f'<p{p_cls}>{p_html}</p>')
            elif kind in ['h2', 'h3']:
                idx += 1
                data.append(f'<{kind} id="{key}-{idx}">' + fmt(body) + f'</{kind}>')
            elif kind == 'code':
                data.append('<pre><code>' + escape(body).replace(',', ',<wbr>') + '</code></pre>')
            elif kind == 'figure':
                alt, path = body
                if path in used:
                    raise ValueError(path)
                used.append(path)
                fig_seq += 1
                svg = ET.parse(path).getroot()
                w, h = svg.get('width'), svg.get('height')
                url = './' + str(path.relative_to(BASE))
                loading = 'eager' if len(used) == 1 else 'lazy'
                num_label = f'{path.parent.name[:2]}.{path.name[:2]}'
                fig_id = f'{key}-f{fig_seq}'
                data.append(
                    f'<figure>'
                    f'<button type="button" class="fig-trigger" popovertarget="lb-{fig_id}" aria-label="点击放大查看：图 {num_label} {escape(alt)}">'
                    f'<img alt="{escape(alt)}" loading="{loading}" src="{url}" width="{w}" height="{h}"></button>'
                    f'<figcaption><span>图 {num_label}　{escape(alt)}</span>'
                    f'<span class="fig-actions"><button type="button" class="fig-btn" popovertarget="lb-{fig_id}">点击放大</button>'
                    f'<a href="{url}" target="_blank" rel="noopener">打开矢量原图 ↗</a></span></figcaption></figure>'
                    + render_lightbox(fig_id, num_label, alt, url, w, h)
                )
            elif kind == 'table':
                row_count = len(body) - 1
                tbl_parts = [
                    '<div class="table" tabindex="0" role="region" aria-label="' + escape(body[0][0]) + '"><table><colgroup>'
                ]
                for width in table_widths(src, body[0]):
                    tbl_parts.append(f'<col style="width:{width}%">')
                tbl_parts.append(
                    '</colgroup><thead><tr>' + ''.join('<th scope="col">' + fmt(s) + '</th>' for s in body[0]) + '</tr></thead><tbody>'
                )
                for row in body[1:]:
                    tbl_parts.append('<tr>' + ''.join('<td>' + format_cell(s, src, is_appendix) + '</td>' for s in row) + '</tr>')
                tbl_parts.append('</tbody></table></div>')
                tbl_html = '\n'.join(tbl_parts)
                if is_appendix and row_count >= 10:
                    data.append(
                        f'<details class="table-fold" open><summary><span>{escape(body[0][0])}明细表（共 {row_count} 行）</span></summary>{tbl_html}</details>'
                    )
                else:
                    data.append(tbl_html)
            elif kind in ('ul', 'ol'):
                data.append(f'<{kind}>' + ''.join('<li>' + fmt(t) + '</li>' for t in body) + f'</{kind}>')
            else:
                raise ValueError(kind)

        pager_links = []
        if pos > 0:
            prev_key, prev_cap = captions[pos - 1]
            pager_links.append(f'<a href="#{prev_key}">← 上一节　{escape(prev_cap)}</a>')
        pager_links.append('<a href="#top">↑ 返回顶部</a>')
        if pos < len(SOURCES) - 1:
            next_key, next_cap = captions[pos + 1]
            pager_links.append(f'<a href="#{next_key}">下一节　{escape(next_cap)} →</a>')
        data.append('<div class="pager">' + ''.join(pager_links) + '</div></article>')

    if set(used) != set(BASE.rglob('*.svg')):
        raise ValueError('存在未引用的图')
    data.append(
        f'</main></div>'
        f'<nav class="float-dock" aria-label="浮动快捷导航">'
        f'<a href="../{other_vol}/index.html" title="切换到{other_vol}">⇄ {other_vol}</a>'
        f'<a href="../index.html" title="返回系统设计总览">⌂ 总览</a>'
        f'<a href="#top" title="回到页面顶部">↑ 顶部</a></nav></body></html>'
    )
    return '\n'.join(data) + '\n'


def entrance():
    select('技术设计')
    hero_url = './技术设计/00-项目全景/01-系统全景.svg'
    hero_lb = render_lightbox('home-00', '00.01', '系统技术全景', hero_url, '1520', '1060')
    intro = """
<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Mira 系统设计</title><style>""" + CSS + """
body{background:#f7f9fc}.home{width:min(1200px,100%);padding:0 clamp(20px,5vw,62px) 84px}
.home header{padding:22px 0;gap:16px}.home .brand{display:flex}.home .switch{background:#eef1f8}.home .switch a{min-width:108px}.home .switch a:first-child{color:var(--accent)}
.home section{padding:36px 0 0}.home h1{font-size:clamp(29px,3.5vw,40px);margin:6px 0 10px}.home h2{font-size:24px;margin-bottom:6px}
.home .sub-lead{font-size:14.5px;color:var(--muted);margin:0 0 14px}
.home .lead{font-size:16px;line-height:1.95;max-width:900px;font-weight:400;margin:0 0 22px}
.links{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.links a{text-decoration:none;font-size:15px;font-weight:580;padding:8px 16px;border:1px solid #cdd5e6;background:white;border-radius:8px;line-height:1.65}
.links a:hover{border-color:#7064c2}.links a.primary{background:var(--accent);border-color:var(--accent);color:white}.links a.primary:hover{background:#4232a5}
.links a.ui-btn{background:#e3f5ee;border-color:#a8dfd0;color:#066454}.links a.ui-btn:hover{background:#d1efe4}
.home figure{margin:24px 0 0;border:1px solid var(--stroke);border-radius:12px;overflow:hidden;background:white}
.role-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px;margin:14px 0 6px}
.role-card{background:white;border:1px solid var(--stroke);border-radius:11px;padding:18px 20px;display:flex;flex-direction:column;gap:8px}
.role-card h3{font-size:16.5px;display:flex;align-items:center;justify-content:space-between;gap:8px}
.role-tag{font-size:12px;font-weight:620;padding:2px 8px;border-radius:99px;background:var(--soft);color:var(--accent)}
.role-card.ui-role .role-tag{background:#e3f5ee;color:#066454}
.role-card p{margin:0;font-size:14px;line-height:1.72;color:var(--muted)}
.role-links{display:flex;flex-wrap:wrap;gap:7px;margin-top:4px}
.role-links a{font-size:13px;font-weight:570;text-decoration:none;padding:3px 9px;border-radius:6px;background:var(--wash);border:1px solid var(--stroke);color:var(--ink)}
.role-links a:hover{border-color:var(--accent);color:var(--accent);background:white}
.status-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:14px 0 4px}
.status-card{background:white;border:1px solid var(--stroke);border-radius:11px;padding:16px 19px;font-size:14px;line-height:1.75}
.status-card.is-prop{border-left:4px solid #d97706;background:#fffdf8}
.status-card.is-base{border-left:4px solid var(--accent)}
.status-card.is-ux{border-left:4px solid #066454}
.status-card.is-bound{border-left:4px solid #64748b}
.status-card strong{display:block;font-size:15px;margin-bottom:5px}
.status-card .role-links{margin-top:8px}
.home .shortcuts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:15px;margin:14px 0 6px}.shortcuts a{display:block;background:white;min-width:0;border:1px solid var(--stroke);padding:16px 20px;border-radius:10px;text-decoration:none;font-weight:620}.shortcuts a:hover{border-color:var(--accent)}
.shortcuts span{display:block;color:var(--muted);font-size:13.5px;font-weight:400;margin-top:3px}
.xmap{background:white;border:1px solid var(--stroke);border-radius:11px;overflow-x:auto;margin-top:14px}
.xmap table{min-width:680px;font-size:14px}
.xmap th{background:#f1f4fb}
.xmap td:first-child{width:22%;font-weight:640}
.xmap a{text-decoration:none;font-weight:560}.xmap a:hover{text-decoration:underline}
.xmap .ui-link{color:#066454}
.home .book{background:white;border:1px solid var(--stroke);border-radius:11px;margin-top:14px;padding:11px 22px}.home .book a{display:grid;grid-template-columns:34px minmax(185px,1fr) 2.65fr;align-items:center;gap:10px;border-bottom:1px solid #e4e9f2;font-size:15px;text-decoration:none;padding:11px 0}.home .book a:last-child{border:0}.home .book a:hover strong{color:var(--accent);text-decoration:underline}
.book small{font-size:13.8px;color:var(--muted)}.book b{font:600 13px/1.6 ui-monospace,monospace}.home .row{display:flex;align-items:center;justify-content:space-between;gap:18px;flex-wrap:wrap}
.home .row a{font-size:14px}.home .ui{--accent:#066454}.home .ui h2{color:var(--green)}
@media(max-width:760px){.role-grid,.status-grid,.home .shortcuts{grid-template-columns:1fr;gap:10px}.home .book{padding:8px 16px}.home .book a{grid-template-columns:26px 1fr;gap:0 8px}.home small{grid-column:2}.home section{padding-top:25px}.home .links{gap:8px}.home .links a{font-size:14px;padding:7px 11px}.home header{padding:17px 0}.home .switch a{min-width:auto}.home .row{gap:10px}.home .row a{font-size:13px}}
</style></head><body id="top"><div class="read-progress" aria-hidden="true"></div><main class="home">
<header><a class="brand" href="#top"><span class="mark">M</span>Mira 系统设计</a>
<nav class="switch" aria-label="阅读分卷"><a href="./技术设计/index.html">技术设计（23 章 + 5 附表）</a><a href="./交互设计/index.html">交互设计（14 章）</a></nav></header>
<section id="tech"><div class="label">MIRA　/　系统设计总入口</div><h1>项目全景与阅读导引</h1>
<p class="lead">Vue 3 工作台将请求交给 NestJS 与 Fastify 控制进程统一管理身份、权限、任务和持久化，隔离沙箱中的 Harness 推进分步执行，任务进度通过 SSE 回到页面。本设计库包含<strong>《技术设计》</strong>与<strong>《交互设计》</strong>两卷，支持按角色路线、实现状态或跨卷主题直接进入。</p>
<div class="links"><a class="primary" href="./技术设计/index.html#tech">技术速览 →</a><a href="./技术设计/index.html">阅读技术设计</a><a class="ui-btn" href="./交互设计/index.html">阅读交互设计 →</a><a href="./交互设计/index.html#c13">5 个业务全流程 →</a><a href="./技术设计/Mira-技术设计.pdf">技术卷 PDF ↗</a><a href="./交互设计/Mira-交互设计.pdf">交互卷 PDF ↗</a></div>
<figure>
<button type="button" class="fig-trigger" popovertarget="lb-home-00" aria-label="点击放大查看：系统技术全景"><img width="1520" height="1060" alt="系统技术全景" src="./技术设计/00-项目全景/01-系统全景.svg"></button>
<figcaption><span>图 00.01　系统技术全景（从三类调用入口到控制端、隔离工作区与外部服务）</span><span class="fig-actions"><button type="button" class="fig-btn" popovertarget="lb-home-00">点击放大</button><a href="./技术设计/00-项目全景/01-系统全景.svg">打开矢量原图 ↗</a></span></figcaption></figure>""" + hero_lb + """</section>

<section id="roles"><h2>一、分角色 30 秒快速阅读路线</h2>
<p class="sub-lead">初次打开无需从头通读 37 章，按你的角色先看核心入口章节：</p>
<div class="role-grid">
<div class="role-card"><h3><span>负责人 / 决策者</span><span class="role-tag">全局边界与待拍板项</span></h3>
<p>先看系统与角色全景，再重点审阅本轮新增演进提案（个人网页、库存看板 AI 在线编辑、13 份原件分批报表）及待决策事项。</p>
<div class="role-links"><a href="./技术设计/index.html#c00">技术 00 项目全景</a><a href="./交互设计/index.html#c00">交互 00 交互全景</a><a href="./交互设计/index.html#c06">交互 06 分批原件报表</a><a href="./交互设计/index.html#c10">交互 10 个人网页提案</a><a href="./技术设计/index.html#c17">技术 17 隔离与待拍板项</a></div></div>

<div class="role-card ui-role"><h3><span>产品 / 业务运营</span><span class="role-tag">页面动线与反馈文案</span></h3>
<p>从工作台空间与离开保护开始，查看 Agent、Skills、MCP 与知识库配置体验，最后通过 5 个端到端场景串联完整闭环。</p>
<div class="role-links"><a href="./交互设计/index.html#c00">交互 00 全景</a><a href="./交互设计/index.html#c01">01 工作台与导航</a><a href="./交互设计/index.html#c02">02 Agent与Soul</a><a href="./交互设计/index.html#c06">06 对话与任务</a><a href="./交互设计/index.html#c07">07 数字员工</a><a href="./交互设计/index.html#c13">13 业务全流程</a></div></div>

<div class="role-card"><h3><span>架构 / 开发工程师</span><span class="role-tag">协议链路与代码定位</span></h3>
<p>沿一条正式消息走完 POST 入库、租约领取、沙箱 Harness 回合协议、SSE 补读与重启恢复，用工程附表反查路由、表与源码。</p>
<div class="role-links"><a href="./技术设计/index.html#tech">技术速览</a><a href="./技术设计/index.html#c01">01 工程与模块</a><a href="./技术设计/index.html#c10">10 对话与任务</a><a href="./技术设计/index.html#c11">11 运行环境</a><a href="./技术设计/index.html#c21">21 跨模块调用链</a><a href="./技术设计/index.html#c22">22 工程索引与附表</a></div></div>

<div class="role-card ui-role"><h3><span>测试 / 审核 / 运维</span><span class="role-tag">权限回执与灾备套件</span></h3>
<p>核对发布审核、任务审批与未知业务回执防重发规则，验证取证门槛与逐行核验，查看部署参数、备份恢复与 测试入口。</p>
<div class="role-links"><a href="./交互设计/index.html#c08">交互 08 审批与回执</a><a href="./技术设计/index.html#c14">技术 14 审批与回执</a><a href="./交互设计/index.html#c09">交互 09 质量核验</a><a href="./技术设计/index.html#c20">技术 20 部署与恢复</a><a href="./技术设计/index.html#a05">附表 05 测试入口</a></div></div>
</div></section>

<section id="status"><h2>二、现状实现 vs 演进设计提案</h2>
<p class="sub-lead">网页版对标题或正文中的提案与待确认标记自动附加视觉徽章，方便区分仓库现行落地基线与规划方案：</p>
<div class="status-grid">
<div class="status-card is-base"><strong>现行落地基线（默认无后缀章节）</strong>
对应当前仓库已实现并由五份代码附表索引的能力：模块化单体控制端、单机 SQLite / 中心单写 PostgreSQL（可选 Redis 与 S3）、Agent/Soul/Skills/MCP/企业单源知识库、OpenSandbox/Docker 隔离执行与独立执行节点、SSE 游标恢复、数字员工、审批回执、质量核验、预算、日志与快照恢复。企业服务提供 Java 和 NestJS 两种实现，原工作台承接登录、对话、审批与独立仓储调用。阿里云沙箱只完成本地接口模拟。
<div class="role-links"><a href="./技术设计/index.html#tech">看技术速览</a><a href="./技术设计/index.html#a02">工作台与企业服务接口</a><a href="./技术设计/index.html#a03">物理表与契约</a></div></div>

<div class="status-card is-prop"><strong>演进设计提案 <span class="badge badge-proposal">（设计提案）</span> <span class="badge badge-proposal">（拟议）</span></strong>
面向个人网页私有预览、匿名分享与空间发布，以及用 Mira AI 在云端重写已发布库存看板的架构与权限推演（文中注明“仅为设计，未开发或联调真实模型与 MCP”）；匿名分享开关、有效期、公共空间边界、审批归属与 MCP 写入等标注 <span class="badge badge-pending">（待定）</span>。
<div class="role-links"><a href="./交互设计/index.html#c10">交互 10.03–04 个人网页与看板</a><a href="./技术设计/index.html#c17">技术 17.05–06 隔离存储与并发编辑</a></div></div>

<div class="status-card is-ux"><strong>专项交互规约 <span class="badge badge-ux">（交互设计）</span></strong>
针对模型单次最多接收 12 份附件上限，设计 13 份参考原件分两批上传保存、逐份摘要可追溯核对与缺件阻断生成报表的完整用户操作与异常恢复流程。
<div class="role-links"><a href="./交互设计/index.html#c06">交互 06.03–04 分批上传与核对报表</a><a href="./交互设计/index.html#c03">交互 03 Skills 参考资料分流</a></div></div>

<div class="status-card is-bound"><strong>外部联验与规模演进边界 <span class="badge badge-pending">「未验证」</span></strong>
依赖外部制度或企业环境的用例在无对应环境时标为「未验证」；当前中心存储仍为单写入控制进程 + 独立执行节点扩展沙箱容量，企业 OIDC、RAGFlow 与真实业务回执需现场联验，更大规模多写架构或跨系统统一权限中心升级不在当前单写基线内。
<div class="role-links"><a href="./技术设计/index.html#tech-6">当前设计的三个硬边界</a><a href="./技术设计/index.html#c20">技术 20 部署与故障边界</a></div></div>
</div></section>

<section><h2>三、沿一条消息看实现</h2>
<div class="shortcuts">
<a href="./技术设计/index.html#tech-2">发送与入库 →<span>请求样例、去重、会话和任务的事务边界</span></a>
<a href="./技术设计/index.html#tech-4">沙箱与模型 →<span>Harness 交换哪些消息，谁负责访问业务系统</span></a>
<a href="./技术设计/index.html#tech-5">进度与恢复 →<span>区分 SSE 心跳、任务进度和执行权续期</span></a>
<a href="./技术设计/index.html#tech-8">从哪里读代码 →<span>从 Vue 组件到控制器、调度器和持久化</span></a>
</div></section>

<section id="mapping"><h2>四、交互设计 ↔ 技术设计 双向主题对照表</h2>
<p class="sub-lead">两卷按问题独立编号。查阅同一业务模块时，可直接从交互页面规则跳到后端协议与数据表：</p>
<div class="table xmap" tabindex="0" role="region" aria-label="双向主题对照表"><table>
<thead><tr><th>业务主题域</th><th>交互设计（用户目标、界面与异常反馈）</th><th>技术设计（进程协议、存储与源码入口）</th></tr></thead>
<tbody>
<tr><td>全景与导读</td><td><a class="ui-link" href="./交互设计/index.html#c00">00 交互全景</a></td><td><a href="./技术设计/index.html#c00">00 项目全景</a> · <a href="./技术设计/index.html#tech">技术速览</a></td></tr>
<tr><td>工作台壳层与前端架构</td><td><a class="ui-link" href="./交互设计/index.html#c01">01 工作台与导航</a></td><td><a href="./技术设计/index.html#c03">03 前端架构</a> · <a href="./技术设计/index.html#c01">01 工程与模块</a></td></tr>
<tr><td>Agent 与角色提示词</td><td><a class="ui-link" href="./交互设计/index.html#c02">02 Agent与Soul</a></td><td><a href="./技术设计/index.html#c04">04 Agent与Soul</a></td></tr>
<tr><td>Skills 技能包与文件树</td><td><a class="ui-link" href="./交互设计/index.html#c03">03 Skills文件编辑</a></td><td><a href="./技术设计/index.html#c05">05 Skills</a></td></tr>
<tr><td>MCP 工具组装与对外网关</td><td><a class="ui-link" href="./交互设计/index.html#c04">04 MCP与工具</a></td><td><a href="./技术设计/index.html#c06">06 MCP服务与工具</a> · <a href="./技术设计/index.html#c07">07 MCP网关</a></td></tr>
<tr><td>平台知识库与文档授权</td><td><a class="ui-link" href="./交互设计/index.html#c05">05 知识库与文档</a></td><td><a href="./技术设计/index.html#c08">08 知识库</a></td></tr>
<tr><td>对话、分批原件、沙箱与协作</td><td><a class="ui-link" href="./交互设计/index.html#c06">06 对话与任务</a> <span class="badge badge-ux">含分批上传</span></td><td><a href="./技术设计/index.html#c10">10 对话与任务</a> · <a href="./技术设计/index.html#c11">11 运行环境</a> · <a href="./技术设计/index.html#c12">12 协作与A2A</a></td></tr>
<tr><td>数字员工与岗位事项</td><td><a class="ui-link" href="./交互设计/index.html#c07">07 数字员工</a></td><td><a href="./技术设计/index.html#c13">13 数字员工</a></td></tr>
<tr><td>多级审批与未知业务回执</td><td><a class="ui-link" href="./交互设计/index.html#c08">08 审批与业务回执</a></td><td><a href="./技术设计/index.html#c14">14 审批与回执</a></td></tr>
<tr><td>回答质量与逐行数据核验</td><td><a class="ui-link" href="./交互设计/index.html#c09">09 回答质量与核验</a></td><td><a href="./技术设计/index.html#c15">15 回答质量与数据核验</a></td></tr>
<tr><td>资源广场与个人网页提案</td><td><a class="ui-link" href="./交互设计/index.html#c10">10 资源广场与授权</a> <span class="badge badge-proposal">含提案</span></td><td><a href="./技术设计/index.html#c16">16 资源广场与分发</a> · <a href="./技术设计/index.html#c17">17 文件与数据（05–06 拟议）</a></td></tr>
<tr><td>身份、模型、连接与运行环境</td><td><a class="ui-link" href="./交互设计/index.html#c11">11 团队与平台设置</a></td><td><a href="./技术设计/index.html#c02">02 身份与团队</a> · <a href="./技术设计/index.html#c09">09 模型与连接</a> · <a href="./技术设计/index.html#c11">11 运行环境</a></td></tr>
<tr><td>文件保留、预算、日志与恢复</td><td><a class="ui-link" href="./交互设计/index.html#c12">12 用量日志与恢复</a></td><td><a href="./技术设计/index.html#c17">17 文件与数据（01–04）</a> · <a href="./技术设计/index.html#c18">18 用量与预算</a> · <a href="./技术设计/index.html#c19">19 日志与治理</a> · <a href="./技术设计/index.html#c20">20 部署与恢复</a></td></tr>
<tr><td>端到端场景、调用链与代码索引</td><td><a class="ui-link" href="./交互设计/index.html#c13">13 业务全流程</a></td><td><a href="./技术设计/index.html#c21">21 跨模块调用链</a> · <a href="./技术设计/index.html#c22">22 工程索引</a>（<a href="./技术设计/index.html#a01">附表 01–05</a>）</td></tr>
</tbody></table></div></section>"""
    sections = []
    for idx, volume in enumerate(VOLUMES):
        select(volume)
        name = '技术' if not idx else '交互'
        sec_num = '五' if not idx else '六'
        items = []
        for file, desc in re.findall(
            r'^- \[[^\]]+\]\(([^)]+/README\.md)\)　(.+)$', (BASE / 'README.md').read_text(encoding='utf-8'), re.M
        ):
            src = BASE / file
            key = TARGETS[src]
            items.append(
                f'<a href="./{volume}/index.html#{key}"><b>{key[1:]}</b><strong>{title(src).split("　",1)[1]}</strong><small>{decorate_badges(escape(desc))}</small></a>'
            )
        if len(items) != len(list(BASE.glob('[0-9]*'))):
            raise ValueError(volume)
        variant = 'ui' if idx else 'engineering'
        sections.append(
            f'<section class="{variant}"><div class="row"><h2>{sec_num}、{volume}目录</h2><div><a href="./{volume}/index.html">阅读全文</a>　<a href="./{volume}/Mira-{volume}.pdf">打开{name}卷 PDF ↗</a></div></div><div class="book">'
            + ''.join(items)
            + '</div></section>'
        )
    dock = (
        '<nav class="float-dock" aria-label="浮动快捷导航">'
        '<a href="./技术设计/index.html">技术设计</a>'
        '<a href="./交互设计/index.html">交互设计</a>'
        '<a href="#roles">角色导读</a>'
        '<a href="#mapping">跨卷对照</a>'
        '<a href="#top">↑ 顶部</a></nav>'
    )
    return intro.strip() + '\n' + '\n'.join(sections) + '\n</main>' + dock + '</body></html>\n'


def publish(path, result):
    if '--check' in sys.argv:
        if not path.exists() or path.read_text(encoding='utf-8') != result:
            raise SystemExit(str(path) + ' 需要重新生成')
    else:
        path.write_text(result, encoding='utf-8')


if __name__ == '__main__':
    for volume in VOLUMES:
        select(volume)
        publish(BASE / 'index.html', page())
    publish(ROOT / 'index.html', entrance())
