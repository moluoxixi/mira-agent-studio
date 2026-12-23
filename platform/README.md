# 企业服务 v1 联调档案与当前接入指引

**现行实现与后续目标分开。** 下文保留旧工作台操作。目标按[空间双模式](../docs/设计/业务空间与成员消息.md)、[独立 MCP 网关](../docs/设计/MCP统一授权网关.md)和[OIDC 与业务授权](../docs/设计/OIDC与业务Token适配.md)重新验收。

[运行环境目标](../docs/设计/沙箱生命周期与会话恢复.md)采用阿里云自动浅休眠、到期销毁及 AgenticFS，OpenSandbox 首选 Fast 与受控副本。现有模拟和 Docker 联调只记录历史能力。[分端验收](../task/sandbox-acceptance.md#matrix)。

**过渡版本安装记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../docs/设计/企业接入与管理菜单.md)、[接入契约](../docs/设计/统一权限系统与接入契约.md)和[专项验收](../task/enterprise-acceptance.md)。 下文团队和业务复核操作用于查阅历史版本，新的部署按 [IX01–IX13](../task/enterprise-delivery.md) 交付。

[工作台](../README.md) · [平台配置与接口](v1/README.md) · [支持的知识库](v1/providers.md) · [任务清单](../task/platform-delivery.md) · [验证记录](../task/platform-acceptance.md) · [库存与审批](v1/inventory.md) · [沙箱接口模拟](tools/aliyun-sandbox/README.md)

员工在原工作台登录，从自己的团队进入「知识库」或「对话工作台」。管理员在同一处管理连接、外发授权和组织同步。Java 与 NestJS 使用同一份 [Vue 前端](../apps/web/src/app/App.vue)。用户无需选择技术栈或角色。

## 当前安装与目标部署的区别

本页命令只适用 `f53ec6e` 的过渡安装。单独启动 `platform:java` 或 `platform:nest` 只提供 v1 接口。不能用这里的双进程安装证明 Java 独立运行整个工作台。

[目标架构](../docs/设计/平台演进方案.md#independent-backends)由部署者选择 Java 或 NestJS 作为完整业务后端。前端可独立提供静态文件。正式安装必须能在没有另一种实现和预置账号库的条件下初始化、运行、升级和回退。对应发行方式在 [BE01](../task/backend-delivery.md#steps) 实施后按[独立现场](../task/backend-acceptance.md#setup)复验。

## 部署分工

| 进程 | 职责 | 访问方式 |
| --- | --- | --- |
| NestJS 工作台 | 提供网页、账号与团队、Agent 编辑发布、会话、任务审批、运行和外发控制 | 浏览器访问原地址，默认 `http://127.0.0.1:48231` |
| 企业服务 | 每次安装选 Java 21 或 NestJS，负责企业身份复核、知识库接入、文档、检索、引用、组织与人员快照 | 服务端经回环访问 v1，默认端口 4310，仅提供 API |
| RAGFlow、Dify 或 FastGPT | 维护原件、数据集及索引 | 部署方核准的产品地址和受限服务端凭据 |

当前选择 Java 企业服务时仍需要运行 NestJS 工作台。企业能力由 Java 独立执行，原有业务继续使用工作台的 NestJS 服务。v1 另有独立的环境、任务与参考节点协议，原工作台的会话和审批仍由原执行链处理，没有向两个任务系统重复写入。

## 首次安装

**当前方案。** 按[双端交付](../task/backend-delivery.md)为选定后端准备独立空库和受信企业接入。手动模式由获准管理员创建平级空间，消息模式由企业按 [SP-1](../docs/设计/业务空间与成员消息.md) 主动推送。成员、资源授权和跨空间绑定分别验证。没有团队对照配置、旧账号认领、组织轮询或目录导入步骤。

**历史命令。** 以下仅记录 `f53ec6e` 的企业服务构建与启动方式，需隔离测试配置，不接收正式安装的数据。早期工作台和企业服务的团队关联参数只见历史源码，不作为部署模板。

在仓库根使用 Node.js 24.12 以上版本执行 `npm ci` 和 `npm run build`。选 Java 时另用 JDK 21、Maven 3.9 执行 `npm run platform:build:java`。准备原工作台的运行环境和模型，见[启动说明](../README.md)。

```sh
export MIRA_PLATFORM_ROOT="$PWD"
export MIRA_PLATFORM_DB=/srv/mira/enterprise/control.db
export MIRA_PLATFORM_CONFIG=/srv/mira/enterprise/platform.json
export MIRA_PLATFORM_PORT=4310
export MIRA_DIRECTORY_ROOT=/srv/mira/enterprise/directory
# 选用已构建的 NestJS 服务
node --conditions=mira-built apps/api/dist/bootstrap/tenant-platform.js
# 选用 Java 服务时用下面这条代替上一行
# npm run platform:java
```

开发环境也可运行 `npm run platform:nest`。安装会记录适配器实现和 SQL 的摘要，请保持已核准的构建产物和启动方式一致。出现摘要不一致时先核实安装与发布版本，不得编辑台账跳过检查。

## 用户验收

当前产品按[企业接入验收](../task/enterprise-acceptance.md)及[双端验收](../task/backend-acceptance.md)分别验证。下列步骤仅描述早期联调时的页面和行为。

1. 用实际账号登录，在团队下的「知识库」核对企业名称。管理员首次选择部署方核准的连接，验证、核对整库读取范围，再确认接入。每个企业至多绑定一库。停用仍保留原身份，修复限同一来源和相同范围。
2. 通过「外发授权」进入「业务权限与回执 → 外发范围」。按用途核准接收方、问题字段、有效期、指定助手及是否允许知识库页面直接查询。连接修复后须重新核准。文档清单与片段另需上游浏览权限。
3. 成员检索并打开引用。配置 Agent 时决定是否启用本企业唯一获准的知识源，选定运行环境后发布，发起对话时使用该版本的绑定。审批人与提交人分别核权。撤权后验证原内容与引用不可读取。
4. 管理员在团队页查看上次同步、预览变更，按需确认组织快照或处理离职。目录中的新增人员不自动获得工作台账号或知识库权限。企业 HR 系统或身份目录的采集任务由部署方接入。

[分阶段建表](v1/schema.md) · [环境与 Agent](v1/environments.md) · [会话](v1/conversations.md) · [审批](v1/approvals.md) · [执行与恢复](v1/runtime-jobs.md) · [离线检查](v1/operations.md)

## 验证命令

`npm run platform:verify` 构建 Java、运行 Maven 测试、检查类型并对两种实现做协议与工作台回归。`npm run platform:test` 复用已构建的 Java 包。`npm test` 检查原工程回归，`npm run build` 构建工作台与服务。自动化中的应答夹具只用于重复验证边界，实际产品的结果另见[验收记录](../task/platform-acceptance.md)。
