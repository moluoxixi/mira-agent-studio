# Mira Java 后端目录与工程规范

开发与评审同时遵循 [外部工程基准与覆写](../../.agents/rules/standards.md) 和 [Mira 跨端红线](../../.agents/rules/invariants.md)。本应用为当前正式控制面入口（JDK 21 / Maven 3.9 / JUnit），启动与联验见 [README](README.md) 与 [授权部署与联验](../../docs/授权部署与联验.md)。

## 目录与职责分层

采用 Maven 标准布局，生产包根为 [src/main/java/io/mira/platform/](src/main/java/io/mira/platform/)，根包只保留 `Main.java`。HTTP 装配放在 `http`，安装与执行放在 `core`，共用协议放在 `protocol`。其余业务按[仓储归属](../../.agents/rules/data-access.md#ownership)分包。

| 层次 | 位置与强约束 |
| --- | --- |
| HTTP 装配与协议层 | [Main.java](src/main/java/io/mira/platform/Main.java) 与各入口处理器只负责解析输入（复用 [Json.java](src/main/java/io/mira/platform/protocol/Json.java)、[Fields.java](src/main/java/io/mira/platform/protocol/Fields.java)）、鉴权上下文提取、错误转换（[Failure.java](src/main/java/io/mira/platform/protocol/Failure.java)）与响应序列化，不写 SQL 或供应商协议细节 |
| 领域服务与权限层 | 按领域归属组织（如 [Knowledge.java](src/main/java/io/mira/platform/knowledge/Knowledge.java)、[Jobs.java](src/main/java/io/mira/platform/jobs/Jobs.java)），全部依赖经构造器显式注入。每个入口先验身份、租户、资源范围与撤权水位，再执行业务状态机 |
| 存储与事务层 | 各领域以 Java 不可变查询、命令和结果对象调用仓储。按[对象化规范](../../.agents/rules/data-access.md)组合类型化谓词和投影，复用 [Database.java](src/main/java/io/mira/platform/core/Database.java) 的连接、Spring JDBC 事务及受控参数化执行。生成的 `*Store` 仅同包可见，只依赖 [BoundStatements](src/main/java/io/mira/platform/core/BoundStatements.java)，不得暴露执行器、数据库或原始结果集。租户与安装上下文独立 |
| 外部协议适配层 | 独立放在所属业务子包（如 `knowledge/Provider.java`、`Products.java`），供应商专有字段绝不透传至 HTTP 入口或数据库主表 |
| 共享契约与迁移 | 共享[能力依赖图](../../spec/control/capabilities.json)，配置见[独立安装](../../spec/control/db03.md)，有序迁移以 [DB03 清单](../../spec/control/manifest.json)为准。空库、同版重开、受信恢复与拒绝错误摘要必测 |
| 自动化测试 | [src/test/java/io/mira/platform/](src/test/java/io/mira/platform/) 镜像生产包路径以 `*Test.java` 命名；跨进程接口样例归 [tests/platform/](../../tests/platform/) |

[业务装配](src/main/java/io/mira/platform/http/BusinessModules.java)只向使用者注入所需能力。调用方通过领域方法读取[只读投影](src/main/java/io/mira/platform/projection/Projections.java)或提交具体命令。生成查询、命令和仓储均留在所属包，禁止放入公共签名。

## 工程强约束

- **编码纪律**：四空格缩进、每文件一个同名顶级类型、显式导入、不可变传输对象优先使用 `record`、默认包内可见、跨包只公开必要契约。`pom.xml` 已开启 `-Xlint` 与 `failOnWarning=true`，零编译警告通过才算完成。[ArchUnit 检查](src/test/java/io/mira/platform/PackageDependenciesTest.java)验证生产包和顶层类型分别无环（嵌套类归属外层类型），仓储和安装步骤仅取得必要接口。
- **事务与远程解耦**：状态更新、幂等键、发件意图与回执必须在 `Database.transaction` 内原子提交并核验条件更新影响行数；所有 HTTP/OIDC/模型/知识库/网关远程调用一律放在事务外并设显式超时。
- **多租户与 DB03 纪律**：统一使用 `tenant_id` + 平级 `space_id` 与 UTC 毫秒时间戳，严禁引入 `team_id` / `m_team` 或读取旧 DB01 草稿；[构建](pom.xml)已引入 Spring Boot 与 Spring AI，框架适配不得改变业务契约、事务与权限边界，禁止持久化 SDK 运行对象或通过实体映射自动改表。
- **脱敏与测试隔离**：日志和 `Failure` 响应严禁写入密钥、Token、SQL 参数或上游原始异常正文。单测使用 `@TempDir` 与本机受控桩服务，覆盖越权拒绝、跨租户隔离、事务回滚、同键幂等/异文 `409`、撤权即停与重启重开。

## 验证

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
```

涉及存储边界、共享契约或迁移时另跑 `npm run test:architecture`，涉及统一网关和授权时再跑 `npm run authorization:verify`。核对[对象迁移](../../docs/设计/评审稿/双后端一致性与防漂移.md#object-rollout)的同组数据和异常证据。
