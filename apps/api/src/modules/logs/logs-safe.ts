import {
  logKinds,
  isLogReference,
  logStatuses,
  logPurposes,
  deliveryLabels,
  type LogEvent,
  type LogInput,
  type LogLevel,
  type LogStatus,
} from '@mira/domain/logs'
import { check, digest, fingerprint, uid } from '@mira/runner/guards'
import { gatewayTableKey } from '../gateway/public.ts'

// Previously projected gateway rows all came from the unprefixed demo table.
// Keep that distinction when an installation switches mode after archiving.
export const gatewayMode = (team: string) => (gatewayTableKey(team) === team ? 'demo' : 'trusted')
export function activeGateway(team: string, e: Pick<LogInput, 'gatewayMode' | 'source'>) {
  return (!e.gatewayMode && e.source !== 'gateway') || (e.gatewayMode || 'demo') === gatewayMode(team)
}

// This is a projection, never a recursive redactor. Free strings are not log fields.
// Unknown references become opaque, so a malformed subject cannot broaden a grant.
export function logRef(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return
  if (isLogReference(value)) return value
  return 'ref-' + digest(value).slice(0, 24)
}
const references = [
  'root',
  'parent',
  'job',
  'run',
  'step',
  'call',
  'trace',
  'telemetryId',
  'owner',
  'actor',
  'dispatcher',
  'approver',
  'receiver',
  'staff',
  'caseId',
  'plan',
  'businessEvent',
  'agent',
  'parentAgent',
  'remote',
  'model',
  'modelVersion',
  'service',
  'tool',
  'definition',
  'operation',
  'receipt',
  'library',
  'doc',
  'target',
  'enterprise',
  'application',
  'delegation',
  'approval',
  'policy',
  'proof',
  'corrects',
] as const
const counts = [
  'attempt',
  'version',
  'parentVersion',
  'docVersion',
  'hits',
  'count',
  'dropped',
  'since',
  'recoveredAt',
] as const
const categories = new Set([
  'identity',
  'amount',
  'quantity',
  'date',
  'reference',
  'attachment',
  'contact',
  'status',
  'progress',
  'result',
  'summary',
  'evidence',
  'version',
  'price',
  'sku',
  'order',
  'store',
  'product',
  'scope',
  'policy',
  'document',
  'location',
  'id',
  'code',
  'parameter',
  'metadata',
  'delegate',
  'post',
  'answer',
  'context',
  'query',
  'model',
  'field',
  'calls',
  'tokens',
  'cost',
  'rpm',
  'concurrent',
])
export const actions = new Set([
  '开始运行',
  '结束运行',
  '执行步骤',
  '任务状态',
  '任务交办',
  '审批决定',
  '审批申请',
  '操作回执',
  '人工核对',
  '任务重试',
  '恢复执行',
  '外部调用',
  '模型请求',
  '外部协作',
  '知识检索',
  '协作复核',
  '任务派发',
  '取消协作',
  '岗位办理',
  '试岗确认',
  '协办邀请',
  '协办回执',
  '人工接管',
  '事项结案',
  '岗位交接',
  '到期提醒',
  '业务事件',
  '工作计划',
  '团队变更',
  '超额拦截',
  '策略决定',
  '对外发送',
  '访问资料',
  '查看日志',
  '导出日志',
  '导出对话',
  '导出文稿',
  '导出回答',
  '导出附件',
  '复制回答',
  '回查归档',
  '更正记录',
  '调整保留策略',
  '处理到期日志',
  '重试归档',
  '校验归档',
  '采集失败',
  '恢复采集',
  '创建团队',
  '加入团队',
  '生成邀请',
  '撤销未使用的邀请',
  '移交团队管理权限',
  '更改角色',
  '移除成员',
  '移交负责人',
  '更新团队设置',
  '保存草稿',
  '创建 Agent',
  '删除草稿',
  '更新测试集',
  '修改配置',
  '提交发布审核',
  '驳回发布申请',
  '撤回发布申请',
  '下架 Agent',
  '发布版本',
  '回滚版本',
  '从历史版本恢复草稿',
  '保存角色提示词',
  '删除提示词模板',
  '创建只读资料',
  '登记 MCP 服务',
  '刷新 MCP 能力',
  '更新 MCP 授权',
  '停用 MCP 服务',
  '修改模型配置',
  '设置运行配额',
  '移除运行配额',
  '分配平台额度',
  '验证并启用环境',
  '停用环境',
  '创建知识库',
  '修改知识库授权',
  '删除知识文档',
  '新增知识文档',
  '更新知识文档',
  '提交任务审批',
  '批准执行',
  '驳回执行',
  '取消子任务',
  '请求操作审批',
  '交办数字员工任务',
  '创建数字员工',
  '更新数字员工档案',
  '创建工作计划',
  '更新工作计划',
  '删除工作计划',
  '暂停工作计划',
  '收到业务事件',
  '授权业务事件',
  '删除员工记忆',
  '更新员工记忆',
  '确认试岗',
  '员工上岗',
  '审批提额',
  '触发运营告警',
  '恢复运营告警',
  '确认运营告警',
  '认领运营告警',
  '转交运营告警',
  '解决运营告警',
  '申请临时提额',
  '调整配额',
  '撤销授权',
  '创建 Skill',
  '更新 Skill',
  '删除 Skill',
  '启用 Skill',
  '停用 Skill',
  '修改 Skill 授权',
  '拦截调用',
  '放行调用',
  '预留额度',
  '释放预留',
  '调整预算限制',
  '移除预算限制',
  '收回临时额度',
  '临时额度到期',
  '申请临时额度',
  '批准临时提额',
  '驳回临时提额',
  '移除告警规则',
  '更新告警规则',
  '账单待匹配',
  '账单差额调整',
  '调整外部单价',
  '变更模型单价',
  '更新人工对照',
  '导出用量账单',
  '导出运营汇总',
  '人工核对回执',
  '业务查单结案',
  '离岗交接',
  '核对结案',
  '重新开启',
  '业务操作',
])
const actionNames: Record<string, string> = {
  operation: '业务操作',
  reconcile: '人工核对回执',
  search: '知识检索',
  resource: '读取资源',
  send: '对外发送',
  approve: '审批决定',
  delegate: '任务派发',
  review: '协作复核',
  reviewTask: '协作复核',
  revoke: '撤销授权',
  recover: '恢复执行',
  retry: '任务重试',
  start: '开始运行',
  finish: '结束运行',
}
const isCount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 8640000000000000
const symbol = (v: unknown) =>
  typeof v === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/.test(v) && logRef(v) === v ? v : undefined
