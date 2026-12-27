import { smallJson } from '../../infrastructure/upstream.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { digest, check, AppError, required, uid } from '@mira/runner/guards'
import {
  negotiate,
  incompatible,
  type RuntimeChannel,
  type Command,
  type Frame,
} from '@mira/runner/runtime-protocol'
import {
  mac,
  signed,
  target,
  restoreFrame,
  type RunSpec,
  type Target,
  type Receipt,
} from '@mira/runner/worker-wire'
import { connectHarness } from '@mira/runner/harness'
import { RunnerBase, type Reservation, type Runner, type ExecutionLease } from '@mira/runner/sandbox'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Run, IsolationRecord } from '@mira/domain/types'
import { standardEnvironment } from '@mira/domain/execution'
import type { Environment } from '@mira/contracts/execution'
import type { SandboxInfo } from '@mira/contracts/platform'
import type { Generate } from '../models/public.ts'

const unavailable = '暂时无法连接独立执行节点，请稍后重试'
class NodeUnavailable extends AppError {
  constructor(status = 503) {
    super(unavailable, status)
  }
}
type Link = { node: Target; ref: Receipt }
export async function workerCall(
  node: Target,
  path: string,
  scope: string,
  value?: object,
  signal?: AbortSignal,
  timeout = 6000,
) {
  const body = value ? JSON.stringify(value) : undefined
  const method = body ? 'POST' : 'GET'
  const stop = AbortSignal.timeout(timeout)
  try {
    const res = await fetch(node.url + path, {
      method,
      body,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, stop]) : stop,
      headers: { 'Content-Type': 'application/json', ...signed(node, method, path, scope, body || '') },
    })
    if (!res.ok) {
      await res.body?.cancel()
      if ([404, 410, 429, 503, 504, 507].includes(res.status)) throw new NodeUnavailable(res.status)
      throw new AppError(incompatible, 502)
    }
    return await smallJson(res, 32768)
  } catch (e) {
    signal?.throwIfAborted()
    if (e instanceof AppError) throw e
    throw new NodeUnavailable()
  }
}
const pathOf = (ref: Receipt) => '/runs/' + ref.id
async function cancel({ node, ref }: Link) {
  if (ref.closed) return true
  try {
    const response = await workerCall(
      node,
      pathOf(ref) + '/cancel',
      ref.scope,
      { unconfirmed: ref.opened === false && ref.cursor === 0 },
      undefined,
      8000,
    )
    return (ref.closed = response.released === true)
  } catch {
    return false
  }
}
async function exchange(link: Link, command: Command, signal: AbortSignal, verify: () => void) {
  const { node, ref } = link
  const base = pathOf(ref),
    seq = ref.cursor + 1
  for (let n = 0; n < 3; n++) {
    verify()
    try {
      let page
      if (n) {
        page = await workerCall(node, base + '/events?after=' + ref.cursor, ref.scope, undefined, signal)
        if (!page.events?.length && page.state !== 'active') throw new NodeUnavailable(410)
      }
      if (!page?.events?.length) {
        verify()
        page = await workerCall(node, base + '/actions', ref.scope, { seq, command }, signal, 23000)
      }
      const proof = page.events?.[0]
      check(proof && proof.seq === seq && page.head === seq, incompatible, 502)
      return restoreFrame(node, ref.id, seq, command, proof)
    } catch (e) {
      if (!(e instanceof NodeUnavailable) || [404, 410].includes(e.status)) throw e
      if (n < 2) await delay(120 * (n + 1), undefined, { signal })
    }
  }
  throw new NodeUnavailable()
}
export class RemoteRunner extends RunnerBase implements Runner {
  private nodes: Target[]
  private cursor = 0
  private cleanupCursor = 0
  private active = 0
  private pending = 0
  private good = new Set<string>()
  private mode: 'docker' | 'opensandbox'
  private image: string
  constructor(nodes: Target[], mode: 'docker' | 'opensandbox', image: string, limit: number) {
    super(limit)
    check(
      nodes.length > 0 &&
        nodes.length <= 16 &&
        new Set(nodes.map((n) => n.name)).size === nodes.length &&
        new Set(nodes.map((n) => n.url)).size === nodes.length,
      '请配置互不重复的执行节点',
    )
    check(/^sha256:[0-9a-f]{64}$/.test(image), '远程执行需要固定工作镜像的完整 SHA256')
    this.mode = mode
    this.image = image
    this.nodes = nodes
  }
  info(): SandboxInfo {
    return {
      mode: this.mode,
      limit: this.limit,
      active: this.active,
      online: this.good.size > 0,
      cleanup: this.pending,
      workers: { total: this.nodes.length, online: this.good.size },
      problem: this.good.size ? undefined : unavailable,
    }
  }
  async health() {
    await Promise.all(
      this.nodes.map(async (n) => {
        try {
          const r = await workerCall(n, '/ping', 'health', undefined, undefined, 22000)
          check(r.protocol === 1 && r.name === n.name && r.info.online && !r.draining)
          this.good.add(n.name)
        } catch {
          this.good.delete(n.name)
        }
      }),
    )
    check(this.good.size, unavailable, 503)
  }
  async restore(store: Store) {
    await this.health().catch(() => {})
    const rows = store.pendingCleanup().filter((r) => r.isolation?.remote?.length)
    this.pending = rows.length
    if (!rows.length) return
    // Rotate the window so an offline node cannot starve later receipts.
    const offset = this.cleanupCursor % rows.length
    const batch = Array.from(
      { length: Math.min(64, rows.length) },
      (_, i) => rows[(offset + i) % rows.length],
    )
    const until = Date.now() + 8000
    const refs = batch.flatMap((run) => run.isolation!.remote!).filter((r) => !r.closed)
    await Promise.all(
      this.nodes.map(async (node) => {
        for (const ref of refs) {
          if (ref.node !== node.name) continue
          if (Date.now() >= until) break
          await cancel({ node, ref })
        }
      }),
    )
    this.cleanupCursor = (offset + (Date.now() >= until ? 1 : batch.length)) % rows.length
    if (refs.some((r) => r.closed)) {
      store.confirmCleanup(batch, new Set())
      this.pending -= batch.filter((run) => run.isolation!.remote!.every((r) => r.closed)).length
      await store.control?.flush()
    }
  }
  async start(
    run: Run,
    signal: AbortSignal,
    gateway: Generate,
    reservation?: Reservation,
    persist?: () => Promise<void>,
    profile: Environment = standardEnvironment,
  ): Promise<ExecutionLease> {
    signal.throwIfAborted()
    check(
      profile.sandbox && profile.enabled && (!profile.image || profile.image === this.image),
      '执行环境已变更，请重新检查',
      409,
    )
    const slots = reservation ?? this.reserve(1)
    check(this.grants.has(slots) && slots.busy < slots.size, incompatible)
    slots.busy++
    this.active++
    const owner = slots.ownership
    const started = Date.now(),
      runId = run.id || uid(),
      job = run.job || runId
    const provider = profile.sandbox === 'default' ? this.mode : profile.sandbox
    const links: Receipt[] = []
    const audit: IsolationRecord = (run.isolation = {
      engine: profile.engine,
      image: this.image,
      provider,
      environment: profile.name,
      revision: profile.revision,
      state: 'creating',
      remote: links,
    })
    const order = this.cursor++ % this.nodes.length
    const candidates = [...this.nodes.slice(order), ...this.nodes.slice(0, order)].sort(
      (a, b) => Number(this.good.has(b.name)) - Number(this.good.has(a.name)),
    )
    const history: { command: Command; frame: Frame }[] = []
    let live: Link | undefined, closing: Promise<boolean> | undefined
    const verify = () => {
      signal.throwIfAborted()
      check(!closing, '独立执行节点已关闭', 409)
      owner?.verify()
    }
    const close = () =>
      (closing ??= (async () => {
        try {
          const ok = live ? await cancel(live) : false
          const pending = links.some((l) => !l.closed)
          audit.state = pending ? 'cleanup-pending' : ok ? 'released' : 'failed'
          if (pending) this.pending++
          // A fenced former node has no business authority. Keep its receipt
          // pending even when the replacement completed and recycled cleanly.
          return ok
        } finally {
          history.length = 0
          audit.ms = Date.now() - started
          this.active--
          slots.busy--
          if (!reservation) slots.release()
        }
      })())
    const deliver = async (link: Link, command: Command, expected?: Frame) => {
      const frame = await exchange(link, command, signal, verify)
      verify()
      if (expected) check(JSON.stringify(expected) === JSON.stringify(frame), incompatible, 502)
      const { node, ref } = link
      ref.cursor++
      if (persist) {
        // The callback saves the Run with its cursor and crosses the PG commit
        // barrier before the keyed worker receipt may be discarded.
        await persist()
        verify()
        await workerCall(node, pathOf(ref) + '/ack', ref.scope, { seq: ref.cursor }, signal, 2000).catch(
          () => {},
        )
      }
      verify()
      return frame
    }
    const open = async () => {
      while (candidates.length) {
        verify()
        if (links.length && owner) await owner.transfer(runId)
        const node = candidates.shift()!
        const spec: RunSpec = {
          id: uid(),
          engine: profile.engine,
          steps: profile.steps,
          sandbox: provider,
          image: this.image,
          owner: owner?.owner || uid(),
          epoch: owner?.epoch ?? links.length + 1,
          attempt: owner?.attempt || 1,
          job,
          run: runId,
        }
        const ref: Receipt = {
          node: node.name,
          id: spec.id,
          scope: mac(node, 'spec', JSON.stringify(spec)),
          cursor: 0,
          opened: false,
        }
        links.push(ref)
        audit.receipt = digest(ref.id).slice(0, 24)
        const link = (live = { node, ref })
        await persist?.()
        verify()
        try {
          let opened
          try {
            opened = await workerCall(node, '/runs', ref.scope, spec, signal, 48000)
          } catch (e) {
            if (!(e instanceof NodeUnavailable) || e.status !== 503) throw e
            verify()
            opened = await workerCall(node, '/runs', ref.scope, spec, signal, 16000)
          }
          ref.opened = true
          verify()
          check(
            opened.policyChecked === true &&
              opened.provider === provider &&
              opened.image === this.image &&
              /^[0-9a-f]{16}$/.test(opened.worker) &&
              /^[0-9a-f]{24}$/.test(opened.receipt),
            incompatible,
            503,
          )
          negotiate(opened.ready, profile, audit)
          audit.worker = opened.worker
          audit.receipt = opened.receipt
          audit.policyChecked = true
          audit.state = 'active'
          this.good.add(node.name)
          // Rebuild only the guest SDK transcript. Never call the model, a
          // business service, plan.next, or the job dispatcher during replay.
          for (const { command, frame } of history) await deliver(link, command, frame)
          return link
        } catch (e) {
          if (!(e instanceof NodeUnavailable)) throw e
          this.good.delete(node.name)
          if (candidates.length) await cancel(link)
        }
      }
      throw new NodeUnavailable()
    }
    try {
      await open()
      const pipe: RuntimeChannel = {
        stopped: signal,
        receive: async (_types, _timeout, f) => {
          const command = required(f)
          for (;;) {
            const link = required(live)
            try {
              const frame = await deliver(link, command)
              history.push({ command, frame })
              return frame
            } catch (e) {
              if (!(e instanceof NodeUnavailable) || !candidates.length) throw e
              this.good.delete(link.node.name)
              await cancel(link)
              await open()
            }
          }
        },
      }
      return { generate: connectHarness(pipe, gateway, audit, profile, () => !!closing), close }
    } catch (e) {
      await close()
      signal.throwIfAborted()
      throw e
    }
  }
  async shutdown() {}
}
export function remoteFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const mode = env.MIRA_SANDBOX || 'opensandbox'
  check(mode === 'opensandbox' || mode === 'docker', '远程执行需要指定隔离方式')
  let nodes
  try {
    nodes = JSON.parse(env.MIRA_WORKERS || '')
  } catch {
    throw new AppError('请检查执行节点列表配置')
  }
  check(Array.isArray(nodes) && nodes.every((n) => n && typeof n === 'object'), '请检查执行节点列表配置')
  return new RemoteRunner(
    nodes.map((n) => target(n.name, n.key, n.url)),
    mode,
    env.MIRA_WORKER_IMAGE || '',
    Number(env.MIRA_SANDBOX_LIMIT || 6),
  )
}
