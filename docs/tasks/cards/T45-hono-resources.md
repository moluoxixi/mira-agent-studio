# T45 · Hono 资源配置、试跑与多版发布

在 Hono 安装独立完成一套模型、知识、Skill、网关引用和环境绑定，发布两个版本并裁决试点。

| 交付范围 | Hono · G · 套件 |
| --- | --- |
| 前置业务依赖 | `T44` |
| 准入条件 | 仅在 Java 签收、Hono 正式业务另行启动后执行。此前只保留 `GET /healthz`。 |

**必读**　[交付规则](../README.md#rules) · [01-工程与模块](../../设计/技术设计/01-工程与模块/README.md) · [04-Agent与Soul](../../设计/技术设计/04-Agent与Soul/README.md) · [09-模型与连接](../../设计/技术设计/09-模型与连接/README.md) · [11-运行环境](../../设计/技术设计/11-运行环境/README.md) · [双后端一致性与防漂移](../../设计/评审稿/双后端一致性与防漂移.md#baseline) · [工程规范](../../../AGENTS.md)

## 代码落点与分工

[Hono 工程规范](../../../apps/api-hono/AGENTS.md) · [外部工程基准](../../../.agents/rules/standards.md)。[模型适配](../../../apps/api-hono/src/modules/model/provider.ts)、[知识](../../../apps/api-hono/src/modules/knowledge/knowledge.ts)、[资产](../../../apps/api-hono/src/modules/content/content.ts)、[环境](../../../apps/api-hono/src/modules/runtime/runtime.ts)、[计量](../../../apps/api-hono/src/modules/budget/public.ts)和[发布](../../../apps/api-hono/src/modules/release/public.ts)按安装启用。对照[模型信任依据](../../../tests/platform/db03-model.test.mjs)、[发布选版](../../../tests/platform/db03-release.test.mjs)、[代付](../../../tests/platform/db03-sponsor.test.mjs)及[节点协议](../../../tests/platform/node-executor.test.mjs)，独立核验相同流程。

## 存储、接口与约束

- 按 T04–T08、T10–T11、T21–T23、T25–T26 及 T31、T35–T38 的前置能力，复用 DB03 关系和公用契约。首次试跑前具备见证、计量、节点与释放证明，G 只维护一套策略。
- 模型用 Vercel AI SDK Core 受控适配，工具提议返回平台复核。按本构建重验套件，不能复用 Java 的检查结论。

## 必测正反例

关联验收　[BA15–26](../01-identity-and-space.md#ba15) · [AC85–108](../02-mcp-gateway-and-reuse.md#ac85) · [MV01–07](../03-agent-versions-and-sharing.md#mv01) · [DA05](../../设计/评审稿/数据库验收场景.md#da05)

1. 复跑单源锁定、引用与复制、双人发布、必过题、不同默认、100 人边界及 C/A 四笔账。
2. 旧证明、来源失权、伪造试跑、越权读私稿、无预算探测和直接调用模型工具均拒绝。

## 完成定义

```sh
set -e
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
mvn -f apps/api-java/pom.xml test
npm run platform:verify
npm run authorization:verify
npm run test:architecture
```

**范围外与回退**　不借 Java 生成业务结果。停用缺证的套件和发布路径，保留历史绑定。
