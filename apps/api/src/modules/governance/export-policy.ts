import { installExportPolicy } from '../../infrastructure/storage/schema.ts'
import { governanceQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import {
  exportKinds,
  type ExportKind,
  type ExportPolicyView,
  type ExportRule,
} from '@mira/domain/export-policy'
import { boundResources, isLibrary } from '@mira/domain/knowledge'
import type { Action, Space } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import type { WorkItem } from '@mira/domain/web'
import {
  privateScope,
  allow,
  check,
  credential,
  fingerprint,
  ids,
  number,
  required,
  text,
  uid,
} from '../../domain/core.ts'
import { appendErasure } from '../recovery-guard/public.ts'
import { emitEvent } from '../logs/public.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

export function initExportPolicy(db: Connection) {
  // The empty person/agent pair holds the team switch and revision. Each
  // individual grant has its own indexed row, separate from team projections.
  installExportPolicy(db)
}

type StoredRule = ExportRule & { access: string }
type Settings = Pick<ExportPolicyView, 'revision' | 'readOnly'>
function readPolicy(store: Workspace, team: string, user?: string) {
  const rows =
    user === undefined
      ? governanceQueries(store.db).listExportPoliciesBodyByTeam({ team })
      : governanceQueries(store.db).listExportPoliciesBodyByTeamPerson({ team, person: user })
  let settings: Settings = { revision: 0, readOnly: false }
  const rules: StoredRule[] = []
  for (const row of rows) {
    const value: Settings | StoredRule = JSON.parse(String(row.body))
    if ('person' in value) rules.push(value)
    else settings = value
  }
  return { settings, rules }
}

// A member may leave and rejoin under the same id while an administrator is
// reviewing an open form. The policy revision alone cannot detect that change.
function roster(team: Space) {
  return fingerprint([
    team.id,
    team.members.map((m) => [m.id, m.name, m.role, m.access, m.digital]),
    team.agents.map((a) => [a.id, a.live, a.draft.name]),
  ])
}
function view(team: Space, settings: Settings, rules: StoredRule[]): ExportPolicyView {
  const people = new Map(team.members.filter((m) => !m.digital).map((m) => [m.id, privateScope(m)]))
  const agents = new Set(team.agents.map((a) => a.id))
  return {
    ...settings,
    roster: roster(team),
    rules: rules
      .map(({ access, ...rule }) => ({
        ...rule,
        invalid: access !== people.get(rule.person) || !agents.has(rule.agent),
      }))
      .sort((a, b) => b.at - a.at),
  }
}

export function exportPolicyApi(store: Workspace, user: string, x: Action): ExportPolicyView {
  return store.atomic(() => {
    const { team, me } = store.space(user, text(x.team))
    allow(!me.digital && me.role === 'owner', '请联系团队管理员管理下载与复制权限')
    const { settings, rules } = readPolicy(store, team.id)
    if (x.op === 'list') return view(team, settings, rules)

    check(x.rev === settings.revision, '导出权限已变更，请刷新后重新核对', 409)
    const reason = text(x.reason, 180)
    check(!credential.test(reason), '原因中疑似含有凭据，请移除后再提交')
    const at = Date.now()
    const save = governanceQueries(store.db).saveExportPolicies
    let action: string,
      target = team.id
    if (x.op === 'save') {
      check(
        x.roster === undefined || x.roster === roster(team),
        '团队成员或助手已变更，请刷新后重新核对',
        409,
      )
      const member = required(
        team.members.find((m) => m.id === x.person && !m.digital),
        '请选择团队中的真人成员',
      )
      const agent = required(
        team.agents.find((a) => a.id === x.agent),
        '请选择本团队的助手',
      )
      const kinds = ids(x.kinds, 3) as ExportKind[]
      check(kinds.length && kinds.every((k) => Object.hasOwn(exportKinds, k)), '请选择有效的导出类型')
      const until = number(x.until, at + 366 * 86400000, at + 1)
      const prev = rules.find((r) => r.person === member.id && r.agent === agent.id)
      check(x.id === undefined || prev?.id === x.id, '授权对象已变更，请刷新后重新核对', 409)
      const rule: StoredRule = {
        id: prev?.id || uid(),
        person: member.id,
        agent: agent.id,
        access: privateScope(member),
        kinds,
        until,
        at,
        reason,
        by: user,
      }
      if (prev) {
        if (prev.until > until || prev.kinds.some((k) => !kinds.includes(k)))
          appendErasure(store.db, team.id, 'export', [prev.id])
        rules.splice(rules.indexOf(prev), 1)
      }
      save({ team: team.id, person: member.id, agent: agent.id, body: JSON.stringify(rule) })
      rules.push(rule)
      action = '设置下载与复制权限'
      target = rule.id
    } else if (x.op === 'revoke') {
      const rule = required(
        rules.find((r) => r.id === x.id),
        '授权已收回，请刷新后核对',
      )
      governanceQueries(store.db).removeExportPoliciesByTeamPersonAgent({
        team: team.id,
        person: rule.person,
        agent: rule.agent,
      })
      rules.splice(rules.indexOf(rule), 1)
      appendErasure(store.db, team.id, 'export', [rule.id])
      action = '收回下载与复制权限'
      target = rule.id
    } else {
      check(x.op === 'readOnly' && typeof x.readOnly === 'boolean')
      check(x.readOnly !== settings.readOnly, '当前导出策略已生效，请刷新后核对', 409)
      settings.readOnly = x.readOnly
      if (settings.readOnly) appendErasure(store.db, team.id, 'export', [team.id])
      action = settings.readOnly ? '暂停团队下载与复制' : '恢复团队下载与复制'
    }
    settings.revision++
    save({ team: team.id, person: '', agent: '', body: JSON.stringify(settings) })
    store.audit(team.id, {
      at,
      by: me.name,
      action,
      target,
      detail: '权限版本 ' + settings.revision + ' · 原因校验 ' + fingerprint(reason).slice(0, 12),
    })
    return view(team, settings, rules)
  })
}

// The pinned release also covers follow-ups that may quote a previous turn.
// Any child assistant, including a remote one, makes the result collaborative.
function controlledConfig(team: Space, config?: AgentConfig) {
  if (!config || config.links?.length) return true
  if (
    config.skills.some((b) => {
      const skill = team.skills.find((s) => s.id === b.id)
      return skill?.scope !== 'team' || skill.distribution?.mode === 'reference'
    })
  )
    return true
  return boundResources(config).some((b) => {
    const service = team.services.find((s) => s.id === b.id)
    return (
      !service ||
      isLibrary(service) ||
      service.type === 'http' ||
      b.caps.some((id) => service.capabilities.find((c) => c.id === id)?.kind !== 'resource')
    )
  })
}

function controlledItem(j: WorkItem) {
  return (
    j.assignment ||
    j.via === 'staff' ||
    j.via === 'a2a' ||
    j.operation ||
    j.origins?.length ||
    j.policyVerification?.findings.some((f) => f.citations.length) ||
    j.dataVerification?.scope === 'receipt' ||
    j.collaborators?.length ||
    j.evidence?.some((f) => f.origin) ||
    j.artifacts?.some((f) => f.origin) ||
    j.progress?.steps.some(
      (s) =>
        s.origins?.length ||
        s.result?.some((f) => f.origin) ||
        ['operation', 'library', 'agent'].includes(s.kind),
    ) ||
    j.actions?.some((s) => ['operation', 'library', 'agent'].includes(s.kind))
  )
}

function permissions(store: Workspace, team: Space, user: string) {
  const me = team.members.find((m) => !m.digital && m.id === user)
  const access = me && privateScope(me)
  const { settings, rules } = readPolicy(store, team.id, user)
  const grants = new Map(
    rules.filter((r) => r.access === access && r.person === user).map((r) => [r.agent, r]),
  )
  function denied(agent: string, kind: ExportKind, controlled: boolean) {
    if (!me) return '当前成员身份已失效，请联系团队管理员核对'
    if (settings.readOnly) return '团队已设为只读，请联系管理员恢复下载与复制'
    if (!controlled) return ''
    const rule = grants.get(agent)
    if (rule && rule.until > Date.now() && rule.kinds.includes(kind)) return ''
    return exportKinds[kind] + '的导出权限未开放或已失效，请联系管理员在业务权限中授权'
  }
  return { access, denied }
}

// Use only after checking current body/recipient visibility. This snapshot is
// for one synchronous list projection. Never reuse it for a later download.
export function exportCheck(store: Workspace, team: Space, user: string) {
  let policy: ReturnType<typeof permissions> | undefined
  const releases = new Map<string, boolean>()
  return (j: WorkItem, kind: ExportKind): string => {
    if (
      j.team !== team.id ||
      j.withheld ||
      (!j.assignment && j.owner !== user) ||
      !Object.hasOwn(exportKinds, kind)
    )
      return '无法核实正文查看权限，请刷新并联系管理员核对'
    const { access, denied } = (policy ??= permissions(store, team, user))
    if (kind === 'attachment') {
      const own = j.assignment ? j.assignment.by === user && j.assignment.access === access : j.via !== 'a2a'
      return denied(j.agent, kind, !own)
    }
    const key = j.agent + '/' + j.v
    if (!releases.has(key)) {
      const config = team.agents.find((a) => a.id === j.agent)?.releases.find((r) => r.v === j.v)?.config
      releases.set(key, controlledConfig(team, config))
    }
    return denied(j.agent, kind, !!releases.get(key) || !!controlledItem(j))
  }
}

export function exportDenied(
  store: Workspace,
  team: Space,
  user: string,
  j: WorkItem,
  kind: ExportKind,
): string {
  return exportCheck(store, team, user)(j, kind)
}

type TrialSource = {
  readonly store: Workspace
  previewTurns(
    user: string,
    login: string,
    teamId: string,
    thread: string,
  ): {
    team: Space
    agent: string
    config: AgentConfig
    turns: readonly { id: string; answer: string }[]
  }
}

export function trialExportApi(runtime: TrialSource, user: string, login: string, x: Action) {
  const store = runtime.store
  const teamId = text(x.team)
  check(x.op === 'trialStatus' || x.op === 'copyTrial')
  let released = false,
    run: string | undefined,
    agent: string | undefined
  try {
    const current = runtime.previewTurns(user, login, teamId, text(x.thread))
    agent = current.agent
    const denied = permissions(store, current.team, user).denied(
      agent,
      'answer',
      controlledConfig(current.team, current.config),
    )
    if (x.op === 'trialStatus') return { denied, runs: current.turns.map((t) => t.id) }
    const turn = current.turns.find((t) => t.id === x.run)
    allow(turn, '此回答已不在临时会话中，请重新试跑')
    run = turn.id
    allow(!denied, denied)
    released = true
    return { answer: turn.answer }
  } finally {
    if (
      x.op === 'copyTrial' &&
      (agent || governanceQueries(store.db).hasMembershipsByUserTeam({ user, team: teamId }))
    ) {
      emitEvent(store, teamId, {
        kind: 'audit',
        source: 'export',
        code: 'EXPORT',
        action: '复制试用回答',
        actor: user,
        status: released ? 'allowed' : 'denied',
        delivery: released ? 'unknown' : 'blocked',
        count: released ? 1 : 0,
        fields: ['answer'],
        owner: user,
        run,
        agent,
        purpose: 'trial',
      })
    }
  }
}
