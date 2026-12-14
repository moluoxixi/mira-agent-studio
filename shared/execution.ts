export const codexVersion = '0.177.3'
export const runtimeVersion = { dsh: '0.2.3a3', codex: codexVersion }
export type Harness = keyof typeof runtimeVersion
export type ExecutionMode = 'answer' | 'auto' | 'flow'
export const modeNames = { answer: '问答', auto: '自主', flow: '流程' }
export const harnessNames = { dsh: 'DSH', codex: 'Codex' }
export const sandboxNames = { default: '跟随部署', opensandbox: 'OpenSandbox', docker: 'Docker 直连' }
export type Environment = {
  id: string
  name: string
  engine: Harness
  // Omitted from team-facing views. A stored execution profile must always specify a sandbox.
  sandbox?: keyof typeof sandboxNames
  steps: number
  enabled: boolean
  revision: number
  checked?: number
  image?: string
  // Any model-directed external operation still requires an independent review.
  allowTools: boolean
  allowExternal: boolean
}
export const standardEnvironment: Environment = {
  id: 'standard',
  name: '标准办公',
  engine: 'dsh',
  sandbox: 'default',
  steps: 5,
  revision: 1,
  enabled: true,
  allowTools: false,
  allowExternal: false,
}

export const environmentsOf = (team: { environments?: Environment[] }) =>
  team.environments?.length ? team.environments : [standardEnvironment]
export type StageKind =
  'library' | 'resource' | 'skill' | 'agent' | 'operation' | 'input' | 'memory' | 'file' | 'review'
export type StageStatus =
  | 'review'
  | 'ready'
  | 'running'
  | 'done'
  | 'cancelled'
  | 'pending'
  | 'error'
  | 'uncertain'
  | 'declined'
  | 'expired'
  | 'input'
export const stageNames: Record<StageStatus, string> = {
  review: '待审批',
  ready: '已批准',
  running: '执行中',
  done: '已完成',
  cancelled: '已取消',
  pending: '取消待确认',
  error: '失败',
  uncertain: '需核对回执',
  declined: '已驳回',
  expired: '审批已失效',
  input: '待补充',
}
export type ActionSummary = {
  id: string
  label: string
  kind: StageKind
  status: StageStatus
  at: number
  updated: number
  parent?: string
  automatic?: boolean
  service?: string
  tool?: string
  outcome?: import('./business.ts').OperationState
  runId?: string
  detail?: string
  remoteId?: string
  remoteStatus?: string
  approvedBy?: string
  approvedAt?: number
  // Only shown to the owner and authorised reviewers.
  arguments?: Record<string, unknown>
  proof?: string
  basis?: string[]
}
export function retryBlock(steps?: ActionSummary[]) {
  if (steps?.some((s) => s.outcome === 'invalid')) return '参数错误，请修正参数后重新申请'
  if (steps?.some((s) => s.outcome === 'denied')) return '业务已拒绝，请核实拒绝原因后重新申请'
  if (steps?.some((s) => s.status === 'expired')) return '审批已失效，请核对权限后重提'
  if (steps?.some((s) => s.status === 'declined')) return '审批已驳回，请按意见修改后重新发起'
  if (steps?.some((s) => s.status === 'review')) return '请等待审批结果'
  if (steps?.some((s) => s.status === 'pending')) return '请先核对远端取消状态'
  if (steps?.some((s) => s.kind === 'agent' && s.remoteId && s.status === 'cancelled' && !s.automatic))
    return '必经协作已取消，核对远端记录后请重新发起'
  if (
    steps?.some(
      (s) =>
        s.status === 'uncertain' ||
        s.outcome === 'unknown' ||
        s.outcome === 'accepted' ||
        (s.status === 'running' && s.kind === 'operation') ||
        (s.kind === 'agent' && s.remoteId && s.status === 'error'),
    )
  )
    return '请先人工核对操作回执，再决定是否重新发起'
  return ''
}
export type TaskStep = Omit<ActionSummary, 'arguments'> & {
  name: string
  route: string
  args: Record<string, unknown>
  result?: import('./web.ts').ResourceFile[]
  binding: string
  origins?: import('./knowledge.ts').Origin[]
  peerId?: string
  peerVersion?: number
}
export type Progress = {
  steps: TaskStep[]
  feedback?: string[]
  trace?: string
  rounds?: Record<string, number>
  memory?: string
}
