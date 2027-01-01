# T00 · 从空库安装并安全重开 DB03

让一套仅有 Java 的安装从空库启动并重开，拒绝错误安装、摘要漂移和第二写入者。

| 交付范围 | Java · 安装 |
| --- | --- |
| 前置业务依赖 | 无 |
| 准入条件 | 仅用独立空目录与专用测试库，不接入既有工作台数据。 |

**必读**　[交付规则](../README.md#rules) · [分阶段实施清单](../../设计/评审稿/分阶段实施清单.md#early) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#migration) · [双后端一致性与防漂移](../../设计/评审稿/双后端一致性与防漂移.md#physical) · [01-工程与模块](../../设计/技术设计/01-工程与模块/README.md) · [平台演进方案](../../设计/平台演进方案.md#stack-choice) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Main](../../../apps/api-java/src/main/java/io/mira/platform/Main.java) 按配置进入 [Spring Boot](../../../apps/api-java/src/main/java/io/mira/platform/http/ControlApplication.java)。[Database.open](../../../apps/api-java/src/main/java/io/mira/platform/core/Database.java) 取得[写锁](../../../apps/api-java/src/main/java/io/mira/platform/core/Lease.java)，[Migrations](../../../apps/api-java/src/main/java/io/mira/platform/core/Migrations.java) 按 [DB03 清单](../../../spec/control/manifest.json)核对摘要、实际结构和追加步骤。
- [Java 安装测试](../../../apps/api-java/src/test/java/io/mira/platform/core/InstallationTest.java)核重开与进程中断，[平台回归](../../../tests/platform/db03-core.test.mjs)核最小安装与增量升级，[跨栈拒绝用例](../../../tests/platform/storage.test.mjs)核安装归属。

本地只覆盖 SQLite。PostgreSQL 需独立实现和验收。

## 存储、接口与约束

- 先核 `005` 租户、`013/014` 两级受控内容的最小父项及访问边界。固定 `001` 安装、方言、DB03 基线、可用能力、结构摘要、写入代次和恢复点，按清单递归核父项。控制、独立见证、节点、G 分库存证。每个领域在自己的卡中追加有序迁移，合入清单时复查摘要和重开。
- DB03 新装从独立清单的 `core/001.sql` 开始。旧链 `001.sql–003.sql` 保持原字节。不执行旧链再删表，不在旧库上试装。已发布脚本只追加。
- 按安装版本和能力启用[领域查询与命令](../../../.agents/rules/data-access.md)、初始化写入、后台作业和入口。最小安装仅预编译已启用域的语句。按[能力依赖](../../../spec/control/capabilities.json)核对前置项和环路，启动失败须保持原库与见证不变。[存储回归](../../../tests/platform/storage.test.mjs)核对分期清单与网关归属，PF07 核验两端安装与写锁隔离。
- 安装输入缺版本或未声明方言时拒启。安装前后核相同的写锁与结构，`POST /api/v1/session` 未认证时不得产生业务写入。按申报分别核 SQLite、PostgreSQL，不跨方言代签。

## 必测正反例

关联验收　[BA01–06](../01-identity-and-space.md#ba01) · [EA37–42](../01-identity-and-space.md#ea37) · [DA16](../../设计/评审稿/数据库验收场景.md#da16)

1. 空目录安装 → 退出 → 原配置重开。比对实际对象、依赖、版本和首次安装次数，空库中退役 19 项及未开条件组均为零。
2. 改脚本摘要、截断安装、换安装号、并发启动或指向旧工作台库，逐项拒绝，不改原数据。中断恢复后不得重复执行已提交步骤。
3. 无知识包的最小安装能重开。核已登记版本和摘要后追加一项获批迁移，原安装再开两次只执行一次，结果与同版新装一致。此卡只签 Java 安装分支，业务联验归 T43，Hono 另验。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:architecture
```

提交清单摘要、实际对象差异、重开和写锁证据。每次追加迁移复跑此组用例。

**范围外与回退**　不搬迁历史库，不预建全量 185 张表，不将控制库用作独立见证。失败保留现场，恢复到同栈已校验的安装点。
