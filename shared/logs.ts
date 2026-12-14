// Only structured event metadata crosses this boundary. No text, prompt, argument,
// endpoint, response, raw error or credential is accepted by the collector.
export const logKinds = {
  run: '运行',
  audit: '操作审计',
  system: '系统异常',
  model: '模型调用',
  mcp: 'MCP 调用',
  knowledge: '知识检索',
  agent: 'Agent 协作',
  staff: '员工办理',
} as const
export type LogKind = keyof typeof logKinds
export const logLevels = { info: '全部', warn: '预警及错误', error: '仅错误' } as const
export type LogLevel = keyof typeof logLevels
export const logStatuses = {
  scheduled: '已定时',
  queued: '排队中',
  running: '执行中',
  waiting: '等待中',
  approval: '待审批',
  approved: '已批准',
  paused: '已暂停',
  resumed: '已恢复',
  retry: '重新尝试',
  done: '成功',
  partial: '部分成功',
  error: '已确认失败',
  rejected: '业务拒绝',
  denied: '权限拦截',
  invalid: '参数错误',
  timeout: '超时',
  unavailable: '服务不可用',
  uncertain: '送达未知',
  pending: '取消待确认',
  cancelled: '已取消',
  human: '人工接管',
  expired: '已失效',
  allowed: '放行',
  revoked: '已撤权',
  limited: '限流',
  miss: '无命中',
  recovered: '已恢复服务',
  gap: '采集缺口',
  closed: '已结案',
} as const
export type LogStatus = keyof typeof logStatuses
export const logPurposes = {
  answer: '正式回答',
  retry: '重试',
  review: '评审',
  trial: '试跑',
  planning: '规划',
  embedding: '向量化',
  other: '其他',
} as const

/** Stable event id for retries. Distinct decisions on one operation use distinct ids.
 * Model events use call = the metering primary key. Prices and tokens are looked up on read.
 * Set owner (task owner), actor (actual actor), staff (employee id) and lane on delegated work.
 * source, action and code are system-defined identifiers, never human input. */
export type LogInput = {
  id?: string
  kind: LogKind
  status: LogStatus
  source: string
  action?: string
  at?: number
  ms?: number
  level?: LogLevel
  code?: string
  root?: string
  parent?: string
  job?: string
  run?: string
  step?: string
  call?: string
  trace?: string
  telemetryId?: string
  attempt?: number
  owner?: string
  actor?: string
  dispatcher?: string
  approver?: string
  receiver?: string
  staff?: string
  lane?: 'post' | 'personal'
  caseId?: string
  plan?: string
  businessEvent?: string
  agent?: string
  version?: number
  parentAgent?: string
  parentVersion?: number
  remote?: string
  remoteStatus?: string
  model?: string
  modelVersion?: string
  purpose?: keyof typeof logPurposes
  service?: string
  tool?: string
  definition?: string
  operation?: string
  receipt?: string
  delivery?: 'sent' | 'blocked' | 'unknown' | 'confirmed' | 'unsent'
  library?: string
  origin?: 'local' | 'external'
  doc?: string
  docVersion?: number
  part?: string
  hits?: number
  target?: string
  enterprise?: string
  application?: string
  delegation?: string
  gatewayMode?: 'demo' | 'trusted'
  approval?: string
  decision?: string
  policy?: string
  policyVersion?: string | number
  limit?: number
  proof?: string
  evidence?: string[]
  fields?: string[]
  corrects?: string
  count?: number
  dropped?: number
  since?: number
  recoveredAt?: number
}
export type LogEvent = LogInput & {
  team: string
  id: string
  at: number
  ms: number
  level: LogLevel
  action: string
}
export type LogSignal = {
  id: string
  team: string
  type: 'failure' | 'timeout' | 'unavailable' | 'collection'
  source: string
  from: number
  to: number
  count: number
  total: number
  rate: number
  event: string
  href: string
  recoveredAt?: number
  consecutive?: number
  consecutiveFrom?: number
  lastRecovery?: number
}

