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
API = ROOT / 'apps/api/src'
WEB = ROOT / 'apps/web/src'
OWNERS = {
    'actions':'团队变更', 'agents':'Agent', 'authoring':'AI 起草', 'billing':'用量与预算',
    'catalog':'资源与 Soul', 'connections':'连接目录', 'execution':'运行环境', 'files':'文件',
    'gateway':'网关', 'governance':'治理', 'home':'首页', 'identity':'身份', 'inbox':'待办与通知',
    'jobs':'任务', 'knowledge':'知识库', 'logs':'日志与记录', 'mcp':'MCP 服务', 'models':'模型',
    'operations':'业务动作', 'platform':'平台与环境', 'quality':'质量与审批', 'recovery':'恢复',
    'retention':'保留策略', 'runtime':'实际执行', 'sessions':'会话与登录', 'skills':'Skills',
    'staff':'数字员工', 'tasks':'任务', 'teams':'团队', 'tenant-knowledge':'企业服务', 'verification':'数据核验', 'workroom':'对话',
}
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
    shell=WEB/'app/App.vue'
    routes=re.findall(r"\bpage === '([a-zA-Z-]+)'",read(shell))
    entries=['主要挂载点在 '+link(shell)+'。按地址中的页面名检索，再看编辑权限、部署管理员标记和当前团队。弹层与独立使用页面可能共用组件。这里列出页面分支中的常量以及各目录直接维护的 Vue 文件。',
        '## 页面分支',
        '在壳组件中直接比较的页面名有 '+join(dict.fromkeys(routes))+'。编辑器、登录及其他特殊入口还需查看 '+link(WEB/'app/studio.ts')+' 和 '+link(WEB/'app/Overlays.vue')+'。',
        '## 业务功能']
    rows=[]
    support=[]
    for group in sorted((WEB/'features').iterdir()):
        if not group.is_dir():
            continue
        vue=sorted(group.rglob('*.vue'))
        direct=[p for p in vue if 'pages' in p.relative_to(group).parts]
        key=OWNERS[group.name]+' '+link(group)
        rows.append([key,links(direct),links(p for p in vue if p not in direct)])
        if sources(group):
            support.append([key,links(sources(group))])
    entries.extend([table(['功能目录','页面文件','交互组件'],rows),
                    '## 状态、校验和格式化',
                    '在同一个功能目录下，组件之外的 TypeScript 文件负责取数、状态变化、选择、转换和展示。单元用例单列在附表五。',table(['功能目录','TypeScript 文件'],support),
                    '## 页面壳与公共层'])
    common=[]
    for area in [WEB/'app', *sorted((WEB/'shared').iterdir())]:
        if area.is_dir():
            common.append([link(area,str(area.relative_to(WEB))),links(sorted([*area.rglob('*.vue'),*area.rglob('*.css'),*sources(area)]))])
    save('01-页面与组件',entries+[table(['目录','组件与基础实现'],common)])

