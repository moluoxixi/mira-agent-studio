# 网关授权、出库回执与采购发货

## 管理职责

工作台与 G 分别核对授权。工具维护负责应用、工具和字段，接入维护负责连接检查、取票与复用策略。编辑人与复核人必须是不同的合格人员。申请不能夹带另一类设置。工作台只展示人员和 G 同时允许的操作。

| 工作台权限 | G 安装职责 | 可执行操作 |
| --- | --- | --- |
| `enterprise.tools.manage` | `tools.manage` | 提交或撤回本人发起的工具变更 |
| `enterprise.tools.review` | `tools.review` | 复核或退回他人提交的工具变更 |
| `enterprise.policy.manage` | `policy.manage` | 检查连接、提交或撤回本人发起的接入策略 |
| `enterprise.policy.review` | `policy.review` | 复核或退回他人提交的接入策略 |

既有工作台权限 `enterprise.admin` 包含两类编辑，`enterprise.review` 包含两类复核。某一类职责已有细分授权时，仅保留该职责下显式授予的权限。例如同时拥有 `enterprise.admin` 和 `enterprise.tools.manage` 的账号只能编辑工具。`enterprise.read` 仅用于本人可见的工具目录。

在 G 的每条 `installations` 登记中可加入如下字段。配置 `administration` 后，只有同时列入 `admins` 和 `administration` 的账号才有相应职责。空数组关闭管理。省略 `administration` 时沿用原 `admins` 许可。下例只开放工具变更。

```json
{
  "admins": ["editor", "reviewer"],
  "administration": [
    { "actor": "editor", "rights": ["tools.manage"] },
    { "actor": "reviewer", "rights": ["tools.review"] }
  ],
  "notify": true,
  "receiptIds": true
}
```

## 出库进度与回执

在「授权与工具」中选择「查询出库回执」。门户可勾选「仅按业务键找回」，只返回原业务号、状态和版本。按号查询另需开放查询工具、关联应用和 `stock.receipt`。该入口默认沿用已审核的字段，取消勾选额外字段后仅保留业务号、状态和版本。按业务键找回始终使用最小字段。字段调整须由第二人复核后生效。

启用 `notify` 和 `receiptIds` 后，G 可将获准的仓储票号随终态推送。G 在首次登记待发事件时固定其内容。回执确认丢失后按同一事件重送。旧版成功事件缺少票号时，工作台保留待核对状态，按原业务号取得真实票号后才收尾。

工作台通过 `POST /api/v1/enterprise/receipt` 分别提交 `operationId` 或 `receiptId`。两者不能混填。已有事实的查阅通过 G 的 `/gateway/v1/operations/disclosure` 再核对账号、应用、原单和当前字段授权，无需业务取票、访问仓储、计费或新建运行。两种成功查阅分别记录 `enterprise.receipt.operationId` 和 `enterprise.receipt.receiptId`。收窄字段或失权后不再返回原明细。网关失联时暂不展示回执，恢复后按原号查询。不能把受理、批准或超时当作扣库结果。

## 采购与发货的独立业务通道

工作台工具 `purchase_fulfillment` 由网关 G 对接企业采购系统。员工采购与岗位采购分别登记主体、确认人、收货点和业务端客户端。个人出库仍走仓储工具，采购系统停用、拒绝或失联时不会改走出库口。

## 启用前核对

1. 为每个租户单独准备 G、业务端来源和凭据。控制面通过 `MIRA_DB03_GATEWAY_CONFIG` 指向私有配置文件。每条登记包含 `tenant`、`clientId`、`gateway`、`gatewayKey` 和 `callbackKey`，多租户用 `installations` 数组。网关和回验密钥必须不同。配置文件仅服务账户可读。
2. 在 G 的 `GATEWAY_CONFIG` 中登记 `installations` 和 `subjects`，安装号、员工、主管、岗位主体都要能对应。下列片段只展示新增字段。密钥占位符由部署方替换为各自独立的 32 字节随机值的无填充 base64url 编码。业务地址要求 HTTPS，仅本机回环接受 HTTP。
3. 以现有受控安装流程初始化。网关数据库校验原安装配置摘要，直接覆盖已初始化的登记会拒绝启动。旧库未登记该通道时，先按现场变更流程验证迁移、备份与原号连续性，不要删库或绕开见证重新初始化。
4. 在工作台的授权管理核对工具开放范围。发布版本须包含该工具，接收方授权必须含 `tools` 字段，写工具发布须两人复核。岗位另需正式上岗、有效岗位派工、指定主管、当前精确版本和未过期事项。试岗及私人委托不得使用岗位采购通道。

```json
{
  "procurement": {
    "origin": "https://purchasing.example",
    "revision": 1,
    "lanes": [
      {
        "installation": "workbench",
        "space": "sales",
        "mode": "user",
        "actor": "admin",
        "approver": "admin",
        "sku": "MILK-01",
        "destination": "shop",
        "maxQuantity": 5,
        "expiresMs": 1798761600000,
        "client": { "id": "warehouse-buyer", "secret": "<独立员工采购应用密钥>" }
      },
      {
        "installation": "workbench",
        "space": "sales",
        "mode": "position",
        "actor": "pos01",
        "staffId": "counter",
        "approver": "admin",
        "sku": "MILK-01",
        "destination": "shop",
        "maxQuantity": 5,
        "expiresMs": 1798761600000,
        "client": { "id": "warehouse-position", "secret": "<独立岗位采购应用密钥>" }
      }
    ]
  }
}
```

