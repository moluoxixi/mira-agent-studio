# T74 · 让本地命令和 Java 只启动当前 DB03 安装

从命令行和双击入口得到同一套 DB03 安装。缺版本或配置错误立即停止，不能进入另一套业务服务。

| 本轮状态 | 本地已实现 |
|---|---|
| 牵头 | 安装与联验 |
| 直接前置 | `T00`、`T01`、`T44`、`T24` |
| 关联验收 | [AI25](../05-ai-creation-and-data-access.md#ai25) |

**必读**　[工程规范](../../../AGENTS.md) · [交付规则](../README.md#rules) · [首装取舍](../../设计/方案多维度审核报告.md#single-entry) · [独立安装](../../../spec/control/db03.md) · [工程约束](../../../.agents/rules/standards.md#engineering) · [接口与存储](../../设计/评审稿/能力目录与创作契约.md#commands)

## 代码落点与分工

[双击入口](../../../启动%20Mira.command)和[命令行初始化与启动](../../../tools/dev/authorization.mjs)共用当前安装配置。[Java 主程序](../../../apps/api-java/src/main/java/io/mira/platform/Main.java)只通过[配置校验](../../../apps/api-java/src/main/java/io/mira/platform/core/ControlConfig.java)进入 [DB03 装配](../../../apps/api-java/src/main/java/io/mira/platform/http/ControlApplication.java)。[Hono](../../../apps/api-hono/src/bootstrap/platform.ts)单独装配。同步核对[安装手册](../../授权部署与联验.md)、[测试发现](../../../tools/verify/test-suites.ts)和[系统设计首页模板](../../设计/编制/成册.py)。

## 存储、接口与红线

在新建的隔离目录生成一套可验证的 DB03 配置，复用现有安装、权限、见证和独立服务。Java 只装配 DB03，移除以缺少 `schemaVersion` 启动另一 HTTP 服务的分支及其专属依赖。Hono 无配置只做健康检查，半配置或错误配置拒启。显式配置端口，避免要求用户猜测启动方式。

## 必测正反例

1. 命令行和桌面启动使用同一配置和工作台，分别验证登录、选空间、发布只读资源及一次本地业务核对。停止 Mira 后保留已获准的门户和 G 独立回读。独立 Hono 安装按同组预期复测。
2. 缺少版本、版本不识别、缺密钥、错方言、安装不符和已占用目录均不得进入另一套服务或覆盖资料。启动失败不得悄悄创建旧库、旧登录入口或联测特权。

## 完成定义

**本地核对**　[AI25 启动联验](../../../tests/authorization/workbench.test.mjs)覆盖 Java 命令行、桌面脚本和独立 Hono 的登录、选空间、发布只读资源与门户查询。分开启动时停掉控制面，门户仍能读取。已移除按缺版本分流的旧 HTTP 服务和专属夹具，[安装拒绝测试](../../../tests/platform/db03-core.test.mjs)验证错误配置不建库、不开放旧入口。[未配置的 Hono](../../../apps/api-hono/src/http/app.test.ts)仅开放健康检查。

[独立平台验收](../../../tools/verify/check-platform.mjs)沿 DB03 复验[身份回调只生效一次、撤权后不复活](../../../tests/platform/db03-identity.test.mjs)和[外部结果未决时恢复副本仍拒绝放行](../../../tests/platform/db03-governance-recovery.test.mjs)。只依赖无版本配置和旧登录路由的命令与夹具随入口一并移除。重建后核对[系统设计总览](../../设计/README.md)、网页首页、命令与实际装配一致，移除过期提示。

```sh
set -e
npm run test:architecture
node tools/database/db03-manifest.mjs
mvn -f apps/api-java/pom.xml test
npm run typecheck -w @mira/api-hono && npm run test:hono && npm run build -w @mira/api-hono
npm run test:contracts && npm run test:skills && npm run test:contract
npm run typecheck -w @mira/web && npm run test:web && npm run build -w @mira/web
npm run test:integration
npm run platform:verify
npm run authorization:verify
python3 -B docs/设计/编制/绘图.py --check
python3 -B docs/设计/编制/索引.py --check
python3 -B docs/设计/编制/成册.py --check
npm run verify
```

**范围外与回退**　不导入已有目录，不重写历史数据，不删独立身份、门户、G 或仍在使用的协议适配。失败立即停止并保留原资料，在新隔离目录验证修复。
