"""Generate the engineering appendices from tracked source directories.
No database, private environment file, runtime log or historical run output is read.
"""
from collections import defaultdict
import json
from pathlib import Path
import re
import subprocess
import sys

D = Path(__file__).resolve().parents[1] / "技术设计"
ROOT = D.parents[2]
DEST = D / '22-工程索引'
HONO = ROOT / 'apps/api-hono/src'
WEB = ROOT / 'apps/web/src'
def sources(base):
    return sorted(p for p in base.rglob('*.ts') if not p.name.endswith(('.test.ts','.d.ts')))

def read(p):
    return p.read_text(encoding='utf-8')

def code(s):
    return '`'+str(s)+'`'

def link(p, label=None):
    if not p.exists():
        raise ValueError(str(p))
    return f'[{label or p.name}](../../../../{p.relative_to(ROOT).as_posix()})'

def links(files):
    return '、'.join(link(p) for p in files) or '—'

def join(words):
    return '、'.join(code(w) for w in words) or '—'

def table(header, rows):
    src=['| '+' | '.join(header)+' |','| '+' | '.join(['---']*len(header))+' |']
    for row in rows:
        if len(row)!=len(header) or any('|' in c or '\n' in c for c in row):
            raise ValueError(row)
        src.append('| '+' | '.join(row)+' |')
    return '\n'.join(src)

APPENDICES = ['01-页面与组件', '02-接口与操作', '03-数据与契约', '04-部署参数', '05-测试入口']

def save(name, parts):
    idx = APPENDICES.index(name)
    label = lambda s: '附表 ' + s.replace('-', ' ', 1)
    prev_link = f'上一节 [{label(APPENDICES[idx-1])}]({APPENDICES[idx-1]}.md)' if idx else '上一节 [22 工程索引](README.md)'
    next_link = f'下一节 [{label(APPENDICES[idx+1])}]({APPENDICES[idx+1]}.md)' if idx < len(APPENDICES) - 1 else '返回首章 [00 项目全景](../00-项目全景/README.md)'
    nav = f'[系统设计总入口](../../README.md)　/　[本卷目录](../README.md)　/　[返回工程索引](README.md)　/　{prev_link}　/　{next_link}'
    tail = f'---\n\n{prev_link}　·　[返回工程索引](README.md)　·　{next_link}'
    content='\n\n'.join(['# 附表 '+name.replace('-','　',1),nav,*parts,tail])+'\n'
    p=DEST/(name+'.md')
    if '--check' in sys.argv:
        if not p.exists() or read(p)!=content:
            raise SystemExit(f'{p.name} 需要重新生成')
    else:
        p.write_text(content,encoding='utf-8')

def pages():
    modules=WEB/'modules'
    entries=[link(WEB/'main.ts')+' 收集模块的路由声明。'+link(WEB/'router/routes.ts')+' 按权限、空间和路由参数查找页面，'+link(WEB/'App.vue')+' 管理安装探测、登录和工作台切换。',
             '## 模块与页面',
             '地址列列出模块声明的路由键。组件按所在页面和组件目录命名。']
    rows=[]
    support=[]
    for module in sorted(modules.glob('*/*')):
        if not module.is_dir():
            continue
        key=link(module,module.relative_to(modules).as_posix())
        route=module/'route.ts'
        keys=re.findall(r"\bkey:\s*'([^']+)'",read(route)) if route.exists() else []
        pages=[]
        components=[]
        for file in sorted(module.rglob('*.vue')):
            parts=file.relative_to(module).parts
            if 'components' in parts:
                name=(parts[1]+'/' if parts[0]=='pages' else '')+file.parent.name
                components.append(link(file,name))
            else:
                pages.append(link(file,'首页' if file.parent==module else file.parent.name))
        files=sources(module)
        if not (files or pages or components):
            continue
        rows.append([key,join(dict.fromkeys(keys)),'、'.join(pages) or '—','、'.join(components) or '—'])
        if files:
            support.append([key,'、'.join(link(file,file.relative_to(module).as_posix()) for file in files)])
    entries.extend([table(['业务组与模块','地址','页面','组件'],rows),
                    '## 模块声明与业务逻辑',
                    '文件名相对模块根目录。单元测试和集成用例见附表五。',table(['业务组与模块','TypeScript 文件'],support),
                    '## 应用入口、布局与公共层'])
    common=[[link(WEB,'src'),links([WEB/'main.ts',WEB/'App.vue'])]]
    for area in sorted(WEB.iterdir()):
        if area.is_dir() and area!=modules:
            files=sorted([*area.rglob('*.vue'),*area.rglob('*.css'),*sources(area)])
            if files:
                common.append([link(area),'、'.join(link(file,file.relative_to(area).as_posix()) for file in files)])
    save('01-页面与组件',entries+[table(['目录','组件与基础实现'],common)])

