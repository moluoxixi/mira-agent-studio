# T04 · 系统连接修订、模型目录管理与隔离真实试连

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T04` · 第二批（`T01` 完成后启动，与 `T02`、`T07` 独立并行） |
| 目标端 | `platform/v1/` · `apps/api-java` · `packages/contracts` · `apps/web` (`settings/{models,connections}`) |
| 前置业务依赖 | `T01`（建议 `T03` 菜单落位后挂接最终面包屑） |
| 共用文件写锁 | `apps/web/src/modules/settings/models/`、`connections/` |

## 1. 一句话成品目标

在 `apps/api-java` 与 `apps/web` 完整落地**系统连接不可变修订（`023–025`）**、**模型配置版本与企业默认管理（`046/068`）**及**隔离真实试连（`146` + `077` 决定审计）**，严格实现「模型管理权 ≠ 连接凭据访问权」和「改企业默认不改已有 Agent 绑定」。

## 2. 必读权威文档与工程规范

- 模型与连接技术契约：[docs/设计/技术设计/09-模型与连接/README.md](../../docs/设计/技术设计/09-模型与连接/README.md)
- 模型管理交互规范：[docs/设计/交互设计/11-团队与平台设置/README.md](../../docs/设计/交互设计/11-团队与平台设置/README.md#model-admin)
- 数据关系：[docs/设计/评审稿/企业接入数据库设计.md](../../docs/设计/评审稿/企业接入数据库设计.md#model-data)

## 3. 精确代码落点与边界红线

- **SQL 迁移**：`platform/v1/migrations/` 新增 `m_connection(023)`、`m_connection_version(024)`、`m_connection_grant(025)`、`m_model_config(046)`、`m_decision_log(077)`、`m_test_run(146)`（支持 `kind = model_probe`），扩展 `m_tenant_settings(068)` 保存启用模型清单与可空默认模型 `(default_model_id, default_model_ver, model_settings_rev)`
- **Java 控制面**（`apps/api-java/src/main/java/io/mira/platform/`）：
  - 新建子包 `io.mira.platform.model`（`Connections.java`、`Models.java`、`ModelProbe.java`、`ModelStore.java`）并接入 `Main.java`
  - 凭据引用复用 `Secrets.java`，仅在出站请求发送器中按修订解析，绝不返回前端或写入日志
- **前端**：升级 `apps/web/src/modules/settings/connections/` 与 `apps/web/src/modules/settings/models/`
- **红线**：
  1. 连接地址、协议或接收方变化必须生成新 `conn_rev`，绝不覆盖旧修订；仅同一可信目标的密钥轮换可推进 `credential_epoch`；
  2. 模型配置版 `(tenant_id, model_id, model_ver)` 必须二选一绑定「本地制品证明」或「同租户精确 `024` 连接修订」（不可同时为空）；
  3. **试连隔离**：纯「检查配置」不发网络请求；「真实试连」必须单独确认目标、合成输入类别、预算承担方与超时，分项验证普通、流式、结构输出、工具提议与用量，**绝不触发真实业务工具**，且不把原始外部错误或密钥回传网页；
  4. **分权**：`model.view` / `model.manage` / `model.probe` / `model.enable` / `model.default` / `connection.manage` 逐项授权；模型管理员不可查看、导出或替换连接凭据。

## 4. HTTP 接口契约

- `POST /api/v1/connections/list | create | newRevision | rotateCredential | grant | disable`（需 `connection.manage`）
- `POST /api/v1/models/list | saveDraft | checkConfig | probe | publish | enable | setDefault | disable | impactPreview`
  - `list` 对无发现权者不返回名称、数量与引用者；对有查看权者标识四态：`企业已启用` / `本范围可选` / `已绑定` / `当前能调用`
  - `setDefault` 仅接受「已启用 + 对应能力已验证通过」的确切 `(model_id, model_ver)`，并核对 `expectedModelSettingsRev`
  - `disable` 区分 `scope_only`（仅停本范围，不清企业默认）与 `tenant_wide`（同一事务拦截新调用并取消对应默认，不改已有 Agent 绑定，不删未决记录）

## 5. 前端界面与交互细节

- 模型列表支持按本地/远程、提供方、协议、用途、状态筛选，按稳定 `model_id` 展开配置版，展示上下文窗口、最大输出、能力标签、价格状态、最近验证结果（通过 / 未验证 / 失败 / 证据过期）；
- 「设企业默认」弹窗醒目提示「仅建议给新建助手的空项，已有 Agent 绑定不变」；
- 未知价格遇硬预算限制时禁用「真实试连」按钮并通过 `:why` 说明原因与恢复条件。

## 6. 必测用例（正例 + 反例）

1. 连接不可变修订与密钥轮换测试：改目标地址生成新 `conn_rev`，旧模型仍绑原修订不受影响；
2. 模型草稿 → 检查配置（零出站）→ 隔离真实试连（走受控本机 mock 模型服务，分别测普通/流式/结构化/工具提议，确认零工具执行）→ 发布配置版 → 启用 → 设默认；
3. **反例**：
   - 仅持 `model.manage` 调用连接密钥或替换接口返回 `403`；
   - 未启用或验证失败/过期的模型版本设为企业默认返回 `409`；
   - 修改企业默认模型后，已有 Agent 绑定仍保持原 `model_ver` 不变；
   - 企业停用默认模型时，同一事务清空默认设置，并发修改 `model_settings_rev` 冲突返回 `409`。

## 7. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 新增 Java 单元测试 `ModelsTest.java`、`ConnectionsTest.java` 与前端测试全部通过；确认日志与响应零明文密钥。

## 8. 范围外约束

- 不实现模型最终月度对账报表（归 `T15`）、不实现 Agent 换模型发布流程（归 `T10`）。
