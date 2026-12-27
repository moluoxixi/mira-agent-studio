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
HONO = ROOT / 'apps/api-hono/src'
WEB = ROOT / 'apps/web/src'
OWNERS = {
    'authorization':'授权', 'actions':'团队变更', 'agents':'Agent', 'authoring':'AI 起草', 'billing':'用量与预算',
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
    modules=WEB/'modules'
    entries=[link(WEB/'main.ts')+' 收集模块的路由声明。'+link(WEB/'router/routes.ts')+' 按授权模式和权限查找页面，'+link(WEB/'App.vue')+' 选择布局。登录和加入团队由启动状态直接选择。',
             '## 模块与页面',
             '地址列列出模块声明的页面名。同名页面在不同授权模式下可以对应不同模块。组件按所在页面和组件目录命名。']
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
        rows.append([key,join(dict.fromkeys(keys)),'、'.join(pages) or '—','、'.join(components) or '—'])
        files=sources(module)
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
            common.append([link(area),'、'.join(link(file,file.relative_to(area).as_posix()) for file in files)])
    save('01-页面与组件',entries+[table(['目录','组件与基础实现'],common)])

JAVA = ROOT/'apps/api-java/src/main/java/io/mira/platform/Main.java'

def platform_routes():
    java = read(JAVA)
    groups = re.findall(r'"/api/v1/\(([a-z|]+)\)/\[\^/\]\+"',java)
    if (len(groups)!=1
        or 'getRequestMethod().equals("POST")' not in java
        or 'path.equals("/api/v1/session")' not in java):
        raise ValueError('请检查企业服务路由提取规则')
    paths=['/api/v1/session']+['/api/v1/'+k+'/:operation' for k in groups[0].split('|')]
    areas={'session':'核对当前身份','knowledge':'知识库接入、检索、文档和引用',
           'directory':'受信目录快照、预览与同步','environments':'环境与 Agent 版本',
           'conversations':'会话、任务与回答','approvals':'执行前审批和决定',
           'runtime':'节点领取、工作区和结果登记'}
    return ['## Java 历史安装的企业服务',
        '路径由 '+link(JAVA)+' 定义。工作台会话和其他接口见 '+link(JAVA.with_name('Workbench.java'))+'。各模块按调用核验权限。',
        table(['POST 路径','业务范围'],[[code(p),areas[p.split('/')[3]]] for p in sorted(paths)])]

def routes():
    operations=[]
    app=HONO/'http/app.ts'
    if "app.get('/healthz'," not in read(app):
        raise ValueError('请核对 Hono 存活检查路径')
    for area in sorted((API/'modules').iterdir()):
        if not area.is_dir():continue
        for p in sources(area):
            matches=re.findall(r"\bop\s*(?:===|!==)\s*'([A-Za-z][\w.-]*)'",read(p))
            if matches:
                operations.append([OWNERS[area.name],link(p),join(sorted(set(matches)))])
    save('02-接口与操作',[
        '## DB03 两个独立入口',
        'Java 使用 '+link(JAVA.with_name('Db03Server.java'))+' 和 '+link(JAVA.with_name('Db03Business.java'))+' 注册当前安装的操作。Hono 的 '+link(app)+' 在无安装配置时只注册 '+code('GET /healthz')+'。配置完整后由 '+link(HONO/'bootstrap/platform.ts')+' 独立装配 '+link(HONO/'http/platform.ts')+'，两端都从本端控制库核对权限。',
        table(['工作台动作','两端共同路径'],[
            ['辨认安装',code('GET /api/v1/profile')],
            ['查询当前主体',code('POST /api/v1/session')],
            ['保存与删除草稿',code('POST /api/action')],
            ['试跑与确认完整回答',join(['POST /api/run','POST /api/v1/agents/trialReceipt'])],
            ['受理与进度回读',join(['POST /api/jobs','GET /api/jobs/:job/events'])],
            ['已装领域动作',code('POST /api/v1/:domain/:operation')]]),
        *platform_routes(),
        '## TypeScript 业务库的操作名',
        '下表定位服务端与 op 直接比较的字符串，包含相等、排除和分支检查。这些操作没有 HTTP 入口。动态分派、集合判断和协议方法不在这一摘录内，不能把它当作可调用动作的白名单。',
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
    db03=ROOT/'platform/v1/migrations/db03'
    domains=defaultdict(list)
    for item in json.loads(read(db03/'manifest.json'))['files']:
        path=db03/item['name']
        domains[path.parent.name].append(path)
    parts=['## DB03 有序迁移与命名语句',
           '两端从 '+link(db03/'manifest.json')+' 按安装能力和依赖关系选择同一份定义。启动、重开及见证要求见 '+link(ROOT/'platform/v1/db03.md')+'。',
           table(['领域','按清单排序的脚本'],[[code(name),links(files)] for name,files in domains.items()]),
           '## TypeScript 业务库存储',
           '列名来自各模块的初始建表语句，主键一列只包含显式主键。完整约束、唯一索引、触发器及后续升级请打开对应文件。业务投影范围由 '+link(inventory)+' 维护。中心模式由 PostgreSQL 保存业务投影及安装信息，检索索引可重建。编码在 body 等列中的属性继续看共享类型和各模块的读写转换。',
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

ENV = """MIRA_HONO_PORT|Hono 回环端口，默认 4311
MIRA_DATA_DIR|本地运行数据和默认模型所在目录
MIRA_MODEL_FILE|指定本机推理模型
MIRA_BACKUP_DIR|本地备份目的目录
MIRA_RECOVERY_LEDGER_DIR|恢复记录所在目录
MIRA_STUDIO_PLATFORM|工作台与企业服务的账号、团队和凭据映射文件
MIRA_ACCESS_HOME|授权联验私有目录，其下使用 java 子目录
MIRA_AUTH_PORT|初始化端口基数，Java 工作台端口为该值加 10
MIRA_INVENTORY_ROOT|独立仓储工程目录
MIRA_STOCK_PROFILE|仓储授权模式
MIRA_REMOTE_STOCK_MCP|是否使用独立库存 MCP 服务
MIRA_WAREHOUSE_NOTIFY|初始化时启用仓储事件通知
MIRA_DEPLOYMENT_KEY|安装密钥，由私有配置提供
MIRA_AUTHORIZATION_CONFIG|Java 工作台授权配置文件
MIRA_PLATFORM_ROOT|企业服务查找契约与迁移的仓库根目录
MIRA_PLATFORM_CONFIG|企业服务的身份、数据集与来源授权配置
MIRA_PLATFORM_DB|企业控制库文件，每个安装独立写入
MIRA_PLATFORM_PORT|Java 企业服务回环端口
MIRA_DB03_GATEWAY_CONFIG|独立网关的受信安装配置文件路径
MIRA_TEST_REMINDER|本机企业提醒回环使用的演练凭据名前缀
MIRA_DB03_WITNESS_DB|DB03 同安装的独立见证库
MIRA_DB03_GUARD_KEY|保全和备份证明的独立核验材料
MIRA_DB03_JOURNAL_KEY|DB03 恢复变更日志密钥，与控制库密钥分开
MIRA_DB03_REHEARSAL_|按 E1 至 E4 分项指定的本机演练范围摘要，后缀含组合编号与 _SCOPE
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
MIRA_ORIGIN|业务库中受信部署的来源地址
MIRA_MAX_RSS_MB|任务准入的内存压力阈值，MiB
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
    files=[ROOT/'scripts/authorization.mjs', *JAVA.parent.rglob('*.java')]
    for base in [API,HONO,ROOT/'apps/executor/src',ROOT/'packages/runner/src',ROOT/'packages/domain/src',ROOT/'scripts']:
        files.extend(sources(base))
    for p in files:
        for key in re.findall(r'\b((?:MIRA_|RESPONSES_)[A-Z0-9_]+)\b|\bprocess\.env\.(PORT)\b',read(p)):
            # These are startup log markers, not configuration.
            if key[0] not in {'MIRA_PLATFORM_START_FAILED','MIRA_PLATFORM_READY','MIRA_PLATFORM_CLOSE_FAILED','MIRA_PLATFORM_TICK_UNAVAILABLE','MIRA_HONO_LISTENING'}:
                mentions[key[0] or key[1]].add(p)
    example=ROOT/'.env.example'
    prescribed=set(re.findall(r'^#?\s*([A-Z][A-Z0-9_]+)=',read(example),re.M))
    missing=(set(mentions)|prescribed)-names.keys()-{'MIRA_REDIS_','MIRA_PG_','MIRA_S3_'}
    if missing:raise ValueError(missing)
    parts=['参考 '+link(example)+' 了解公开样例。此处只列配置名、用途和直接提及它的源码文件。文件中可能执行读取、校验、清理或转发。自定义引用名由部署指定。前缀条目需要补全后缀。不会读取本机实际配置。']
    groups={'MIRA_HONO_PORT':'入口、模型文件与运行目录','MIRA_STUDIO_PLATFORM':'工作台与企业服务','MIRA_SANDBOX':'执行环境与通知','MIRA_REQUIRE_LOGIN':'会话和企业身份','MIRA_A2A_AUDIENCE':'远端协作与业务身份','RESPONSES_BASE_URL':'模型与 MCP','MIRA_STORAGE_ID':'中心部署','MIRA_OTLP_URL':'观测','MIRA_DIST':'构建与测试内部变量'}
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
        ['npm run platform:verify','Java 历史兼容套件和 Java、Hono 两端 DB03 对照，含知识库与阿里云回环','Node.js 24、JDK 21、Maven 3.9、独立仓储工程、回环服务'],
        ['npm run test:integration','回环和跨进程交互','允许本机子进程及监听'],
        ['npm run test:local','本机模型','本地推理文件及运行依赖'],
        ['npm run test:isolated','模型、隔离和进程','容器引擎、执行镜像与本机模型'],
        ['npm run test:stack','存储、密钥与执行环境','容器与服务镜像'],
        ['npm run test:hono','Hono 存活检查、无配置拒绝和 DB03 模块测试','Node.js 24'],
        ['npm run authorization:verify','独立授权与仓储，Java、Hono 各跑 DB03 授权用例','JDK 21、Maven 3.9、独立仓储工程'],
        ['npm run verify','常规、本机、隔离、服务组合','本机模型和服务镜像，不含已移除的 HTTP 全链路用例'],
    ]
    parts=['以 '+link(ROOT/'scripts/test-suites.ts')+' 定义的归属和 '+link(ROOT/'scripts/run-tests.ts')+' 的发现结果为准。各套件合计覆盖 '+str(len(unique))+' 个 TypeScript 测试文件。平台命令复用 TypeScript 知识库适配器测试。单列的 Node.js 和 Java 专项文件不计入上述数量。下表描述的是选择范围，与执行结果无关。',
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
        ('工作台授权',ROOT/'tests/authorization','*.test.mjs'),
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
