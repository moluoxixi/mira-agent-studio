# T76 · 从空库独立复验并核清冗余路径

空库初始化、同版重开和同安装受信恢复各走一遍，复核对象化、单一契约和停用后的在途任务。

| 本轮状态 | 本地独立复验通过，盲评待签收 |
|---|---|
| 牵头 | 联合签收 |
| 直接前置 | `T51`、`T52`、`T53`、`T54`、`T55`、`T56`、`T71`、`T73`、`T43`、`T18` |
| 关联验收 | [AI27](../05-ai-creation-and-data-access.md#ai27) |

**必读**　[工程规范](../../AGENTS.md) · [交付规则](../README.md#rules) · [评测口径](../05-ai-creation-and-data-access.md#quality) · [审核结论](../../docs/设计/方案多维度审核报告.md#creation-review) · [双端对照](../../docs/设计/评审稿/双后端一致性与防漂移.md#object-rollout) · [接口与存储](../../docs/设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

由未参与相应实现的验收人从[独立安装](../../platform/v1/db03.md)、[平台对照](../../scripts/check-platform.mjs)、[授权对照](../../tests/authorization/)、[工作台](../../tests/platform-ui/db03-workbench.test.mjs)核验每项。复查[架构检查](../../tests/architecture/)与[发布清单](../../platform/v1/migrations/db03/manifest.json)。

## 存储、接口与红线

空库、同版重开和受信恢复分别固定构建、结构、策略、样本及报告指纹。两端独立写入，不共库、不代理。按[原始定义](../../docs/设计/评审稿/双后端一致性与防漂移.md#object-rollout)逐项销账，独立服务和保留库另列。核准例外有证据与到期版本，未处置为零。

## 必测正反例

1. 完成从手填第七个工具、导入查重、技能起稿、创建助手、隔离试跑到升级建议的全流程。停推荐、重建索引并恢复，核对原单、费用、权限及已发业务版本。
2. 注入投递缺口、旧代恢复、权限中断、审核版本变化、调用未知、废弃字段和失效入口。任一端放行、读到旧许可、重复副作用或发生动态发现均阻断。

## 完成定义

**本地核对**　[连续业务链](../../tests/platform/db03-independent.test.mjs)在各端从空库启动，核对原库 5 次与恢复副本 2 次启动。[证据检查](../../scripts/platform-evidence.mjs)核对同一安装、原号、可读写副本和独立恢复切点。[本轮回归](../本轮本地验收.md#diagnostics)逐组核对用例、启动次数和构建摘要。[上一轮复核](../本轮本地验收.md#merge-review)和[DB03 清单](../evidence/db03/README.md)保留原读数。首次合并前的[回归](../本轮本地验收.md#first-regression)、[工程检查](../本轮本地验收.md#first-engineering)与[能力评测](../本轮本地验收.md#first-matching)仅供对照。两名业务评审的盲评单独签收。

交 [AI01–AI27](../05-ai-creation-and-data-access.md)逐项执行与重跑记录。除下列命令再执行 T73 的完整评测，复核本次源码、安装、样本、出站和报告一致。核查公开路由、存储、导出、样例及依赖无多余兼容分支。列出未启用能力、临时数据清场与待现场项，禁止复用前一批报告。

```sh
set -e
npm run test:architecture
node platform/tools/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:domain && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:api && npm run test:integration
npm run test:runner && npm run test:executor
npm run platform:verify
npm run authorization:verify
npm run verify
```

**范围外与回退**　本卡只验本地隔离实现。无真实外发、上云与现场签收。遇到事实不一致则停发并按原号核账，修正后从独立空库复跑。
