# 外部工程基准与项目覆写

通用编码、框架与安全规范直接遵循下表上游，每个正交维度仅认唯一基准；正文仅记录与上游不同的项目覆写，不再复述通用常识。

**冲突优先级**：[Mira 跨端红线](invariants.md) ＞ 对应域 `AGENTS.md` ＞ 本文件覆写项 ＞ 上游外部基准。

## 单一上游基准

| 维度 | 唯一上游基准 | 适用范围 |
| --- | --- | --- |
| **Java / TS / REST API** | [Google Java Style](https://google.github.io/styleguide/javaguide.html) · [Google TS Style](https://google.github.io/styleguide/tsguide.html) · [Google AIP](https://google.aip.dev/) | Java 后端、TS 共享包与前后端接口契约 |
| **Vue 3** | [Vue 官方 Style Guide](https://vuejs.org/style-guide/) | 工作台组件、组合式函数与模板 |
| **Hono** | [Hono 官方最佳实践](https://hono.dev/docs/guides/best-practices) | Hono HTTP 路由、中间件与测试 |
| **应用与接口安全** | [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) | 鉴权、密钥、输入边界与隔离执行 |

## 相对上游的项目覆写

1. **Java 格式与编译门禁**：统一采用 **4 空格缩进**（覆盖 Google Java Style 的 2 空格），且强制 `-Xlint` 与 `failOnWarning=true` 零警告通过。
2. **TypeScript 外部边界**：所有外部输入与跨端返回值从 `unknown` 按契约收窄，不以 `any`、双重断言或非空断言掩盖契约错误。
3. **API 演进与列表查询**：公共字段演进严格走「新增可选 → 并行兼容 → 调用方清零后退役」；资源更新携带预期修订号（乐观锁失配返回 `409`）；列表查询强制有界分页并在并列排序键后补稳定主键。
4. **数据库迁移纪律**：已发布迁移脚本不可原地修改，只允许追加编号迁移；线上兼容结构变更拆分为「扩展新列/表 → 双写回填 → 切读收缩」。
5. **OIDC / 浏览器登录补强**：登录采用授权码模式 + PKCE S256 + 一次性 `state`/`nonce`，回调严格匹配预登记白名单并校验签名算法白名单与 `iss`/`sub`/`aud`/`azp`。
