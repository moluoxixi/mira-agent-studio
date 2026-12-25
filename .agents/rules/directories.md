# Mira 项目目录规范

路径相对仓库根目录。新增文件先按用途找到负责的应用或包，再按该模块的规则放置。只供一个功能使用的代码留在功能内，按需创建目录。跨项目复用工程规范时只取 [common](common/) 中对应技术栈的文件。

## 新代码放在哪里

| 需要实现的内容 | 归属 | 目录边界 |
| --- | --- | --- |
| 工作台页面、组件、浏览器请求 | [apps/web](../../apps/web/AGENTS.md) | `src/modules/<业务组>/<模块>/`，子页和私有组件随模块维护。历史路径查阅[工作台迁移表](web-migration.md) |
| Java 平台服务、持久化、供应商接入 | [apps/api-java](../../apps/api-java/AGENTS.md) | 业务、存储与供应商协议按职责分开，测试镜像生产包路径 |
| TypeScript HTTP 入口 | [apps/api-hono](../../apps/api-hono/AGENTS.md) | 目前仅维护启动、存活检查和对应测试 |
| 现有 TypeScript 业务、存储、外部协议客户端 | [apps/api/src](../../apps/api/src/) | 业务放在所属模块，基础设施和对外协议各有入口 |
| 执行节点、通信和日志 | [apps/executor/src](../../apps/executor/src/) | `main.ts` 负责启动，`transport/` 放节点通信，`journal/` 放运行日志 |
| 独立身份、门户、授权网关和库存服务 | [services](../../services/) | 分别放在 `identity/`、`portal/`、`gateway/`、`stock-mcp/` 的 `src/` 下，服务共用逻辑见 `services/shared/src/` |
| 跨端 TypeScript 请求、响应和数据类型 | [packages/contracts/src](../../packages/contracts/src/) | 只引用包内契约，按业务主题命名 |
| 多端共用的业务判断、计算和转换 | [packages/domain/src](../../packages/domain/src/) | 保持可在浏览器执行，可依赖契约，不依赖 Node 内置模块或执行器 |
| 执行协议、租约、沙箱和运行控制 | [packages/runner/src](../../packages/runner/src/) | 供执行相关代码使用，工作台和领域包不引用 |
| 平台 v1 接口说明、数据库模型和有序迁移 | [platform/v1](../../platform/v1/README.md) | 数据库变更同时核对[迁移清单](../../platform/v1/migrations/manifest.json)、安装与重开测试 |
| 构建、验证和运维工具 | [scripts](../../scripts/) | 工具按需调用应用，生产模块不反向引用工具 |

## 引用方向

- 应用与共享包之间用 `@mira/<包>/<公开路径>` 导入，如 `@mira/contracts/knowledge`。应用之间不直接导入源码。共享包不依赖应用、Vue 或 HTTP 框架。依赖声明写在使用方的 `package.json`，统一维护根锁文件。
- 在 `apps/api/src/` 下，业务放 `modules/<领域>/`，跨模块使用具名导出的 `public.ts`，如 [jobs/public.ts](../../apps/api/src/modules/jobs/public.ts)。本应用的领域规则放 `domain/`，不引用 `modules/` 或 `infrastructure/`。存储、队列等实现放 `infrastructure/`，外部协议通过 [protocols/public.ts](../../apps/api/src/protocols/public.ts) 提供。

**同一页面可能接入不同契约。** 修改[知识库页](../../apps/web/src/modules/resources/knowledge/index.vue)的搜索条件，先确认调用路径。企业知识库的 [enterprise.ts](../../apps/web/src/modules/resources/knowledge/enterprise.ts) 对照[平台 v1 契约](../../platform/v1/README.md)与[接口用例](../../tests/platform/knowledge.test.mjs)，搜索时传入 `query` 和 `expectedRevision`。另一条 [client.ts](../../apps/web/src/modules/resources/knowledge/client.ts) 路径使用 [SearchRequest](../../packages/contracts/src/knowledge.ts)。两套请求字段不能混用。

## 测试放在哪里

| 覆盖范围 | 文件位置 |
| --- | --- |
| 单个 TypeScript 模块 | 所属应用或包的 `src/` 下，与被测文件相邻的 `*.test.ts` |
| 单个应用或包的多文件协作 | 所属工作区的 `tests/integration/<功能>/*.integration.ts`，专用辅助代码放该工作区的 `tests/helpers/` |
| Java 类或模块 | `apps/api-java/src/test/java/` 下同包的 `*Test.java` |
| 仓库依赖、构建和测试发现规则 | [tests/architecture](../../tests/architecture/) 下的 `*.test.ts` |
| 跨模块契约、跨进程集成或完整环境 | 分别用 `tests/contract/`、`tests/integration/`、`tests/stack/` 下的 `*.integration.ts`。仅回环的集成用例放 `tests/integration/loopback/` |
| 本机模型、沙箱隔离 | 分别放到 `tests/local/` 和 `tests/isolation/` 下的 `*.integration.ts` |
| 平台接口与工作台联验 | `tests/platform/`、`tests/platform-ui/` 下的 `*.test.mjs`，由 `npm run platform:test` 收集 |
| 授权专项 | `tests/authorization/` 下的 `*.test.mjs`，由 `npm run authorization:check` 收集 |

测试不从其他用例导入工具。仓库级共用辅助代码放 `tests/helpers/`，固定样本放 `tests/fixtures/`。生产代码不依赖测试文件。

新增 TypeScript 用例后用 `npm run test:list` 核对[套件归属](../../scripts/test-suites.ts)。[架构测试](../../tests/architecture/module-boundaries.test.ts)检查部分引用边界、公开入口和依赖声明。评审另核对业务归属、Java 分包及独立服务边界。
