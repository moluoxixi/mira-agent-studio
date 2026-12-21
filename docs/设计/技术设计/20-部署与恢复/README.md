# 20　部署与恢复

[系统设计总入口](../../README.md)　/　[本卷目录](../README.md)　/　上一章 [19 日志与治理](../19-日志与治理/README.md)　/　下一章 [21 跨模块调用链](../21-跨模块调用链/README.md)　/　交互对应 [11 团队与平台设置](../../交互设计/11-团队与平台设置/README.md) · [12 用量日志与恢复](../../交互设计/12-用量日志与恢复/README.md)

**部署时先决定谁持久保存业务数据、谁领取任务、谁分配隔离工作区，再接入企业身份和模型。** 单机和中心模式共用相同的业务模块。中心模式增加外部持久化、可选队列与执行节点。当前控制端采用单写，不支持对同一中心安装同时启动多个活跃写进程。

## 01　部署边界与可选组件

![部署边界与可选组件](01-部署边界与可选组件.svg)

### 可以独立选择的组件

| 组件 | 默认或简单配置 | 中心或扩展配置 |
| --- | --- | --- |
| Web 与 API | 浏览器访问回环 HTTP，Vue 构建文件和 API 同站点 | 经 HTTPS 入口转发，支持 NDJSON 和 SSE 持续传输。仓库提供 APISIX 配置样例 |
| 账号 | 本机工作区或邀请登录 | 企业身份通过 OIDC 关联账号。业务身份与外部应用另行配置 |
| 控制进程 | Node.js、NestJS 和 Fastify | 同一控制程序选择不同存储、模型、队列、执行和遥测适配 |
| 数据与检索 | 本机 SQLite、全文索引 | PostgreSQL 持久化，内存恢复业务投影和索引。可启用 S3 兼容对象存储 |
| 任务调度 | 依据持久任务记录在本机调度 | Redis 与 BullMQ 唤醒，最终按当前任务和租约领取 |
| 执行 | 本机 OpenSandbox 或 Docker 直连 | 独立节点分配沙箱，保持一致的镜像与协议 |
| 模型和知识 | 本地模型、自建知识与本地检索 | 远程模型或模型网关、RAGFlow 或统一检索接口。切换方式见知识库章节 |
| 运维 | 结构化日志、备份和隔离演练 | 可另接密钥服务、OTLP 或 Langfuse。外部服务自己有独立运维要求 |

### 安装与入口

工作区声明 Node.js 24.12 或更高版本。项目根安装依赖后，`npm run model` 准备默认模型，`npm run sandbox:setup` 准备工作镜像和隔离组件，`npm run sandbox:check` 核对组件。开发入口为 `npm run dev`。`npm run build` 包含类型检查和构建，`npm run start:built` 启动构建版，独立节点对应 `npm run worker:built`。开发和构建入口不能同时占用同一个数据目录。

平台默认监听 `127.0.0.1:48231`。`PORT` 可改变端口，`MIRA_DATA_DIR` 设置数据目录，缺省为 `.data`。首次转为邀请制之前先在本机账号设置可重新登录的管理员。启用外部站点后必须配置受信任入口、同源路径和正确的域名。独立执行节点默认回环端口 48232，有自己的工作目录和配置，不随用户 Web 入口开放。

## 02　服务如何启动和排空

![服务如何启动和排空](02-服务如何启动和排空.svg)

### 启动和停止的顺序

1. 加载部署配置与托管密钥，核对业务目标，建立本机实例锁。按是否配置 `MIRA_WORKERS` 决定使用独立执行节点还是本机工作区。
2. 本机默认使用 OpenSandbox，Docker 直连单独选择。`text` 仅允许不带外部站点且未强制登录的本机兼容环境。团队入口需隔离执行。缺少镜像或依赖应先完成安装。
3. 打开数据库，检查存储归属与锁。只要选择了中心存储相关配置，信息缺失就停止启动。不能切成新建的空本机数据库造成旧数据消失的假象。
4. 恢复投影、索引、任务和计费状态，配置队列、运行服务、HTTP 边界与页面。确认使用登录限制时有可登录账号。工作进程按当前状态恢复计划和待办。
5. 正常停止时停止接收和调度，关闭服务、队列和开发中间件，卸载本地模型，停止工作区，关闭追踪、中心存储与数据库，最后释放实例锁。部分关闭失败仍继续执行后续清理并报告异常。

