import { recoveryDrillsQueries } from './repository.generated.ts'
import { disablePassages, enablePassages } from '../../infrastructure/storage/schema.ts'
// These drills never borrow a live Store, runtime, user, model, telemetry sink,
// dispatcher or registered service. All normal domain checks run on synthetic data.
import { setTimeout as wait } from 'node:timers/promises'
import type { Store } from '../../infrastructure/storage/store.ts'
import { Jobs } from '../jobs/public.ts'
import { Runtime } from '../runtime/public.ts'
import { AppError, check, uid, required } from '@mira/runner/guards'
import { businessApi, getOperation, operationHooks } from '../operations/public.ts'
import { type Run, emptyConfig } from '@mira/domain/types'
import type { WorkItem } from '@mira/domain/web'
import type { JobDispatcher } from '../../infrastructure/queue/dispatch.ts'
import type { Generate } from '../models/public.ts'
import { createRecoveryApi, type Outcome } from '../recovery/public.ts'
import {
  type RecoveryCheck,
  type RecoveryPlan,
  type CapacityResult,
  invalidPlan,
} from '@mira/domain/recovery'

type OpenDrill = Store['createRecoveryStore']
function fixture(open: OpenDrill) {
  const store = open(':memory:', () => [
    { id: 'local', name: '隔离模型', context: 8192, provider: 'local', ready: true, free: true },
  ])
  const user = store.onboard().user
  const team = store.profile(user).teams[0].id
  const agent = store.space(user, team).team.agents[0].id
  function member() {
    const id = store.onboard().user
    store.execute(id, { op: 'team.join', code: store.execute(user, { op: 'invite', team, role: 'member' }) })
    return id
  }
  const request = (text: string) => ({ op: 'send', team, agent, v: 1, text, nonce: uid() })
  return { store, user, team, agent, member, request }
}

function read(store: Store, id: string): WorkItem {
  return JSON.parse(String(required(recoveryDrillsQueries(store.db).getJobsBodyById({ id })).body))
}
async function finish(jobs: Jobs, id: string) {
  for (let n = 0; n < 500; n++) {
    jobs.pump()
    await wait(2)
    const j = read(jobs.store, id)
    if (j.status !== 'queued' && j.status !== 'running') return j
  }
  throw new AppError('演练超时')
}
const percentile = (x: number[]) => x.sort((a, b) => a - b)[Math.max(0, Math.ceil(x.length * 0.95) - 1)] || 0
const round = (n: number) => Math.round(n * 100) / 100

export async function capacity(p: RecoveryPlan, open: OpenDrill): Promise<Outcome> {
  check(!invalidPlan(p), '容量参数无效')
  const { store, user, team, member, request } = fixture(open)
  const lanes = [user, ...Array.from({ length: p.concurrency - 1 }, member)]
  const starts = new Map<string, number>(),
    queue: number[] = [],
    responses: number[] = []
  const generate: Generate = async (g) => {
    const initial = starts.get(g.text)
    check(initial !== undefined, '请求样本无效')
    queue.push(performance.now() - initial)
    await wait(5)
    g.usage?.(6, 4)
    return { text: '已记录虚构交接事项', tokens: 10 }
  }
  const jobs = new Jobs(new Runtime(store, generate))
  let completed = 0,
    peak = 0,
    sent = 0
  const inflight = new Map<string, { started: number; who: string }>()
  const started = performance.now()
  try {
    while ((sent < p.requests || inflight.size) && performance.now() - started < 60000) {
      while (lanes.length && sent < p.requests) {
        const who = lanes.pop()!,
          text = '演练交接单 ' + ++sent,
          initial = performance.now()
        starts.set(text, initial)
        try {
          const item = jobs.start(who, request(text))
          inflight.set(item.id, { started: initial, who })
        } catch {
          responses.push(performance.now() - initial)
          lanes.push(who)
        }
      }
      peak = Math.max(peak, inflight.size)
      jobs.pump()
      await wait(2)
      for (const [id, row] of inflight) {
        const j = read(store, id)
        if (j.status === 'queued' || j.status === 'running') continue
        responses.push(performance.now() - row.started)
        if (j.team === team && j.status === 'done' && j.runId && j.answer) completed++
        inflight.delete(id)
        lanes.push(row.who)
      }
    }
    const duration = performance.now() - started
    const rate = (100 * completed) / p.requests,
      throughput = (1000 * completed) / duration
    const q = percentile(queue),
      response = percentile(responses)
    const capacity: CapacityResult = {
      requested: p.requests,
      concurrency: p.concurrency,
      peak,
      completed,
      failed: p.requests - completed,
      durationMs: Math.ceil(duration),
      successPercent: round(rate),
      failurePercent: round(100 - rate),
      throughput: round(throughput),
      queueMs: Math.ceil(q),
      responseMs: Math.ceil(response),
    }
    const checks = [
      { label: '并发请求', ok: peak === p.concurrency, detail: '峰值 ' + peak + '，目标 ' + p.concurrency },
      {
        label: '成功吞吐',
        ok: throughput >= p.throughput,
        detail: capacity.throughput + ' 次/秒，目标 ≥ ' + p.throughput,
      },
      {
        label: '成功率',
        ok: rate >= p.successPercent,
        detail: capacity.successPercent + '%，目标 ≥ ' + p.successPercent + '%',
      },
      {
        label: '排队 P95',
        ok: queue.length > 0 && q <= p.queueMs,
        detail: capacity.queueMs + ' 毫秒，目标 ≤ ' + p.queueMs,
      },
      {
        label: '响应 P95',
        ok: responses.length === p.requests && response <= p.responseMs,
        detail: capacity.responseMs + ' 毫秒，目标 ≤ ' + p.responseMs,
      },
    ]
    const ok = checks.every((c) => c.ok)
    return {
      ok,
      capacity,
      checks,
      message: ok ? '隔离负载达到本次目标' : '有容量指标未达标，请暂停扩量，调整资源后重测',
    }
  } finally {
    await jobs.close()
    store.db.close()
  }
}