JAVA = ROOT/'apps/api-java/src/main/java/io/mira/platform'

def routes():
    app=HONO/'http/app.ts'
    if "app.get('/healthz'," not in read(app):
        raise ValueError('请核对 Hono 存活检查路径')
    common=[
        ('辨认安装',['GET /api/v1/profile']),
        ('查询当前主体',['POST /api/v1/session']),
        ('保存与删除草稿',['POST /api/action']),
        ('试跑与确认完整回答',['POST /api/run','POST /api/v1/agents/trialReceipt']),
        ('受理与进度回读',['POST /api/jobs','GET /api/jobs/:job/events']),
        ('已装领域动作',['POST /api/v1/:domain/:operation']),
    ]
    paths=[item.split()[1] for _,entries in common for item in entries if ':' not in item]
    for source in [JAVA/'http/ControlServer.java', HONO/'http/platform.ts']:
        text=read(source)
        for route in paths:
            if not any(mark+route+mark in text for mark in ["'",'"']):
                raise ValueError(f'请核对 {source.name} 的 {route}')
    save('02-接口与操作',[
        '## DB03 两个独立入口',
        'Java 使用 '+link(JAVA/'http/ControlServer.java')+' 和 '+link(JAVA/'http/BusinessModules.java')+' 注册当前安装的操作。Hono 的 '+link(app)+' 在无安装配置时只注册 '+code('GET /healthz')+'。配置完整后由 '+link(HONO/'bootstrap/platform.ts')+' 独立装配 '+link(HONO/'http/platform.ts')+'，两端都从本端控制库核对权限。下表只列共同工作台路径，安装条件和已开放的动作须同时核对领域注册与当前授权。',
        table(['工作台动作','两端共同路径'],[[label,join(entries)] for label,entries in common]),
        '应用操作按安装范围注册。先在 '+link(ROOT/'spec/control/capabilities.json')+' 核对依赖，再按上表定位所选后端的请求入口。'
    ])