export type LogVolume = { calls: number; cost: number; tokens: number }
export type LogRow = LogEvent & {
  archived?: boolean
  batch?: string
  staffCode?: string
  currentVersion?: number
  alerts?: Pick<
    import('./billing.ts').Alert,
    | 'id'
    | 'owner'
    | 'at'
    | 'ack'
    | 'by'
    | 'claimed'
    | 'transferred'
    | 'transferredBy'
    | 'resolved'
    | 'resolvedBy'
    | 'recovered'
  >[]
  rules?: (LogVolume & {
    id: string
    rpm: number
    concurrent: number
    grants: string[]
    used: LogVolume
    held: LogVolume
    extra: LogVolume
    reset?: number
  })[]
  usage?: { input?: number; output?: number; amount?: number; estimated?: boolean; pending?: boolean }
}
export type LogFilter = {
  q?: string
  id?: string
  kind?: LogKind | ''
  source?: string
  from?: number
  to?: number
  person?: string
  staff?: string
  agent?: string
  model?: string
  tool?: string
  library?: string
  status?: LogStatus | ''
  exception?: string
  scope?: 'all' | 'online' | 'archive'
  batch?: string
}
export type LogPage = {
  items: LogRow[]
  anchor: number
  total: number
  offset: number
  calls: number
  answers: number
  failures: number
  archived: number
}
export type LogPolicy = {
  kind: LogKind
  level: LogLevel
  days: number
  mode: 'archive' | 'keep' | 'delete'
  version: number
}
export type LogRange = { from?: number; to?: number }
export type LogPreview = {
  token: string
  cutoff: number
  count: number
  held: number
  policy: LogPolicy
  range: LogRange
}
export type LogBatch = {
  id: string
  at: number
  actor: string
  kind: LogKind
  mode: LogPolicy['mode']
  from: number
  to: number
  expected: number
  actual: number
  processed: number
  held: number
  hash: string
  gatewayMode?: 'demo' | 'trusted'
  failure?: 'missing' | 'content' | 'storage'
  retryOf?: string
}
export type LogSettings = { policies: LogPolicy[]; batches: LogBatch[] }
export const logFailures = { missing: '归档条数不一致', content: '内容校验未通过', storage: '写入或核验失败' }
export const logModes = {
  archive: '校验归档后移出在线库',
  keep: '校验归档并保留在线副本',
  delete: '直接清理普通日志',
}
export const deliveryLabels = {
  sent: '已发出，等待最终回执',
  blocked: '已拦截',
  unknown: '待核对',
  confirmed: '已确认',
  unsent: '确认未送达',
}
export function logStatusText(e: LogEvent) {
  if (e.status === 'waiting' && e.operation && e.delivery === 'sent') return '已受理，待核对'
  if (e.status === 'cancelled' && e.remote) return '已确认取消'
  return logStatuses[e.status]
}
export const isLogReference = (v: string) =>
  /^[\w.-][\w./:@-]{0,159}$/.test(v) &&
  !/(?:^sk-|^eyJ[\w-]*\.|bearer|authorization|credential|password|secret|token|api[_-]?key|:\/\/)/i.test(v)
export function logPath(id: string, team: string, filter?: LogFilter) {
  const path = 'logs/' + encodeURIComponent(id) + '/' + encodeURIComponent(team)
  if (!filter) return path
  const params = new URLSearchParams()
  // Free text and manually entered terms may be confidential. Use only
  // structured navigation criteria in a copied link.
  for (const key of [
    'kind',
    'scope',
    'status',
    'from',
    'to',
    'person',
    'staff',
    'agent',
    'model',
    'batch',
  ] as const) {
    if (filter[key] != null && filter[key] !== 'all' && isLogReference(String(filter[key])))
      params.set(key, String(filter[key]))
  }
  return params.toString() ? path + '/' + params.toString() : path
}

