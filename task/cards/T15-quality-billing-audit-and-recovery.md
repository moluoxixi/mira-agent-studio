# T15 · 回答质量与逐行数据核验、用量预算唯一结算、审计日志与灾备恢复

> **用法**：直接交给 AI 编码代理执行。严禁本地 `git push`。

| 字段 | 内容 |
| --- | --- |
| 编号 / 阶段 | `T15` · 第五批（依赖 `T09`, `T10`, `T12`；与 `T14`、`T16` **可并行**） |
| 目标端 | `platform/v1/` · `apps/api-java` · `apps/api` (备份脚本) · `apps/web` (`management/{quality,verification,usage,logs,governance,recovery}`) |
| 前置业务依赖 | `T09`, `T10`, `T12` |
| 共用文件写锁 | `apps/web/src/modules/management/{quality,verification,usage,logs,governance,recovery}/` |

## 1. 一句话成品目标

补齐企业生产治理与运营闭环：**回答质量抽检与逐行数据核验**、**调用前预算预留与唯一结算台账（按 Agent 版本与使用关系分账）**、**脱敏操作审计与系统日志及留存策略**、以及**独立见证与同安装同版 DB03 受信备份恢复演练**。

## 2. 必读权威文档与工程规范

- 质量与数据核验：[docs/设计/技术设计/15-回答质量与数据核验/README.md](../../docs/设计/技术设计/15-回答质量与数据核验/README.md) · [docs/设计/交互设计/09-回答质量与核验/README.md](../../docs/设计/交互设计/09-回答质量与核验/README.md)
- 用量与预算：[docs/设计/技术设计/18-用量与预算/README.md](../../docs/设计/技术设计/18-用量与预算/README.md) · [docs/设计/评审稿/企业接入数据库设计.md](../../docs/设计/评审稿/企业接入数据库设计.md#model-data)
- 日志、留存与灾备：[docs/设计/技术设计/19-日志与治理/README.md](../../docs/设计/技术设计/19-日志与治理/README.md) · [docs/设计/技术设计/20-部署与恢复/README.md](../../docs/设计/技术设计/20-部署与恢复/README.md) · [docs/设计/交互设计/12-用量日志与恢复/README.md](../../docs/设计/交互设计/12-用量日志与恢复/README.md)

## 3. 精确代码落点与边界红线

- **SQL 迁移**：
  - 质量核验：`m_answer_feedback(148)`、`m_quality_case(149)`、`m_assessment(150)`、`m_verify_batch(151)`
  - 计量预算：`m_price_version(167)`、`m_budget_rule(169)`、`m_metered_call(188)` 及预留/唯一结算/更正追加表（领域 13）
  - 治理与日志：操作审计、系统日志策略 `m_log_policy`、留存与保全、异常处置、备份策略 `m_backup_policy`、恢复动作 `m_recovery_action` 及独立见证 `082–083`（领域 16–18）
- **Java 控制面**：新建 `io.mira.platform.governance`（`QualityService.java`、`VerificationService.java`、`BillingLedger.java`、`AuditLogs.java`、`RetentionAndRecovery.java`）并接入 `Main.java`
- **前端**：升级 `apps/web/src/modules/management/{quality,verification,usage,logs,governance,recovery}/` 接入 Java 平台接口
- **备份与恢复工具**：对齐 `scripts/data.ts`、`scripts/central.ts` 与 Java `platform/v1/operations.md` 的离线检查、密封备份与隔离还原预览
- **红线**：
  1. **调用前预留、终态唯一结算**：首次有成本的试连、模型推理或工具调用必须先完成预算预留；未发释放，已发未决保留占用，每笔实际调用只认**唯一结算来源**，差额只追加更正不覆写原账；
  2. **管理/付款权 ≠ 正文阅读权**：运营分析默认返回汇总统计，付款方与聚合查看者无正文授权绝不可读取或导出会话原文、私稿或业务原件；相邻汇总存在推断风险时限制明细导出；
  3. **脱敏审计**：普通日志与操作审计严禁写入明文密钥、Token、完整提示词、私稿或业务原文；导出与日志下载单独核权；
  4. **灾备防复活**：自动删除默认关闭（7 类数据留存 1–3650 天可配），存在保全、审批、未决回执或费用争议时阻断删除；从备份恢复只允许同安装、同栈、同 DB03 版本，恢复前必须隔离、升代次、清缓存并核独立见证水位，**绝不复活已删数据或已撤销权限**。

## 4. 必测用例（正例 + 反例）

1. **逐行数据核验与质量抽检**：对多行表格答案发起逐行核验并标记偏差/人工评价；无正文权抽查者仅见统计汇总、调明细导出返 `403`；
2. **预留、超限与唯一结算**：并发调用触发日预算上限精确拦截；未发请求释放预留；重试/断流补读不重复结算；更正追加保留原账；
3. **审计全链串联与脱敏检查**：从一次受理反查到版本、授权修订、模型/工具调用、网关原单与交付；扫描日志与审计库断言零 Token/密钥/明文提示词；
4. **留存与受信恢复**：对带未决回执的记录尝试留存删除被保全拦住；密封备份后删某记录并推进撤权水位，恢复隔离预览校验不复活已删记录与旧权；
5. **前端与平台回归**：跑通 `tests/platform/operations.test.mjs`、`storage.test.mjs`、`apps/web/tests/integration/billing/billing-vue.integration.ts`、`governance/*.integration.ts`、`quality/quality-templates.integration.ts`。

## 5. 验收命令与完成定义（DoD）

```sh
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run typecheck -w @mira/web && npm run test:web && npm run test:architecture
```

- 全部通过，并产出脱敏审计样例与备份恢复演练通过日志。

## 6. 范围外约束

- 只管 AI 资源配额（token/调用次数/费用），严禁在配额页配置企业仓库出库量或业务金额。
