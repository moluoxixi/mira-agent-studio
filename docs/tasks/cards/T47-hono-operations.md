# T47 · Hono 岗位、质量、治理与恢复

在 Hono 侧独立验收岗位触发、逐行复核、运营账单和受信恢复，复跑已开启的专项。

| 交付范围 | Hono · Web · 运维 |
| --- | --- |
| 前置业务依赖 | `T46` |
| 准入条件 | 仅在 Java 签收、Hono 正式业务另行启动后执行。此前只保留 `GET /healthz`。 |

**必读**　[交付规则](../README.md#rules) · [13-数字员工](../../设计/技术设计/13-数字员工/README.md) · [15-回答质量与数据核验](../../设计/技术设计/15-回答质量与数据核验/README.md) · [18-用量与预算](../../设计/技术设计/18-用量与预算/README.md) · [19-日志与治理](../../设计/技术设计/19-日志与治理/README.md) · [20-部署与恢复](../../设计/技术设计/20-部署与恢复/README.md) · [双后端一致性与防漂移](../../设计/评审稿/双后端一致性与防漂移.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

[Hono 工程规范](../../../apps/api-hono/AGENTS.md) · [外部工程基准](../../../.agents/rules/standards.md)。[岗位](../../../apps/api-hono/src/modules/staff/public.ts)、[质量与治理](../../../apps/api-hono/src/modules/governance/public.ts)、[预算](../../../apps/api-hono/src/modules/budget/public.ts)和[恢复](../../../apps/api-hono/src/modules/governance/recovery.ts)共用同版工作台。[可选能力](../../../apps/api-hono/src/modules/authoring/public.ts)另验[报表](../../../tests/platform/db03-intake.test.mjs)和[网页](../../../tests/platform/db03-sites.test.mjs)。[500 次业务查询](../../../tests/platform/db03-enterprise-read.test.mjs)逐笔核对实收与结算，[恢复测试](../../../tests/platform/db03-governance-recovery.test.mjs)核对保全、审批与解冻。

## 存储、接口与约束

- 按 T14、T15、T30、T31、T33、T48 的岗位、核验、计量、通知与恢复契约复跑。任务、触发、费用和原始权限分别留证。可选能力以本安装实际登记为准。
- 启用专项时同步执行 T28、T16、T34 的相同 UI 及存储断言，未启用时校验无物理组、无入口和直调拒绝。

## 必测正反例

关联验收　[BA52–61](../01-identity-and-space.md#ba52) · [G12–16](../03-agent-versions-and-sharing.md#g12) · [DA15](../../设计/评审稿/数据库验收场景.md#da15)

1. 验证限时委托、跨日触发、500 次调用计数、断点续查和冻结预览。对比同等输入的业务后果和错误分类。
2. 复用旧身份、越权导出、将 Java 备份导入 Hono、未开启能力写库均被阻断。

## 完成定义

```sh
set -e
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不迁移另一安装的数据。恢复只使用本安装同版材料。