async function modelFault(open: OpenDrill) {
  const { store, user, team, request } = fixture(open)
  let offline = true,
    calls = 0
  const jobs = new Jobs(
    new Runtime(store, async () => {
      calls++
      if (offline) throw new AppError('模型中断，请在任务中心核对后重试', 503)
      return { text: '已恢复', tokens: 2 }
    }),
  )
  try {
    const { id } = jobs.start(user, request('模型演练'))
    const item = await finish(jobs, id)
    check(item.status === 'error' && item.error && calls === 1)
    offline = false
    jobs.pump()
    check(read(store, id).status === 'error')
    jobs.update(user, { team, op: 'retry', id })
    const retried = await finish(jobs, id)
    return retried.status === 'done' && retried.attempt === 2 && Number(calls) === 2
  } finally {
    await jobs.close()
    store.db.close()
  }
}

async function knowledgeFault(open: OpenDrill) {
  const { store, user, team, request } = fixture(open)
  let calls = 0
  const jobs = new Jobs(
    new Runtime(store, async (g) => {
      calls++
      check(g.system.includes('虚构交接编号'))
      return { text: '核验通过', tokens: 2 }
    }),
  )
  try {
    const id = String(store.execute(user, { op: 'kb.create', team, name: '演练资料' }))
    store.execute(user, {
      op: 'kb.save',
      team,
      id,
      name: '交接规范',
      content: '虚构交接编号需由值班人核对。',
    })
    const library = required(store.space(user, team).team.services.find((s) => s.id === id))
    const agent = String(
      store.execute(user, {
        op: 'agent.save',
        team,
        config: {
          ...emptyConfig('local'),
          name: '演练检索',
          prompt: '仅依据资料回答',
          services: [{ id, caps: library.allowed }],
        },
      }),
    )
    store.execute(user, { op: 'agent.publish', id: agent, team, rev: 1, note: '', audience: 'team' })
    // Hide only the synthetic FTS index. Keep the real source rows and grants.
    disablePassages(store.db)
    const j = jobs.start(user, { ...request('交接编号'), agent })
    const failed = await finish(jobs, j.id)
    check(failed.status === 'error' && failed.error && calls === 0)
    enablePassages(store.db)
    store.knowledge.rebuild()
    jobs.update(user, { op: 'retry', team, id: j.id })
    return (await finish(jobs, j.id)).status === 'done' && Number(calls) === 1
  } finally {
    await jobs.close()
    store.db.close()
  }
}
async function connectionFault(open: OpenDrill) {
  const { store, user: reviewer, team, member } = fixture(open)
  try {
    const user = member(),
      scope = store.space(user, team).team
    const service = required(
      scope.services.find((s) => s.type === 'sample' && s.capabilities.some((c) => c.kind === 'tool')),
    )
    const cap = required(service.capabilities.find((c) => c.kind === 'tool'))
    const agent = required(
      scope.agents.find((a) => a.live && a.draft.services.some((s) => s.id === service.id)),
    )
    const run: Run = {
      id: uid(),
      user,
      agentId: agent.id,
      v: 1,
      at: Date.now(),
      by: '演练用户',
      agent: '演练',
      rev: 1,
      model: '隔离',
      status: 'running',
      tokens: 0,
      ms: 0,
      skills: [],
      mcp: [],
    }
    const id = uid(),
      step = {
        id,
        at: Date.now(),
        updated: Date.now(),
        label: '模拟提交',
        name: '演练',
        route: 'local',
        binding: 'local',
        args: { code: 'A01' },
        kind: 'operation' as const,
        status: 'running' as const,
      }
    const dispatch = () =>
      operationHooks(
        {
          store,
          team: scope,
          run,
          actor: store.identity(user, team),
          service,
          cap,
          op: { service: service.id, cap: cap.id, args: step.args },
          step,
        },
        () => {},
      )
    let calls = 0
    const first = dispatch()
    await first.beforeDispatch()
    calls++
    first.failed()
    check(getOperation(store, team, id).state === 'unknown')
    store.recoverInterruptedRuns()
    try {
      await dispatch().beforeDispatch()
      calls++
    } catch (e) {
      check(e instanceof AppError && e.status === 409)
    }
    const evidence = { team, op: 'check', id, state: 'done', receipt: 'LAB-001', evidence: 'LAB-VERIFIED' }
    await businessApi(store, reviewer, evidence)
    await businessApi(store, reviewer, evidence)
    const audits = recoveryDrillsQueries(store.db).getAuditNByTeam({ team, id })
    return (
      calls === 1 &&
      audits?.n === 1 &&
      getOperation(store, team, id).state === 'done' &&
      getOperation(store, team, id).checkedBy === reviewer
    )
  } finally {
    store.db.close()
  }
}
async function queueFault(open: OpenDrill) {
  const { store, user, request } = fixture(open)
  let online = false,
    calls = 0
  let deliver: Parameters<JobDispatcher['start']>[0] | undefined
  const offered = new Map<string, number>()
  const dispatcher: JobDispatcher = {
    info: () => ({ online, delivered: calls }),
    ping: async () => {},
    start(fn) {
      deliver = fn
    },
    offer(id, attempt) {
      if (online) offered.set(id, attempt)
    },
    close: async () => {},
  }
  const jobs = new Jobs(
    new Runtime(store, async () => {
      calls++
      return { text: '已完成', tokens: 1 }
    }),
    dispatcher,
  )
  try {
    jobs.startWorker()
    const { id } = jobs.start(user, request('队列断线演练'))
    jobs.pump()
    check(read(store, id).status === 'queued' && !offered.size && !calls)
    online = true
    jobs.pump()
    const ticket = required(offered.get(id)),
      consume = required(deliver)
    await Promise.all([consume(id, ticket), consume(id, ticket)])
    await consume(id, ticket)
    return read(store, id).status === 'done' && Number(calls) === 1
  } finally {
    await jobs.close()
    store.db.close()
  }
}
export async function faults(open: OpenDrill): Promise<Outcome> {
  const checks: RecoveryCheck[] = []
  for (const [label, fn, detail] of [
    ['模型中断', modelFault, '任务停止，未换用其他模型。恢复后从任务中心手动重试成功'],
    ['知识索引中断', knowledgeFault, '检索失败时未调用模型。在知识库重建索引后重试成功'],
    ['外部操作回执丢失', connectionFault, '送达未知时拒绝重发。业务回执由另一人核对，重复结案只记一次'],
    ['队列中断', queueFault, '离线时保持排队，恢复后重复投递同一任务仅执行一次'],
  ] as const) {
    let ok = false
    try {
      ok = await fn(open)
    } catch {
      /* Record only the scenario, never runtime errors or inputs. */
    }
    checks.push({
      label,
      ok,
      detail: ok ? detail : '场景未通过，请暂停扩量，核对任务中心、运行记录与相关依赖',
    })
  }
  const ok = checks.every((x) => x.ok)
  return {
    ok,
    checks,
    message: ok ? '四项隔离故障演练通过，未访问外部服务' : '存在未通过的故障场景，请暂停扩量并复测',
  }
}

export const recoveryApi = createRecoveryApi((kind, plan, open) =>
  kind === 'capacity' ? capacity(plan, open) : faults(open),
)
