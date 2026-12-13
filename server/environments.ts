import { environmentsOf, type Environment, type Harness, harnessNames } from '../shared/execution.ts'
import type { Space, Action } from '../shared/types.ts'
import type { Store } from './store.ts'
import type { Sandboxes } from './sandbox.ts'
import { allow, check, required, text, uid, number } from './core.ts'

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
  allow(
    saved.enabled &&
      (!saved.allowExternal || now.allowExternal) &&
      (!saved.allowTools || now.allowTools) &&
      saved.steps <= now.steps,
    '环境权限已收紧，请按现有权限重新提交',
  )
  return saved
}
export async function configureEnvironment(
  store: Store,
  pool: Sandboxes,
  user: string,
  x: Action,
  verify: () => void,
) {
  const before = store.space(user, x.team)
  allow(before.me.role === 'owner', '仅团队管理员可管理运行环境')
  const prev = x.id ? required(environmentsOf(before.team).find((e) => e.id === x.id)) : undefined
  check(!prev || prev.revision === x.revision, '环境已变更，请刷新后重试', 409)
  check(
    x.op === 'save' &&
      ['dsh', 'codex'].includes(x.engine) &&
      ['default', 'opensandbox', 'docker'].includes(x.sandbox),
  )
  const engine: Harness = x.engine
  const env: Environment = {
    id: prev?.id || uid(),
    name: text(x.name, 36),
    engine,
    sandbox: x.sandbox,
    steps: number(x.steps, 9, 2),
    enabled: x.enabled === true,
    revision: (prev?.revision || 0) + 1,
    allowTools: x.allowTools === true,
    allowExternal: x.allowExternal === true,
  }
  check(env.enabled || prev, '新环境必须先经过检查')
  if (env.enabled) {
    const record = await pool.probe(engine, env.sandbox)
    check(
      record?.state === 'released' &&
        record.policyChecked &&
        record.harnessCompleted &&
        record.engine === engine,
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
    const all = environmentsOf(team)
    check(
      prev ? all.find((e) => e.id === prev.id)?.revision === prev.revision : all.length < 12,
      '环境已变更或已达 12 套上限',
      409,
    )
    check(!all.some((e) => e.name === env.name && e.id !== env.id), '已有同名运行环境')
    team.environments = prev ? all.map((e) => (e.id === prev.id ? env : e)) : [...all, env]
    store.write(team)
    store.audit(team.id, {
      at: Date.now(),
      by: me.name,
      action: env.enabled ? '验证并启用环境' : '停用环境',
      target: env.name,
      detail: harnessNames[engine] + ' · ' + env.sandbox + ' · v' + env.revision,
    })
    return env.id
  })
}