def schema():
    db03=ROOT/'spec/control'
    dependencies=json.loads(read(db03/'capabilities.json'))
    domains=defaultdict(list)
    for item in json.loads(read(db03/'manifest.json'))['files']:
        path=db03/item['name']
        domains[path.parent.name].append(path)
    if set(dependencies)!=domains.keys()-{'core'}:raise ValueError('能力依赖图与迁移清单不一致')
    def prerequisites(name):
        if name=='core':return '必装'
        rule=dependencies[name]
        if 'anyOf' in rule:return '至少一项 · '+join(rule['anyOf'])
        return join(rule['allOf']) or '无'
    stores=[]
    for name in domains:
        matches=list(JAVA.glob('*/'+name.capitalize()+'Store.java'))
        if len(matches)!=1:raise ValueError('请核对仓储归属 '+name)
        store=matches[0]
        owner=store.parent.name
        adapter=HONO/'modules'/owner/'store.generated.ts'
        if 'export class '+store.stem+' {' not in read(adapter):raise ValueError('双端仓储归属不一致 '+name)
        stores.append([code(name),link(store,owner+'/'+store.name),link(adapter,owner+'/'+adapter.name)])
    parts=['## DB03 有序迁移与命名语句',
           '两端按 '+link(db03/'capabilities.json')+' 校验显式启用的能力，按 '+link(db03/'manifest.json')+' 的登记顺序执行迁移。核心库随安装建立。除标有“至少一项”的组合外，直接前置项均须启用。启动、重开及见证要求见 '+link(db03/'db03.md')+'。',
           '每域以 '+code('queries.json')+' 表达查询与命令，由 '+link(ROOT/'tools/database/db03-manifest.mjs')+' 复核两端仓储和生成的语句。安装维护与业务访问的划分见 '+link(ROOT/'docs/tasks/evidence/db03/操作清单.csv')+'。',
           table(['领域','直接前置','查询对象','按清单排序的脚本'],[
               [code(name),prerequisites(name),
                link(db03/'domains'/name/'queries.json'),links(files)] for name,files in domains.items()]),
           '## 控制面领域仓储',
           '按'+link(ROOT/'tools/database/db03-domains.ts','领域映射')+'生成同模块私有仓储。多个安装单元可以归同一模块，各自的启用条件和迁移顺序保持独立。跨域服务见 '+link(JAVA/'http/BusinessModules.java')+' 与 '+link(HONO/'bootstrap/platform.ts')+'。查询只能经领域仓储使用本端的绑定接口。',
           table(['安装单元','Java · 相对 io/mira/platform/','Hono · 相对 src/modules/'],stores)]
    for path,label in [('packages/contracts','TypeScript 消息与校验'),('packages/skills','Skill 文件与依赖'),('packages/server','Node 服务基础代码'),('apps/executor/src/runner','执行器与调度')]:
        base=ROOT/path
        if path.startswith('packages/'):
            base=base/'src'
        entries=[]
        for p in sources(base):
            exports=re.findall(r'^export (?:declare )?(?:async )?(?:abstract )?(?:type|interface|class|const|function\*?|enum) (\w+)',read(p),re.M)
            if not exports:
                entries.append([link(p,str(p.relative_to(base))),'查看文件内的重导出和依赖'])
            for start in range(0,len(exports),9):
                entries.append([link(p,str(p.relative_to(base))),join(exports[start:start+9])])
        parts.extend(['## '+label,'目录 '+code(str(base.relative_to(ROOT)))+' 下直接命名导出的类型、常量、函数与类。重复文件名表示接续上一行。',table(['文件','命名声明'],entries)])
    save('03-数据与契约',parts)