PURPOSE = {
    'action':'团队配置、Agent、Soul、Skill、MCP、配额等变更',
    'run':'草稿试跑与直接对话，按 Accept 返回',
    'jobs':'正式任务与会话操作','jobs/:team/:job/events':'指定任务的事件流',
    'events/:team/:staff/:event':'数字员工事件入口','mcp/*':'MCP 协议分派',
    'a2a/:team/:agent/.well-known/agent-card.json':'Agent 能力卡',
    'a2a/:team/:agent':'远端 Agent 协作','cards':'协作卡片操作',
    'architecture/*':'系统设计、图与打印版','*':'静态资源和页面入口',
    'oidc/callback':'企业登录回调','oidc':'发起企业登录','login':'登录','register':'注册',
    'start':'启动与恢复登录状态','sync':'同步变化','state':'获取当前工作区视图',
    'password':'密码管理','revoke':'撤销会话','profile':'个人资料','logout':'退出登录',
    'mcpAccess':'MCP 版本的应用授权','gateway':'网关联调与管理',
    'retention':'数据保留与清理','business':'业务目标、授权与操作回执','quality':'回答质量与验证',
    'recovery':'恢复准备、演练与交接','connections':'连接登记与检查','egress':'数据外发规则',
    'inbox':'待办、处理与交接','notify':'通知配置和送达','platform':'平台管理、环境检查',
    'enterprise':'企业知识库、目录同步与当前团队授权',
    'verification':'结构化数据校验','environments':'执行环境管理',
    'exportPolicy':'导出范围','incident':'事件调查与保留','impact':'影响与复核',
    'catalog':'资源广场与安装','policyDoc':'制度资料的核对与授权','knowledge':'知识库、来源、文档、检索',
    'billing':'用量账目与额度','metrics':'统计指标','files/upload':'原始上传流','files/discard':'放弃上传',
    'files/original':'取回原件','files/export':'交付文件导出','staff':'数字员工、岗位、记忆、计划与事项',
    'import':'导入技能包','skillDrafts':'私有草稿','skillFiles':'版本文件与授权','skillDistribution':'分发与安装',
    'authoring':'辅助起草','logs':'日志、检索、归档','records':'执行与变更记录',
}
PLATFORM = API/'http/tenant-platform.ts'
JAVA = ROOT/'apps/api-java/src/main/java/io/mira/platform/Main.java'

def platform_routes():
    # The v1 service has a separate listener. One array combines literal paths
    # and the keys of its typed handler map. Fail closed on new declarations.
    nest, java = read(PLATFORM), read(JAVA)
    routes = re.findall(r"@Post\(\[(.*?)\]\)",nest,re.S)
    handlers = re.findall(r"handlers:\s*\{([^}]+)\}",nest)
    groups = re.findall(r'"/api/v1/\(([a-z|]+)\)/\[\^/\]\+"',java)
    if (len(routes)!=1 or len(handlers)!=1 or len(groups)!=1
        or len(re.findall(r'@(Get|Post|Patch|Delete|Put|All|ApiPost)\(',nest)) != 1
        or 'getRequestMethod().equals("POST")' not in java
        or 'path.equals("/api/v1/session")' not in java):
        raise ValueError('请检查企业服务路由提取规则')
    keys = re.findall(r'^\s*(\w+):\s*\w+Service\s*$',handlers[0],re.M)
    paths=[]
    for line in routes[0].strip().splitlines():
        line=line.strip().removesuffix(',')
        if line == "...Object.keys(handlers).map((name) => '/api/v1/' + name + '/:operation')":
            paths.extend('/api/v1/'+k+'/:operation' for k in keys)
        elif re.fullmatch(r"'/api/v1/[a-z]+(?:/:operation)?'",line):
            paths.append(line[1:-1])
        else:
            raise ValueError('未识别的企业接口 '+line)
    other=['/api/v1/session']+['/api/v1/'+k+'/:operation' for k in groups[0].split('|')]
    if sorted(paths)!=sorted(other) or len(set(paths))!=len(paths):
        raise ValueError('两端的企业服务路由不一致 '+str(set(paths)^set(other)))
    areas={'session':'核对当前身份','knowledge':'知识库接入、检索、文档和引用',
           'directory':'受信目录快照、预览与同步','environments':'环境与 Agent 版本',
           'conversations':'会话、任务与回答','approvals':'执行前审批和决定',
           'runtime':'节点领取、工作区和结果登记'}
    return ['## 独立企业服务',
        '以下 POST 路径单列。生成时比对 '+link(PLATFORM,'NestJS')+' 与 '+link(JAVA,'Java')+' 的路由范围。会话、成员与节点凭据按调用核验。具体操作和权限由对应模块决定，业务结果仍需运行双端用例。',
        table(['POST 路径','业务范围'],[[code(p),areas[p.split('/')[3]]] for p in sorted(paths)])]

