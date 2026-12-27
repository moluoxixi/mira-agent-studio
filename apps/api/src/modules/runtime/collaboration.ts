import { traceParent } from '../../infrastructure/telemetry/telemetry.ts'
import { liveOf, type Run } from '@mira/domain/types'
import { allow, AppError, check, fingerprint, required, text, uid } from '@mira/runner/guards'
import { Suspension, type Offer } from '../operations/public.ts'
import type { Reservation } from '@mira/runner/sandbox'
import { admit, beginExternal, endExternal } from '../billing/public.ts'
import { messageRequest, readRequest, delegate, CancelRemote } from '../../protocols/public.ts'
import { beginEgress, projectQuestion, projectReply } from '../egress/public.ts'
import type { DataField } from '@mira/domain/egress'
import type { Origin } from '@mira/contracts/knowledge'
import type { ResourceFile } from '@mira/contracts/files'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { Execution, RunContext, Send } from './context.ts'

export async function collaborate(
  ctx: RunContext,
  options: {
    trial: boolean
    draft: boolean
    slots?: Reservation
    children: Map<string, AbortController>
    runChild: (
      user: string,
      request: ChatRequest,
      signal: AbortSignal,
      deliver: Send,
      checkSession: () => void,
      exec: Execution,
    ) => Promise<void>
  },
) {
  const {
    store,
    resolved: { a, me, team, deps, hash, config },
    exec,
    actor,
    run,
    program,
    profile,
    mode,
    planning,
    signal,
    message,
    recheck,
    step,
    send,
    origins,
  } = ctx
  const { trial, draft, slots, children, runChild } = options
  const user = run.user
  const path = exec.path || []
  const collaborators: ResourceFile[] = []
  const delegatedTools = new Set(
    deps.bindings.flatMap(({ service, caps }) =>
      caps
        .filter((c) => c.kind === 'tool')
        .map((c) => JSON.stringify([service.id, c.id]))
        .filter((id) => !exec.delegatedTools || exec.delegatedTools.has(id)),
    ),
  )
  const mandatory: { offer: Offer; review: boolean }[] = []
  for (const [index, link] of (config.links || []).entries()) {
    const peer = team.agents.find((t) => t.id === link.id)
    const endpoint = store.registry.get(team.id, link.id)
    const name = peer ? liveOf(peer)!.config.name : required(endpoint).name
    if (endpoint && (planning || profile.enforceAll || exec.external === false) && !profile.allowExternal) {
      if (mode === 'auto') continue
      allow(false, '该运行环境未获外部协作授权')
    }
    if (mode === 'auto' && endpoint && trial) continue
    const relay = (raw: string, step?: string) => {
      const fields: DataField[] = exec.staff ? (exec.staff.delegated ? ['staff', 'personal'] : ['staff']) : []
      const outbound = beginEgress(store, team, {
        owner: user,
        actor,
        agent: a.id,
        run,
        step,
        target: link.id,
        kind: 'peer',
        fields,
        internal: !endpoint,
        content: [link.brief, raw],
      })
      // On a restricted route the identifier always comes from the original
      // user request. A model-suggested task can never select another order.
      let question = ''
      const rule = outbound.permit((grant) => {
        question = projectQuestion(grant?.fields.includes('orderId') ? message : raw, grant)
      })
      return { rule, outbound, value: '分工要求：' + link.brief + '\n当前问题：' + question }
    }
    const offer: Offer = {
      id: 'A' + (index + 1),
      kind: 'agent',
      label: '协作 · ' + name,
      binding: fingerprint([link, hash, endpoint?.at]),
      help: { task: '交给' + name + '的必要输入。分工为' + link.brief },
      approval: !!endpoint && mode === 'auto',
      validate(args) {
        check(
          Object.keys(args).every((k) => k === 'task'),
          '仅允许传入子任务内容',
        )
        const { value } = relay(args.task !== undefined ? text(args.task, 4400) : message)
        check(value.length <= 5000, '交办分工和问题合计超过 5000 字，请缩短内容再提交')
        if (args.task === undefined) check(mode !== 'auto', '请明确要交办的内容')
      },
      execute: async (task, save) => {
        const ctl = new AbortController()
        children.set(task.id, ctl)
        const childSignal = AbortSignal.any([ctl.signal, signal])
        const childCheck = () => {
          childSignal.throwIfAborted()
          recheck()
        }
        const start = Date.now()
        try {
          const { value, rule, outbound } = relay(
            task.args.task !== undefined ? text(task.args.task, 4400) : message,
            task.id,
          )
          const payload = messageRequest(value, undefined, true, task.id)
          let reply = ''
          if (endpoint) {
            const child: Run = {
              id: uid(),
              at: start,
              user,
              by: me.name,
              agentId: link.id,
              agent: name,
              v: link.v,
              rev: link.v,
              model: '外部 A2A',
              modelId: 'a2a',
              skills: [],
              mcp: [],
              tokens: 0,
              ms: 0,
              status: 'running',
              trace: run.trace,
              parent: run.id,
              job: exec.job,
              staffCase: exec.staff?.caseId,
              commissionedBy: exec.staff?.by,
            }
            admit(store, team, child, {
              id: 'a2a',
              name: '外部 A2A',
              provider: 'chat',
              context: 0,
              ready: true,
            })
            let externalCall: string | undefined
            const delivery = task.remoteId
              ? undefined
              : {
                  dispatch() {
                    outbound.permit()
                    outbound.delivery.dispatch()
                  },
                  confirmed() {
                    // Persist acceptance before waiting or polling a remote task.
                    outbound.delivery.confirmed()
                    outbound.finish(externalCall)
                  },
                }
            try {
              if (store.control) {
                await store.control.flush()
                recheck()
              }
              task.peerId = link.id
              task.peerVersion = link.v
              task.runId = child.id
              await save()
              send({ type: 'delegate', name, id: child.id })
              childCheck()
              outbound.permit()
              externalCall = beginExternal(store, team, child, { kind: 'a2a', service: endpoint.id })
              reply = await delegate(endpoint, actor, payload, childSignal, childCheck, traceParent(child), {
                step: task,
                save,
                resume: !!task.remoteId,
                canPause: !!exec.job,
                delivery,
              })
              child.status = 'done'
            } catch (e) {
              if (e instanceof Suspension) {
                child.status = 'waiting'
                throw e
              }
              if (childSignal.reason instanceof CancelRemote && task.status !== 'cancelled') {
                task.status = 'pending'
                task.detail = task.remoteId ? '取消待确认，请核对远端记录' : '对端未返回任务编号，取消待确认'
              }
              child.status = childSignal.aborted ? 'cancelled' : 'error'
              child.error = '外部协作失败或被中止'
              throw e instanceof AppError ? e : new AppError(child.error, 502)
            } finally {
              if (delivery) outbound.finish(externalCall)
              if (externalCall)
                endExternal(store, team, child, externalCall, {
                  status: child.status === 'done' ? 'done' : childSignal.aborted ? 'cancelled' : 'error',
                })
              delete child.reservedCost
              delete child.reservedTokens
              child.ms = Date.now() - start
              await store.finishRun(team.id, child)
            }
          } else {
            const request = readRequest(payload)
            let error = ''
            let missingLookup = false
            await runChild(
              user,
              { id: link.id, team: team.id, mode: 'live', rev: link.v, text: request.text },
              childSignal,
              (event) => {
                if (event.type === 'start') {
                  task.runId = String(event.id)
                  send({ type: 'delegate', name, id: event.id })
                }
                if (event.type === 'delegate') send(event)
                if (event.type === 'phase') send({ ...event, delegated: true })
                if (event.type === 'context') origins.push(...((event.origins as Origin[]) || []))
                if (event.type === 'done') reply = String(event.text)
                if (event.type === 'error') {
                  error = String(event.message)
                  missingLookup = event.reason === 'missing-lookup'
                }
              },
              childCheck,
              {
                delegatedTools,
                requireLookup: link.requireLookup,
                parentSkills: deps.skills.map(({ id, v }) => ({ id, v })),
                parentTask: task.id,
                journal: exec.journal,
                environments: exec.environments,
                external: planning || profile.enforceAll ? profile.allowExternal : exec.external,
                tools: planning || profile.enforceAll ? profile.allowTools : exec.tools,
                liveProgress: exec.liveProgress,
                parent: run.id,
                slots,
                staff: exec.staff ? { ...exec.staff, notes: undefined } : undefined,
                login: exec.login,
                job: exec.job,
                trace: run.trace,
                path: [...path, a.id],
                approval: exec.approval,
                draftTrial: draft || !!exec.draftTrial,
              },
            )
            childCheck()
            // A required review can never be satisfied by an absent result.
            // Advisory peers may explicitly abstain without inventing facts.
            if (missingLookup && !link.review && mode !== 'flow') {
              task.detail = '本轮未取得独立查询结果，未提供协作意见。'
              step('未取得查询结果 · ' + name, start)
              return []
            }
            check(!error && reply, error || '协作 Agent 未完成任务')
          }
          childCheck()
          reply = projectReply(reply, rule)
          step('协作 · ' + name, start)
          task.detail = undefined
          return [{ name: '协作 · ' + name, text: reply }]
        } catch (e) {
          if (childSignal.aborted && task.status !== 'pending') task.status = 'cancelled'
          if (ctl.signal.aborted) throw new AppError('子任务已取消，未使用其结果')
          throw e
        } finally {
          children.delete(task.id)
        }
      },
    }
    if (mode === 'auto') program.offers.push(offer)
    else mandatory.push({ offer, review: mode === 'flow' && !!link.review })
  }
  for (const { offer, review } of mandatory) {
    const result = await program.fixed(offer)
    collaborators.push(...result)
    if (!review) continue
    if (trial) {
      step('试跑仅预览协作结果，正式办理需人工复核', Date.now())
      continue
    }
    // A successful A2A response only means that a result was delivered.
    // Approval of that result must be a separate, durable human decision.
    await program.fixed(
      {
        id: 'review-' + offer.id,
        kind: 'review',
        label: '确认复核意见 · ' + offer.label.replace(/^协作 · /, ''),
        binding: fingerprint([offer.binding, result]),
        approval: true,
        execute: async () => [],
      },
      { 协作意见: result.map((r) => r.text).join('\n') },
    )
  }
  return collaborators
}
