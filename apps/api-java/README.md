# Mira Java 后端

[开发规范](AGENTS.md) · [工作台启动与授权联验](../../docs/授权部署与联验.md)

本模块是独立的 Java 21 进程，读取[平台 v1 合同、部署配置和迁移](../../platform/v1/README.md)。新建 [DB03 本地安装](../../platform/v1/db03.md)使用[独立迁移清单](../../platform/v1/migrations/db03/manifest.json)。下文[原工作台](../../platform/README.md)使用[三份有序迁移](../../platform/v1/migrations/manifest.json)，合计 73 张表。两种配置和数据目录分开，安装凭据和进程写锁共同约束写入方。

DB03 使用 [Spring Boot 入口](src/main/java/io/mira/platform/Db03Application.java)装配回环 HTTP 服务。[Spring MVC 异步请求](https://docs.spring.io/spring-framework/reference/6.2/web/webmvc/mvc-ann-async.html) 在虚拟线程上处理事件流，订阅期间持续检查主体和原任务权限。登录验证使用 Spring Security 的 JWT 解码器。能力路由按安装清单注册，连接、模型和 Agent 访问仍逐次核准。

[数据库事务](src/main/java/io/mira/platform/Database.java)由 Spring JDBC 事务管理器在安装独占的 SQLite 连接上执行。读写前核独立见证，事务内准备变更，提交后再公布见证进度。外部请求在事务外进行。保留原工作台的启动与迁移路径，两条链独立测试。

## 构建与启动

在仓库根目录使用 JDK 21 和 Maven 3.9 构建。第一次构建会从 Maven Central 下载依赖，测试使用临时目录和本机 HTTP 服务。

```sh
mvn -f apps/api-java/pom.xml package
```

核对重复构建时，保持源码、依赖、JDK 和 Maven 版本一致。[JAR 插件](https://maven.apache.org/plugins/maven-jar-plugin/jar-mojo.html#forceCreation)每次先生成新的原始包，避免再次打入上次合并的依赖。下列命令保留已有 `MAVEN_OPTS`，仅在子进程中将 [JDK 属性文件的时间注释](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/util/Properties.html)固定为 [pom.xml](pom.xml) 中的 `project.build.outputTimestamp`。比较两次输出的 SHA-256，两个值应相同。

```sh
(
  set -e
  export MAVEN_OPTS="${MAVEN_OPTS:-} -Djava.properties.date=2026-12-21T00:00:00Z"
  for attempt in 1 2; do
    mvn -f apps/api-java/pom.xml package
    shasum -a 256 apps/api-java/target/mira-api-java.jar
  done
)
```

按[共用配置](../../platform/v1/README.md)准备服务器端文件和所引用的环境变量。将配置和可写数据库目录放在工作台静态目录之外。用下列示例中的位置替换为自己的绝对路径。

```sh
export MIRA_PLATFORM_ROOT="$PWD"
export MIRA_PLATFORM_CONFIG=/srv/mira/java/config.json
export MIRA_PLATFORM_DB=/srv/mira/java/control.sqlite
export MIRA_PLATFORM_PORT=4310
java -jar apps/api-java/target/mira-api-java.jar
```

以上命令启动独立 v1 接口。需要工作台页面和企业登录时按[授权联验](../../docs/授权部署与联验.md)启动。内容密钥、上游密钥和被授权的数据集由服务端保管。试连只发送固定探测词。模拟供应商测试通过后仍需对接实际服务验证凭据范围、上游版本和持续可见性。

## 维护与验证

- [Products](src/main/java/io/mira/platform/knowledge/Products.java) 装配 RAGFlow、Dify、FastGPT。每个实现仅构造请求与解析响应。共同传输层拒绝跳转、超时、超限、数据集错配和不完整结果。外部整库只申请经配置的一个数据集，禁止上游写入。[DocumentPage](src/main/java/io/mira/platform/knowledge/DocumentPage.java) 核对已授权的远端文档和片段分页。
- [Knowledge](src/main/java/io/mira/platform/Knowledge.java) 在请求前和结果交付前复查成员、配置、授权和连接修订。运行时原子替换配置文件，密钥值改变需重启。仅在验证通过后允许同源修复，失效或停用不会释放原有身份和范围。
- [Database](src/main/java/io/mira/platform/Database.java) 按共用清单安装空库，重开检查结构、后端和密钥。进程异常退出留下的 `.writer` 目录必须先由运维确认原写入方停止、数据库和外部责任均已核清，再处置。不要指向已有工作台数据库或另一后端的安装。
- [Directory](src/main/java/io/mira/platform/Directory.java) 按[目录说明](../../platform/v1/directory.md)导入受信组织与人员快照，失效资格不得再用。单人离职优先处理，不推进普通同步游标。
- [离线工具](../../platform/v1/operations.md) 仅用于核对 v1 隔离样本和未决动作，预览副本保持冻结。程序、工作台和受信样本通过后仍需真实环境的部署与恢复证据。
- [产品测试](src/test/java/io/mira/platform/knowledge/ProductsTest.java) 检查请求和响应语义。[安装测试](src/test/java/io/mira/platform/InstallationTest.java) 另核配置失效、引用绑定、错误安装和写锁。变更接口时按平台和授权联验用例核对业务结果。