`expiresMs` 为绝对毫秒时间戳，投用前按企业批准期限填写。本版每个安装、空间、主体只允许一条登记，单次最多 20 件。工具开放控制的是工作台确认入口。业务主体、确认人、数量和收货点在独立通道逐笔检查，发布或查看工具清单不会取得业务端凭据。

## 原单、发件与查单

首次填写采购参考号 `reference`、商品编码 `sku`、数量 `quantity`、收货点 `destination`。各步骤分别获得业务号。预留引用已成功的采购号，发货引用已成功的预留号。后续步骤沿用已确认内容，不再接受新参数。个人由本人确认，岗位由当前主管确认。每次确认最长有效 5 分钟，仅绑定当前步骤、尝试与参数。

控制面先登记发件，执行节点领取后才通过 `/gateway/v1/invocations` 发起本步。G 以独立安装凭据回验并消费一次许可，再用所登记的采购应用身份调用 `POST /purchasing/v1/execute`。企业应按租户、应用、主体、稳定业务号及参数核验，保证重启后仍可幂等读取原单。业务参考号在同一 G 的同一步骤不可指向另一笔业务。

企业请求包含 `tenant`、`space`、`actor`、`mode`、`approver`、`operationId`、`step` 和 `args`。岗位另带 `staffId`，后两步另带 `previousId`。企业回执必须仅包含 `operationId`、`step`、`reference`、`status` 和单调递增的正整数 `revision`。查原单通过 G 的 `/gateway/v1/operations/resolve`，必要时 G 调用 `POST /purchasing/v1/status`，沿用原业务号和同一受限应用身份。

| 业务情况 | 工作台与运维处理 |
| --- | --- |
| `pending` 或 `approved` | 等待企业执行，批准不会推进下一步。 |
| `done` | 本步完成。发货成功后可按实际回执收尾。 |
| `not_delivered` | 企业有明确、较新的未受理证据。重试只为当前步骤新建一次待确认尝试，沿用原号。 |
| `rejected` | 企业拒绝，不能用未受理流程重发。 |
| 中断、超时、回执不完整 | 保留未决状态，按原号查询。未得出可核验结论前不得补发、换号或手工改终态。 |
| 网关拒绝且一次许可未消费 | 停止本次办理并核对授权。查单本身无写入能力。 |

## 价格与对账

租户需同时配置 `enterprisePricesE8.purchase_fulfillment` 和同一用途的有效预算价格。金额以人民币亿分之一元为一个单位。下面为示例片段，需与租户已有价格合并，按合同替换费率、来源、修订和有效期。

```json
{
  "enterprisePricesE8": { "purchase_fulfillment": 1000000 },
  "prices": [
    {
      "purpose": "enterprise.purchase_fulfillment",
      "revision": 1,
      "currency": "CNY",
      "unit": "dispatch",
      "source": "contract1",
      "rateE8": 1000000,
      "validFrom": 1767225600000,
      "validUntil": 1798761600000
    }
  ]
}
```

每次写发件单独预占，以一次许可是否消费结算调用费用。已消费的发送即使企业拒单或证实未受理也按该次调用计费。未消费的发送结算为零。确认、重放和原单探查不增加采购调用费用。重试仅新增本步调用，前序完成步骤不重复结算。模型和运行资源按各自用途另计。演练环境的默认价格不能用于现场对账。

在受控管理环境中，按 `m_enterprise_call.call_id` 关联 `m_action_confirmation`、`m_outbox`。用 `enterprise/` 拼接发件号核对 `m_metered_call`、`m_settlement` 和 `m_usage_report`。G 独立核对 `procurement_operations`、`procurement_dispatches` 与原业务号。请勿把发件计数当作仓库已发货的证明。

## 禁用与失权

- 未登记 `procurement` 的新安装默认无采购入口。已登记时可在网关管理中停用该工具或移除安装，提交后由另一名适格复核人批准。撤权应同时按现场要求停用企业端应用及对应派工。不要依靠关闭网页终止请求。
- 撤销派工、交接、主管失权、任务阅读权或业务回执权失效后，原事项的业务状态、正文、旧确认及原号查询受当前授权限制。已发送的事实保留。接任人无法借用前任的任务、确认或岗位凭据。
- 企业端密钥、网关安装密钥、回验密钥须分别保管。清单、日志、问题单和截图不得附带凭据、兑换引用或授权正文。遇到见证或登记摘要不匹配时停止变更，保全原库并按恢复流程核对。

## 本地复验与现场边界

[采购重试用例](../../tests/platform/db03-retry.test.mjs) 启动真实控制面、执行节点和 G，另起仅监听回环地址的采购示例服务。示例按原号持久保存回执和购入、预留、发货数量，验证重启找回、确认重放、双节点领取、批准待执行、丢响应和撤权。现场仍需企业独立核验业务端身份、应用授权、有效期、计价、原号幂等、灾备和停用流程。本地模拟结果不代表真实采购系统已接入或完成验收。
