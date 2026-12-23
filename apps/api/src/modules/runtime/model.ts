import { check } from '@mira/runner/guards'
import { generate, type Generate } from '../models/public.ts'
import type { LocalQueue } from '../../infrastructure/queue/queue.ts'
import { beginCall, endCall, reserveCall, dispatchCall, releaseReservation } from '../billing/public.ts'
import { beginEgress } from '../connections/public.ts'
import type { DataField } from '@mira/domain/egress'
import type { RunContext } from './context.ts'

export function modelGateway(
  ctx: RunContext,
  queue: LocalQueue,
  infer: Generate,
  purpose: 'trial' | undefined,
  reservation?: string,
) {
  const {
    store,
    resolved: { a, team, deps, config },
    actor,
    run,
    exec,
    program,
    profile,
    planning,
    history,
    signal,
    origins,
    step,
    send,
    recheck,
  } = ctx
  const user = run.user
  function reserve() {
    reservation ??= reserveCall(store, team, run, deps.model, purpose)
  }
  function releaseBudget() {
    if (reservation) releaseReservation(store, team, run, reservation)
    reservation = undefined
  }
  const rounds = (program.progress.rounds ??= {})
  const route = program.ctx.route
  const remaining = () => profile.steps - (rounds[route] || 0)
  const gateway: Generate = async (g) => {
    recheck()
    if (planning) check(remaining() > 0, '已用完本次任务的模型轮数')
    if (planning) {
      rounds[route] = (rounds[route] || 0) + 1
      await exec.journal?.save('模型第 ' + rounds[route] + ' 轮 · ' + config.name, origins)
    }
    let release: (() => void) | undefined
    let call: string | undefined
    let outbound: ReturnType<typeof beginEgress> | undefined
    let used: { input: number; output: number } | undefined
    try {
      if (deps.model.provider === 'local') {
        const wait = Date.now()
        release = await queue.acquire(g.signal, (ahead) => send({ type: 'queued', ahead }))
        step('模型排队', wait)
      }
      if (store.enterprise && store.enterprise.service(team.id, user))
        await store.enterprise.prepare(team.id, user, g.signal)
      recheck()
      const currentTeam = store.space(user, team.id).team
      if (deps.model.provider !== 'local') {
        const fields: DataField[] = ['question']
        if (history.length || g.history.length) fields.push('history')
        if (exec.files?.length) fields.push('files')
        if (exec.staff) fields.push('staff')
        if (exec.staff?.delegated) fields.push('personal')
        if (deps.skills.length) fields.push('skills')
        if (program.completed.some((s) => s.kind === 'agent')) fields.push('collaboration')
        if (origins.length || program.completed.some((s) => s.kind === 'library')) fields.push('knowledge')
        if (program.completed.some((s) => s.kind === 'operation' || s.kind === 'resource'))
          fields.push('tools')
        outbound = beginEgress(store, currentTeam, {
          target: deps.model.id,
          owner: user,
          actor,
          agent: a.id,
          run,
          kind: 'model',
          fields,
          content: [g.system, g.text, g.history],
        })
        outbound.permit()
      }
      call = reservation
        ? dispatchCall(store, currentTeam, run, deps.model, reservation)
        : beginCall(store, currentTeam, run, deps.model, purpose)
      reservation = undefined
      // Injected generators may not expose a lower-level transport boundary.
      g.signal.throwIfAborted()
      if (infer !== generate) outbound?.delivery.dispatch()
      const round = planning ? rounds[route] : undefined
      send({ type: 'phase', phase: 'model', at: Date.now(), round })
      let lastActivity = 0
      const out = await infer({
        ...g,
        emit(delta) {
          const at = Date.now()
          if (delta && !g.signal.aborted && (!lastActivity || at - lastActivity >= 4000)) {
            recheck()
            lastActivity = at
            send({ type: 'phase', phase: 'generating', at, round })
          }
          g.emit(delta)
        },
        delivery: outbound?.delivery,
        usage: (input, output) => {
          used = { input, output }
        },
      })
      if (store.enterprise && store.enterprise.service(team.id, user))
        await store.enterprise.prepare(team.id, user, g.signal)
      outbound?.delivery.confirmed()
      outbound?.finish(call)
      const estimated = !used
      if (!used) {
        const predicted = Math.ceil(out.text.length / 1.5)
        const total =
          out.tokens ||
          predicted +
            Math.ceil(
              (g.system.length + g.text.length + g.history.reduce((n, x) => n + x.text.length, 0)) / 1.5,
            )
        const output = Math.min(total, predicted)
        used = { input: total - output, output }
        run.estimated = true
      }
      endCall(store, team, run, call, { status: 'done', ...used, estimated })
      call = undefined
      recheck()
      return out
    } finally {
      try {
        outbound?.finish(call)
        if (call) endCall(store, team, run, call, { status: signal.aborted ? 'cancelled' : 'error', ...used })
      } finally {
        release?.()
      }
    }
  }
  return { gateway, remaining, reserve, releaseBudget }
}
