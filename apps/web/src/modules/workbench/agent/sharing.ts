import {
  paymentReady,
  type AgentDeployment,
  type AgentField,
  type AgentPath,
  type AgentPayment,
} from '@mira/contracts/platform'

export const purposes = { chat: '对话', staff: '数字员工', delegate: '受托复核', a2a: '跨系统协作' }
export const fieldLabels: Record<AgentField, string> = {
  text: '文字',
  files: '附件',
  knowledge: '知识引用',
  inventory: '库存信息',
  tools: '业务工具',
  delegate: '委托协作',
  deliver: '指定收件人',
}
export const stages = {
  pending: '待审批',
  approved: '待接收',
  accepted: '待投放',
  active: '已投放',
  stopped: '已停发',
  withdrawn: '接收方已退出',
  revoked: '已撤销',
}
export const actions = {
  approve: '通过授权',
  sponsor: '同意代付',
  unsponsor: '终止代付',
  restrict: '收紧授权',
  revoke: '撤销授权',
  accept: '接收',
  narrow: '收窄范围',
  withdraw: '退出接收',
  activate: '投放',
  stop: '停止新增',
  setDefault: '设为默认',
  pilot: '开试点',
}
export type SharingAction = keyof typeof actions
export type SharingTab = 'grants' | 'sponsors' | 'bindings' | 'deployments'
export const targetId = (value: string) => /^[\w-]{1,96}$/.test(value)

export function sponsorIssue(
  space: string,
  source: string | null | undefined,
  kind: AgentPath['targetKind'],
  target: string,
) {
  if (!targetId(space)) return '请填写有效的代付空间编号'
  if (space === source || (kind === 'space' && space === target)) return '请选择提供方和使用方以外的代付空间'
  return ''
}
export function payerLabel(row: AgentPayment) {
  if (row.payer !== 'sponsor') return row.payer === 'source' ? '提供方付费' : '使用方付费'
  return (
    '空间 ' +
    row.sponsorSpace +
    ' 代付 · ' +
    ({ pending: '待同意', approved: '已同意', revoked: '已终止' } as const)[row.sponsorship]
  )
}
export function sponsorshipAction(row: AgentPath, space: string | null | undefined) {
  if (row.payer !== 'sponsor' || row.sponsorSpace !== space) return
  if (row.state === 'approved' && row.sponsorship === 'pending') return 'sponsor'
  if (row.sponsorship === 'approved' && ['approved', 'accepted', 'active', 'stopped'].includes(row.state))
    return 'unsponsor'
  return undefined
}

export function choiceTag(row: AgentPath) {
  const choice = row.choice
  if (!choice) throw Error('自动选版结果缺少选择依据，请重新选择')
  return 'auto-' + choice.kind + '-' + choice.revision + '-' + row.revision
}

export function actionRevision(action: SharingAction, row: AgentPath) {
  if (action === 'setDefault' || action === 'pilot') {
    if (!('defaultRevision' in row && 'pilotRevision' in row)) throw Error('请选择当前投放记录并核对修订')
    return (row as AgentDeployment)[action === 'pilot' ? 'pilotRevision' : 'defaultRevision']
  }
  return row.revision
}
export function pilotBaseline(target: AgentDeployment, rows: AgentDeployment[], now = Date.now()) {
  if (
    target.targetKind !== 'space' ||
    !target.automatic ||
    target.purpose !== 'chat' ||
    target.state !== 'active' ||
    target.expiresMs <= now ||
    !paymentReady(target)
  )
    return
  return rows.find(
    (row) =>
      row.default &&
      row.state === 'active' &&
      row.automatic &&
      row.expiresMs > now &&
      row.agentId === target.agentId &&
      row.version !== target.version &&
      row.targetKind === target.targetKind &&
      row.target === target.target &&
      row.purpose === target.purpose &&
      row.payer === target.payer &&
      paymentReady(row) &&
      row.sponsorSpace === target.sponsorSpace &&
      row.fields.length === target.fields.length &&
      row.fields.every((key) => target.fields.includes(key)),
  )
}
export function pilotMembers(value: string) {
  const ids = value
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean)
  if (!ids.length || ids.length > 100 || new Set(ids).size !== ids.length || !ids.every(targetId)) return
  return ids
}
export function untilIssue(until: number, limit = Infinity, now = Date.now()) {
  if (!Number.isSafeInteger(until) || until <= now) return '请填写晚于现在的截止时间'
  if (until > limit) return '截止时间不能超过相关授权的有效期'
  return ''
}
