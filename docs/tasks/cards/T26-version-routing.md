# T26 · 多版投放、百人试点与选版冲突

同一助手在不同空间有不同默认版本，试点对象和普通用户都能确认本次使用关系和费用。

| 交付范围 | Java · Web |
| --- | --- |
| 前置业务依赖 | `T11` |
| 准入条件 | 依赖未齐只做隔离样例 |

**必读**　[交付规则](../README.md#rules) · [04-Agent与Soul](../../设计/技术设计/04-Agent与Soul/README.md#新请求原任务和试点怎样选版) · [企业接入数据库设计](../../设计/评审稿/企业接入数据库设计.md#release-model) · [06-对话与任务](../../设计/交互设计/06-对话与任务/README.md#新对话先确认使用范围) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

- [Java 选版](../../../apps/api-java/src/main/java/io/mira/platform/release/Deployments.java)和 [Hono 选版](../../../apps/api-hono/src/modules/release/deployments.ts)分别维护默认与试点修订，按自然人核试点上限、基线资格和付款路径。[投放面板](../../../apps/web/src/modules/workbench/agent/components/SharingBoard/index.vue)设置范围，[对话页](../../../apps/web/src/modules/workbench/chat/pages/db03/index.vue)在首问前确认所选依据。
- [双端投放用例](../../../tests/platform/db03-release.test.mjs)、[试点表单测试](../../../apps/web/src/modules/workbench/agent/studio.test.ts)和[首问交互](../../../apps/web/tests/integration/tasks/db03-transport.integration.ts)核对换默认、重复试点、代付冲突及预览过期后的重新选择。

## 存储、接口与约束

- `062` 的正式投放、范围默认、试点分别修订。`/api/v1/deployments/` 维护默认、试点和停止新增。`/api/v1/agents/resolveRoute` 先核显式选择，再仅在获准自动选择的等价组内按试点、默认、唯一版解析。无权者不见隐藏候选数量。
- 同助手至多一个有效试点，按自然人去重不超 100 人，不含岗位。核双版资格，切默认不改存量绑定。换版另开会话，工作盘、待发步骤和原生号不搬迁。

## 必测正反例

关联验收　[MV02–07](../03-agent-versions-and-sharing.md#mv02) · [MV16](../03-agent-versions-and-sharing.md#mv16) · [X17](../03-agent-versions-and-sharing.md#x17) · [DA03](../../设计/评审稿/数据库验收场景.md#da03)

1. 门店 v1、区域 v2、仓储 v3、区域三人 v4 试点分别命中。失一人只剔该人，失基线整组暂停。第 100 人可纳入，第 101 人、岗位或第二组均拒绝。
2. 同人同版有两条不同付款路径时必须选择。10:00 试点结束、11:00 收尾、10:15 仓储权截止，10:05 只续已核原事项，10:15 禁止仓储发件。机器入口冲突不得猜选。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run test:skills && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不按最大版号自动迁移。撤销默认只影响新选择，旧任务仍按原资格或受限核对。
