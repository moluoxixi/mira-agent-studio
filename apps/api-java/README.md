# Mira Java 后端

> **早期版本记录。** 仅说明当时的实现与验证范围。正式产品按[双后端交付要求](../../task/backend-delivery.md)从空库独立部署，不使用旧版账号、团队或目录数据。

本模块是独立的 Java 21 进程，直接读取[平台 v1 合同、部署配置和迁移](../../platform/v1/README.md)，使用同一套[原工作台](../../platform/README.md)。当前隔离安装使用[三份有序迁移](../../platform/v1/migrations/manifest.json)，合计 73 张表，支持目录、知识来源、环境与会话验证。部署时选择 Java 或 NestJS。同一安装的写入方由安装凭据和进程写锁共同约束。

## 构建与启动

在仓库根目录使用 JDK 21 和 Maven 3.9 构建。第一次构建会从 Maven Central 下载依赖，测试使用临时目录和本机 HTTP 服务。

```sh
mvn -f apps/api-java/pom.xml package
```

按[共用配置](../../platform/v1/README.md)准备服务器端文件和所引用的环境变量。将配置和可写数据库目录放在工作台静态目录之外。用下列示例中的位置替换为自己的绝对路径。

```sh
export MIRA_PLATFORM_ROOT="$PWD"
export MIRA_PLATFORM_CONFIG=/srv/mira/java/config.json
export MIRA_PLATFORM_DB=/srv/mira/java/control.sqlite
export MIRA_PLATFORM_PORT=4310
java -jar apps/api-java/target/mira-api-java.jar
```

就绪行中的回环地址只提供 API。工作台服务端按[接入说明](../../platform/README.md)设置 `backend` 为 `java`，用对应成员凭据调用服务。浏览器从原工作台登录。内容密钥、上游密钥和被授权的数据集由服务端保管。试连只发送固定探测词。模拟供应商测试通过后仍需对接实际服务验证凭据范围、上游版本和持续可见性。

## 维护与验证

- [Products](src/main/java/io/mira/platform/knowledge/Products.java) 装配 RAGFlow、Dify、FastGPT。每个实现仅构造请求与解析响应。共同传输层拒绝跳转、超时、超限、数据集错配和不完整结果。外部整库只申请经配置的一个数据集，禁止上游写入。[DocumentPage](src/main/java/io/mira/platform/knowledge/DocumentPage.java) 核对已授权的远端文档和片段分页。
- [Knowledge](src/main/java/io/mira/platform/Knowledge.java) 在请求前和结果交付前复查成员、配置、授权和连接修订。运行时原子替换配置文件，密钥值改变需重启。仅在验证通过后允许同源修复，失效或停用不会释放原有身份和范围。
- [Database](src/main/java/io/mira/platform/Database.java) 按共用清单安装空库，重开检查结构、后端和密钥。进程异常退出留下的 `.writer` 目录必须先由运维确认原写入方停止、数据库和外部责任均已核清，再处置。不要指向已有工作台数据库或另一后端的安装。
- [Directory](src/main/java/io/mira/platform/Directory.java) 按[目录说明](../../platform/v1/directory.md)导入受信组织与人员快照，失效资格不得再用。单人离职优先处理，不推进普通同步游标。
- [离线工具](../../platform/v1/operations.md) 仅用于核对 v1 隔离样本和未决动作，预览副本保持冻结。程序、工作台和受信样本通过后仍需真实环境的部署与恢复证据。
- [产品测试](src/test/java/io/mira/platform/knowledge/ProductsTest.java) 检查请求和响应语义。[安装测试](src/test/java/io/mira/platform/InstallationTest.java) 另核配置失效、引用绑定、错误安装和写锁。Java 端通过这些测试后仍需按[双端验收](../../docs/设计/评审稿/双后端一致性与防漂移.md)逐端对照业务预期。
