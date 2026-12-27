import type { EnvironmentCheckRecord } from '@mira/contracts/execution'
import { environmentsOf } from '@mira/domain/execution'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Runner } from '@mira/runner/sandbox'
import type { Action, Space } from '@mira/domain/types'
import type { Generate } from '../models/public.ts'
import { allow, check, uid, required } from '../../domain/core.ts'
import { fetchContext } from '../mcp/public.ts'
import { assertActive } from '../operation-policy/public.ts'
import { environment } from './environments.ts'
import { generateLocal } from './local-generation.ts'

// Inspect at most 100 local checks using the existing draft-runs index. Return no
// raw model output, tool responses, host parameters or information on other teams.
export function environmentReports(store: Workspace, user: string, teamId: string): EnvironmentCheckRecord[] {
  const { team, me } = store.space(user, teamId)
  allow(!me.digital && me.role === 'owner', '仅团队管理员可以查看联验记录')
  const versions = new Map(environmentsOf(team).map((e) => [e.id, e.revision]))
  return store.draftRuns(team.id, 'environment-check', 100).flatMap((r) => {
    const data = r.environmentCheck
    if (
      !data ||
      versions.get(data.id) !== r.rev ||
      (r.status !== 'done' && r.status !== 'cancelled' && r.status !== 'error')
    )
      return []
    return [
      {
        id: data.id,
        revision: r.rev,
        at: r.at,
        ms: r.ms,
        status: r.status,
        model: r.model,
        run: r.id,
        chunks: data.chunks,
        tool: data.tool,
      },
    ]
  })
}

export async function verifyPath(
  store: Workspace,
  pool: Runner,
  user: string,
  x: Action,
  generate: Generate,
  signal: AbortSignal,
  valid: () => boolean,
) {
  const at = Date.now(),
    challenge = 'MR' + uid().replaceAll('-', '').slice(-6).toUpperCase()
  function resolve(team: Space) {
    const env = environment(team, x.id)
    check(env.revision === x.revision, '环境刚刚变化，请刷新后重新检查', 409)
    return env
  }
  function authorize() {
    signal.throwIfAborted()
    allow(valid(), '请重新登录')
    const { me, team } = store.space(user, x.team)
    allow(!me.digital && me.role === 'owner', '仅团队管理员可以执行联验')
    const env = resolve(team)
    if (!x.sample) return { team, env }
    allow(env.allowTools, '此环境未开放 MCP 工具')
    const s = required(team.services.find((s) => s.type === 'sample' && s.enabled && s.id === x.sample))
    const cap = required(
      s.capabilities.find(
        (c) => c.kind === 'tool' && c.readOnly && c.name === 'lookup_product' && s.allowed.includes(c.id),
      ),
      '请先启用并授权只读商品示例',
    )
    assertActive(team, undefined, user, s, cap.id)
    return { team, env, s, cap }
  }
  const { team, env, s, cap } = authorize()
  let sample = ''
  const guard = () => {
    const checked = authorize()
    allow(checked.s?.at === s?.at && checked.cap?.id === cap?.id, '示例工具已变化，请重新检查')
  }
  if (s && cap) {
    const result = await fetchContext(
      team.id,
      s,
      [cap],
      { service: s.id, cap: cap.id, args: { code: 'A01' } },
      signal,
      guard,
    )
    guard()
    sample = required(result[0]).text
    check(sample.includes('A01'), '示例工具未返回预期货号', 502)
  }
  const report = {
    at,
    revision: env.revision,
    engine: env.engine,
    model: x.model as string,
    chunks: 0,
    ms: 0,
    tool: cap?.name,
    run: '',
  }
  await generateLocal(store, user, x, generate, pool, signal, {
    valid,
    role: (me) => allow(me.role === 'owner' && !me.digital),
    prepare: () => ({
      title: '运行环境联验 · ' + env.name,
      system: '只回答用户给出的校验编号，逐字输出，无需解释。',
      text: (sample ? '本机示例查询结果 ' + sample + '\n' : '') + '校验编号 ' + challenge,
      profile: env,
      parse: (reply) =>
        check(reply.toUpperCase().includes(challenge), '本机模型没有返回本轮校验编号，请重试', 502),
      verify: guard,
      finish: (run, chunks) => {
        const a = run.isolation
        check(
          a?.engine === env.engine &&
            a.state === 'released' &&
            a.harnessCompleted &&
            a.policyChecked &&
            (env.sandbox === 'default' || a.provider === env.sandbox),
          '未能确认工作区策略、执行程序或回收结果，请查看运行记录',
          503,
        )
        check(chunks > 0, '收到模型结果，但缺少活动回传，请检查模型适配器', 502)
        run.environmentCheck = { id: env.id, chunks, tool: cap?.name }
        report.run = run.id
        report.chunks = chunks
        if (cap) run.mcp = [cap.name]
      },
    }),
  })
  report.ms = Date.now() - at
  return report
}