## 03　快照恢复到新安装

![快照恢复到新安装](03-快照恢复到新安装.svg)

### 备份中包含什么

本机快照使用受保护的备份目录，含业务资料。中心归档随主密钥保护，当前格式包含文档、附件正文和已绑定的原件。未提交的文件、临时导出和登录票据不作为正式原件恢复。密钥、外部配置、模型文件、隔离镜像、企业账号以及独立删除记录需要另外保管。快照无法重建一个从未保存过的原件。

备份根目录可配置 `MIRA_BACKUP_DIR`。删除和撤权的独立记录使用 `MIRA_RECOVERY_LEDGER_DIR`，应与会一起回滚的副本分开管理。恢复时核对最新的可信记录，过期、范围不一致或已被撤销的副本不能直接作为可用源。

| 任务 | 入口 | 目标边界 |
| --- | --- | --- |
| 本机快照 | `npm run backup` | 仅本机模式，登记快照及完整性信息 |
| 本机恢复 | `npm run restore -- 快照目录 新目录` | 写入不存在的新数据目录，保持原安装不变 |
| 中心备份 | `npm run central:backup` | 中心记录和对象内容必须配套，另存安装配置与原密钥 |
| 本机迁入中心 | `npm run central:import` | 从核实过的本机快照导入新的中心安装标识 |
| 中心恢复 | `npm run central:restore` | 使用新的安装标识。快照含原件时还需要新的对象存储配置 |
| 隔离演练 | 平台管理中的恢复和容量操作 | 使用隔离数据与模拟工作，验证恢复路径。网页不能直接切换生产库 |

本机与中心配置的自动备份缺省都关闭。启用后按各自的间隔、保留期和暂停状态处理。计划调度依赖控制服务运行。过期快照清理与是否继续生成新副本是不同设置。

## 04　依赖故障时的处理边界

![依赖故障时的处理边界](04-依赖故障时的处理边界.svg)

### 恢复后什么可以继续

在新安装核对数据库、对象、索引与权限。旧登录会话和邀请码失效。暂停的任务与业务事件规则按原操作编号核实后分别恢复，企业通知需重新确认。先核对成员、知识授权、岗位、外部 MCP 应用、有效工具定义与业务回执，再决定是否重新启用计划。原来发给外部系统的操作不会因为恢复旧快照自动消失。

单写控制端、数据库写入确认、模型服务吞吐、沙箱并发、外部系统限额和工作区排队分别影响容量。增加执行节点可以缓解工作区不足，不能单独提高所有其他阶段的处理能力。容量和恢复时间要在目标环境按真实工作负载确定。

### 实现入口

- [服务启动](../../../../apps/api/src/bootstrap/main.ts)　`apps/api/src/bootstrap/main.ts`
- [控制端装配](../../../../apps/api/src/bootstrap/http.ts)　`apps/api/src/bootstrap/http.ts`
- [工作区提供方](../../../../packages/runner/src/controller.ts)　`packages/runner/src/controller.ts`
- [存储选择](../../../../apps/api/src/infrastructure/storage/storage.ts)　`apps/api/src/infrastructure/storage/storage.ts`
- [本机快照](../../../../apps/api/src/infrastructure/storage/backup.ts)　`apps/api/src/infrastructure/storage/backup.ts`
- [中心备份](../../../../apps/api/src/infrastructure/storage/central-backup.ts)　`apps/api/src/infrastructure/storage/central-backup.ts`
- [删除记录](../../../../apps/api/src/modules/recovery/recovery-ledger.ts)　`apps/api/src/modules/recovery/recovery-ledger.ts`
- [恢复演练](../../../../apps/api/src/modules/recovery/recovery-exercise.ts)　`apps/api/src/modules/recovery/recovery-exercise.ts`
- [本机工具](../../../../scripts/data.ts)　`scripts/data.ts`
- [中心工具](../../../../scripts/central.ts)　`scripts/central.ts`
- [执行节点](../../../../apps/executor/src/main.ts)　`apps/executor/src/main.ts`

---

上一章　[19 日志与治理](../19-日志与治理/README.md)　·　[本卷目录](../README.md)　·　下一章　[21 跨模块调用链](../21-跨模块调用链/README.md)
