import { SendMessageResponse, StreamResponse, Task, TaskStatus } from '@a2a-js/sdk'
import { setTimeout as delay } from 'node:timers/promises'
import type { Member } from '@mira/contracts/identity'
import type { TurnStatus } from '@mira/contracts/jobs'
import { serving, type Space } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import { allow, AppError, canUse, check, required, text } from '../domain/core.ts'
import type { Jobs } from '../modules/jobs/public.ts'
import { readRequest } from './a2a.ts'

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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function rpc(
  jobs: Jobs,
  team: Space,
  me: Member,
  id: string,
  value: unknown,
  signal: AbortSignal,
  login?: string,
  observer?: Observer,
) {
  const input = isObject(value) ? value : {}
  const requestId = typeof input.id === 'number' || typeof input.id === 'string' ? input.id : null
  const failure = (code: number, message: string) => ({
    jsonrpc: '2.0',
    id: requestId,
    error: { code, message },
  })
  if (input.jsonrpc !== '2.0' || requestId === null) return failure(-32600, '无效的 JSON-RPC 请求')
  const agent = required(team.agents.find((a) => a.id === id))
  allow(canUse(agent, me))
  const args = isObject(input.params) ? input.params : {}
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