def routes():
    rows=[]
    operations=[]
    expected=0
    labels={'entry':'入口','oidc':'登录回调','machine':'机器协议','agent':'A2A','card':'能力卡',
        'assets':'资源','events':'任务事件','architecture':'部署管理员','upload':'成员上传','member':'成员'}
    for p in sources(API):
        text=read(p)
        if p == PLATFORM or '@Controller(' not in text:
            continue
        prefix=re.findall(r"@Controller\((?:'([^']*)')?\)",text)
        if len(prefix)!=1: raise ValueError(p)
        regs=list(re.finditer(r"@(Get|All|ApiPost)\((.+?)\)\s*(?:@AccessMode\('([^']+)'\)\s*)?(?:async )?(\w+)\(",text))
        expected+=len(re.findall(r"@(Get|Post|Patch|Delete|Put|All|ApiPost)\(",text))
        for m in regs:
            kind, raw, mode, handler=m.groups()
            access=re.search(r"access: '(\w+)'",raw)
            flag=labels[mode or (access.group(1) if access else 'member')]
            if 'impact: true' in raw: flag+=' · 影响确认'
            method={'Get':'GET','All':'ALL','ApiPost':'POST'}[kind]
            for suffix in re.findall(r"'([^']+)'",raw.split('{',1)[0]):
                path='/'+('/'.join([prefix[0],suffix])).lstrip('/')
                key=path.removeprefix('/api/').lstrip('/')
                rows.append([method+' '+code(path),flag,PURPOSE[key],link(p)+' · '+code(handler)])
        expected-=len(regs)
    if expected or len({r[0] for r in rows})!=len(rows): raise ValueError('请检查路由提取规则')
    for area in sorted((API/'modules').iterdir()):
        if not area.is_dir():continue
        for p in sources(area):
            matches=re.findall(r"\bop\s*(?:===|!==)\s*'([A-Za-z][\w.-]*)'",read(p))
            if matches:
                operations.append([OWNERS[area.name],link(p),join(sorted(set(matches)))])
    save('02-接口与操作',[
        '从 '+link(API/'http/routes.ts')+' 看装饰器，从 '+link(API/'http/boundary.ts')+' 看实际访问检查。下表展开数组声明，共 '+str(len(rows))+' 条方法与路径组合。ALL 仍由对应处理器约束方法。成员入口还需要满足实际模块的角色、对象与状态条件。',
        '## 路径与处理函数',table(['方法与路径','请求路径分类','用途','控制器与方法'],sorted(rows,key=lambda r:r[0].split(' ')[1])),
        *platform_routes(),
        '## 模块内的操作名',
        '下表定位服务端与 op 直接比较的字符串，包含相等、排除和分支检查。同名操作必须结合上表路径和所在模块阅读。动态分派、集合判断和协议方法不在这一摘录内，不能把它当作可调用动作的白名单。',
        table(['模块','实现','比较的操作名'],operations)])


def columns(sql, offset):
    level=1
    start=offset
    for n in range(offset,len(sql)):
        c=sql[n]
        if c=='(':level+=1
        if c==')':level-=1
        if (level==1 and c==',') or not level:
            yield ' '.join(sql[start:n].split())
            if not level: return
            start=n+1
    raise ValueError('未找到建表语句结尾')

