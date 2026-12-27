import { beginImpact } from '../governance/public.ts'
import { allowedAtResume, businessEngines, environmentsOf, harnessNames } from '@mira/domain/execution'
import type { Environment, Harness } from '@mira/contracts/execution'
import type { Space, Action } from '@mira/domain/types'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Runner } from '@mira/runner/sandbox'
import { AppError, allow, check, required, text, uid, number } from '../../domain/core.ts'

export function environment(team: Space, id = 'standard', pinned?: Environment[]): Environment {
  const now = required(
    environmentsOf(team).find((e) => e.id === id),
    '找不到运行环境',
  )
  allow(now.enabled, '运行环境已停用')
  if (!pinned) return now
  const saved = required(
    pinned.find((e) => e.id === id),
    '执行环境版本缺失，请重新提交',
  )
  allow(allowedAtResume(saved, now), '环境权限已收紧，请按现有权限重新提交')
  return saved
}
export async function configureEnvironment(
  store: Workspace,
  pool: Runner,
  user: string,
  x: Action,
  verify: () => void,
) {
  const before = store.space(user, x.team)
  allow(before.me.role === 'owner', '仅团队管理员可管理运行环境')
  const prev = x.id ? required(environmentsOf(before.team).find((e) => e.id === x.id)) : undefined
  check(!prev || prev.revision === x.revision, '环境已变更，请刷新后重试', 409)
  // Team owners can change the engine and limits without knowing or resetting the provider.
  const configured = prev ? prev.sandbox : 'default'
  const sandbox = x.sandbox === undefined ? configured : x.sandbox
  const requiresOperator = x.sandbox !== undefined && !(sandbox === 'default' && configured === 'default')
  const checkProvider = () =>
    allow(!requiresOperator || store.registry.operator(user), '仅部署管理员可指定沙箱')
  checkProvider()
  check(
    x.op === 'save' &&
      typeof x.engine === 'string' &&
      Object.hasOwn(businessEngines, x.engine) &&
      ['default', 'opensandbox', 'docker'].includes(sandbox),
  )
  const engine = x.engine as Harness
  const env: Environment = {
    id: prev?.id || uid(),
    name: text(x.name, 36),
    engine,
    sandbox,
    steps: number(x.steps, 9, 2),
    enabled: x.enabled === true,
    revision: (prev?.revision || 0) + 1,
    enforceAll: true,
    allowTools: x.allowTools === true,
    allowExternal: x.allowExternal === true,
  }
  check(env.enabled || prev, '新环境必须先经过检查')
  if (env.enabled) {
    const record = await pool.probe(engine, env.sandbox).catch((error) => {
      if (error instanceof AppError && [409, 503].includes(error.status) && !store.registry.operator(user))
        throw new AppError('工作区验证失败，请联系部署管理员检查运行环境后重试。', error.status)
      throw error
    })
    check(
      record?.state === 'released' &&
        record.policyChecked &&
        record.harnessCompleted &&
        record.engine === engine &&
        record.provider &&
        (sandbox === 'default' || record.provider === sandbox),
      '运行环境校验未通过',
    )
    env.checked = Date.now()
    env.image = record.image
    env.sandbox = record.provider
  }
  return store.atomic(() => {
    verify()
    const { team, me } = store.space(user, x.team)
    allow(me.role === 'owner')
    checkProvider()
    const all = environmentsOf(team)
    check(
      prev ? all.find((e) => e.id === prev.id)?.revision === prev.revision : all.length < 12,
      '环境已变更或已达 12 套上限',
      409,
    )
    check(!all.some((e) => e.name === env.name && e.id !== env.id), '已有同名运行环境')
    const finish = beginImpact(store, me.id, team, { ...x, op: 'save' })
    if (prev) {
      const history = team.environmentHistory || []
      team.environmentHistory = [
        ...history.filter((e) => e.id !== prev.id),
        ...history.filter((e) => e.id === prev.id).slice(-9),
        prev,
      ]
    }
    team.environments = prev ? all.map((e) => (e.id === prev.id ? env : e)) : [...all, env]
    store.write(team)
    store.audit(team.id, {
      at: Date.now(),
      by: me.name,
      action: env.enabled ? '验证并启用环境' : '停用环境',
      target: env.name,
      detail: harnessNames[engine] + ' · ' + env.sandbox + ' · v' + env.revision,
    })
    finish()
    return env.id
  })
}
