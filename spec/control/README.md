# DB03 控制面契约

Java 和 Hono 各自使用独立的控制库、密钥与见证。两端从同一发行目录读取以下文件，HTTP 路径保留 `/api/v1/`。企业身份、门户与 MCP 网关各自持库，按[独立服务规范](../../.agents/rules/services.md)核对。

| 入口 | 维护和验证 |
| --- | --- |
| [安装与权限](db03.md) | 安装标识和配置绑定当前后端。空库首装、同版重开和拒绝反例见[双端安装用例](../../tests/platform/db03-core.test.mjs)。 |
| [能力依赖](capabilities.json) | 每个键是一项可选能力。`allOf` 要求前置项全部启用，`anyOf` 要求至少启用一项。`access` 是依赖图的入口，`core` 随安装建立。两端校验全部边，包含未启用的分支。 |
| [有序清单](manifest.json) | 按登记顺序加载[各域](domains/)的编号迁移和命名语句。清单中的文件路径相对本目录。安装账记录“领域/编号.sql@摘要”，发行目录的层级不进入标识。 |
| [知识库协议](providers.md) | 核对三个已接入产品的检索、浏览、引用和权限。 |
| [备份与恢复](operations.md) | 保留原安装身份、独立见证和未决操作，隔离验证后另行放行。 |
| [执行与恢复](../../docs/设计/沙箱生命周期与会话恢复.md) | 通过[执行节点](../../tests/platform/node-executor.test.mjs)与[会话恢复](../../tests/platform/harness-resume.test.mjs)核对租约、执行权、原生会话和释放回执。 |

## 更新契约

在对应领域维护查询对象。新增结构变更按顺序追加编号迁移，保留已发布迁移的文件字节和摘要。新增能力须同时登记直接前置，并补充两端相同的安装与拒绝样本。依赖顺序决定允许的组合，实际建库顺序由清单固定。

从仓库根目录运行下列检查。只有经审核的定义发生变化时才使用生成命令的 `--write` 选项，并复核清单和双端产物的差异。

~~~sh
node tools/database/db03-manifest.mjs
npm run test:architecture
npm run platform:verify
npm run authorization:verify
~~~
