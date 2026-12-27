# 企业服务 v1 联调档案

> 当前正式工作台使用 [Java 部署与联验](../docs/授权部署与联验.md)。原 NestJS 启动命令及双进程安装已停用。[DB03 本地独立安装](v1/db03.md)可选择 Java 或 Hono。Hono 未配置时只有 `GET /healthz`。

**现行实现与后续目标分开。** 下文保留旧工作台操作。目标按[空间双模式](../docs/设计/业务空间与成员消息.md)、[独立 MCP 网关](../docs/设计/MCP统一授权网关.md)和[OIDC 与业务授权](../docs/设计/OIDC与业务Token适配.md)重新验收。

[运行环境目标](../docs/设计/沙箱生命周期与会话恢复.md)采用阿里云自动浅休眠、到期销毁及 AgenticFS，OpenSandbox 首选 Fast 与受控副本。现有模拟和 Docker 联调只记录历史能力。[分端验收](../task/04-sandbox-and-recovery.md)。

**过渡版本安装记录 · 仅供版本追溯。** 本文的团队、邀请、应用角色及本地业务审批对应当时实现或旧方案，不是新装要求。现行目标见[企业接入](../docs/设计/企业接入与管理菜单.md)、[接入契约](../docs/设计/统一权限系统与接入契约.md)和[专项验收](../task/01-identity-and-space.md)。 下文团队和业务复核操作用于查阅历史版本，新的部署按 [IX01–IX13](../task/01-identity-and-space.md) 交付。

[工作台](../README.md) · [平台配置与接口](v1/README.md) · [支持的知识库](v1/providers.md) · [任务清单](../task/01-identity-and-space.md) · [验证记录](../task/01-identity-and-space.md) · [库存与审批](v1/inventory.md) · [沙箱接口模拟](tools/aliyun-sandbox/README.md)

## 当前部署

工作台由 [Java 服务](../apps/api-java/README.md)提供。首次安装、权限中心、网关与仓储进程说明见[授权部署与联验](../docs/授权部署与联验.md)。单独提供企业服务时按 [v1 配置](v1/README.md)准备私有目录，执行 `npm run platform:build:java` 和 `npm run platform:java`。

安装会记录适配器实现和 SQL 的摘要。请保持已核准的构建产物和启动方式一致。出现摘要不一致时先核实安装与发布版本，不得编辑台账跳过检查。原有双进程安装资料可在历史版本 `f53ec6e` 中查看。

## 用户验收

当前产品按[企业接入验收](../task/01-identity-and-space.md)及[双端验收](../task/01-identity-and-space.md)分别验证。下列步骤仅描述早期联调时的页面和行为。

1. 用实际账号登录，在团队下的「知识库」核对企业名称。管理员首次选择部署方核准的连接，验证、核对整库读取范围，再确认接入。每个企业至多绑定一库。停用仍保留原身份，修复限同一来源和相同范围。
2. 通过「外发授权」进入「业务权限与回执 → 外发范围」。按用途核准接收方、问题字段、有效期、指定助手及是否允许知识库页面直接查询。连接修复后须重新核准。文档清单与片段另需上游浏览权限。
3. 成员检索并打开引用。配置 Agent 时决定是否启用本企业唯一获准的知识源，选定运行环境后发布，发起对话时使用该版本的绑定。审批人与提交人分别核权。撤权后验证原内容与引用不可读取。
4. 管理员在团队页查看上次同步、预览变更，按需确认组织快照或处理离职。目录中的新增人员不自动获得工作台账号或知识库权限。企业 HR 系统或身份目录的采集任务由部署方接入。

[分阶段建表](v1/schema.md) · [环境与 Agent](v1/environments.md) · [会话](v1/conversations.md) · [审批](v1/approvals.md) · [执行与恢复](v1/runtime-jobs.md) · [离线检查](v1/operations.md)

## 验证命令

`npm run platform:verify` 构建 Java、运行 Maven 测试、检查类型并检查平台协议、知识库适配和工作台客户端。`npm run platform:test` 复用已构建的 Java 包。`npm test` 检查原工程回归，`npm run build` 构建工作台与服务。自动化中的应答夹具只用于重复验证边界，实际产品的结果另见[验收记录](../task/01-identity-and-space.md)。
