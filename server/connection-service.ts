import { permitted } from './access.ts'
import { check, allow, AppError, required, text, uid } from './core.ts'
import { isEditor, type Action, type Run } from '../shared/types.ts'
import { remoteCard } from './a2a.ts'
import { beginCall, endCall, admit } from './usage.ts'
import { targets } from './registry.ts'
import { retrieve } from './knowledge.ts'
import { importFromSource } from './skills.ts'
import { discover } from './mcp.ts'
import { sourceForInstall } from './catalog.ts'
import type { Sandboxes } from './sandbox.ts'
import type { Runtime } from './runtime.ts'
import type { Store } from './store.ts'

export async function connections(
  store: Store,
  runtime: Runtime,
  sandbox: Sandboxes | undefined,
  user: string,
  input: Action,
  login: string,
  signal: AbortSignal,
  valid: () => boolean,
) {
  const { team, me } = store.space(user, input.team)
  const actor = store.identity(user, team.id, undefined, login)
  allow(isEditor(me.role))
  allow(permitted(me, input.team, 'connector', 'manage', store.registry.operator(user), team.id))
  if (input.op === 'list') return { connections: store.registry.list(team.id), targets: targets() }
  check(input.op === 'test')
  const ep = required(store.registry.get(team.id, text(input.id)), '此连接已停用')
  if (ep.kind === 'skill') {
    const imported = await importFromSource(store, team, me, { source: ep.id, op: 'get' }, login)
    check('skill' in imported && imported.skill)
    return { message: '已读取 ' + imported.skill.slug }
  }
  if (ep.kind === 'ragflow') {
    const items = await retrieve(ep, actor, '资料索引测试', signal)
    return { message: '检索成功，返回 ' + items.length + ' 个片段' }
  }
  if (ep.kind === 'mcp') {
    const s = await discover(team.id, ep.id, ep, actor)
    return { message: '连接正常，发现 ' + s.capabilities.length + ' 项能力' }
  }
  if (ep.kind === 'a2a') {
    const peer = await remoteCard(ep, actor, signal)
    return { message: '已读取 ' + peer.card.name + ' · ' + peer.card.version }
  }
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
    allow(valid() && store.registry.operator(user) && store.registry.get(team.id, ep.id)?.at === ep.at)
    const result = await Promise.resolve()
      .then(() => {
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

export async function performAction(store: Store, user: string, input: Action, login: string) {
  const op = text(input.op)
  let found
  let source = input.source
  if (op === 'catalog.install') {
    const { team, me } = store.space(user, input.team)
    source = sourceForInstall(store, team, me, input.id)
  }
  if (op === 'service.add' || op === 'service.sync' || (op === 'catalog.install' && source)) {
    const { me } = store.space(user, input.team)
    allow(me.role === 'owner')
    try {
      found = await discover(
        input.team,
        text(source),
        store.registry.get(input.team, source),
        store.identity(user, input.team, undefined, login),
      )
    } catch (e) {
      if (e instanceof AppError) throw e
      throw new AppError('MCP 连接失败，请确认地址、授权和服务状态')
    }
  }

  return store.execute(user, input, found, login)
}
