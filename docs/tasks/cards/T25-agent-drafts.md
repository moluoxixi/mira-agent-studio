# T25 · 同一助手并行起稿并维护独立测试集

两个作者能分别基于不同版本起稿、比较差异并维护同一助手的测试集，互不覆盖。

| 交付范围 | Java · Web · 领域 |
| --- | --- |
| 前置业务依赖 | `T04`、`T06`、`T35` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [04-Agent与Soul](../../设计/技术设计/04-Agent与Soul/README.md#送审前核对) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#release-model) · [02-Agent与Soul](../../设计/交互设计/02-Agent与Soul/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 草稿与题集](../../../apps/api-java/src/main/java/io/mira/platform/release/Agents.java)和 [Hono 草稿与题集](../../../apps/api-hono/src/modules/release/agents.ts)分别校验稿号、作者和修订。助手共用题集，归档只作用于指定草稿。
- [草稿列表](../../../apps/web/src/modules/workbench/agent/components/DraftList/index.vue)支持从本人发布的版本起稿、比较本人草稿的差异，[编辑器](../../../apps/web/src/modules/workbench/agent/components/DraftEditor/index.vue)处理保存冲突和题集更新。用[编辑器测试](../../../apps/web/src/modules/workbench/agent/studio.test.ts)和[双端发布用例](../../../tests/platform/db03-release.test.mjs)核对默认值、旧修订和改题后重新取证。

## 存储、接口与约束

- `057` 分开稳定身份、稿号、稿修订与来源版本，`072` 关联稳定身份，题集修订与单题指纹分开。原编辑器通过 `POST /api/action` 提交 `agent.save`、`agent.delete`。逐动作核权，按受信租户、稿号、预期修订与原命令防重，不从旧团队参数推断空间。
- `/api/v1/agents/` 的起稿、差异、归档与题集维护分别校验对象和正文权限。与工作台动作共用草稿和修订，不另开保存入口。
- 只在新空稿中提示有权配置的默认模型和套件，允许暂存未完整稿。依赖缺证时明确禁用试跑与送审。候选使用冻结内容，后续草稿修改不覆盖候选。

## 必测正反例

关联验收　[EA02](../01-identity-and-space.md#ea02) · [MV01](../03-agent-versions-and-sharing.md#mv01) · [MV14](../03-agent-versions-and-sharing.md#mv14) · [MV19](../03-agent-versions-and-sharing.md#mv19) · [DA04](../../设计/评审稿/数据库验收场景.md#da04)

1. 用隔离样本从 v1、v3 起两稿，T10 发布后复验。两窗口并改同一稿，迟到者得到冲突和重新比较入口。更新题集不改已发布版。
2. 仅运行者不能查草稿差异。失权后旧窗口保存、复制私稿、伪造来源或绑定未授权环境均被拒。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run test:skills && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不在保存时发布、试跑或切默认。冲突时保留未提交内容，由作者重新确认差异。