def schema():
    inventory=API/'infrastructure/storage/tables.ts'
    names=set(re.findall(r"'(\w+)'",read(inventory)))
    rows=[]
    for p in sources(API):
        text=read(p)
        for m in re.finditer(r"CREATE (?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?(\w+)\s*(?:USING fts5)?\s*\(",text,re.I):
            k=m.group(1)
            if k=='recoveryUpgradeProbe': continue
            role='业务投影' if k in names else ('检索索引' if k=='passages' else '中心存储')
            statements=list(columns(text,m.end()))
            items=[]
            for v in statements:
                if v.startswith(('PRIMARY ','CONSTRAINT ','UNIQUE','FOREIGN ','CHECK','tokenize=')):continue
                items.append(v.split()[0])
            pk=next((v for v in statements if v.startswith('PRIMARY KEY')),None)
            keys=pk.partition('(')[2].split(')')[0].replace(' ','').split(',') if pk else [v.split()[0] for v in statements if 'PRIMARY KEY' in v]
            rows.append([code(k)+' · '+role,join(items),join(keys),link(p)])
            names.discard(k)
    if names:raise ValueError(names)
    parts=['列名来自各模块的初始建表语句，主键一列只包含显式主键。完整约束、唯一索引、触发器及后续升级请打开对应文件。业务投影范围由 '+link(inventory)+' 维护。中心模式由 PostgreSQL 保存业务投影及安装信息，检索索引可重建。编码在 body 等列中的属性继续看共享类型和各模块的读写转换。',
           '## 物理表与投影',table(['表与用途','初始列','显式主键','定义'],sorted(rows))]
    for key,label in [('contracts','跨应用契约'),('domain','共享领域类型与计算'),('runner','执行器与调度')]:
        base=ROOT/'packages'/key/'src'
        entries=[]
        for p in sources(base):
            exports=re.findall(r'^export (?:declare )?(?:async )?(?:abstract )?(?:type|interface|class|const|function\*?|enum) (\w+)',read(p),re.M)
            if not exports:
                entries.append([link(p,str(p.relative_to(base))),'查看文件内的重导出和依赖'])
            for start in range(0,len(exports),9):
                entries.append([link(p,str(p.relative_to(base))),join(exports[start:start+9])])
        parts.extend(['## '+label,'目录 '+code(str(base.relative_to(ROOT)))+' 下直接命名导出的类型、常量、函数与类。重复文件名表示接续上一行。',table(['文件','命名声明'],entries)])
    save('03-数据与契约',parts)

