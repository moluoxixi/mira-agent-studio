import { closeInOrder } from '@mira/runner/shutdown'
import { createServer, type IncomingMessage } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { AppError, allow, check, required } from '@mira/runner/guards'
import { standardEnvironment } from '@mira/domain/execution'
import type { Run } from '@mira/domain/types'
import type { Sandboxes } from '@mira/runner/sandbox'
import { maxFrame, validateCommand, type OpenChannel } from '@mira/runner/runtime-protocol'
import { WorkerLog } from '../journal/worker-log.ts'
import {
  evidence,
  mac,
  validateSpec,
  verifySignature,
  type RunSpec,
  type WorkerIdentity,
} from '@mira/runner/worker-wire'

type Slot = {
  run: Run
  spec: RunSpec
  ctl: AbortController
  opening: Promise<OpenChannel>
  timer: ReturnType<typeof setTimeout>
  closing?: Promise<boolean>
  inflight?: { input: string; promise: Promise<void> }
}
type Pool = Pick<Sandboxes, 'info' | 'health' | 'open' | 'shutdown' | 'cleanupOld'>
async function body(req: IncomingMessage) {
  check(req.headers['content-type'] === 'application/json' && !req.headers['content-encoding'])
  const blocks: Buffer[] = []
  let bytes = 0
  for await (const b of req) {
    bytes += b.length
    check(bytes < maxFrame + 256, '请求过长', 413)
    blocks.push(b)
  }
  return Buffer.concat(blocks).toString()
}

