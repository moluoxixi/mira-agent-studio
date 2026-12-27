# 阿里云 Agent Sandbox 本地接口模拟

**适用范围。** [DB03 挂载、交接和恢复](#db03-custody)验证创建丢响应后只读核对、AgenticFS 动态挂载和短留到期竞争。创建时指定到期销毁，禁止自动恢复。下方命名卷和主动暂停仅用于历史兼容检查。见[接入设计](../../../docs/设计/沙箱生命周期与会话恢复.md#aliyun)、[参考项目取舍](../../../docs/设计/沙箱生命周期与会话恢复.md#hub-reference)和 [T40–T42 分工](../../../task/04-sandbox-and-recovery.md#sb)。实联仍等用户通知。

当前只模拟**极速版中与创建、连接、挂载和恢复有关的接口**。用于在没有云账号的情况下检查 HTTP 请求、SDK 序列和会话副本恢复。服务仅监听 IPv4 回环地址，返回 `X-Mira-Mock: aliyun-sandbox`。不读取云密钥，不转发到公网，不启动容器或执行命令，不写入产品的环境验证记录。

## 如何验证

在仓库根目录用 Node.js 24 启动。端口参数可省略，默认由系统分配。

```sh
npm run platform:mock:aliyun -- 53162
```

启动时打印地址和本次专用的 `client.json` 路径。访问 [状态页](http://127.0.0.1:53162/) 应看到 `mode=mock`、`cloud=false`、`execution=false`。在另一终端把下列路径换成本次生成的路径。配置文件仅限本人读取，不能作为云平台配置保存。

```sh
npm run platform:probe:aliyun -- /path/to/client.json
node --test tests/platform/aliyun-sandbox.test.mjs
npm run platform:build:java
node --test tests/platform/aliyun-recovery.test.mjs
```

探针会创建实例、写入随机标记并读回，删除实例后另建一个，重新挂载并逐字节比对，验证原地址已不能读取。演练卷只保留到模拟进程退出。正常按 Ctrl+C 会清理本次生成且未经修改的配置文件。进程异常结束后需按启动时的路径核对残留，重启产生新密钥。

在隔离目录验证官方 SDK，可另运行以下命令。`sdk-check.mjs` 使用自己创建的短期本地服务，清除本进程继承的 E2B 配置和代理变量，并固定两个本机 URL。脚本检查 SDK 版本，避免不经复核就用新版本改变接口预期。

```sh
sdk_dir="$(mktemp -d)"
npm install --prefix "$sdk_dir" --ignore-scripts --no-audit --no-fund --save-exact e2b@2.51.0
node platform/tools/aliyun-sandbox/sdk-check.mjs "$sdk_dir"
```

验完核对 `sdk_dir` 只含本次安装的包和 npm 清单，再清理该临时目录。项目运行依赖中无需安装 E2B。

**证据范围。** 这个 SDK 样例使用 `onTimeout: 'pause'`、主动暂停与命名卷来验证兼容接口。目标套件要求 `kill` 和受信生成的动态挂载参数。本机服务拒绝空配置，校验动态挂载的卷、路径、申请号和读写约束。参见[回环故障实验](../../../docs/设计/方案多维度审核报告.md#sandbox-baseline)，以及 [T40 的只读核对](../../../task/cards/T40-aliyun-reconcile.md)和 [T41 的双向验证](../../../task/cards/T41-aliyun-agenticfs.md)。

<a id="db03-custody"></a>

### DB03 挂载、交接和恢复

在仓库根目录构建两端后，先核对请求和挂载参数，再分别运行同组本机演练。测试用独立的控制库、节点、存储见证和模拟服务。

```sh
set -e
npm run build
npm run platform:build:java
node --test packages/runner/src/aliyun.test.ts tests/platform/aliyun-sandbox.test.mjs
for backend in java hono; do
  MIRA_TEST_DB03_BACKEND="$backend" node --test --test-concurrency=1 \
    tests/platform/aliyun-custody.test.mjs tests/platform/node-executor.test.mjs \
    tests/platform/harness-resume.test.mjs
done
```

活动区只从已确认版本重建。检查新持有人看不到上一轮遗留文件、已封存内容或未提交候选。封存回执中断后，旧版仍可追溯，工作区标记 `gap`。后续执行遇 `WORKSPACE_RECOVERY_REQUIRED` 时先核对原候选，不能新建空盘或自行回退。

执行器 `--db03-once` 使用本地演练安装与模拟实例。E1、E2 只能演练，结果不能用作现场准入证据。

交还或释放的回包丢失时，重启节点只用本地回执中的运行号和实例号查询终态，不重放生成。清理短留资源时，控制面按资源号、持有人代次和修订先登记销毁意图，独立执行器再确认当前清理人和原请求号。平台登记可能已发后，同一清理只允许再次核验终止证据。删除响应、列表查空或超时本身都不能退回额度。演练使用独立的主机侧存储见证，另验原分配号、接入点和副本版本。

清理人断电后，按原清理意图建立时间或最近一次接手记录计满 90 秒，另一节点才能争取同一笔清理。两个节点同时扫描只能有一个获准。获准者不能重开业务执行。尚未派发可以沿用原意图派发一次，已经派发则只核对终止证明。该等待时间用于本地接手判断，不能用于推断云端已终止。

## 接口范围和依据

依据[阿里云 SDK 指南](https://help.aliyun.com/zh/agent-sandbox/using-the-cloud-sandbox-via-the-sdk)、[极速版兼容性说明](https://help.aliyun.com/zh/agent-sandbox/e2b-compatibility-explanation)与 [E2B OpenAPI](https://github.com/e2b-dev/E2B/blob/main/spec/openapi.yml)核对请求。阿里云差异优先。下面记录的是[本机服务](mock.mjs)实现的子集。错误码、容量和示例模板不能代替现场的产品配置。

| 调用 | 本机可观察的结果 |
| --- | --- |
| `POST /v2/sandboxes` | `X-API-Key` 选择模拟 Team。传 `templateID`、字符串元数据、超时、联网声明、自动暂停策略和可选 `volumeMounts`。201 返回新 `sandboxID` 和数据访问令牌。同样的创建请求仍可产生第二个实例 |
| `GET /v2/sandboxes` | 可按 `metadata`、`state` 查找，`limit` 与 `nextToken` 翻页，下一页令牌在 `X-Next-Token`。不提供模板、时间和排序筛选。列表和详情不回显令牌、环境变量或 `pauseMode` |
| `GET /sandboxes/{id}` 与 `DELETE /sandboxes/{id}` | 在同一 Team 查询详情或终止。终止返回 204，随后详情、连接均为 404，旧实例令牌不能读写。暂停和销毁要分开判断 |
| `POST /sandboxes/{id}/timeout` 和 `POST /sandboxes/{id}/pause` | 204。HTTP 超时按秒计，TypeScript SDK 参数按毫秒计。只模拟暂停状态，拒绝 `memory:false` 和仅保留磁盘的暂停 |
| `POST /v2/sandboxes/{id}/connect` | 运行中连接返回 200，恢复已暂停实例返回 201，实例号不变。超时终止的实例无法通过连接找回 |
| `POST /sandboxes/{id}/fc-volume-mounts` | 运行中追加挂载用 `namedVolumeMounts`，成功为 204。创建时用 `volumeMounts`，两者都包含 `name` 和 `path`。模拟卷采用 `nonempty=false`，拒绝遮住本地文件、重复或嵌套挂载，整批失败不留下部分变更 |
| `GET /health`、`GET /files?path=…`、`POST /files?path=…` | 为本机 SDK 合并到同一回环端口，要求 `E2b-Sandbox-Id` 与 `X-Access-Token` 匹配。支持单个文件的 multipart 和二进制读写。拒绝文件自定义元数据。模拟域名 `sandbox.invalid` 不承担路由 |

[生命周期](https://help.aliyun.com/zh/agent-sandbox/lifecycle)、[暂停恢复](https://help.aliyun.com/zh/agent-sandbox/pause-and-resume)、[超时](https://help.aliyun.com/zh/agent-sandbox/timeout)与[配额说明](https://help.aliyun.com/zh/agent-sandbox/usage-constraints-of-fc-agent-sandbox)用于核对状态。按本次基线，单次活跃最多 24 小时，暂停保留 7 天。自动恢复仅在开启后由本机数据请求触发。测试推进模拟时钟，无需实际等待。`/sandboxes` 创建、列表和无版本的 `connect` 仅保留兼容路径，主要回归走上表。

[创建挂载](https://help.aliyun.com/zh/agent-sandbox/mount-oss-volume-1)和[追加挂载](https://help.aliyun.com/zh/agent-sandbox/append-mount-volume)分别测试。每个模拟 Team 有两个独立的内存卷 `mira-session`、`mira-data`，同一 Team 挂同一卷会共享内容。模拟器限五处挂载，路径仅接受 `/mnt`、`/home`、`/data`、`/tmp` 的规范子路径。模板仅有 `code-interpreter-v1`、`base` 和测试绑定 `template-aliyun`。本机另限每 Team 128 个实例、32 MiB 文件、每存储区 512 个文件，单次上传请求上限 2 MiB。这些限制用于控制测试资源。

## 与任务、审批和会话的关系

- [试验客户端](trial.mjs)只接受本机地址、临时模拟密钥和模拟响应头。用[元数据](https://help.aliyun.com/zh/agent-sandbox/metadata)标记运行、实例申请与工作区。响应丢失后查完所有页，只接管唯一且模板、卷、网络声明、状态均符合的实例。零个、多个或查不全都停止。模拟客户端重启后调用 `recover` 会在唯一匹配后连接。连接可能恢复实例，生产核对阶段只允许列表和详情，取得执行通道另核当前持有人与租约。同一客户端禁止从恢复查空转为重发。多进程去重仍需控制库中的持久申请和互斥。
- [恢复用例](../../../tests/platform/aliyun-recovery.test.mjs)按[现有夹具](../../../tests/platform/fixture.mjs)仅在 Java v1 上演练标为 Codex、DSH 的两种绑定。本段不计入 Hono 证据。第一轮保存加密副本，再终止实例、清空暂存目录并重启控制服务。第二轮沿用同一个 session，等待审批时没有实例。审批后新实例从卷读取并核对首版摘要，生成第二版。运行号、实例号和业务操作号分开。[业务回执](../../v1/inventory.md)只按原业务编号核对。
- 模拟卷不保证多写入者互斥、真实存储一致性、权限隔离或故障恢复。命名卷演练沿用[参考节点](../../v1/reference-node.md)的副本协议，DB03 回环另用独立执行器。两者均未向云实例注入原生 Codex 或 DSH 会话。挂载、内存状态、命令执行、真实线程恢复和账单均未通过云端实机验收。**等待其他系统完成阿里云对接并另行通知后才启动云端联调**。届时按[环境准入](../../v1/environments.md)逐个核实账号、地域、模板、数据通道、AgenticFS 接入点、执行器和清理权限。
