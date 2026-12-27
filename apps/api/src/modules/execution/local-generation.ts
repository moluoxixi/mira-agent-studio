import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Run, Action } from '@mira/domain/types'
import type { Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Environment } from '@mira/contracts/execution'
import type { Generate } from '../models/public.ts'
import type { Runner } from '@mira/runner/sandbox'
import { check, allow, uid, required, AppError } from '../../domain/core.ts'
import { assertActive } from '../operation-policy/public.ts'
import { admit, beginCall, endCall } from '../billing/public.ts'

type LocalPlan<T> = {
  title: string
  system: string
  text: string
  verify?: (team: Space) => unknown
  parse: (answer: string) => T
  profile?: Environment
  finish?: (run: Run, chunks: number) => void
}
// The caller supplies a checked prompt. No tool dispatcher or conversation is
// available in this path. Always close the workspace before returning a result.
export async function generateLocal<T>(
  store: Workspace,
  user: string,
  x: Action,
  generate: Generate,
  sandbox: Runner | undefined,
  signal: AbortSignal,
  options: { valid: () => boolean; role: (me: Member) => void; prepare: (team: Space) => LocalPlan<T> },
) {
  function resolve() {
    allow(options.valid(), '请重新登录')
    const { team, me } = store.space(user, x.team)
    options.role(me)
    const model = required(
      store.providers(team.id).find((m) => m.id === x.model),
      '请选择团队本机模型',
    )
    allow(
      model.provider === 'local' && team.models.includes(model.id),
      '此操作只使用团队启用的本机模型，资料不会发往外部模型',
    )
    check(model.ready, '本机模型尚未就绪，请启用可用的本机模型')
    assertActive(team, undefined, user, undefined, undefined, model.id)
    return { team, me, model }
  }
  const { team, me, model } = resolve()
  const work = options.prepare(team)
  let chunks = 0
  const guard = () => {
    signal.throwIfAborted()
    const fresh = resolve()
    allow(fresh.me.access === me.access && fresh.model.name === model.name, '成员或模型发生了变化')
    work.verify?.(fresh.team)
    return fresh.team
  }
  const id = uid(),
    run: Run = {
      id,
      trace: id,
      agent: work.title,
      agentId: work.profile ? 'environment-check' : 'authoring',
      user,
      by: me.name,
      at: Date.now(),
      model: model.name,
      modelId: model.id,
      status: 'running',
      tokens: 0,
      ms: 0,
      rev: work.profile?.revision || 0,
      ...(work.profile ? { environmentCheck: { id: work.profile.id } } : {}),
      v: null,
      skills: [],
      mcp: [],
    }
  let call: string | undefined
  guard()
  admit(store, team, run, model)
  try {
    if (store.control) await store.control.flush()
    const lease = await sandbox?.start(
      run,
      signal,
      generate,
      undefined,
      async () => {
        guard()
        store.saveRun(team.id, run)
        if (store.control) await store.control.flush()
      },
      work.profile,
    )
    let result: T
    try {
      call = beginCall(store, guard(), run, model, 'trial')
      const reply = await (lease?.generate ?? generate)({
        model,
        system: work.system,
        text: work.text,
        history: [],
        signal,
        emit: (v) => {
          if (v) chunks++
        },
        usage: (i, o) => {
          run.inputTokens = i
          run.outputTokens = o
        },
      })
      run.tokens = reply.tokens
      if (run.inputTokens === undefined) {
        run.estimated = true
        run.inputTokens = Math.min(reply.tokens, Math.ceil((work.system.length + work.text.length) / 2))
        run.outputTokens = reply.tokens - run.inputTokens
      }
      guard()
      result = work.parse(reply.text)
    } finally {
      if (lease) check(await lease.close(), '隔离工作区回收未确认，请稍后重试', 503)
    }
    guard()
    work.finish?.(run, chunks)
    run.status = 'done'
    return result
  } catch (error) {
    run.status = signal.aborted ? 'cancelled' : 'error'
    run.error = signal.aborted ? '已停止' : '本机调用未完成，请核对环境和输入'
    if (error instanceof AppError) throw error
    throw new AppError(signal.aborted ? '已停止生成或生成超时' : '生成未完成，请缩短要求或更换本机模型', 502)
  } finally {
    if (call)
      endCall(store, team, run, call, {
        status: run.status === 'done' ? 'done' : run.status === 'cancelled' ? 'cancelled' : 'error',
        input: run.inputTokens,
        output: run.outputTokens,
        estimated: run.estimated,
      })
    delete run.reservedCost
    delete run.reservedTokens
    run.ms = Date.now() - run.at
    await store.finishRun(team.id, run)
  }
}
