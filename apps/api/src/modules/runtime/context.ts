import type { RunEvent, ChatRequest, Turn } from '@mira/contracts/sessions'
import { policyStamp } from '../library-access/public.ts'
import { pinHash, runPinHash } from '../../domain/impact-pins.ts'
import { permitted } from '../identity/public.ts'
import { liveOf, serving, type Run, type Space } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import { allow, canUse, check, fingerprint, required, resolveConfig, trialHash } from '../../domain/core.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Environment } from '@mira/contracts/execution'
import type { Reservation } from '@mira/runner/sandbox'
import type { Program, Journal } from '../operations/public.ts'
import { assertActive, businessRule, businessStamp, checkTool } from '../operation-policy/public.ts'
import { egressStamp } from '../../domain/egress.ts'
import type { Origin } from '@mira/contracts/knowledge'
import type { ResourceFile } from '@mira/contracts/files'

export type Execution = {
  /** Legacy direct callers expect an exact sequence without progress frames. */
  liveProgress?: boolean
  ownership?: Reservation['ownership']
  /** A parent can tighten an internal peer's rule without changing its release. */
  requireLookup?: boolean
  parentSkills?: AgentConfig['skills']
  staff?: {
    authority?: import('@mira/domain/staff').StaffAuthority
    caseId: string
    by: string
    delegated?: string
    notes?: {
      name: string
      department: string
      title: string
      duties: string
      subject: string
      facts: string[]
      previous?: string
    }
  }
  environments?: Environment[]
  journal?: Journal
  parentTask?: string
  external?: boolean
  tools?: boolean
  delegatedTools?: Set<string>
  login?: string
  origins?: Origin[]
  history?: Turn[]
  files?: ResourceFile[]
  job?: string
  approval?: boolean
  trace?: string
  parent?: string
  path?: string[]
  draftTrial?: boolean
  slots?: Reservation
  remote?: { traceId: string; parentSpan: string }
}

export type Send = (data: RunEvent) => void
export function depth(team: Space, config: AgentConfig, level = 1): number {
  let max = level
  if (level < 3)
    for (const link of config.links || []) {
      const a = team.agents.find((a) => a.id === link.id)
      const live = a && liveOf(a)
      if (live) max = Math.max(max, depth(team, live.config, level + 1))
    }
  return max
}

function requiresReview(team: Space, config: AgentConfig): boolean {
  return (config.links || []).some((link) => {
    const child = team.agents.find((a) => a.id === link.id)
    const cfg = child && liveOf(child)?.config
    return !!cfg && (!!cfg.approve || requiresReview(team, cfg))
  })
}
export function resolveRun(
  store: Workspace,
  user: string,
  q: ChatRequest,
  exec: Pick<Execution, 'staff' | 'parentSkills' | 'environments'> = {},
) {
  const { team, me } = store.space(user, q.team)
  const a = required(
    team.agents.find((a) => a.id === q.id),
    '该 Agent 不存在或已移除',
  )
  const live = q.mode === 'live'
  check(live || q.mode === 'draft')
  if (live)
    allow(permitted(me, q.team, 'agent', 'run', canUse(a, me), team.id), '该 Agent 未发布或你没有使用权限')
  else allow(permitted(me, q.team, 'agent', 'draft', true, team.id), '你没有试跑草稿的权限')
  const version = serving(a, me.id)
  check(q.rev === (live ? version?.v : a.rev), '版本已变化，请刷新后重新开启会话', 409)
  const config = live ? version!.config : a.draft
  if (q.checkId) {
    allow(!live && !q.operation && !q.thread, '测试集只可独立试跑草稿，不支持调用操作')
    check((a.checkRev || 0) === q.checkRev, '测试集已更新，请重新打开测试集', 409)
  }
  const sample = q.checkId
    ? required(
        a.checks?.find((c) => c.id === q.checkId),
        '找不到测试问题',
      )
    : undefined
  check(!sample?.rule, '结构化试题请在回答质量页用隔离样例运行，不能连接正式业务')
  assertActive(team, a.id, user, undefined, undefined, config.model)

  const hash = trialHash(team, config, a.id)
  const pinnedHash = exec.environments
    ? trialHash({ ...team, environments: exec.environments }, config, a.id)
    : hash
  // A child may be callable by the team without being assigned to this post.
  // It must hold its own current grant before it can use a post-only Skill.
  const post =
    live &&
    me.digital &&
    exec.staff &&
    !exec.staff.delegated &&
    team.employees
      ?.find((e) => e.id === user)
      ?.agents.some((g) => g.id === a.id && g.v === q.rev && pinHash(g) === hash)
  const deps = resolveConfig(team, config, store.providers(team.id), user, live ? 'live' : 'test', {
    path: [a.id],
    count: { n: 0 },
    post: post ? user : undefined,
    parentSkills: exec.parentSkills,
  })
  for (const { id } of deps.skills)
    allow(!team.business?.stops.some((s) => s.kind === 'share' && s.key === id), '绑定的技能分享已紧急停用')
  if (q.operation) checkTool(team, a.id, user, q.operation, exec.staff?.delegated)
  if (q.operation)
    allow(
      deps.bindings.some(
        (b) =>
          b.service.id === q.operation?.service &&
          b.caps.some((c) => c.kind === 'tool' && c.id === q.operation?.cap),
      ),
      '当前版本未授权该 MCP 操作',
    )
  return {
    a,
    team,
    me,
    config,
    deps,
    hash,
    sample,
    needsApproval:
      (live && (!!team.approveTasks || !!config.approve || requiresReview(team, config))) ||
      !!(q.operation && businessRule(team, q.operation)) ||
      !!deps.bindings.find(
        (b) => b.service.id === q.operation?.service && (b.service.approval || b.service.type === 'http'),
      ),
    scope: fingerprint([
      user,
      me.access,
      me.role,
      team.id,
      a.id,
      q.mode,
      q.rev,
      runPinHash(team, user, a.id, q.rev, pinnedHash),
      businessStamp(team, a.id, user, config.services, [
        'connection/' + config.model,
        ...deps.skills.map((s) => 'share/' + s.id),
        ...(config.links || []).flatMap((l) => ['connection/' + l.id, 'agent/' + l.id]),
      ]),
      egressStamp(team, a.id, config),
      sample,
      !!team.approveTasks,
      ...policyStamp(team, config, 0, !!me.digital),
    ]),
  }
}

export type RunContext = {
  store: Workspace
  resolved: ReturnType<typeof resolveRun>
  actor: ReturnType<Workspace['identity']>
  exec: Execution
  run: Run
  program: Program
  profile: Environment
  mode: NonNullable<AgentConfig['execution']>
  planning: boolean
  signal: AbortSignal
  message: string
  history: Turn[]
  origins: Origin[]
  step: (label: string, start: number) => void
  recheck: () => void
  send: Send
}
