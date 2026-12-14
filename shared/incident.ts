// POST /api/incident. Mount IncidentPanel at #business/incident[/<id>] for
// admins and for the publisher following a single assigned review from Inbox.
// The server returns only permitted items. A route or notification grants no access.
//
// Producers use emitEvent and the existing LogInput. Give every distinct outcome
// a stable id, at, status, actor and source. Set code=EXPORT with count for
// downloads, code=OUTBOUND (or source=egress) for sends. Use application, staff,
// lane, caseId, service, target (connection or Skill id), receiver and fields
// (category codes) when available. Use delivery=confirmed|blocked|unsent|
// unknown|sent. Reuse operation/call for one attempt or corrects=<event id>
// for a later receipt. Never include a payload, URL, name or credential.
export const incidentRules = {
  bulk: '异常批量导出',
  denials: '连续访问被拒',
  outbound: '数字员工异常外发',
} as const
export type IncidentRule = keyof typeof incidentRules
export const incidentScopes = {
  application: '接入应用',
  staff: '数字员工工号',
  connection: '业务连接',
  share: '技能分享',
} as const
export type IncidentScope = keyof typeof incidentScopes
export const incidentRoutes = { delivered: '已送达', blocked: '已阻止', unknown: '未知' } as const
export type IncidentRoute = keyof typeof incidentRoutes
export const incidentStages = {
  new: '待认领',
  handling: '处置中',
  review: '待复核',
  approved: '复核通过',
  restored: '已恢复，待跟进',
  closed: '已结案',
} as const
export type IncidentStage = keyof typeof incidentStages
export const incidentFindings = {
  restricted: '已收紧访问权限',
  recipient: '已核对接收方并限制使用',
  fixed: '已修正外发配置',
  expected: '已核实为正常操作',
} as const
export const incidentCopies = {
  pending: '待联系',
  contacted: '已通知接收方，等待回执',
  confirmed: '对方已确认处置',
  retained: '已核实合规留存',
} as const
export type CopyState = keyof typeof incidentCopies
export const incidentNotices = {
  business: '已通知业务负责人',
  protection: '已通知数据保护负责人',
  affected: '已通知受影响人员',
} as const
export const incidentActions = {
  opened: '已通知团队管理员',
  claimed: '已认领',
  evidence: '收到新证据，需重新核对',
  handover: '已转交当前管理员',
  paused: '已暂停',
  linked: '已关联同一暂停范围',
  resolved: '已登记去向核实结果',
  copy: '已更新副本跟进',
  notified: '已登记后续通知',
  submitted: '已提交独立复核',
  rejected: '复核退回，需补充处置',
  invalid: '复核资格已变化，需重新指派',
  approved: '复核通过',
  resumed: '已授权恢复',
  released: '已解除本单限制，其他事件仍在暂停',
  closed: '已结案',
} as const
export type IncidentSettings = {
  revision: number
  minutes: number
  bulk: number
  denials: number
  outbound: number
}
export type IncidentTarget = {
  kind: IncidentScope
  key: string
  label: string
  paused?: boolean
  held?: boolean
}
export type IncidentEntry = {
  action: keyof typeof incidentActions
  at: number
  by: string
  detail?: string
  proof?: string
}
export type IncidentDestination = {
  id: string
  at: number
  route: IncidentRoute
  type: 'download' | 'external' | 'access'
  fields: string[]
  recipient: string
  path?: string
  copy?: CopyState
  count?: number
  restricted?: boolean
  manual?: boolean
}
export type IncidentSummary = {
  id: string
  rev: number
  rules: IncidentRule[]
  stage: IncidentStage
  drill: boolean
  owner: string
  reviewer?: string
  at: number
  updated: number
  from: number
  to: number
  totals: Record<IncidentRoute, number>
  pending: number
  paused: number
}
export type IncidentDetail = IncidentSummary & {
  controls: IncidentTarget[]
  targets: IncidentTarget[]
  destinations: IncidentDestination[]
  history: IncidentEntry[]
  finding?: keyof typeof incidentFindings
  notified: boolean
  policy: IncidentSettings
  canReview: boolean
  needsReviewer: boolean
}
export type IncidentView = {
  manage: boolean
  items: IncidentSummary[]
  settings?: IncidentSettings
  reviewers: { id: string; name: string }[]
  detail?: IncidentDetail
}
export const completedCopy = (state?: CopyState) => state === 'confirmed' || state === 'retained'