export const failureStatuses = new Set<LogStatus>(['error', 'unavailable', 'timeout', 'gap'])
export const warnStatuses = new Set<LogStatus>([
  'rejected',
  'denied',
  'invalid',
  'limited',
  'uncertain',
  'partial',
  'expired',
  'pending',
  'revoked',
  'human',
])
export function severity(status: LogStatus, requested?: LogLevel): LogLevel {
  if (failureStatuses.has(status) || requested === 'error') return 'error'
  if (warnStatuses.has(status) || requested === 'warn') return 'warn'
  return 'info'
}
export const protectedLog = (v: LogEvent) =>
  v.kind === 'audit' ||
  v.source === 'gateway' ||
  !!v.approval ||
  !!v.proof ||
  !!v.evidence?.length ||
  !!v.receipt ||
  v.status === 'uncertain' ||
  v.delivery === 'unknown' ||
  !!v.operation ||
  v.status === 'gap' ||
  v.status === 'recovered'
export const ranks = { info: 0, warn: 1, error: 2 }
export function safeEvent(team: string, input: LogInput): LogEvent {
  const { kind, status } = input
  check(
    typeof kind === 'string' &&
      Object.hasOwn(logKinds, kind) &&
      typeof status === 'string' &&
      Object.hasOwn(logStatuses, status),
    '日志类别或状态不正确',
  )
  const source = symbol(input.source) || kind
  const action =
    input.action && actions.has(input.action)
      ? input.action
      : input.action && Object.hasOwn(actionNames, input.action)
        ? actionNames[input.action]
        : logKinds[kind]
  const id =
    logRef(input.id) || (kind === 'model' && input.call ? 'call-' + digest(input.call).slice(0, 32) : uid())
  const e: LogEvent = {
    team,
    id,
    kind,
    source,
    status,
    action,
    level: severity(status, input.level),
    at: isCount(input.at) ? input.at : Date.now(),
    ms: isCount(input.ms) ? input.ms : 0,
  }
  if (source === 'gateway' || (source === 'logs' && input.gatewayMode)) e.gatewayMode = gatewayMode(team)
  for (const key of references) {
    const v = logRef(input[key])
    if (v) e[key] = v
  }
  for (const key of counts) {
    const v = input[key]
    if (isCount(v)) e[key] = v
  }
  if (typeof input.limit === 'number' && Number.isFinite(input.limit) && input.limit >= 0)
    e.limit = input.limit
  if (input.policyVersion != null)
    e.policyVersion = isCount(input.policyVersion) ? input.policyVersion : logRef(input.policyVersion)
  if (input.lane === 'post' || input.lane === 'personal') e.lane = input.lane
  if (input.origin === 'local' || input.origin === 'external') e.origin = input.origin
  if (input.purpose && Object.hasOwn(logPurposes, input.purpose)) e.purpose = input.purpose
  if (input.delivery && Object.hasOwn(deliveryLabels, input.delivery)) e.delivery = input.delivery
  if (
    input.part &&
    typeof input.part === 'string' &&
    /^(?:[a-zA-Z]{0,8}[-:.# ]*)?\d+(?:[-:.#/ ]\d+)*$/.test(input.part) &&
    input.part.length <= 40
  )
    e.part = input.part
  if (Array.isArray(input.evidence))
    e.evidence = [...new Set(input.evidence.map(logRef).filter((v): v is string => !!v))].slice(0, 32)
  if (Array.isArray(input.fields))
    e.fields = [...new Set(input.fields.filter((f) => categories.has(f)))].slice(0, 32)
  for (const key of ['code', 'decision', 'remoteStatus'] as const) {
    const v = key === 'code' && input[key] === 'TOKEN_LIMIT' ? 'TOKEN_LIMIT' : symbol(input[key])
    if (v) e[key] = v
  }
  if (!e.root) e.root = e.job || e.trace || e.run
  return e
}

export function outcome(error?: string): LogStatus {
  if (/回执|送达未知/.test(error || '')) return 'uncertain'
  if (/业务拒绝|明确拒绝|已驳回/.test(error || '')) return 'rejected'
  if (/参数错误|参数缺失/.test(error || '')) return 'invalid'
  if (/无权|未授权|撤权|权限|授权失效/.test(error || '')) return 'denied'
  if (/超时|timeout/i.test(error || '')) return 'timeout'
  if (/不可用|连接失败|服务异常|服务重启|未能返回/.test(error || '')) return 'unavailable'
  if (/上限|限流|配额/.test(error || '')) return 'limited'
  return 'error'
}

export function eventKey(...parts: unknown[]) {
  return 'ev-' + fingerprint(parts).slice(0, 32)
}

export function safeAuditView(raw: string, operator: boolean) {
  const a = JSON.parse(raw) as import('@mira/domain/types').Audit & { id?: string; actor?: string }
  const action = actions.has(a.action) ? a.action : '团队变更'
  const actor = logRef(a.actor) || (['系统', '运营中心'].includes(a.by) ? a.by : eventKey('account', a.by))
  const target = a.id && a.target === a.id ? logRef(a.id) : eventKey('target', a.target)
  const environment = /^(Codex|DSH) · (docker|opensandbox|default) · (v\d+)$/.exec(a.detail)
  const detail =
    environment && ['验证并启用环境', '停用环境'].includes(action)
      ? operator
        ? a.detail
        : environment[1] + ' · ' + environment[3]
      : /^(?:v\d+|第 \d+ 次保存|\d+ 个问题|每日 \d+ 次|草稿 r\d+|回滚 v\d+)$/.test(a.detail)
        ? a.detail
        : logRef(a.id) || ''
  return JSON.stringify({ at: a.at, by: actor, action, target, detail })
}
