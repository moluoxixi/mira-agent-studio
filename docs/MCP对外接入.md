# MCP 对外接入与隔离联测

入口为「MCP 对外开放」`#gateway`。默认没有开放的服务。MCP 客户端使用独立的 Streamable HTTP 地址，不能使用工作台 Cookie、Mira 登录票、会话编号、自填工号或单独的网关凭据取得业务权限。

**当前验收范围**包括本机虚构业务、真实 MCP SDK 直连，以及受信适配器连接隔离模拟对端。未访问企业身份服务、ERP、生产网关或生产数据库。未验证企业实际授权、网络部署、撤权时限、容量及高可用性。生产环境保持关闭。

## 两种运行方式

| 服务端设置                                                    | 可用范围                                           | 凭据与数据                                                                               |
| ------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 未设置 `MIRA_GATEWAY_MODE` 或设为 `demo`                      | 每个团队另行启用，仅回环地址、独立客户端、无转发头 | 本机模拟身份、模拟订单与调价回执。进程重启后须重新签发联测票                             |
| `MIRA_GATEWAY_MODE=trusted`                                   | 仅配置完整、另经团队启用的验收服务                 | 受信身份核验、按次换票、独立业务端只读核验。禁用模拟签发、页面业务联测、模拟资料与写操作 |
| `MIRA_GATEWAY_MODE=off`、其他未知模式或 `NODE_ENV=production` | MCP 入口关闭                                       | 不向对端发起请求                                                                         |

本机模式遇到 `MIRA_ORIGIN` 也关闭。受信模式要求服务端预置的对外 HTTPS 源与部署入口一致。受信配置缺失、目标不匹配、凭据失效、换票失败或无法确认接收人时，相关请求停止，不会切换到联测数据或共享账号。两种方式分开保存服务空间、授权、调用额度和事件。切换模式请重启服务。调整受信绑定契约后需重新配置并审批，旧配置不能为新目标放行。

## 本机验收

在项目根目录运行 `node --test tests/gateway.test.ts`。测试只监听系统分配的本机端口，使用内存库和本次创建的专属临时 SQLite 库。受信适配测试把配置的测试域名限定映射到回环模拟服务，不向这些域名发起网络请求。可单独运行 `npm run typecheck` 核对类型。

1. 管理员打开「配置服务空间」，选择企业、业务部门和负责人。选择一位发布人作为独立接入复核人。模拟调价还要指定独立的业务审批人。保存时按需勾选「启用本机 MCP 联测」。
2. 由编辑者、发布人或管理员代表应用提出申请。可由编辑者申请、管理员复核。管理员本人申请时须由另一位获授权的发布人复核。数字员工不能登录管理端、授权或批准。
3. 选择内部团队、指定应用或合作企业。选择服务、执行身份、接收人、能力和到期时间。合作企业只能使用供货商身份。共享账号只能申请公开制度。每个新增身份或服务单独申请。
4. 复核人对每项选择「不开放」「只列目录」或「可使用」。新能力默认未批准。重复申请、扩权、续期都不自动放行。审批通过才替换旧授权。授权变更或收回后，之前提交的续期申请失效。
5. 打开应用条目检查可见目录、允许操作和交付范围。「核验目录」返回经实际核验的名称。「业务联测」仅对本机应用负责人开放，可发起已获授权的工具调用。管理界面只返回字段名称和核对编号。
6. 用「限额与停用」检查最近 60 秒、在途和最近 24 小时的调用数。用「核验记录」输入调用编号查看同一次请求的脱敏决定。应用负责人可在「版本迁移」查看影响和站内通知。
7. 用工号 `P01` 搜索同一工号的岗位与个人委托。小王的个人委托只允许双方均获准的公开制度。岗位执行人是小采。若接收人只获进度或结论权限，返回值分别只有 `status` 或 `conclusion`。模拟工号与工作台实际工号独立。

### 直接连接

管理 API 使用已登录的 `POST /api/gateway`。对外地址为 `POST /api/mcp/{team}/{inventory|finance}/v{版本}`。选择服务条目中的「接入地址与授权依据」查看路径、申请编号、授权修订与入口修订。端点采用无会话 JSON 响应，每次请求重新认证。请求体为单条 JSON-RPC 2.0 消息，上限 32 KiB。支持初始化、通知、ping、工具列表与调用、资源列表与读取、提示模板列表与获取、静态 Skill 发现。禁用 GET 长连接和批处理。

本机测试只在受信的服务端测试进程里调用 `issueGatewayDemo`。它从已批准的申请读取身份，默认签发 120 秒、最长 300 秒的随机引用，保留在当前服务进程的内存中。下列片段假定已创建隔离 Store、监听回环地址并批准了本店商品查询。可执行的完整安排见 [gateway.test.ts](../tests/gateway.test.ts)。

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { issueGatewayDemo } from '../server/gateway.ts'