ENV = """MIRA_HONO_PORT|Hono 回环端口，默认 4311
MIRA_ACCESS_HOME|授权联验私有目录，其下使用 java 子目录
MIRA_AUTH_PORT|初始化端口基数，Java 工作台端口为该值加 10
MIRA_INVENTORY_ROOT|独立仓储工程目录
MIRA_STOCK_PROFILE|仓储授权模式
MIRA_REMOTE_STOCK_MCP|是否使用独立库存 MCP 服务
MIRA_WAREHOUSE_NOTIFY|初始化时启用仓储事件通知
MIRA_DEPLOYMENT_KEY|安装密钥，由私有配置提供
MIRA_PLATFORM_ROOT|企业服务查找契约与迁移的仓库根目录
MIRA_PLATFORM_CONFIG|DB03 安装、租户、能力及密钥引用配置
MIRA_PLATFORM_DB|企业控制库文件，每个安装独立写入
MIRA_PLATFORM_PORT|Java 企业服务回环端口
MIRA_CATALOG_METRICS|仅演练模式启用目录测量输出
MIRA_OIDC_KEY|本地身份联验使用的客户端密钥引用
MIRA_IDENTITY_EVENTS_KEY|本地身份事件投递的核验密钥引用
MIRA_DB03_GATEWAY_CONFIG|独立网关的受信安装配置文件路径
MIRA_GATEWAY_PORT|独立网关监听端口
MIRA_TEST_REMINDER|本机企业提醒回环使用的演练凭据名前缀
MIRA_DB03_WITNESS_DB|DB03 同安装的独立见证库
MIRA_DB03_GUARD_KEY|保全和备份证明的独立核验材料
MIRA_DB03_JOURNAL_KEY|DB03 恢复变更日志密钥，与控制库密钥分开
MIRA_DB03_INSTALLATION|离线恢复核验的原安装标识
MIRA_DB03_BACKEND|离线恢复的原后端类型
MIRA_DB03_OPERATOR|恢复操作员标识
MIRA_DB03_CONFIRM_REHEARSAL|确认当前环境仅用于隔离演练
MIRA_DB03_|恢复工具密钥变量前缀，按控制、日志、备份、审批四种用途分别提供
MIRA_DB03_REHEARSAL_|按 E1 至 E4 分项指定的本机演练范围摘要，后缀含组合编号与 _SCOPE
MIRA_SANDBOX|启用及选择隔离模式
MIRA_SANDBOX_LIMIT|并行沙箱上限
MIRA_WARM_MIN|预热池下限
MIRA_WARM_MAX|预热池上限
MIRA_WORKER_NAME|单个执行节点名
MIRA_WORKER_KEY|执行节点与控制端的认证配置
MIRA_WORKER_PORT|执行节点监听端口
MIRA_WORKER_DIR|执行节点独立运行目录
MIRA_DOCKER_HOST|隔离服务使用的容器引擎
MIRA_REQUIRE_LOGIN|登录限制开启时拒绝本机文字执行
MIRA_ORIGIN|设置外部入口时拒绝本机文字执行
MIRA_DIST|覆盖网页构建目录
MIRA_ACCEPTANCE_BUILD|验证过程选用的构建产物
MIRA_ACCEPTANCE_ID|单次验证的内部标识
MIRA_TEST_DB03_BACKEND|对照测试指定的独立后端
MIRA_TEST_DB03_GROUP|对照测试组名
MIRA_TEST_DB03_RUN|对照测试运行标识"""
def parameters():
    names=dict(x.split('|') for x in ENV.splitlines())
    mentions=defaultdict(set)
    files=[*(ROOT/'tools').rglob('*.mjs'),*JAVA.rglob('*.java')]
    for base in [*sorted((ROOT/'apps').glob('*/src')),*sorted((ROOT/'packages').glob('*/src')),ROOT/'tools']:
        files.extend(sources(base))
    for p in files:
        for key in re.findall(r'\b((?:MIRA_|RESPONSES_)[A-Z0-9_]+)\b|\bprocess\.env\.(PORT)\b',read(p)):
            # These are startup log markers, not configuration.
            if key[0] not in {'MIRA_PLATFORM_START_FAILED','MIRA_PLATFORM_READY','MIRA_PLATFORM_CLOSE_FAILED','MIRA_PLATFORM_TICK_UNAVAILABLE','MIRA_HONO_LISTENING'}:
                mentions[key[0] or key[1]].add(p)
    example=ROOT/'.env.example'
    prescribed=set(re.findall(r'^#?\s*([A-Z][A-Z0-9_]+)=',read(example),re.M))
    missing=(set(mentions)|prescribed)-names.keys()
    if missing:raise ValueError(missing)
    parts=['参考 '+link(example)+' 了解公开样例。此处只列配置名、用途和直接提及它的源码文件。文件中可能执行读取、校验、清理或转发。自定义引用名由部署指定。前缀条目需要补全后缀。不会读取本机实际配置。']
    groups={'MIRA_HONO_PORT': '服务入口与安装', 'MIRA_DB03_INSTALLATION': '离线恢复', 'MIRA_SANDBOX': '执行环境', 'MIRA_DIST': '构建与验收'}
    rows=[]
    for key,desc in names.items():
        if key in groups:
            if rows:parts.append(table(['配置名','用途','涉及文件'],rows))
            rows=[]
            parts.append('## '+groups[key])
        refs=sorted(mentions[key])
        if not refs and key not in prescribed:raise ValueError(key)
        rows.append([code(key),desc,links(refs) if refs else link(example)])
    parts.append(table(['配置名','用途','涉及文件'],rows))
    save('04-部署参数',parts)


