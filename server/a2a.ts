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
import { setTimeout as delay } from 'node:timers/promises'
import { liveOf, type Member, type Space } from '../shared/types.ts'
import type { Endpoint, WorkItem, TurnStatus } from '../shared/web.ts'
import { allow, canUse, check, required, text, uid, AppError } from './core.ts'
import { authorization, safeUrl, smallJson, type Identity } from './registry.ts'
import type { Jobs } from './jobs.ts'

export const binding = 'JSONRPC'
export function card(team: Space, me: Member, id: string, base: string, cookie = 'mira_session') {
  const a = required(team.agents.find((a) => a.id === id))
  allow(canUse(a, me), '没有使用该 Agent 的权限')
  const live = liveOf(a)!,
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
export function messageRequest(value: string, contextId?: string, now = false) {
  return SendMessageRequest.toJSON(
    SendMessageRequest.fromJSON({
      message: { messageId: uid(), contextId, role: 'ROLE_USER', parts: [{ text: value }] },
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
function result(j: WorkItem) {
  const note =
    j.error ||
    (j.status === 'approval' ? '请等待团队审批' : j.status === 'paused' ? '请在任务中心确认恢复' : '')
  return Task.toJSON(
    Task.fromJSON({
      id: j.id,
      contextId: j.session,
      status: {
        state: 'TASK_STATE_' + taskStates[j.status],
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
const ended = (j: WorkItem) => ['done', 'error', 'rejected', 'cancelled'].includes(j.status)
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
    if (current.status !== previous) {
      const task = Task.fromJSON(result(current))
      await push({ statusUpdate: { ...shared, status: TaskStatus.toJSON(task.status!) } })
      previous = current.status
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
          { op: 'send', team: team.id, agent: id, v: agent.live, ...q },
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
            (!args.status || args.status === 'TASK_STATE_' + taskStates[j.status]),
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
export async function delegate(
  ep: Endpoint,
  actor: Identity,
  payload: unknown,
  signal: AbortSignal,
  recheck: () => void,
  traceparent?: string,
) {
  const dest = await remoteCard(ep, actor, signal)
  const call = async (method: string, params: unknown, s = signal) => {
    const id = uid()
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
    return obj.result
  }
  recheck()
  const response = SendMessageResponse.fromJSON(await call('SendMessage', payload))
  const out = required(response.payload, '协作 Agent 没有返回内容')
  if (out.$case === 'message') return text(partsText(out.value.parts), 10000)
  let task = out.value
  try {
    while (
      task.status?.state === TaskState.TASK_STATE_SUBMITTED ||
      task.status?.state === TaskState.TASK_STATE_WORKING
    ) {
      await delay(1200, undefined, { signal })
      recheck()
      const next = Task.fromJSON(await call('GetTask', { id: task.id }))
      check(next.id === task.id, '协作 Agent 任务编号不匹配')
      task = next
    }
    check(task.status?.state === TaskState.TASK_STATE_COMPLETED, '协作 Agent 未完成任务或仍需人工交互')
    return text(
      task.artifacts.map((a) => partsText(a.parts)).join('\n') || partsText(task.status.message?.parts || []),
      10000,
    )
  } catch (e) {
    if (
      task.id &&
      [TaskState.TASK_STATE_WORKING, TaskState.TASK_STATE_SUBMITTED].includes(task.status?.state ?? 0)
    )
      await call('CancelTask', { id: task.id }, AbortSignal.timeout(3000)).catch(() => {})
    throw e
  }
}
