# T10 · 隔离试跑、冻结候选和多版发布

同一助手可同时审核几个候选，发布者能核对本稿的必过题、套件和交付模式后独立发布。

| 交付范围 | Java · Web · 领域 |
| --- | --- |
| 前置业务依赖 | `T25`、`T38` |
| 准入条件 | 隔离样本可先做。真实试跑和发布须有 T17 或 T19 对应组合的有效证明，缺证保持关闭。选用知识、工具或分发资产时分别增加 T05、T08 或 T22。 |

**必读**　[交付规则](../README.md#rules) · [04-Agent与Soul](../../docs/设计/技术设计/04-Agent与Soul/README.md#并行修订试跑和发布) · [企业接入数据库设计](../../docs/设计/评审稿/企业接入数据库设计.md#release-model) · [02-Agent与Soul](../../docs/设计/交互设计/02-Agent与Soul/README.md) · [11-运行环境](../../docs/设计/技术设计/11-运行环境/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [Java 发布](../../apps/api-java/src/main/java/io/mira/platform/release/Releases.java)和 [Hono 发布](../../apps/api-hono/src/modules/release/releases.ts)核对必过题、交付方式和候选修订。[Java 试跑收件](../../apps/api-java/src/main/java/io/mira/platform/http/TrialEvents.java)与 [Hono 试跑收件](../../apps/api-hono/src/http/trials.ts)处理[编辑器回执](../../apps/web/src/modules/workbench/agent/trial.ts)，[审核中心](../../apps/web/src/modules/management/reviews/pages/db03/index.vue)按候选审核和发布。
- [双端发布用例](../../tests/platform/db03-release.test.mjs)和[工作台试跑用例](../../apps/web/tests/integration/agents/db03-trial.integration.ts)核对断流、过期证明、自审拒绝及预留版号乱序发布。本机隔离试跑只验证演练组合，实发仍需对应环境证明。

## 存储、接口与约束

- 编辑器通过 `POST /api/run` [直接接收试跑结果](../../docs/设计/技术设计/03-前端架构/README.md#vue-与-mira-的任务事件)。按原命令和稿修订核 `146/147` 的隔离许可、占用与回收。未完成的试跑不得转为正式任务或生成成功证明。
- [编辑器送审](../../apps/web/src/modules/workbench/agent/components/DraftEditor/index.vue)、审核中心的决定与发布、[创建回滚稿](../../apps/web/src/modules/workbench/agent/components/DraftList/index.vue)均走 `/api/v1/agents/`，各核原命令与预期修订。旧动作不得绕过审核或另发一版。
- 按[试跑收件](../../docs/设计/技术设计/03-前端架构/README.md#试跑收件)核对完整交付。收件前停止、会话变更、审批页重开和题集并发改动均不能多出成功证明或审核单。
- `058` 仅在来源需要预授时为唯一候选预留不可执行的版号。通常在发布时分配。`059` 发布内容不可变，`055` 记录本地接收和授权依据，`060` 锁定依赖。先覆盖无外部知识和工具的助手。发布不自动投放。
- `requireTests` 为关时无显式必过题可标未验证，有必过题则逐题核成功。为开时须有本稿匹配的成功试跑，未显式选填的题默认必过。核 `draft_rev`、配置、题集修订、逐题指纹、评分规则及流式或整段模式。
- 高影响操作核两位不同合格自然人和实际受益关系。生效前重验权限、来源、环境和证明。试跑无真实业务写入，结束立即释放。

## 必测正反例

关联验收　[BA27 试跑](../01-identity-and-space.md#ba27) · [MV01](../03-agent-versions-and-sharing.md#mv01) · [MV06](../03-agent-versions-and-sharing.md#mv06) · [MV14](../03-agent-versions-and-sharing.md#mv14) · [MV19](../03-agent-versions-and-sharing.md#mv19) · [DA05](../../docs/设计/评审稿/数据库验收场景.md#da05)

1. v5 预留待批时先发 v6，之后仍可发 v5。回滚基于旧版生成新号，不恢复旧授权。逐一验证开关、无题、全选填与显式必过的组合。
2. 从原编辑器分别试流式、整段和中断。核正式任务与工具写入增量均为零，占用回收有证。旧指纹、题目变化、整段证明申请流式、审核人离岗、本人换账号自审均拒。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:domain && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不改变默认或在途任务。失效候选重新取证，原发布内容不覆写。
