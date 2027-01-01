# Mira Studio · 企业 Agent 工作台

## 从哪里开始

| 要做的事 | 目录 |
| --- | --- |
| 开发或启动应用 | [apps](apps/) 放工作台、Java 和 Hono 两个可选后端、执行节点、身份服务、网关、采购门户和库存 MCP 示例。每个应用管理自己的源码与依赖 |
| 修改多个 TypeScript 应用都使用的代码 | [packages](packages/) 只放[请求与响应契约](packages/contracts/src/)、[Skill 文件和依赖校验](packages/skills/src/)与 [Node 服务基础代码](packages/server/src/) |
| 比对两个后端的安装规则 | [spec/control](spec/control/README.md) 保存能力依赖、SQLite 迁移、查询定义与协议。Java 和 Hono 各自实现业务、各自建库 |
| 构建、启动联验或维护数据库 | [tools](tools/README.md) 按用途组织工具 |
| 验证跨应用行为 | [tests](tests/) 放架构检查、跨进程测试、授权与平台对照。模块单测随实现放置 |
| 查设计、任务、问题和示例 | [设计](docs/设计/README.md) · [任务](docs/tasks/README.md) · [问题记录](docs/issues/) · [示例](docs/examples/) |

## 单独开发一个应用

Java 和 Hono 能分别启动。比如改知识库适配器，直接进入 [Java 实现](apps/api-java/src/main/java/io/mira/platform/knowledge/)或 [Hono 实现](apps/api-hono/src/modules/knowledge/)。Java 不加载 npm 包。两种后端按相同的 HTTP 协议提供服务，分别使用自己的数据库、密钥和见证。

| 应用 | 直接依赖的仓内 TypeScript 包 | 从仓库根目录启动 |
| --- | --- | --- |
| [Java 控制面](apps/api-java/) | 无 | `mvn -f apps/api-java/pom.xml package` 后按安装配置执行 `java -jar apps/api-java/target/mira-api-java.jar` |
| [Hono 控制面](apps/api-hono/) | contracts、skills、server | `npm start -w @mira/api-hono` |
| [工作台](apps/web/) | contracts、skills | `npm run dev -w @mira/web` |
| [执行节点](apps/executor/) | contracts、server | 设置节点身份与隔离环境后运行 `npm run worker` |
| [身份服务](apps/identity/) | server | 设置 `IAM_CONFIG`，运行 `npm start -w @mira/identity` |
| [授权网关](apps/gateway/) | contracts、server | 设置 `GATEWAY_CONFIG`，运行 `npm start -w @mira/gateway` |
| [采购门户](apps/portal/) | server | 设置 `PORTAL_CONFIG`，运行 `npm start -w @mira/portal` |
| [库存 MCP 示例](apps/stock-mcp/) | server | 设置 `STOCK_MCP_CONFIG`，运行 `npm start -w @mira/stock-mcp` |

配置文件使用绝对路径，按[授权部署手册](docs/授权部署与联验.md)准备。单独启动进程后，登录、查库存等操作仍需要相应的上游服务。

使用 JDK 21 和 Maven 3.9 可单跑 `mvn -f apps/api-java/pom.xml test`。在全新检出中只开发一个 TypeScript 应用，可用 Node.js 24.12 及以上版本按工作区安装、构建和测试。例如只开发门户时，构建工具会一并编译 `server` 及其依赖 `contracts`。

```sh
npm ci -w @mira/portal
npm run build -w @mira/portal
npm test -w @mira/portal
```

## 当前开发入口

