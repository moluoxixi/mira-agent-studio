import {
  AgentCard,
  A2A_PROTOCOL_VERSION,
  AGENT_CARD_PATH,
  SendMessageRequest,
  SendMessageResponse,
  StreamResponse,
  TaskStatus,
  Task,
  Role,
  TaskState,
  type Part,
} from '@a2a-js/sdk'
import { Suspension } from '../modules/operations/public.ts'
import type { TaskStep } from '@mira/domain/execution'
import { setTimeout as delay } from 'node:timers/promises'
import { serving, type Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { Endpoint, WorkItem } from '@mira/domain/web'
import type { TurnStatus } from '@mira/contracts/jobs'
import { allow, canUse, check, required, text, uid, AppError } from '../domain/core.ts'
import { authorization, safeUrl, smallJson, type Identity } from '../modules/connections/public.ts'
import type { Jobs } from '../modules/jobs/public.ts'

export const binding = 'JSONRPC'
export function card(team: Space, me: Member, id: string, base: string, cookie = 'mira_session') {
  const a = required(team.agents.find((a) => a.id === id))
  allow(canUse(a, me), '没有使用该 Agent 的权限')
  const live = serving(a, me.id)!,
    c = live.config
  return AgentCard.toJSON(
    AgentCard.fromJSON({
      name: c.name,
      description: c.description || c.name,
      version: String(live.v) + '.0.0',
      supportedInterfaces: [
        {
          url: base + '/api/a2a/' + team.id + '/' + id,
          protocolBinding: binding,
          protocolVersion: A2A_PROTOCOL_VERSION,
        },
      ],
      capabilities: { streaming: true, pushNotifications: false },
      securitySchemes: {
        session: { apiKeySecurityScheme: { location: 'cookie', name: cookie } },
        ...(process.env.MIRA_A2A_AUDIENCE
          ? { delegated: { httpAuthSecurityScheme: { scheme: 'Bearer', bearerFormat: 'JWT' } } }
          : {}),
      },
      securityRequirements: [
        { schemes: { session: {} } },
        ...(process.env.MIRA_A2A_AUDIENCE ? [{ schemes: { delegated: {} } }] : []),
      ],
      defaultInputModes: ['text/plain'],
      defaultOutputModes: ['text/plain'],
      skills: [
        {
          id: a.id,
          name: c.name,
          description: c.description || '按角色完成文字任务',
          tags: [team.name],
          examples: c.starter ? [c.starter] : [],
        },
      ],
    }),
  )
}
export function messageRequest(value: string, contextId?: string, now = false, messageId = uid()) {
  return SendMessageRequest.toJSON(
    SendMessageRequest.fromJSON({
      message: { messageId, contextId, role: 'ROLE_USER', parts: [{ text: value }] },
      configuration: { acceptedOutputModes: ['text/plain'], returnImmediately: now },
    }),
  )
}
function partsText(parts: Part[]) {
  check(parts?.length && parts.every((p) => p.content?.$case === 'text'), '仅支持纯文本 A2A 消息')
  return parts.map((p) => p.content?.value).join('\n')
}
export function readRequest(value: any) {
  const req = SendMessageRequest.fromJSON(value)
  const msg = required(req.message, '缺少 A2A 消息')
  check(msg.role === Role.ROLE_USER && !msg.taskId && msg.messageId, '请使用新用户消息')
  check(!req.configuration?.taskPushNotificationConfig, '当前不支持推送外部回调')
  check(
    !req.configuration?.acceptedOutputModes.length ||
      req.configuration.acceptedOutputModes.includes('text/plain'),
    '只支持 text/plain',
  )
  return {
    text: text(partsText(msg.parts), 5000),
    messageId: text(msg.messageId, 128),
    session: msg.contextId ? text(msg.contextId) : undefined,
    immediate: req.configuration?.returnImmediately === true,
  }
}
const taskStates: Record<TurnStatus, string> = {
  scheduled: 'SUBMITTED',
  approval: 'INPUT_REQUIRED',
  queued: 'SUBMITTED',
  running: 'WORKING',
  paused: 'INPUT_REQUIRED',
  cancelled: 'CANCELED',
  rejected: 'REJECTED',
  error: 'FAILED',
  done: 'COMPLETED',
}
function taskState(j: WorkItem) {
  const remote = j.progress?.steps.filter((s) => s.kind === 'agent' && (s.peerId || s.remoteId))
  if (remote?.some((s) => s.status === 'pending')) return 'WORKING'
  if (j.status === 'cancelled' && remote?.some((s) => s.status === 'error')) return 'FAILED'
  return taskStates[j.status]
}
// Children use the same A2A task representation with either transport.
// Only the caller with current read access can request a snapshot.
export function childSnapshot(j: WorkItem, child: TaskStep) {
  allow(child.kind === 'agent')
  const descendants = new Set([child.id])
  for (const s of j.progress?.steps || []) if (s.parent && descendants.has(s.parent)) descendants.add(s.id)
  const blocked = j.progress?.steps.find(
    (s) => descendants.has(s.id) && ['review', 'input'].includes(s.status),
  )
  const state =
    child.status === 'done'
      ? 'COMPLETED'
      : child.status === 'cancelled'
        ? 'CANCELED'
        : child.status === 'declined'
          ? 'REJECTED'
          : child.status === 'error' || child.status === 'expired'
            ? 'FAILED'
            : blocked?.status === 'review'
              ? 'AUTH_REQUIRED'
              : blocked || j.status === 'paused'
                ? 'INPUT_REQUIRED'
                : child.status === 'ready'
                  ? 'SUBMITTED'
                  : 'WORKING'
  return Task.toJSON(
    Task.fromJSON({
      id: child.id,
      contextId: j.session,
      status: { state: 'TASK_STATE_' + state, timestamp: new Date(child.updated).toISOString() },
      metadata: {
        parentTaskId: child.parent || j.id,
        traceId: j.progress?.trace,
        runId: child.runId,
        remoteTaskId: child.remoteId,
        cancellationPending: child.status === 'pending',
      },
      artifacts:
        child.status === 'done' && child.result?.length
          ? [
              {
                artifactId: child.id + '-answer',
                name: 'answer.txt',
                parts: child.result.map((f) => ({ text: f.text })),
              },
            ]
          : [],
    }),
  )
}
function result(j: WorkItem) {
  const note =
    j.error ||
    (j.status === 'approval' ? '请等待团队审批' : j.status === 'paused' ? '请在任务中心确认恢复' : '')
  return Task.toJSON(
    Task.fromJSON({
      id: j.id,
      contextId: j.session,
      status: {
        state: 'TASK_STATE_' + taskState(j),
        timestamp: new Date(j.updated).toISOString(),
        ...(note
          ? { message: { messageId: j.id + '-state', role: 'ROLE_AGENT', parts: [{ text: note }] } }
          : {}),
      },
      artifacts:
        j.status === 'done'
          ? [{ artifactId: j.id + '-answer', name: 'answer.txt', parts: [{ text: j.answer }] }]
          : [],
    }),
  )
}
type Observer = {
  caller?: string
  context?: { traceId: string; parentSpan: string }
  send: (frame: object) => Promise<void>
  valid: () => void
}
const ended = (j: WorkItem) => ['COMPLETED', 'FAILED', 'REJECTED', 'CANCELED'].includes(taskState(j))
async function observe(
  initial: WorkItem,
  read: (key: string) => WorkItem,
  id: string | number,
  observer: Observer,
  signal: AbortSignal,
) {
  const push = async (data: object) => {
    signal.throwIfAborted()
    observer.valid()
    const result = StreamResponse.toJSON(StreamResponse.fromJSON(data))
    await observer.send({ jsonrpc: '2.0', id, result })
  }
  let current = initial,
    previous = '',
    answer = ''
  const shared = { taskId: current.id, contextId: current.session }
  await push({ task: result(current) })
  const until = Date.now() + 130000
  if (ended(current)) return
  // Subscription starts with a snapshot. Every subsequent read re-evaluates
  // ownership, membership and the live release before sending any content.
  for (;;) {
    if (current.answer !== answer || current.status === 'done') {
      const append = answer.length > 0 && current.answer.startsWith(answer)
      const piece = append ? current.answer.slice(answer.length) : current.answer
      await push({
        artifactUpdate: {
          ...shared,
          artifact: { artifactId: current.id + '-answer', name: 'answer.txt', parts: [{ text: piece }] },
          append,
          lastChunk: current.status === 'done',
        },
      })
      answer = current.answer
    }
    if (taskState(current) !== previous) {
      const task = Task.fromJSON(result(current))
      await push({ statusUpdate: { ...shared, status: TaskStatus.toJSON(task.status!) } })
      previous = taskState(current)
    }
    if (ended(current) || ['approval', 'paused'].includes(current.status) || Date.now() >= until) return
    await delay(160, undefined, { signal })
    observer.valid()
    current = read(current.id)
  }
}
export async function rpc(
  jobs: Jobs,
  team: Space,
  me: Member,
  id: string,
  input: any,
  signal: AbortSignal,
  login?: string,
  observer?: Observer,
) {
  const requestId = ['number', 'string'].includes(typeof input?.id) ? input.id : null
  const failure = (code: number, message: string) => ({
    jsonrpc: '2.0',
    id: requestId,
    error: { code, message },
  })
  if (input?.jsonrpc !== '2.0' || requestId === null) return failure(-32600, '无效的 JSON-RPC 请求')
  const agent = required(team.agents.find((a) => a.id === id))
  allow(canUse(agent, me))
  const args = input.params || {}
  try {
    const read = (key: string) => {
      observer?.valid()
      const job = jobs.read(me.id, team.id, key)
      allow(job.agent === id && job.via === 'a2a' && job.caller === observer?.caller)
      return job
    }
    let data: unknown
    switch (input.method) {
      case 'SubscribeToTask': {
        if (!observer) return failure(-32004, '请使用流式接口')
        const item = read(text(args.id))
        if (ended(item)) return failure(-32004, '任务已结束，请使用 GetTask 获取结果')
        await observe(item, read, requestId, observer, signal)
        return undefined
      }
      case 'SendStreamingMessage':
      case 'SendMessage': {
        const streaming = input.method === 'SendStreamingMessage'
        if (streaming && !observer) return failure(-32004, '请使用流式接口')
        observer?.valid()
        const q = readRequest(args)
        const key = jobs.start(
          me.id,
          { op: 'send', team: team.id, agent: id, v: serving(agent, me.id)!.v, ...q },
          q.messageId,
          login,
          observer?.caller
            ? { caller: observer.caller, valid: observer.valid, context: observer.context }
            : undefined,
        )
        let task = read(key.id)
        if (streaming && observer) {
          await observe(task, read, requestId, observer, signal)
          return undefined
        }
        const end = Date.now() + 110000
        while (!q.immediate && ['queued', 'running'].includes(task.status) && Date.now() < end) {
          await delay(150, undefined, { signal })
          task = read(key.id)
        }
        data = SendMessageResponse.toJSON(SendMessageResponse.fromJSON({ task: result(task) }))
        break
      }
      case 'GetTask':
        data = result(read(text(args.id)))
        break
      case 'CancelTask': {
        const item = read(text(args.id))
        if (ended(item)) return failure(-32002, '任务已经结束')
        if (item.progress?.steps.some((s) => s.status === 'pending')) {
          data = result(item)
          break
        }
        jobs.update(me.id, { op: 'cancel', id: item.id, team: team.id })
        data = result(read(item.id))
        break
      }
      case 'ListTasks': {
        observer?.valid()
        const items = jobs.agentTasks(me.id, team.id, id).filter((j) => j.caller === observer?.caller)
        const visible = items.filter(
          (j) =>
            (!args.contextId || args.contextId === j.session) &&
            (!args.status || args.status === 'TASK_STATE_' + taskState(j)),
        )
        const offset = Number(args.pageToken || 0),
          size = Number(args.pageSize || 50)
        check(
          Number.isSafeInteger(offset) &&
            offset >= 0 &&
            Number.isSafeInteger(size) &&
            size >= 1 &&
            size <= 100,
        )
        data = {
          tasks: visible.slice(offset, offset + size).map(result),
          pageSize: size,
          totalSize: visible.length,
          nextPageToken: offset + size < visible.length ? String(offset + size) : '',
        }
        break
      }
      default:
        return failure(-32601, '不支持该 A2A 方法')
    }
    return { jsonrpc: '2.0', id: requestId, result: data }
  } catch (e) {
    if (e instanceof AppError && [403, 404].includes(e.status)) return failure(-32001, '任务不存在或不可用')
    return failure(-32602, e instanceof AppError ? e.message : '请检查消息格式')
  }
}
export async function remoteCard(ep: Endpoint, actor: Identity, signal: AbortSignal) {
  allow(ep.kind === 'a2a' && actor.team === ep.team)
  const auth = await authorization(ep, actor, signal)
  const url = ep.url.endsWith('.json') ? ep.url : ep.url.replace(/\/$/, '') + '/' + AGENT_CARD_PATH
  const res = await fetch(url, { headers: auth, redirect: 'error', signal })
  const c = AgentCard.fromJSON(await smallJson(res, 262144))
  const target = required(
    c.supportedInterfaces.find(
      (i) => i.protocolBinding === binding && i.protocolVersion === A2A_PROTOCOL_VERSION,
    ),
    '对端未声明 A2A 1.0 JSONRPC 接口',
  )
  const rpc = safeUrl(target.url)
  allow(new URL(rpc).origin === new URL(ep.url).origin, 'Agent Card 中的调用地址与登记来源不同')
  if (ep.target) allow(rpc === ep.url, '个人授权仅适用于登记的 A2A 消息接口')
  check(
    c.name && c.defaultInputModes.includes('text/plain') && c.defaultOutputModes.includes('text/plain'),
    '对端需声明纯文本输入与输出',
  )
  return { rpc, auth, card: c }
}
export class CancelRemote extends Error {}
export async function delegate(
  ep: Endpoint,
  actor: Identity,
  payload: unknown,
  signal: AbortSignal,
  recheck: () => void,
  traceparent?: string,
  watch?: {
    step: TaskStep
    save: () => Promise<void>
    resume: boolean
    canPause: boolean
    cancel?: boolean
    delivery?: import('../modules/connections/public.ts').Delivery
  },
) {
  if (watch?.cancel) allow(watch.resume && watch.step.remoteId, '没有可确认的远端任务')
  const pauseLookup = async (id: string) => {
    if (!watch?.canPause || watch.cancel) throw new AppError('暂时无法查询远端任务，请按原编号继续查询', 503)
    watch.step.remoteId = id
    watch.step.status = 'input'
    watch.step.detail = '暂时查不到进度，已保留远端编号。恢复后点击继续查询，不会重复派单。'
    await watch.save()
    throw new Suspension('input')
  }
  const dest = await remoteCard(ep, actor, signal).catch(async (error) => {
    if (
      watch?.resume &&
      watch.step.remoteId &&
      !signal.aborted &&
      !(error instanceof AppError && error.status < 500)
    ) {
      recheck()
      await pauseLookup(watch.step.remoteId)
    }
    throw error
  })
  const call = async (method: string, params: unknown, s = signal) => {
    const id = uid()
    // Card discovery, polling and cancellation never carry the delegated task.
    const delivery = method === 'SendMessage' ? watch?.delivery : undefined
    delivery?.dispatch()
    const res = await fetch(dest.rpc, {
      method: 'POST',
      signal: s,
      redirect: 'error',
      headers: {
        ...dest.auth,
        'Content-Type': 'application/json',
        'A2A-Version': A2A_PROTOCOL_VERSION,
        ...(traceparent ? { traceparent } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    })
    const obj = await smallJson(res)
    check(obj.id === id && !obj.error && obj.result, '协作 Agent 返回错误', 502)
    delivery?.confirmed()
    return obj.result
  }
  const lookup = async (id: string) => {
    for (let retry = 0; ; retry++) {
      recheck()
      try {
        const current = Task.fromJSON(await call('GetTask', { id }))
        check(current.id === id, '协作 Agent 任务编号不匹配')
        return current
      } catch (error) {
        if (signal.aborted || (error instanceof AppError && error.status < 500)) throw error
        if (retry < 2) {
          await delay(180 * (retry + 1), undefined, { signal })
          continue
        }
        await pauseLookup(id)
      }
    }
  }
  recheck()
  let task: Task
  if (watch?.resume && watch.step.remoteId) {
    task = await lookup(watch.step.remoteId)
  } else {
    const response = SendMessageResponse.fromJSON(await call('SendMessage', payload))
    const out = required(response.payload, '协作 Agent 没有返回内容')
    if (out.$case === 'message') return text(partsText(out.value.parts), 10000)
    task = out.value
  }
  const observe = async () => {
    if (!watch) return
    const state = TaskState[task.status?.state ?? 0]?.replace(/^TASK_STATE_/, '')
    if (state !== watch.step.remoteStatus || !watch.step.remoteId) {
      watch.step.remoteId = text(task.id, 256)
      watch.step.remoteStatus = state
      await watch.save()
    }
  }
  try {
    await observe()
    if (watch?.cancel) {
      if (
        [
          TaskState.TASK_STATE_COMPLETED,
          TaskState.TASK_STATE_CANCELED,
          TaskState.TASK_STATE_FAILED,
          TaskState.TASK_STATE_REJECTED,
        ].includes(task.status?.state ?? 0)
      ) {
        const cancelled = task.status?.state === TaskState.TASK_STATE_CANCELED
        watch.step.status = cancelled ? 'cancelled' : 'error'
        watch.step.detail = cancelled ? '对端已确认取消' : '对端已结束，未能取消，请核对远端记录'
        await watch.save()
        return ''
      }
      throw new AppError('已请求停止远端协作')
    }

    while (
      task.status?.state === TaskState.TASK_STATE_SUBMITTED ||
      task.status?.state === TaskState.TASK_STATE_WORKING
    ) {
      await delay(1200, undefined, { signal })
      recheck()
      task = await lookup(task.id)
      await observe()
    }
    if (
      watch?.canPause &&
      [TaskState.TASK_STATE_INPUT_REQUIRED, TaskState.TASK_STATE_AUTH_REQUIRED].includes(
        task.status?.state ?? 0,
      )
    ) {
      watch.step.detail = '对端等待补充或授权。请先在对端处理，再继续查询原任务。'
      watch.step.status = 'input'
      await watch.save()
      throw new Suspension('input')
    }
    check(task.status?.state === TaskState.TASK_STATE_COMPLETED, '协作 Agent 未完成任务或仍需人工交互')
    return text(
      task.artifacts.map((a) => partsText(a.parts)).join('\n') || partsText(task.status.message?.parts || []),
      10000,
    )
  } catch (e) {
    if (e instanceof Suspension) throw e
    if (
      (watch?.cancel || signal.reason instanceof CancelRemote) &&
      task.id &&
      [
        TaskState.TASK_STATE_WORKING,
        TaskState.TASK_STATE_SUBMITTED,
        TaskState.TASK_STATE_INPUT_REQUIRED,
        TaskState.TASK_STATE_AUTH_REQUIRED,
      ].includes(task.status?.state ?? 0)
    ) {
      let confirmed = false
      try {
        const result = Task.fromJSON(await call('CancelTask', { id: task.id }, AbortSignal.timeout(3000)))
        if (result.id === task.id) {
          task = result
          confirmed = task.status?.state === TaskState.TASK_STATE_CANCELED
          await observe()
        }
      } catch {
        /* A timeout is not proof that the remote task has stopped. */
      }
      if (watch) {
        watch.step.status = confirmed ? 'cancelled' : 'pending'
        watch.step.detail = confirmed ? '对端已确认取消' : '取消待确认，请核对远端记录'
        await watch.save()
        if (watch.cancel) return ''
      }
    }
    throw e
  }
}
