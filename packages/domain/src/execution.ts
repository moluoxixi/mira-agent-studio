import type { Harness, Environment, StageStatus, ActionSummary, SandboxMode } from '@mira/contracts/execution'
import type { ResourceFile } from '@mira/contracts/files'
export type { Harness, Environment, StageStatus, ActionSummary } from '@mira/contracts/execution'
const phaseLabels = {
  workspace: '正在准备独立工作区',
  ready: '工作区和 Harness 已就绪',
  knowledge: '正在检索知识库',
  tool: '正在调用业务工具',
  resource: '正在读取资料',
  delegate: '正在等待协作结果',
  model: '已请求模型，等待响应',
  generating: '模型正在生成',
  verify: '正在核对回答与依据',
  release: '正在回收工作区',
} satisfies Record<import('@mira/contracts/sessions').RunPhase, string>
export function activityLabel(activity: import('@mira/contracts/sessions').Activity) {
  return [
    activity.delegated ? '协作 Agent' : '',
    activity.round ? '第 ' + activity.round + ' 轮' : '',
    phaseLabels[activity.phase],
  ]
    .filter(Boolean)
    .join(' · ')
}
export const codexVersion = '0.177.3'
export const runtimeVersion = { dsh: '0.2.3a3', codex: codexVersion, example: '1.0.0' }
export const businessEngines = { dsh: 'DSH', codex: 'Codex' }
export const harnessNames: Record<Harness, string> = { ...businessEngines, example: '接入示例' }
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
export type IsolationRecord = {
  engine?: Harness
  engineVersion?: string
  protocol?: number
  prewarmed?: boolean
  remote?: { node: string; id: string; scope: string; cursor: number; opened?: boolean; closed?: boolean }[]
  environment?: string
  revision?: number
  rounds?: number
  image?: string
  // Only deployment operators receive the sandbox provider in the web UI.
  provider?: Exclude<SandboxMode, 'text'>
  state: 'creating' | 'active' | 'released' | 'cleanup-pending' | 'failed'
  worker?: string
  receipt?: string
  recovered?: boolean
  policyChecked?: boolean
  harnessCompleted?: boolean
  ms?: number
}
export type TaskStep = Omit<ActionSummary, 'arguments'> & {
  name: string
  route: string
  args: Record<string, unknown>
  result?: ResourceFile[]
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

// Earlier environments limited planning only. Every environment saved through
// the current API applies to manual requests and delegated runs as well.
export function environmentIssue(
  profile: Environment,
  model: Pick<import('@mira/contracts/models').Model, 'provider'> | undefined,
  bindings: {
    service: import('@mira/contracts/mcp').Service
    caps: import('@mira/contracts/mcp').Capability[]
  }[],
  remoteAgent = false,
  inherited?: { tools: boolean; external: boolean },
) {
  const tools = (profile.enforceAll !== true || profile.allowTools) && inherited?.tools !== false
  const outside = (profile.enforceAll !== true || profile.allowExternal) && inherited?.external !== false
  if (!outside) {
    if (model && model.provider !== 'local')
      return '当前运行环境不允许外部模型，请改用本机模型或选择已开放外连的环境'
    const blocked = bindings.find(
      ({ service: s }) =>
        s.type === 'http' ||
        (s.remoteIndex ?? s.index?.active ?? (s.type === 'ragflow' || s.type === 'external')),
    )
    if (blocked) return '运行环境限制外部访问，请移除「' + blocked.service.name + '」或更换环境'
    if (remoteAgent) return '运行环境限制外部协作，请移除外部 Agent 或更换环境'
  }
  if (!tools && bindings.some((b) => b.caps.some((c) => c.kind === 'tool')))
    return '当前运行环境不允许 MCP 操作，请移除绑定的工具或更换环境'
  return ''
}
export function allowedAtResume(saved: Environment, now: Environment) {
  return (
    saved.enabled &&
    now.enabled &&
    (saved.enforceAll === true || now.enforceAll !== true || (now.allowExternal && now.allowTools)) &&
    (!saved.allowExternal || now.allowExternal) &&
    (!saved.allowTools || now.allowTools) &&
    saved.steps <= now.steps
  )
}
