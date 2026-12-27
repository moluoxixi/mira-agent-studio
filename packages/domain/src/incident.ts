// A route or notification grants no access. Return only permitted items.
// Producers use emitEvent and the existing LogInput. Give every distinct outcome
// a stable id, at, status, actor and source. Set code=EXPORT with count for
// downloads, code=OUTBOUND (or source=egress) for sends. Use application, staff,
// lane, caseId, service, target (connection or Skill id), receiver and fields
// (category codes) when available. Use delivery=confirmed|blocked|unsent|
// unknown|sent. Reuse operation/call for one attempt or corrects=<event id>
// for a later receipt. Never include a payload, URL, name or credential.
export type IncidentRule = 'bulk' | 'denials' | 'outbound'
export const incidentScopes = {
  application: '接入应用',
  staff: '数字员工工号',
  connection: '业务连接',
  share: '技能分享',
} as const
export type IncidentScope = keyof typeof incidentScopes
export type IncidentRoute = 'delivered' | 'blocked' | 'unknown'
type IncidentStage = 'new' | 'handling' | 'review' | 'approved' | 'restored' | 'closed'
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
  action:
    | 'opened'
    | 'claimed'
    | 'evidence'
    | 'handover'
    | 'paused'
    | 'linked'
    | 'resolved'
    | 'copy'
    | 'notified'
    | 'submitted'
    | 'rejected'
    | 'invalid'
    | 'approved'
    | 'resumed'
    | 'released'
    | 'closed'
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
