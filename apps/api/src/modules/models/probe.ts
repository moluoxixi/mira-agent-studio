import { check, allow, AppError, required, uid } from '@mira/runner/guards'
import type { Run, Space } from '@mira/domain/types'
import { beginCall, endCall, admit } from '../billing/public.ts'
import type { Runner } from '@mira/runner/sandbox'
import type { Runtime } from '../runtime/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Member } from '@mira/contracts/identity'
import type { Endpoint } from '@mira/domain/web'
export async function probeModel(
  store: Store,
  runtime: Runtime,
  sandbox: Runner | undefined,
  user: string,
  team: Space,
  me: Member,
  ep: Endpoint,
  signal: AbortSignal,
  valid: () => boolean,
) {
  const model = required(store.providers(team.id).find((m) => m.id === ep.id))
  const run: Run = {
    id: uid(),
    at: Date.now(),
    agent: '模型连接测试',
    agentId: 'probe',
    model: model.name,
    modelId: model.id,
    user,
    by: me.name,
    v: null,
    rev: 0,
    skills: [],
    mcp: [],
    tokens: 0,
    ms: 0,
    status: 'running',
  }
  run.trace = run.id
  admit(store, team, run, model)
  let call: string | undefined
  try {
    if (store.control) await store.control.flush()
    const lease = await sandbox?.start(run, signal, runtime.generate, undefined, async () => {
      store.saveRun(team.id, run)
      if (store.control) await store.control.flush()
    })
    const result = await Promise.resolve()
      .then(() => {
        allow(valid() && store.registry.operator(user) && store.registry.get(team.id, ep.id)?.at === ep.at)
        call = beginCall(store, store.space(run.user, team.id).team, run, model, 'trial')
        return (lease?.generate ?? runtime.generate)({
          model,
          endpoint: ep,
          system: '你是连通性测试助手。',
          history: [],
          text: '仅回复 OK',
          signal,
          emit: () => {},
          usage: (a, b) => {
            run.inputTokens = a
            run.outputTokens = b
          },
        })
      })
      .finally(async () => {
        if (lease) check(await lease.close(), '工作区回收未确认', 503)
      })
    endCall(store, team, run, required(call), {
      status: 'done',
      input: run.inputTokens ?? result.tokens,
      output: run.outputTokens ?? 0,
      estimated: run.inputTokens === undefined,
    })
    run.status = 'done'
  } catch {
    run.status = 'error'
    if (call)
      endCall(store, team, run, call, {
        status: 'error',
        input: run.inputTokens,
        output: run.outputTokens,
      })
    run.error = '模型连接测试未通过'
    throw new AppError('模型连接测试未通过，请检查地址、模型名称与授权')
  } finally {
    delete run.reservedTokens
    delete run.reservedCost
    run.ms = Date.now() - run.at
    await store.finishRun(team.id, run)
  }
  return { message: '已收到回复 · ' + run.ms + ' ms' }
}