def tests():
    raw=subprocess.check_output(['node','tools/verify/run-tests.ts','list'],cwd=ROOT,text=True)
    sets=defaultdict(list)
    for line in raw.splitlines():
        head=re.fullmatch(r'([\w-]+) \((\d+)\)',line)
        if head:
            name=head.group(1)
        elif line.strip():
            sets[name].append(line.strip())
    unique={p for paths in sets.values() for p in paths}
    found={str(p.relative_to(ROOT)) for base in [ROOT/'apps',ROOT/'packages',ROOT/'tests'] for p in base.rglob('*.ts') if not any(s.startswith('.') or s in ('dist','node_modules','coverage','reports','fixtures','mocks','helpers') for s in p.relative_to(ROOT).parts) and re.search(r'\.(?:e2e|integration|test)\.ts$',p.name)}
    if unique!=found:raise ValueError(unique ^ found)
    rows=[
        ['npm test','应用、共享包、架构、跨包契约、回环集成','常规开发环境'],
        ['npm run platform:verify','安装、归档、独立协议和 Java、Hono 两端 DB03 对照，含知识库与阿里云回环','Node.js 24、JDK 21、Maven 3.9、独立仓储工程、回环服务'],
        ['npm run test:matching','冻结样本、双端两档独立安装、回放及目录压力','Java 包、Hono 构建、本地网关和空白验收目录'],
        ['npm run test:integration','回环和跨进程交互','允许本机子进程及监听'],
        ['npm run test:local','本机模型','本地推理文件及运行依赖'],
        ['npm run test:isolated','节点接管、工作区隔离和回收','容器引擎与执行镜像'],
        ['npm run test:stack','验收中断与资源回收','容器引擎与 Redis 镜像'],
        ['npm run test:hono','Hono 存活检查、无配置拒绝和 DB03 模块测试','Node.js 24'],
        ['npm run authorization:verify','独立授权与仓储，Java、Hono 各跑 DB03 授权用例','JDK 21、Maven 3.9、独立仓储工程'],
        ['npm run verify','常规、本机推理、节点隔离与资源回收','本机模型、容器引擎与执行镜像'],
    ]
    parts=['以 '+link(ROOT/'tools/verify/test-suites.ts')+' 定义的归属和 '+link(ROOT/'tools/verify/run-tests.ts')+' 的发现结果为准。各套件合计覆盖 '+str(len(unique))+' 个 TypeScript 测试文件。平台命令另核两端独立启动、恢复和同组样本。单列的 Node.js 和 Java 专项文件不计入上述数量。下表描述的是选择范围，与执行结果无关。',
       '## 组合命令',table(['命令','选择范围','环境条件'],[[code(c),s,d] for c,s,d in rows]),
       '各工作区和专项套件还可用 '+code('npm run test:名称')+' 单独执行。例如 '+code('npm run test:web')+'、'+code('npm run test:hono')+'、'+code('npm run test:architecture')+'。完整名称见 '+link(ROOT/'package.json')+'。']
    groups=defaultdict(list)
    for file in sorted(unique):
        major=file.split('/')
        owner=major[1] if major[0]!='tests' else 'tests/'+major[1]
        groups[owner].append(file)
    for owner,files in groups.items():
        root=Path(files[0]).parts[:2]
        directory=ROOT.joinpath(*root)
        cases=defaultdict(list)
        for file in files:
            path=ROOT/file
            cases[str(path.parent.relative_to(directory))].append(path)
        parts.append('## '+str(directory.relative_to(ROOT)))
        parts.append(table(['相对目录','测试文件'],[[code(k),links(v)] for k,v in cases.items()]))
    platform_tests = [
        ('独立授权与网关',ROOT/'tests/authorization','*.test.mjs'),
        ('平台与节点',ROOT/'tests/platform','*.test.mjs'),
        ('工作台和企业服务',ROOT/'tests/platform-ui','*.test.mjs'),
        ('Java 产品包和安装',ROOT/'apps/api-java/src/test/java','*Test.java'),
    ]
    parts += ['## 企业服务与工作台专项',
        table(['范围','测试文件'],[[label,links(sorted(folder.rglob(pattern)))] for label,folder,pattern in platform_tests])]
    save('05-测试入口',parts)

if __name__=='__main__':
    pages()
    routes()
    schema()
    parameters()
    tests()
