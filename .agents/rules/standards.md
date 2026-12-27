# 外部工程基准与项目覆写

按维度选取可核对的上游依据。表中的语言和协议建议按项目所用技术映射，新增的对象化、数据隔离、分页和审查要求是 Mira 的项目决定。参考资料不构成引入新依赖或改写既有协议的授权。

**冲突优先级**：[Mira 跨端红线](invariants.md) ＞ 对应域 `AGENTS.md` ＞ 本文件覆写项 ＞ 上游外部基准。

<a id="engineering"></a>

## 工程依据与适用边界

| 维度 | 上游依据 | 适用范围 |
| --- | --- | --- |
| **Java / TS / REST API** | [Google Java Style](https://google.github.io/styleguide/javaguide.html) · [Google TS Style](https://google.github.io/styleguide/tsguide.html) · [Google AIP](https://google.aip.dev/) | Java 后端、TS 共享包与前后端接口契约 |
| **Vue 3** | [Vue 官方 Style Guide](https://vuejs.org/style-guide/) | 工作台组件、组合式函数与模板 |
| **Hono** | [Hono 官方最佳实践](https://hono.dev/docs/guides/best-practices) | Hono HTTP 路由、中间件与测试 |
| **应用与接口安全** | [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) | 鉴权、密钥、输入边界与隔离执行 |
| 数据查询与仓储 | [Microsoft EF Core 查询](https://learn.microsoft.com/en-us/ef/core/querying/) · [Spring Data Specifications](https://docs.spring.io/spring-data/jpa/reference/jpa/specifications.html) · [OWASP 参数绑定与允许列表](https://cheatsheetseries.owasp.org/cheatsheets/SQL_Injection_Prevention_Cheat_Sheet.html) | 采用对象表达查询、组合谓词与参数绑定的原则，执行[项目数据访问规范](data-access.md)。Java 沿用 Spring JDBC，TS 沿用对应数据库适配器 |
| 接口演进 | Google AIP [修订校验](https://google.aip.dev/154) · [请求标识](https://google.aip.dev/155) · [分页](https://google.aip.dev/158) | 保持资源修订、请求防重、确定分页和业务错误语义。当前内部接口采用下列一次切换规则 |
| 可访问性 | [W3C WCAG 2.2 悬停与聚焦](https://www.w3.org/WAI/WCAG22/Understanding/content-on-hover-or-focus.html) | 提示支持键盘和鼠标，可关闭、移入、保持阅读。工程约定额外要求说明禁用原因和恢复条件 |
| 工具定义与调用 | [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) | 按端点实际协商版本核对列举、参数和结果。来源注解逐项核实，不能据此减免意图确认、授权或审核 |

## 相对上游的项目覆写

1. **Java 格式与编译门禁**：统一采用 **4 空格缩进**（覆盖 Google Java Style 的 2 空格），且强制 `-Xlint` 与 `failOnWarning=true` 零警告通过。
2. **TypeScript 外部边界**：所有外部输入与跨端返回值从 `unknown` 按契约收窄，不以 `any`、双重断言或非空断言掩盖契约错误。
3. **投用前统一契约**　内部接口、数据对象、工作台、两个后端、测试和样例在一次变更中切到同一目标。删除失效的入口、字段、转换器、开关和仅服务旧格式的测试。禁止双读双写、兼容别名、按版本分流和无调用方的备用实现。外部协议按确有需要的规格实现。资源更新带预期修订，冲突返回 `409`。列表有界分页并在并列排序键后补唯一键。
4. **数据访问与首装**　读写执行[对象化规范](data-access.md)，原生例外按[清单](data-access.md#exceptions)核对。目标只有当前 DB03 空库初始化、同版本重开和同安装受信恢复。无旧系统导入、旧字段回填或旧库升级脚本。已登记的有序迁移按校验规则处理，不得篡改摘要、自动删库或自动回退。
5. **OIDC / 浏览器登录补强**：登录采用授权码模式 + PKCE S256 + 一次性 `state`/`nonce`，回调严格匹配预登记白名单并校验签名算法白名单与 `iss`/`sub`/`aud`/`azp`。
6. **合入评审**　变更说明列出业务结果、受影响的调用方与权限边界、结构变更、错误恢复、可观察指标、发布与回退。审查者沿入口追到存储和外发，用同一正反例核双方。领域模型、HTTP 数据、持久化结果分别定义，日志不得泄露私稿或凭据。核对取消与超时、部分失败、重复投递、跨空间和作废请求。格式、类型、架构检查、单元及独立安装测试以对应域命令为准。
7. **质量与运维**　高频接口给出请求规模、并发、P95/P99、失败分布、数据库往返与预算。报告绑定版本、构建、配置和样本。用可聚合的低基数标签标记阶段与错误，禁止把用户、资源名、完整查询或密钥放进指标标签。拒绝把平均值、跳过样例和模拟结果充当现场通过。
8. **删减评审**　每个新入口、表、抽象、后台任务、依赖和缓存说明实际使用者及不复用的理由。无独立规则的转发层应合并。优先复用已有事务、事件、计费、权限、编辑器与试跑。至少核查一个调用方、一次失败及对应的删除项。相同事实只保存一份，索引等派生数据须能从来源重建。
