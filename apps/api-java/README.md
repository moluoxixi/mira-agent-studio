# Mira Java 后端

[开发规范](AGENTS.md) · [工作台启动与授权联验](../../docs/授权部署与联验.md)

[Java 入口](src/main/java/io/mira/platform/Main.java)只接受 [DB03 配置](../../spec/control/db03.md)。程序按[能力依赖](../../spec/control/capabilities.json)和[独立迁移清单](../../spec/control/manifest.json)核对安装，缺少版本、结构或凭据错误均拒绝启动。首次安装须使用新目录。保留旧库原件，禁止自动导入。

DB03 使用 [Spring Boot 入口](src/main/java/io/mira/platform/http/ControlApplication.java)装配回环 HTTP 服务。[Spring MVC 异步请求](https://docs.spring.io/spring-framework/reference/6.2/web/webmvc/mvc-ann-async.html) 在虚拟线程上处理事件流，订阅期间持续检查主体和原任务权限。登录验证使用 Spring Security 的 JWT 解码器。能力路由按安装清单注册，连接、模型和 Agent 访问仍逐次核准。

[数据库事务](src/main/java/io/mira/platform/core/Database.java)由 Spring JDBC 事务管理器在安装独占的 SQLite 连接上执行。读写前核独立见证，事务内准备变更，提交后再公布见证进度。外部请求在事务外进行。安装锁、写者代次和独立见证共同约束写入权。

[ControlServer](src/main/java/io/mira/platform/http/ControlServer.java)负责请求入口，[BusinessModules](src/main/java/io/mira/platform/http/BusinessModules.java)按能力注入依赖。领域包独立持有生成的仓储，跨域读写遵循[仓储归属](../../.agents/rules/data-access.md#ownership)。例如[任务服务](src/main/java/io/mira/platform/jobs/Jobs.java)核对知识引用后，通过知识领域登记来源，两个步骤共享本次提交的事务。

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

使用企业登录、独立权限中心、门户和网关时，按[授权部署与联验](../../docs/授权部署与联验.md)安装依赖并构建工作台。从根目录在空目录首装一次，后续复用该安装。双击脚本使用同一份 Java 配置。

```sh
npm run authorization -- init java
npm run authorization -- java
```

默认工作台端口为 58150。直接运行 `npm run platform:java` 前请按[独立安装](../../spec/control/db03.md)准备 DB03 配置、数据库路径和独立密钥，默认端口为 4310。两种方式均进入同一个 Spring Boot 控制面。工作台构建由 [Workbench](src/main/java/io/mira/platform/http/Workbench.java) 按静态资源白名单提供。配置、凭据、数据库和见证不得放入静态目录。

## 维护与验证

- [Products](src/main/java/io/mira/platform/knowledge/Products.java) 装配 RAGFlow、Dify、FastGPT。每个实现仅构造请求与解析响应。共同传输层拒绝跳转、超时、超限、数据集错配和不完整结果。外部整库只申请经配置的一个数据集，禁止上游写入。[DocumentPage](src/main/java/io/mira/platform/knowledge/DocumentPage.java) 核对已授权的远端文档和片段分页。
- [知识库](src/main/java/io/mira/platform/knowledge/Knowledge.java) 在请求前和结果交付前复查成员、配置、授权和连接修订。仅在验证通过后允许同源修复，失效或停用不会释放原有身份和范围。
- [Database](src/main/java/io/mira/platform/core/Database.java) 按共用清单安装空库，重开检查结构、后端和密钥。进程异常退出留下的 `.writer` 目录必须先由运维确认原写入方停止、数据库和外部责任均已核清，再处置。不要指向已有工作台数据库或另一后端的安装。
- [同安装恢复](../../spec/control/operations.md)核验原控制库、独立见证、密钥与未决操作。冻结副本须经独立审批和原安装核对后才能放行。
- [产品测试](src/test/java/io/mira/platform/knowledge/ProductsTest.java) 检查请求和响应语义。[安装测试](src/test/java/io/mira/platform/core/InstallationTest.java) 另核错配密钥、错误安装和写锁。变更接口时按平台和授权联验用例核对业务结果。
