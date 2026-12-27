# T35 · 按版本发布环境，缺少证明时拒绝绑定

管理员能看到四种组合各自缺少的证明，只有已发布且当前获准的版本能用于绑定。

| 交付范围 | Java · Web · 契约 |
| --- | --- |
| 前置业务依赖 | `T02` |
| 准入条件 | 先以隔离档完成配置和证明校验。实机签发由 T17 或 T19 回填，本卡不等实机。 |

**必读**　[交付规则](../README.md#rules) · [沙箱生命周期与会话恢复](../../docs/设计/沙箱生命周期与会话恢复.md#routes) · [全平台数据库设计](../../docs/设计/评审稿/全平台数据库设计.md#sandbox-data) · [11-运行环境](../../docs/设计/技术设计/11-运行环境/README.md) · [11-团队与平台设置](../../docs/设计/交互设计/11-团队与平台设置/README.md) · [工程规范](../../AGENTS.md)

## 代码落点与分工

- [Java](../../apps/api-java/src/main/java/io/mira/platform/Db03Runtime.java)和 [Hono](../../apps/api-hono/src/modules/runtime/public.ts)独立处理配置、复验、发布、撤回及绑定，按[DB03 表结构](../../platform/v1/migrations/db03/runtime/001.sql)核套件修订、检查号和发布序号。
- [工作台](../../apps/web/src/modules/settings/environments/pages/platform/index.vue)按动作权限展示[组合矩阵](../../apps/web/src/modules/settings/environments/components/SuiteMatrix/index.vue)。[请求端](../../apps/web/src/modules/settings/environments/client.ts)按[执行契约](../../packages/contracts/src/execution.ts)核对回执。[双端用例](../../tests/platform/db03-runtime.test.mjs)与[前端用例](../../apps/web/src/modules/settings/environments/suite.test.ts)覆盖缺证拒绝、修订变化和重发。

本地仅允许 E3、E4 发布演练修订，撤回后同版重发须换节点验证恢复。[旧环境回归](../../tests/platform/environments.test.mjs)单列。正式放行仍须按[沙箱验收矩阵](../04-sandbox-and-recovery.md#sa)的 SA09–12、SA56 核实现场证据。

## 存储、接口与约束

- 扩展 `/api/v1/environments/` 的目录、检查、发布、撤回和授权。工作台按动作核权，套件发布与既有 `publish` 的 Agent 发布分开。`038–045` 分开模板、套件、检查、发布、企业范围、环境、授权和默认。与 T36 共用签名运行输入，固定环境、策略、镜像、存储、通道、Harness、后端构建和证明范围。
- 区分未验、模拟、完整隔离实测、过期及撤回。基础五项为策略、分配、握手、真实运行、清理，另验销毁恢复。检查结果仅由受信验收方登记。仅阿里云另验短留，Fast 拒绝非零窗口。测试档不得写入生产发布记录。
- 运行环境一个入口，按权限分模板与发布、企业范围、企业环境、实例与回收、会话工作区。管理员可核对原申请。禁用的组合用可聚焦 Tooltip 说明缺证与复验条件。

## 必测正反例

关联验收　[SA09–12](../04-sandbox-and-recovery.md#sa09) · [SA47–49](../04-sandbox-and-recovery.md#sa47) · [SA56](../04-sandbox-and-recovery.md#sa56) · [DA03](../../docs/设计/评审稿/数据库验收场景.md#da03)

1. 用受控夹具覆盖 E1–E4，有权才可配置，撤回阻止新绑。同版更高序号重发需有效新证据，旧任务不能隐式换版。
2. 替换后端、账号、地域、模板、网络、挂载、Home 格式或镜像摘要任一项，原证明立即不适用。阿里云模拟和旧 Docker 记录均不能发布。
3. 用工作台登录态验证套件发布、撤回与授权。伪造五项通过标记、越权直调、误用 Agent 发布或给 Fast 配非零短留均拒绝，原发布版与存量任务不变。

## 完成定义

```sh
set -e
mvn -f apps/api-java/pom.xml test
npm run platform:verify
node --test tests/platform/environments.test.mjs
npm run test:domain && npm run test:contracts && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:architecture
```

**范围外与回退**　不创建真实云资源。撤销时保留旧版和证据以供回读，禁止改写已发布定义。