export function createWorkerService(dir: string, node: WorkerIdentity, pool: Pool) {
  const ledger = new WorkerLog(dir)
  const active = new Map<string, Slot>()
  let draining = false
  function release(slot: Slot) {
    return (slot.closing ??= (async () => {
      slot.ctl.abort()
      clearTimeout(slot.timer)
      const opened = await slot.opening.catch(() => undefined)
      const ok = opened
        ? await opened.close().catch(() => false)
        : slot.run.isolation?.state !== 'cleanup-pending'
      await slot.inflight?.promise.catch(() => {})
      active.delete(slot.spec.id)
      ledger.state(slot.spec.id, ok ? 'released' : 'pending')
      return ok
    })())
  }
  async function start(spec: RunSpec, scope: string) {
    validateSpec(spec)
    allow(scope === mac(node, 'spec', JSON.stringify(spec)))
    const { id, steps, engine, sandbox, image } = spec
    const prior = ledger.find(id, scope)
    if (!prior) {
      check(!draining, '执行节点已停止接单', 503)
      check(active.size < pool.info().limit, '执行节点已满', 429)
      const run = { id: spec.run } as Run
      const ctl = new AbortController()
      ledger.start(id, scope, Date.now() + 150000)
      const opening = pool.open(run, ctl.signal, undefined, undefined, {
        ...standardEnvironment,
        steps,
        engine,
        sandbox,
        image,
      })
      const slot: Slot = {
        spec,
        run,
        ctl,
        opening,
        timer: setTimeout(() => void release(slot).catch(() => {}), 150000),
      }
      active.set(id, slot)
      opening
        .then(() => ledger.state(id, 'active'))
        .catch(() => release(slot))
        .catch(() => {})
    }
    const slot = required(active.get(id), '执行实例已结束，请核对原回执')
    const { ready } = await slot.opening
    check(!slot.closing, '执行实例已结束', 410)
    const { provider, worker, image: pinned, receipt, policyChecked } = required(slot.run.isolation)
    return { ready, provider, worker, image: pinned, receipt, policyChecked }
  }
  async function action(id: string, scope: string, seq: number, command: unknown) {
    const row = ledger.read(id, scope)
    const slot = required(active.get(id), '执行实例已中断')
    check(!slot.closing && row.state === 'active' && row.expires > Date.now(), '执行实例不可用', 410)
    validateCommand(command, seq, slot.spec.steps)
    const input = mac(node, id + '/' + seq, JSON.stringify(command))
    if (seq <= row.head) {
      const page = ledger.page(id, scope, seq - 1)
      if (seq > page.ack) check(page.events[0]?.input === input, '提交内容与原请求不符', 409)
      return page
    }
    check(seq === row.head + 1, '执行请求次序无效', 409)
    if (slot.inflight) check(slot.inflight.input === input, '请先等待上次请求', 409)
    else {
      const promise = (async () => {
        const { pipe } = await slot.opening
        const turn = command.type === 'turn'
        const frame = await pipe.receive(
          turn ? ['generate'] : ['request', 'done'],
          turn ? 20000 : 18000,
          command,
        )
        slot.ctl.signal.throwIfAborted()
        ledger.record(id, evidence(node, id, seq, command, frame))
      })().finally(() => {
        slot.inflight = undefined
      })
      slot.inflight = { input, promise }
    }
    try {
      await slot.inflight.promise
    } catch (e) {
      await release(slot)
      throw e
    }
    return ledger.page(id, scope, seq - 1)
  }
  async function route(req: IncomingMessage) {
    const { method, url: path } = req
    check(path && (method === 'POST' || method === 'GET') && !req.headers.origin)
    const raw = method === 'GET' ? '' : await body(req)
    const scope = verifySignature(node, method, path, req.headers, raw)
    let request
    try {
      request = raw ? JSON.parse(raw) : {}
    } catch {
      throw new AppError('输入格式错误')
    }
    if (method === 'GET' && path === '/ping') {
      allow(scope === 'health')
      await pool.health()
      return { protocol: 1, name: node.name, draining, info: pool.info() }
    }
    allow(scope !== 'health')
    if (method === 'POST' && path === '/runs') return start(request, scope)
    const parts = path.match(/^\/runs\/([\w-]{12,80})(?:\/(actions|ack|cancel|events\?after=([0-9]{1,2})))?$/)
    check(parts, '请求无效', 404)
    const [, id, op, after] = parts
    if (method === 'POST' && op === 'cancel' && request.unconfirmed === true && !ledger.find(id, scope)) {
      // Cancellation may arrive before the signed start. Fence the id on disk
      // before awaiting cleanup, so even a delayed start cannot open a slot.
      ledger.start(id, scope, Date.now() + 150000)
      ledger.state(id, 'pending')
    }
    const row = ledger.read(id, scope)
    if (method === 'GET') {
      if (!op) return { state: row.state, head: row.head, ack: row.ack, expires: row.expires }
      if (after) return ledger.page(id, scope, Number(after))
    } else {
      if (op === 'actions') return action(id, scope, request.seq, request.command)
      if (op === 'ack') return ledger.ack(id, scope, request.seq)
      if (op === 'cancel') {
        const slot = active.get(id)
        if (slot) return { released: await release(slot) }
        if (row.state !== 'released' && (await pool.cleanupOld())) {
          ledger.state(id, 'released')
          return { released: true }
        }
        return { released: row.state === 'released' }
      }
    }
    throw new AppError('请求无效', 404)
  }
  const http = createServer(
    { maxHeaderSize: 8192, requestTimeout: 10000, headersTimeout: 5000 },
    (req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'no-store')
      void route(req)
        .then((data) => res.end(JSON.stringify(data)))
        .catch((err: unknown) => {
          if (res.headersSent || res.destroyed) {
            res.destroy()
            return
          }
          res.statusCode = err instanceof AppError ? err.status : 503
          res.end('{"error":"执行节点未接受请求"}')
        })
    },
  )
  http.maxConnections = 96
  const sweep = setInterval(() => {
    try {
      ledger.sweep()
    } catch {
      console.error('节点回执清理未完成，请检查存储')
    }
    void pool.cleanupOld().catch(() => {})
  }, 60000)
  sweep.unref()
  let closing: Promise<void> | undefined
  async function drain(grace = 140000) {
    draining = true
    const until = Date.now() + grace
    while (active.size && Date.now() < until) await delay(100)
    clearInterval(sweep)
    const closed = http.listening ? new Promise<void>((done) => http.close(() => done())) : undefined
    await Promise.allSettled([...active.values()].map(release))
    await closed
    await closeInOrder(
      () => pool.shutdown(),
      () => ledger.close(),
    )
  }
  return {
    http,
    drain: (grace?: number) => (closing ??= drain(grace)),
    stopAccepting: () => {
      draining = true
    },
  }
}
