# Mira Java 后端目录与工程规范

开发与评审同时遵循 [外部工程基准与覆写](../../.agents/rules/standards.md) 和 [Mira 跨端红线](../../.agents/rules/invariants.md)。本应用为当前正式控制面入口（JDK 21 / Maven 3.9 / JUnit），启动与联验见 [README](README.md) 与 [授权部署与联验](../../docs/授权部署与联验.md)。

## 目录与职责分层

采用 Maven 标准布局，生产包根为 [src/main/java/io/mira/platform/](src/main/java/io/mira/platform/)，新功能按领域拆独立小写子包（如 `knowledge/`、`model/`、`agents/`、`sharing/`、`staff/`、`governance/`、`sites/`）：

| 层次 | 位置与强约束 |
| --- | --- |
| HTTP 装配与协议层 | [Main.java](src/main/java/io/mira/platform/Main.java) 与各入口处理器只负责解析输入（复用 [Json.java](src/main/java/io/mira/platform/Json.java)、[Fields.java](src/main/java/io/mira/platform/Fields.java)）、鉴权上下文提取、错误转换（[Failure.java](src/main/java/io/mira/platform/Failure.java)）与响应序列化，不写 SQL 或供应商协议细节 |
| 领域服务与权限层 | 按领域归属组织（如 [Knowledge.java](src/main/java/io/mira/platform/Knowledge.java)、[Conversations.java](src/main/java/io/mira/platform/Conversations.java)），全部依赖经构造器显式注入。每个入口先验身份、租户、资源范围与撤权水位，再执行业务状态机 |
| 存储与事务层 | 领域仓储沿用 [KnowledgeStore.java](src/main/java/io/mira/platform/KnowledgeStore.java) 组织，连接与事务统一复用 [Database.java](src/main/java/io/mira/platform/Database.java)。所有 SQL 参数化绑定且强制带 `tenant_id` 隔离条件 |
| 外部协议适配层 | 独立放在所属业务子包（如 `knowledge/Provider.java`、`Products.java`），供应商专有字段绝不透传至 HTTP 入口或数据库主表 |
| 共享契约与迁移 | 平台 v1 协议与 DB03 有序迁移维护在 [platform/v1/](../../platform/v1/README.md) 及 [manifest.json](../../platform/v1/migrations/manifest.json)，空库安装与重开测试必过 |
| 自动化测试 | [src/test/java/io/mira/platform/](src/test/java/io/mira/platform/) 镜像生产包路径以 `*Test.java` 命名；跨进程接口样例归 [tests/platform/](../../tests/platform/) |

## 工程强约束

- **编码纪律**：四空格缩进、每文件一个同名顶级类型、显式导入、不可变传输对象优先使用 `record`、默认包内可见、跨包只公开必要契约。`pom.xml` 已开启 `-Xlint` 与 `failOnWarning=true`，零编译警告通过才算完成。
- **事务与远程解耦**：状态更新、幂等键、发件意图与回执必须在 `Database.transaction` 内原子提交并核验条件更新影响行数；所有 HTTP/OIDC/模型/知识库/网关远程调用一律放在事务外并设显式超时。
- **多租户与 DB03 纪律**：统一使用 `tenant_id` + 平级 `space_id` 与 UTC 毫秒时间戳，严禁引入 `team_id` / `m_team` 或读取旧 DB01 草稿；后续演进引入 Spring Boot / Spring AI 时保持同一业务契约、事务与权限边界不变，严禁把 SDK 运行对象持久化进数据库。
- **脱敏与测试隔离**：日志和 `Failure` 响应严禁写入密钥、Token、SQL 参数或上游原始异常正文。单测使用 `@TempDir` 与本机受控桩服务，覆盖越权拒绝、跨租户隔离、事务回滚、同键幂等/异文 `409`、撤权即停与重启重开。

## 验证

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
```

涉及架构边界或公共契约变更时，另在根目录运行 `npm run test:architecture`。