const { path, headers } = issueGatewayDemo(store, team, grantId)
const client = new Client({ name: '本机验收', version: '1.0.0' }, { capabilities: {} })
try {
  await client.connect(
    new StreamableHTTPClientTransport(new URL(path, base), {
      requestInit: { headers },
    }),
  )
  const directory = await client.listTools()
  if (directory.tools.some((tool) => tool.name === 'lookup_stock')) {
    await client.callTool({ name: 'lookup_stock', arguments: { code: 'A01' } })
  }
} finally {
  await client.close()
}
```

不要把 headers、凭据或业务结果打印到日志、放进前端或写进配置文件。未提供自助换取任意身份的 HTTP 接口。真实受信客户端按企业约定独立取得面向指定 MCP 地址的短期业务授权。

## 受信验收服务配置

以下是本项目适配契约。仅由部署方在批准的隔离环境中配置。示例使用保留的虚构域名，没有真实凭据。未准备好对端时保持关闭。

`MIRA_GATEWAY_TRUST` 为 JSON 数组，每个团队恰好一条记录。服务端从 `secretEnv` 指向的独立环境变量读取身份服务客户端凭据。环境变量名必须以 `MIRA_GATEWAY_SECRET_` 开头。该凭据仅用于认证身份服务调用。服务配置不接受来自请求的 URL、目标、密钥或身份覆盖。

```json
[
  {
    "team": "fixture-team",
    "tenant": "fixture-enterprise",
    "origin": "https://mcp.example.test",
    "issuer": "https://identity.example.test",
    "introspect": "https://identity.example.test/verify",
    "exchange": "https://identity.example.test/exchange",
    "secretEnv": "MIRA_GATEWAY_SECRET_FIXTURE",
    "targets": {
      "inventory": "https://erp.example.test/inventory",
      "finance": "https://erp.example.test/finance"
    },
    "bindings": [
      {
        "id": "stock-a",
        "client": "inventory-portal",
        "label": "甲店查询",
        "origin": "fixture-enterprise",
        "audience": "named",
        "transport": "direct",
        "service": "inventory",
        "purpose": "query",
        "subject": "person-a",
        "site": "shop-a",
        "recipient": "person-a",
        "receiver": "self",
        "caps": ["lookup_stock"]
      }
    ]
  }
]
```

- `origin` 顶层值是 MCP 对外源。绑定内的同名字段是调用方企业编号。内部或指定应用要求它等于 `tenant`。合作企业使用 `audience=partner`、不同的企业编号和已登记的 `supplier`，只可查询本供应商商品状态。
- `label` 和 `id` 使用可公开给申请人的别名。避免写入个人委托正文、原始工号、凭据或真实订单信息。真实主体、门店、接收人、受托工号及任务编号保留在服务端。复核人可输入完整企业工号精确核对直接和间接授权。
- `purpose=query` 表示本人。个人委托用 `delegate`，必须同时绑定委托人 `subject`、不同的受托工号 `employee` 和事项 `task`。岗位用 `position`，主体等于独立工号，绑定事项，计划或事件还需登记对应的 `rule`。对端须逐次确认其仍有效。无人值守用 `sync`，主体等于 `client`，仅放行已获批的库存同步。
- `receiver=self` 要求接收人与主体相同。岗位核价可以登记另一位 `recipient` 并设为 `progress` 或 `conclusion`。身份服务和业务端均须确认接收人权限。受信模式只支持 `lookup_stock`、`lookup_cost`、`lookup_expense` 只读适配。未定义的动作不开放。
- 服务端只请求固定 HTTPS 地址，不跟随重定向。核验与换票属于同一签发方，目标业务服务使用独立地址。每段请求超时 4.5 秒，JSON 回包最多 16 KiB。

### 岗位计划如何关联授权

需要让某个应用的授权约束岗位计划时，部署管理员在**同一企业**的 `position` 绑定中填写 `miraStaff`，值为该团队数字员工的内部 ID。保留原有企业工号 `employee`、事项 `task` 和规则 `rule`。两个系统出现相同工号文本不会自动建立关联。未设置映射时，既有岗位计划照原有权限执行。

1. 应用按绑定申请授权，由另一名合格人员批准。在「MCP 对外开放」核对目录、操作和字段的获批上限。尚无企业实查时显示「待企业客户端核验」。核验过期后须重新确认，实际返回仍以每次调用的权限为准。
2. 团队管理员打开「数字员工 → 工作计划」，在计划或业务事件的「关联应用授权」中选择这一笔批准，核对应用、规则和截止时间后保存。执行身份仍是该岗位。入站凭据不交给执行器，也不会由此授予任何出站访问权。
3. 到期、撤回、映射或版本变动时，关联计划暂停，待审事项按现有进度复核。同工号下独立计划不受影响。续期获批后由管理员重新确认关联。已发生的业务操作仍按原编号核对。

见[关联条件](../server/gateway-plans.ts)、[日程、事件与重启测试](../tests/staff.test.ts)和[对端预览与撤回测试](../tests/gateway.test.ts)。

### 逐次核验契约

所有对端接口使用 JSON POST。每次请求只使用当前凭据。不得记录请求头、核验正文、换票正文或业务返回正文。

1. 直连使用 `Authorization: Bearer <业务票>`。企业网关使用 `transport=gateway`，分别提供 `Authorization: Bearer <网关票>` 和 `X-Upstream-Authorization: Bearer <业务票>`。两张票不能相同。
2. 服务端以身份服务客户端凭据调用 `introspect`，正文包含 `token`、可选 `gateway`、`audience`。受众是配置的源加本次完整 MCP 路径，含团队、服务和版本。签发方需确认票据真实性、应用、实际主体、委托或规则、用途、期限和接收人。
3. 成功回包必须含 `active=true`、`issuer`、`audience`、`grant`、`epoch`、`revision`、`scope` 和 `exp`。其中 `grant`、`epoch`、`revision` 分别是接入条目的申请编号、入口修订和授权修订。范围为动作名数组，剩余有效期至多 300 秒，时间为 Unix 秒。经网关时还要求 `gatewayVerified=true`。目录、执行和交付均取本地批准及即时业务范围的交集。
4. 三段回包均须携带一致的身份字段 `tenant`、`team`、`client`、`origin`、`binding`、`subject`、`site`、`purpose`、`recipient`。按配置额外返回 `employee`、`task`、`rule`、`supplier`。未配置的可选字段应省略。绑定由服务端按编号匹配。
5. 业务调用在校验动作、参数和额度后调用 `exchange`。请求包含原 `token`、可选 `gateway`、入口受众 `from`，以及本次业务约束 `call`、`grant`、`epoch`、`revision`、`action`、`requestHash`、`audience`。此时的受众是配置的完整业务 URL。`requestHash` 是 `JSON.stringify([action, arguments])` 的 SHA-256 十六进制摘要。返回 `active=true`、身份字段、原样业务约束、签发方、仅含指定动作的 `scope`、不超过入口票期限的 `exp` 和新的 `access_token`。
6. 业务端只收到独立下游票、上述业务约束和 `arguments`。它必须自行验证签发方、受众、时限、记录归属、字段权限与接收人。允许时返回 `active=true`、身份字段、原样业务约束与 `result`。库存与成本须返回匹配的 `code`，库存返回整数 `stock`，成本以整数分表示。状态仅接受待处理、处理中、已核对、已完成、已签收、已入库、备货中、已拒绝。核价结论仅接受符合核价标准、需复核。额外字段不会转交。拒绝时返回 `active=false` 或 HTTP 403。
7. 返回前再次核验入口票和最新授权。身份、应用、服务、终止时间或接收权限失效，均丢弃迟到结果。MCP 响应头 `X-Mira-Call` 与换票、业务端的 `call` 一致。按编号核对允许、拒绝、限流和待确认记录。

## 限额、迁移与撤权

- 限额按企业、应用和团队服务分别配置。业务执行计入最近 60 秒、在途及最近 24 小时。超限返回 HTTP 429，并给出恢复条件。限流拒绝不占业务次数。目录、握手与模型用量不计入业务执行额度。
- v1 使用 `code` 查询。v2 新增模拟调价，申请时须同时选择回执核对。v3 商品查询改用 `sku`。审批绑定稳定能力名、定义摘要和授权修订。新能力和定义改变的能力需重新核准，其余权限可迁移。原样重新核验不使在途调用失效。
- 选择兼容截止时间并发布后，应用负责人在「版本迁移」收到站内通知。先核对受影响的应用、责任人与未结操作，再迁移。过期版本只接受仍获准的本应用、本身份、本授权的回执查询。切换默认版本不会恢复已撤回的权限。
- 本机调价提交 `code`、整数分 `price` 和唯一 `operation`。单笔不超过 10000 分，团队最近 24 小时最多 10 笔、合计 50000 分。先产生待审批回执，15 分钟内由独立业务审批人确认。相同请求不会重复写入，原价或修订变化需重新核对。响应丢失后可用原 `operation` 或返回的 `receipt` 调用 `receipt_status`，二选一。未知送达时先核对回执。
- 到期、离岗、应用停用、身份停用、入口关闭会阻止继续操作。批量复核只处理选中项目。停用应用或身份会收回所有相关版本的授权，恢复申请资格后仍需重新审批。页面标出无人负责、长期闲置、即将到期和超出职责的项目。

## 落库与剩余验收

`initGateway(db)` 创建 `gatewaySpaces`、`gatewayCalls`、`gatewayEvents`、`gatewayOrders`、`gatewayReceipts`。配置、审批、日内计量和脱敏证据随 Store 持久化。后两表只存模拟订单及操作。受信模式用独立的 `trusted:` 命名空间读写服务配置和事件。跨模块按团队读取时使用 `gatewayTableKey(team)`。授权凭据、原始 ERP 正文、私人事项正文不进入这些表。

企业联验仍需对照同一调用编号检查授权、拒绝和在途撤权，确认企业端实际接收次数、停用生效时间、供应商记录归属、岗位独立身份和限额。真实写操作、共享账号访问敏感数据、生产发布均未开放。
