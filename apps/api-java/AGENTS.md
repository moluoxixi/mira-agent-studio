# Mira Java 后端目录与开发规范

开发或评审时同时遵循 [Java 服务通用规范](../../.agents/rules/common/java.md)。本应用使用 Java 21、Maven 和 JUnit。构建与启动见 [README](README.md)，工作台接入见[授权联验](../../docs/授权部署与联验.md)。

## 目录与职责

采用 [Maven 标准布局](https://maven.apache.org/guides/introduction/introduction-to-the-standard-directory-layout.html)。生产包根为 [src/main/java/io/mira/platform/](src/main/java/io/mira/platform/)，下表中的 Java 文件均相对该目录。

| 新增或修改的内容 | 位置与职责 |
| --- | --- |
| 启动、HTTP 路由、请求与响应 | [Main.java](src/main/java/io/mira/platform/Main.java) 组装依赖并分发请求。复用 [Json.java](src/main/java/io/mira/platform/Json.java) 和 [Fields.java](src/main/java/io/mira/platform/Fields.java) 解析并校验输入，预期错误用 [Failure.java](src/main/java/io/mira/platform/Failure.java) 表达状态码和业务码 |
| 业务行为、权限和状态变化 | 先找所属业务类，如 [Knowledge.java](src/main/java/io/mira/platform/Knowledge.java)、[Conversations.java](src/main/java/io/mira/platform/Conversations.java)。依赖从构造器传入。新能力有独立的协作对象和边界时，按业务建小写子包 |
| 数据访问与事务 | 领域查询和写入就近维护，需要独立存储类时沿用 [KnowledgeStore.java](src/main/java/io/mira/platform/KnowledgeStore.java) 的组织方式。连接、安装和事务复用 [Database.java](src/main/java/io/mira/platform/Database.java) |
| 外部供应商协议 | 在所属业务子包内实现请求构造与响应解析。知识库适配器实现 [knowledge/Provider.java](src/main/java/io/mira/platform/knowledge/Provider.java)，由 [knowledge/Products.java](src/main/java/io/mira/platform/knowledge/Products.java) 注册和管理传输 |
| 平台 v1 协议与迁移 | 共享说明和 SQL 放在仓库的 [platform/v1/](../../platform/v1/README.md)。变更数据库结构时同步核对[有序迁移与清单](../../platform/v1/migrations/manifest.json)和安装测试 |
| 测试 | [src/test/java/io/mira/platform/](src/test/java/io/mira/platform/) 镜像被测包路径，测试类以 `Test` 结尾。跨进程接口样例放仓库的 [tests/platform/](../../tests/platform/) |

例如接入新的知识库供应商，参照 [Dify.java](src/main/java/io/mira/platform/knowledge/Dify.java) 在 `knowledge/` 下添加适配器，在 `Products` 注册并补 [ProductsTest](src/test/java/io/mira/platform/knowledge/ProductsTest.java)。成员授权和交付前复核留在 `Knowledge`，供应商字段不进入 HTTP 入口。

## 项目约束与验证

- 新文件使用四空格缩进，一个同名顶级类型，显式导入。默认包内可见，跨包只公开调用方需要的类型和方法。不可变数据优先使用 `record`。
- 读取与写入分别核对身份与资源范围，交付外部结果前复查撤权和修订变化。相关状态、幂等记录和回执在 `Database.transaction` 内原子提交，远程调用在事务外执行。
- 用 `@TempDir` 和本机受控服务隔离测试。涉及持久化时验证回滚、重复提交与重开，涉及授权时验证跨租户和撤权拒绝。
- 在仓库根目录运行 `mvn -f apps/api-java/pom.xml test`。当前[编译配置](pom.xml)对原始泛型、未检查操作、意外穿透、`finally` 和资源使用开启警告，警告会使构建失败。优先修正原因。平台接口变更另跑 `npm run platform:verify`，并核对新增接口样例。