ENV = """PORT|HTTP 监听端口
MIRA_DATA_DIR|本地运行数据和默认模型所在目录
MIRA_MODEL_FILE|指定本机推理模型
MIRA_BACKUP_DIR|本地备份目的目录
MIRA_RECOVERY_LEDGER_DIR|恢复记录所在目录
MIRA_STUDIO_PLATFORM|工作台与企业服务的账号、团队和凭据映射文件
MIRA_PLATFORM_ROOT|企业服务查找契约与迁移的仓库根目录
MIRA_PLATFORM_CONFIG|企业服务的身份、数据集与来源授权配置
MIRA_PLATFORM_DB|企业控制库文件，每个安装独立写入
MIRA_PLATFORM_PORT|企业服务回环端口
MIRA_KB_PACKAGES|本次安装开放的企业知识库产品包
MIRA_DIRECTORY_ROOT|企业组织快照的受信根目录
MIRA_ENVIRONMENTS_CONFIG|环境组合的部署证明
MIRA_BACKEND_BUILD|当前部署构建标识，用于核对组合证明
MIRA_RUNTIME_CONFIG|受控执行节点和工作区的运行配置
MIRA_APPROVAL_POLICY|企业服务的审批规则配置
MIRA_SANDBOX|启用及选择隔离模式
MIRA_SANDBOX_LIMIT|并行沙箱上限
MIRA_WARM_MIN|预热池下限
MIRA_WARM_MAX|预热池上限
MIRA_WORKERS|独立节点目录和连接信息
MIRA_WORKER_IMAGE|执行镜像标识
MIRA_WORKER_NAME|单个执行节点名
MIRA_WORKER_KEY|执行节点与控制端的认证配置
MIRA_WORKER_PORT|执行节点监听端口
MIRA_WORKER_DIR|执行节点独立运行目录
MIRA_NOTICE_TERMINAL|任务终态通知开关
MIRA_NOTICE_DIRECTORY|通知收件人与目录
MIRA_NOTICE_URL|投递服务地址
MIRA_NOTICE_KEY|通知投递认证
MIRA_RUN_TIMEOUT_MS|单次执行的时间上限，毫秒
MIRA_DOCKER_HOST|隔离服务使用的容器引擎
MIRA_REQUIRE_LOGIN|要求登录的部署模式
MIRA_ORIGIN|平台对外入口及同源校验基准
MIRA_TRUST_PROXY_IP|本地代理转发来源地址的处理开关
MIRA_MAX_RSS_MB|进程内存压力阈值，MB
MIRA_SESSION_HOURS|会话有效时间，小时
MIRA_OPERATORS|部署管理员名单
MIRA_MASTER_KEY|保护持久配置所用的主密钥
MIRA_OIDC_ISSUER|企业身份提供方
MIRA_OIDC_CLIENT_ID|登录应用标识
MIRA_OIDC_CLIENT_SECRET|登录应用认证配置
MIRA_KEYCLOAK_ROUTES|企业身份交换路由
MIRA_A2A_AUDIENCE|协作凭据的预期受众
MIRA_A2A_CALLERS|获准的远端协作方
MIRA_A2A_TRACING|跨服务跟踪选项
MIRA_BROKER_URL|业务身份代理地址
MIRA_BROKER_KEY|代理访问认证
MIRA_BROKER_ROUTES|身份代理的交换规则
MIRA_BROKER_TARGETS|允许交换的目标
MIRA_BROKER_APPROVAL_TARGETS|可在已固定地址的个人写操作换票时接收复核人和输入摘要的目标，默认关闭
MIRA_BROKER_ALLOW_LOCAL|本地身份使用代理的开关
MIRA_BROKER_ALLOW_EMPLOYEES|数字员工使用代理的开关
MIRA_DELEGATION_KEY|委托声明的认证配置
MIRA_DELEGATION_URL|委托服务地址
RESPONSES_BASE_URL|外部模型接口根地址
RESPONSES_MODEL|外部模型标识
RESPONSES_API_KEY|外部模型调用认证
RESPONSES_TEAMS|可用团队范围
MIRA_MCP|接入的上游 MCP 服务配置
MANUAL_TOKEN|示例上游服务中 tokenEnv 所引用的自定义名称
MIRA_MCP_APPLICATIONS|对外服务的应用、身份、工具与业务目标目录
MIRA_MCP_ISSUER_KEY_|按配置添加后缀的签发方认证变量前缀
MIRA_GATEWAY_MODE|网关联调模式选项
MIRA_GATEWAY_TRUST|网关联调信任关系
MIRA_GATEWAY_SECRET_|按目标配置的网关联调变量前缀
MIRA_STORAGE_ID|中心存储和队列的部署标识
MIRA_PG_HOST|PostgreSQL 地址
MIRA_PG_PORT|PostgreSQL 端口
MIRA_PG_DATABASE|PostgreSQL 库名
MIRA_PG_USER|PostgreSQL 账号
MIRA_PG_PASSWORD|PostgreSQL 账号认证
MIRA_S3_URL|对象存储服务地址
MIRA_S3_REGION|对象存储区域
MIRA_S3_BUCKET|对象存储桶
MIRA_S3_ACCESS|对象存储访问标识
MIRA_S3_SECRET|对象存储访问认证
MIRA_REDIS_HOST|队列后端地址
MIRA_REDIS_PORT|队列后端端口
MIRA_REDIS_USER|队列后端账号
MIRA_REDIS_PASSWORD|队列后端认证
MIRA_BAO_URL|OpenBao 连接地址
MIRA_BAO_PATH|OpenBao 中的配置路径
MIRA_BAO_TOKEN|OpenBao 认证变量的处理边界
MIRA_BAO_TOKEN_FILE|OpenBao 只读令牌文件的路径
MIRA_OTLP_URL|跟踪数据接收地址
MIRA_OTLP_TOKEN|跟踪数据投递认证
MIRA_LANGFUSE_URL|Langfuse 接收地址
MIRA_LANGFUSE_PUBLIC|Langfuse 项目标识
MIRA_LANGFUSE_SECRET|Langfuse 项目认证
MIRA_DIST|覆盖网页构建目录
MIRA_ACCEPTANCE_BUILD|验证过程选用的构建产物
MIRA_ACCEPTANCE_ID|单次验证的内部标识
MIRA_TEST_SANDBOX|测试过程中的隔离配置"""
def parameters():
    names=dict(x.split('|') for x in ENV.splitlines())
    mentions=defaultdict(set)
    for base in [API,ROOT/'apps/executor/src',ROOT/'packages/runner/src',ROOT/'packages/domain/src',ROOT/'scripts']:
        for p in sources(base):
            for key in re.findall(r'\b((?:MIRA_|RESPONSES_)[A-Z0-9_]+)\b|\bprocess\.env\.(PORT)\b',read(p)):
                # These two are startup log markers, not configuration.
                if key[0] not in {'MIRA_PLATFORM_START_FAILED','MIRA_PLATFORM_READY'}:
                    mentions[key[0] or key[1]].add(p)
    example=ROOT/'.env.example'
    prescribed=set(re.findall(r'^#?\s*([A-Z][A-Z0-9_]+)=',read(example),re.M))
    missing=(set(mentions)|prescribed)-names.keys()-{'MIRA_REDIS_','MIRA_PG_','MIRA_S3_'}
    if missing:raise ValueError(missing)
    parts=['参考 '+link(example)+' 了解公开样例。此处只列配置名、用途和直接提及它的源码文件。文件中可能执行读取、校验、清理或转发。自定义引用名由部署指定。前缀条目需要补全后缀。不会读取本机实际配置。']
    groups={'PORT':'入口、模型文件与运行目录','MIRA_STUDIO_PLATFORM':'工作台与企业服务','MIRA_SANDBOX':'执行环境与通知','MIRA_REQUIRE_LOGIN':'会话和企业身份','MIRA_A2A_AUDIENCE':'远端协作与业务身份','RESPONSES_BASE_URL':'模型与 MCP','MIRA_STORAGE_ID':'中心部署','MIRA_OTLP_URL':'观测','MIRA_DIST':'构建与测试内部变量'}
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
    raw=subprocess.check_output(['node','scripts/run-tests.ts','list'],cwd=ROOT,text=True)
    sets=defaultdict(list)
    for line in raw.splitlines():
        head=re.match(r'(\w+) \((\d+)\)',line)
        if head:
            name=head.group(1)
        elif line.strip():
            sets[name].append(line.strip())
    unique={p for paths in sets.values() for p in paths}
    found={str(p.relative_to(ROOT)) for base in [ROOT/'apps',ROOT/'packages',ROOT/'tests'] for p in base.rglob('*.ts') if not any(s.startswith('.') or s in ('dist','node_modules','coverage','reports','fixtures','mocks','helpers') for s in p.relative_to(ROOT).parts) and re.search(r'\.(?:e2e|integration|test)\.ts$',p.name)}
    if unique!=found:raise ValueError(unique ^ found)
    rows=[
        ['npm test','应用、共享包、架构、跨包契约、回环集成','常规开发环境'],
        ['npm run platform:verify','Java 与 NestJS 企业服务、原工作台、阿里云接口模拟','Node.js 24、JDK 21、Maven 3.9、回环服务'],
        ['npm run test:integration','回环和跨进程交互','允许本机子进程及监听'],
        ['npm run test:local','本机模型','本地推理文件及运行依赖'],
        ['npm run test:isolated','模型、隔离和进程','容器引擎、执行镜像与本机模型'],
        ['npm run test:stack','依赖服务、完整链路','容器、服务镜像与完整链路的依赖'],
        ['npm run test:full','完整链路文件','同完整服务环境'],
        ['npm run test:e2e','交互式浏览器流程','浏览器和独立测试进程'],
        ['npm run verify','常规、本机、隔离、服务组合','不包含单独的交互式浏览器过程'],
    ]
    parts=['以 '+link(ROOT/'scripts/test-suites.ts')+' 定义的归属和 '+link(ROOT/'scripts/run-tests.ts')+' 的发现结果为准。常规入口覆盖 '+str(len(unique))+' 个 TypeScript 测试文件。平台命令复用 NestJS 适配器测试。单列的 Node.js 和 Java 专项文件不计入上述数量。下表描述的是选择范围，与执行结果无关。',
       '## 组合命令',table(['命令','选择范围','环境条件'],[[code(c),s,d] for c,s,d in rows]),
       '各工作区和专项套件还可用 '+code('npm run test:名称')+' 单独执行。例如 '+code('npm run test:web')+'、'+code('npm run test:api')+'、'+code('npm run test:architecture')+'。完整名称见 '+link(ROOT/'package.json')+'。']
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
