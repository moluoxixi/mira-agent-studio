# Mira 项目目录规范

路径相对仓库根目录。新增文件先按职责归位，再按所属域规范放置。只供单个功能使用的代码留在功能内，按需建目录。外部工程基准与覆写见 [standards.md](standards.md)。

## 源码、契约与文档归属

| 需要实现或维护的内容 | 归属与规范 | 目录边界 |
| --- | --- | --- |
| 工作台页面、组件、浏览器请求 | [apps/web](../../apps/web/AGENTS.md) | `src/modules/<业务组>/<模块>/`，子页与私有组件随模块维护 |
| Java 控制面服务、持久化、供应商接入 | [apps/api-java](../../apps/api-java/AGENTS.md) | 按领域拆分包与存储，测试镜像生产包路径 |
| Hono HTTP 入口与业务服务 | [apps/api-hono](../../apps/api-hono/AGENTS.md) | 无安装时仅 `/healthz`，已配置的独立 DB03 安装按 `src/modules/<领域>/` 组织 |
| 历史 TS 业务、存储、协议与备份工具 | [apps/api/src](../../apps/api/src/) | `modules/<领域>/` 跨模块仅走 `public.ts`；`domain/` 不引 `modules/` 或 `infrastructure/`；对外协议走 `protocols/public.ts`。禁止恢复 HTTP 入口 |
| 独立身份、门户、MCP 授权网关与库存示例 | [services](../../services/AGENTS.md) | `identity/`、`portal/`、`gateway/`、`stock-mcp/` 的 `src/`，共用逻辑归 `services/shared/src/` |
| 执行节点、通信、运行日志与沙箱控制 | [packages/runner](../../packages/runner/AGENTS.md) | 节点在 `apps/executor/src/`（`main.ts`、`transport/`、`journal/`），协议/租约/沙箱在 `packages/runner/src/` |
| 跨端 TS 请求、响应与数据类型 | [packages/contracts/src](../../packages/contracts/src/) | 仅引用包内契约，按业务主题命名，零框架与运行环境依赖 |
| 多端共用纯业务判断、计算与转换 | [packages/domain/src](../../packages/domain/src/) | 保持浏览器可执行，仅可依赖 `@mira/contracts`，不依赖 Node 内置模块或 `@mira/runner` |
| 平台 v1 协议、DB03 模型与有序迁移 | [独立安装](../../platform/v1/db03.md) | 结构变更同步更新 [DB03 迁移清单](../../platform/v1/migrations/db03/manifest.json)及空库、同版重开和受信恢复测试。上级目录清单不参与 DB03 首装 |
| [数据访问对象](data-access.md)与适配器 | 业务对象随领域，仓储实现留在所属后端或独立服务 | 共享的查询语义归 `platform/v1/`，TS 对外数据契约归 `packages/contracts/src/`。SQL 产物不进入浏览器。现有调用和替换顺序见[迁移表](../../docs/设计/评审稿/双后端一致性与防漂移.md#object-rollout) |
| 系统设计文档、矢量图与 AI 任务卡 | [文档与任务规范](docs-and-tasks.md) | 权威设计在 `docs/设计/`，可执行 AI 成品任务卡在 `task/cards/Txx-*.md` |
| 构建、验证与运维脚本 | [scripts](../../scripts/) | 工具按需调用应用，生产模块严禁反向引用 `scripts/` |

## 引用方向与契约边界

- 应用与共享包之间统一用 `@mira/<包>/<公开路径>` 导入（如 `@mira/contracts/knowledge`）；应用之间禁止直接导入源码；共享包不依赖应用、Vue 或 HTTP 框架；依赖声明写在使用方 `package.json`，共用根锁文件。
- **知识库契约边界**　以[企业知识入口](../../apps/web/src/modules/resources/knowledge/enterprise.ts)、[操作清单](../../apps/web/src/modules/resources/knowledge/api.ts)与[当前安装](../../platform/v1/db03.md)为准。禁止混用旧字段。随 [T75](../../task/cards/T75-web-entry.md)追踪页面和请求的使用者，与已废弃的工作台一起清理没有当前用途的实现。

## 测试归属

| 覆盖范围 | 文件位置 |
| --- | --- |
| 单个 TS 模块 | 所属应用或包 `src/` 下相邻 `*.test.ts` |
| 单个应用或包的多文件协作 | 所属工作区 `tests/integration/<功能>/*.integration.ts`，辅助代码放 `tests/helpers/` |
| Java 类或模块 | `apps/api-java/src/test/java/` 下同包 `*Test.java` |
| 仓库依赖、构建、禁用控件与测试发现 | [tests/architecture](../../tests/architecture/) 下的 `*.test.ts` |
| 跨模块契约、跨进程集成或完整环境 | 根 `tests/contract/`、`tests/integration/`、`tests/stack/` 下 `*.integration.ts`（仅回环放 `tests/integration/loopback/`） |
| 本机模型、沙箱隔离 | `tests/local/`、`tests/isolation/` 下 `*.integration.ts` |
| 平台接口与工作台联验 | `tests/platform/`、`tests/platform-ui/` 下 `*.test.mjs`（`npm run platform:test`） |
| 授权与网关专项 | `tests/authorization/` 下 `*.test.mjs`（`npm run authorization:check`） |

测试不从其他用例导入工具；仓库级共用辅助放 `tests/helpers/`，固定样本放 `tests/fixtures/`；生产代码不依赖测试文件。新增 TS 用例后用 `npm run test:list` 核对[套件归属](../../scripts/test-suites.ts)，并在根目录运行 `npm run test:architecture`。