**当前开发与验收。** [从业务需求创建 Agent、Skill 与接入 MCP](docs/设计/AI辅助创建与能力匹配.md) · [对象化读写](.agents/rules/data-access.md) · [评审与删减决定](docs/设计/方案多维度审核报告.md#creation-review) · [T50–T76 与实施顺序](docs/tasks/README.md#ai-cards)。Java 启动、双击脚本和工作台统一使用 DB03。Hono 可单独初始化并分库复验。

完整联验在仓库根目录执行 `npm ci` 安装全部工作区。开发与评审按改动范围阅读 [Vue](apps/web/AGENTS.md)、[Java](apps/api-java/AGENTS.md) 和 [Hono](apps/api-hono/AGENTS.md) 规范。[外部工程基准](.agents/rules/standards.md)收口上游标准与项目覆写，[目录规范](.agents/rules/directories.md)说明各工作区的职责。

| 用途 | 运行方式 | 当前范围 |
| --- | --- | --- |
| Vue 开发 | `npm run dev` | Vite 单独启动前端。需要登录或业务数据时使用 Java 工作台。 |
| Hono | `npm run dev:hono` 热重载，`npm start` 或 `npm run start:hono` 普通启动 | 默认监听 `127.0.0.1:4311`，未配置时仅提供 [GET /healthz](http://127.0.0.1:4311/healthz)。通过 `MIRA_HONO_PORT` 改端口。 |
| DB03 本地独立安装 | 按[空库初始化与权限配置](spec/control/db03.md)选择 Java 或 Hono | 分别配置 SQLite、独立见证和安装密钥。启用 `access` 后由所选后端托管同一份工作台构建。 |
| Java 工作台 | 按[授权部署与联验](docs/授权部署与联验.md)构建，执行 `npm run authorization -- init java` 首装，再执行 `npm run authorization -- java` 或双击 [启动 Mira.command](启动%20Mira.command) | 默认访问 [127.0.0.1:58150](http://127.0.0.1:58150/)，依赖 JDK 21、Maven 3.9 和独立仓储工程。 |
| Hono 工作台 | `npm run authorization -- init hono` 后执行 `npm run authorization -- hono` | 默认访问 [127.0.0.1:58160](http://127.0.0.1:58160/)，与 Java 使用不同安装、密钥、数据库和见证。 |
| 构建与测试 | `npm run build` 后用 `npm run start:built` 启动 Hono。`npm test` 跑常规回归，`npm run platform:verify` 和 `npm run authorization:verify` 分别验证平台与授权 | [测试入口](docs/设计/技术设计/22-工程索引/05-测试入口.md)列出各套件。[本轮回归](docs/tasks/本轮本地验收.md) · [工程检查](docs/tasks/本轮本地验收.md#engineering) · [能力匹配](docs/tasks/本轮本地验收.md#matching) · [现场待验项](docs/tasks/本轮本地验收.md#pending) · [原 50 卡记录](docs/tasks/本地验收.md)。 |

Java 是正式控制面，Hono 可独立安装。两个后端使用同一份[控制面契约](spec/control/README.md)，各自持有独立数据库、密钥与见证。部署先核对[能力依赖](spec/control/capabilities.json)和[迁移清单](spec/control/manifest.json)，备份与恢复见[同安装隔离恢复](spec/control/operations.md)。

**控制面代码导航**　从 [Java 业务装配](apps/api-java/src/main/java/io/mira/platform/http/BusinessModules.java)与 [Hono 业务装配](apps/api-hono/src/bootstrap/platform.ts)查找领域服务。两端按同一[领域映射](tools/database/db03-domains.ts)生成模块私有仓储。查询定义、仓储文件和迁移顺序可在[数据与契约附表](docs/设计/技术设计/22-工程索引/03-数据与契约.md)逐项对照。

## 产品与部署资料

**实施计划**　[任务依赖与分域验收](docs/tasks/README.md) · [设计与任务评审](docs/设计/方案多维度审核报告.md#delivery-review) · [阿里云参考项目取舍](docs/设计/沙箱生命周期与会话恢复.md#hub-reference)。Java 独立签收，Fast 与阿里云各自验证。

**运行环境与会话恢复**　企业授权安装已在回环模拟卷和受信节点复制目录测试档核验按回执办结、原绑定恢复后重新查询。实机调度与跨节点恢复仍待联验。　[沙箱生命周期与会话恢复](docs/设计/沙箱生命周期与会话恢复.md)明确阿里云自动浅休眠、超时销毁和 AgenticFS 挂载，OpenSandbox 优先 Fast Sandbox 跨节点恢复。[复审](docs/设计/方案多维度审核报告.md#sandbox-review) · [开发任务](docs/tasks/04-sandbox-and-recovery.md) · [验收场景](docs/tasks/04-sandbox-and-recovery.md#sa)。阿里云已做[单实例实测](docs/设计/沙箱生命周期与会话恢复.md#aliyun-probe)，AgenticFS 与两种引擎联验待安排。

**设计目标**　[业务空间](docs/设计/业务空间与成员消息.md)按租户选择手动创建或企业消息同步，Mira 管资源与共享。[独立 MCP 网关](docs/设计/MCP统一授权网关.md#write)支持外部应用代表用户写入。业务审批、数据权限和执行结果由企业负责。

**[OIDC 登录与业务授权设计](docs/设计/OIDC与业务Token适配.md)**　默认 OIDC 与 OAuth 2.0。独立权限产品也可签发，网关按目标选择适配包，逐次验权并按需复用业务凭据。[新方案](docs/设计/OIDC与业务Token适配.md#reuse)将工具开放与 A 按工具、C 按业务系统复用分开。并发获取、减少重复取证和恢复边界见[复审与放行条件](docs/设计/方案多维度审核报告.md#lifecycle-review)。[历史复审](docs/设计/方案多维度审核报告.md#auth-review)与[52 项待验](docs/tasks/02-mcp-gateway-and-reuse.md#reuse-cases)分开记录。[授权分工](docs/tasks/02-mcp-gateway-and-reuse.md) · [136 项验收](docs/tasks/02-mcp-gateway-and-reuse.md#ac) · [网关原 48 项](docs/tasks/02-mcp-gateway-and-reuse.md#mc)。

[Java 工作台](http://127.0.0.1:58150/)　·　[技术设计](docs/设计/技术设计/README.md)　·　[技术速览](docs/设计/技术设计/00-项目全景/技术速览.md)　·　[交互设计](docs/设计/交互设计/README.md)　·　[系统设计总览](docs/设计/README.md)　·　[部署与恢复](docs/设计/技术设计/20-部署与恢复/README.md)　·　[数字员工](docs/设计/交互设计/07-数字员工/README.md)

**企业接入整体目标，部分实施。** [管理菜单与企业接入](docs/设计/企业接入与管理菜单.md) · [独立统一权限系统与接口契约](docs/设计/统一权限系统与接入契约.md) · [架构与审核](docs/设计/方案多维度审核报告.md#iam-review) · [开发任务](docs/tasks/01-identity-and-space.md) · [场景验收](docs/tasks/01-identity-and-space.md#ea)。企业掌握应用授权、人员、业务审批及执行。Mira 使用原工作台，不再要求加入团队。

## 查看任务进度和恢复记录

在「对话工作台」点回答旁的状态，或在「任务中心」点「详情」，可以看到每次运行的审批、模型用量、工具回执和工作区回收。正式任务关闭页面后继续执行，重连时按当前权限补读。业务结果不明时，先凭原编号核对。

默认使用本机执行器。已配置环境若锁定旧镜像，请在「运行环境」重新检查后启用。独立执行节点、预热和任务结束提醒均需额外配置。部署管理员可在「平台管理 → 运行巡检」查看待核对数量。

[运行环境与接管](docs/设计/技术设计/11-运行环境/README.md) · [部署与恢复](docs/设计/技术设计/20-部署与恢复/README.md) · [执行与恢复任务](docs/tasks/04-sandbox-and-recovery.md#sb)

## 先看技术设计，再按业务找交互

- [平台演进方案（按模块交付）](docs/设计/平台演进方案.md) 和[方案多维度审核报告](docs/设计/方案多维度审核报告.md) 记录过往交付目标。当前实现范围见本页开头。
- [企业接入后的数据库方案](docs/设计/评审稿/企业接入数据库设计.md)按已定 5.1 C 分批，按 DB03 目标模型实施，共 185 项。独立权限产品另计。[查看实施清单](docs/设计/评审稿/分阶段实施清单.md)。
- [项目技术全景](docs/设计/技术设计/00-项目全景/README.md) 从运行进程、数据归属和系统边界讲起。[技术速览](docs/设计/技术设计/00-项目全景/技术速览.md) 提供请求、SSE 事件样例、执行协议和断线恢复路径。
- [技术设计网页版](docs/设计/技术设计/index.html) 及 [技术卷 PDF](docs/设计/技术设计/Mira-技术设计.pdf) 包含工程结构、能力依赖、接口路径、迁移清单、部署参数和测试入口。
- [交互设计网页版](docs/设计/交互设计/index.html) 及 [交互卷 PDF](docs/设计/交互设计/Mira-交互设计.pdf) 从用户的目标、页面、操作与反馈展开。看完整示例可直接进入 [业务全流程](docs/设计/交互设计/13-业务全流程/README.md)。

## 历史资料

[旧版工作台体验](docs/评审资料/旧版工作台体验.md)和[首版建议与验收清单](docs/评审资料/Agent平台首版建议与验收清单.md)仅用于追溯早期设计。已有安装的知识源与网关凭据适配包变更，按[换版核验](docs/授权部署与联验.md#适配包更新和暂停)处理。