export const logLabels = {
  id: '事件编号',
  team: '团队编号',
  source: '组件',
  code: '错误码',
  root: '根任务',
  job: '任务编号',
  parent: '上级任务或运行',
  run: '运行编号',
  step: '步骤编号',
  call: '调用编号',
  trace: '追踪编号',
  telemetryId: '外部追踪编号',
  attempt: '尝试次数',
  owner: '任务归属',
  actor: '操作人',
  dispatcher: '派单人',
  approver: '审批人',
  receiver: '接收方',
  staffCode: '工号',
  staff: '员工编号',
  caseId: '事项编号',
  plan: '工作计划',
  businessEvent: '业务事件',
  agent: 'Agent 编号',
  version: '版本',
  parentAgent: '上级 Agent',
  parentVersion: '上级版本',
  remote: '远端任务',
  remoteStatus: '远端状态',
  model: '模型',
  modelVersion: '模型版本',
  service: '服务',
  tool: '工具',
  definition: '定义指纹',
  operation: '操作编号',
  receipt: '回执编号',
  library: '知识库',
  doc: '文档编号',
  docVersion: '引用版本',
  currentVersion: '现行版本',
  part: '片段定位',
  hits: '命中数',
  target: '影响对象',
  enterprise: '企业',
  application: '应用',
  delegation: '委托授权',
  approval: '审批编号',
  decision: '决定',
  policy: '策略',
  policyVersion: '策略版本',
  limit: '额度或保留天数',
  proof: '参数校验值',
  evidence: '依据编号',
  fields: '字段类别',
  corrects: '关联原记录',
  count: '处理条数',
  dropped: '丢弃数',
  batch: '归档批次',
} as const
export const logComponents: Record<string, string> = {
  runtime: '运行服务',
  jobs: '任务队列',
  queue: '排队服务',
  environment: '运行环境',
  workspace: '工作区',
  a2a: '远端协作',
  model: '模型服务',
  mcp: 'MCP 服务',
  operation: '业务操作',
  operations: '业务回执',
  capability: '服务调用',
  staff: '数字员工',
  audit: '团队变更',
  billing: '成本运营',
  gateway: '对外服务',
  logs: '日志中心',
  collector: '日志采集器',
  langfuse: 'Langfuse',
  otlp: 'OTLP 追踪',
  agent: '协作助手',
  review: '人工复核',
  knowledge: '知识库',
  library: '知识检索',
  resource: '只读资源',
  input: '等待补充',
  memory: '记忆',
  skill: 'Skill',
  file: '文件',
  system: '系统服务',
  run: '运行服务',
}
export const signalLabels = {
  failure: '调用失败',
  timeout: '执行超时',
  unavailable: '服务不可用',
  collection: '采集异常',
}
export const logFieldKeys = Object.keys(logLabels) as (keyof typeof logLabels)[]
export function logCsv(rows: LogRow[], date: (at: number) => string) {
  return [
    [
      '时间',
      '类别',
      '动作',
      '状态',
      '级别',
      '耗时 ms',
      '存放位置',
      '员工场景',
      '来源类型',
      '用途',
      '输入 Token',
      '输出 Token',
      '费用（元）',
      '计量标记',
      '送达状态',
      '缺口开始',
      '恢复时间',
      '接入环境',
      ...Object.values(logLabels),
    ],
    ...rows.map((e) => [
      date(e.at),
      logKinds[e.kind],
      e.action,
      logStatusText(e),
      { info: '常规', warn: '预警', error: '错误' }[e.level],
      e.ms,
      e.archived ? '归档' : '在线',
      e.lane ? (e.lane === 'post' ? '岗位工作' : '个人委托') : '',
      e.origin ? (e.origin === 'local' ? '自建库' : '外部知识库') : '',
      e.purpose ? logPurposes[e.purpose] : '',
      e.usage?.input,
      e.usage?.output,
      e.usage?.amount,
      e.usage
        ? e.usage.pending
          ? '待结算'
          : e.usage.estimated
            ? '估算'
            : e.usage.amount == null
              ? '未定价'
              : '已计量'
        : '',
      e.delivery ? deliveryLabels[e.delivery] : '',
      e.since ? date(e.since) : '',
      e.recoveredAt ? date(e.recoveredAt) : '',
      e.gatewayMode ? (e.gatewayMode === 'trusted' ? '受信接入' : '本机演练') : '',
      ...logFieldKeys.map((k) => (Array.isArray(e[k]) ? e[k].join('、') : e[k])),
    ]),
  ]
}
