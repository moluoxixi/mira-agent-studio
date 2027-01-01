# T18 · Java 与 Hono 独立安装的最终对照验收

在两个互不依赖的安装上运行同一组断言，给出逐端通过范围和有证据的差异。

| 交付范围 | 双端 · 同一工作台 |
| --- | --- |
| 前置业务依赖 | `T47` |
| 准入条件 | T43 签收后，正式启动 T18 即启动 Hono 业务交付，也可另行明确授权。先从 T44 实施，T47 完成后再执行本卡的最终对照。启动前仅保留 `GET /healthz`。 |

**必读**　[交付规则](../README.md#rules) · [双后端一致性与防漂移](../../设计/评审稿/双后端一致性与防漂移.md#record) · [平台演进方案](../../设计/平台演进方案.md#delivery) · [21-跨模块调用链](../../设计/技术设计/21-跨模块调用链/README.md) · [13-业务全流程](../../设计/交互设计/13-业务全流程/README.md) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

[双端验收入口](../../../tools/verify/check-platform.mjs)锁定源码、工作台、可执行包、迁移和样本，[测试发现](../../../tools/verify/test-suites.ts)登记分组和下限。[安装夹具](../../../tests/platform/db03-fixture.mjs)逐端启动实际进程，[证据校验](../../../tools/verify/platform-evidence.mjs)逐组拒绝漏跑、跳过、重复或串用记录。对照 [Hono 工程规范](../../../apps/api-hono/AGENTS.md)、[外部工程基准](../../../.agents/rules/standards.md)和 [Java 签收卡](T43-java-release.md)复核 T44 至 T47。

## 存储、接口与约束

- 同一前端摘要、DB03 逻辑版本、G 版本和预期样本。独立工作目录、账号、存储和进程。禁止跨栈转发、混写或把历史 `nest` 标识改成 Hono。
- 比对 HTTP 状态与错误码、授权决定、选版、原号基数、预算、业务后果、清理与恢复，不要求随机标识或耗时逐字相同。先逐端对固定预期，后对比差异，防止两端一起出错。
- 数据库对照只用合成输入和模拟对端，禁止真实外发、调度或挂卷。另在各自获准的验收现场逐项复跑 T43 主线和已开启条件卡。分列两端均已验、仅单端已验和未验的范围。

## 必测正反例

关联验收　[BA62–64](../01-identity-and-space.md#ba62) · [EA48](../01-identity-and-space.md#ea48) · [SA55–56](../04-sandbox-and-recovery.md#sa55) · [DA16](../../设计/评审稿/数据库验收场景.md#da16)

1. 先关闭另一后端和其存储，各自从空库走完 [BA62 连续两单](../01-identity-and-space.md#journey)。逐端核两原号、库存 Q−2 和重启后重复办结零新增扣库。Mira 全停时外部 G 仍工作。复核多版、身份、审批、协作、岗位、用量、恢复和清场。
2. 故意缺一端、跳过一组样本、串用证明或只运行 Java 夹具，不得签双端通过。失联一端绝不回落另一端。

## 完成定义

```sh
set -e
npm run build && npm test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run test:runner && npm run test:executor
npm run test:integration
npm run test:architecture
```

附两份进程身份与构建摘要、测试发现清单、相同场景逐端结果和差异表。按实际被测进程核对平台与授权套件各自执行的用例，未启动所选后端或只改夹具名称均判失败。缺现场或只测模拟的格子保持待验。

**范围外与回退**　本轮已获本地实施授权。无安装配置时仅提供存活检查，现场联验和发布仍须另行通知。差异回到所属卡修复，各端独立停新和回退。
