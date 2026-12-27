import { Queue, Worker } from 'bullmq'
import type { RedisOptions } from 'ioredis'
import { AppError, check } from '@mira/runner/guards'
import { storageId } from '../config/storage.ts'

type Ticket = { id: string; attempt: number }
type Consumer = (id: string, attempt: number) => Promise<void>
const offline = () => new AppError('任务队列不可用，请检查 Redis 地址、权限和连接', 503)

// The SQL job is the source of truth. Redis receives only opaque wake-up tickets.
// A missed/repeated ticket can never authorize a job, replay an operation, override
// approval or select its destination. Consumption always resolves the latest SQL row.
export async function connectDispatcher() {
  const host = process.env.MIRA_REDIS_HOST,
    password = process.env.MIRA_REDIS_PASSWORD
  const port = Number(process.env.MIRA_REDIS_PORT || 6379)
  check(
    host && password && Number.isInteger(port) && port > 0 && port <= 65535,
    '请检查 Redis 地址、端口和密码',
  )
  const name = 'mira-' + storageId()
  const local = ['127.0.0.1', 'localhost', '::1'].includes(host)
  // BullMQ loads its ioredis peer at runtime when passed connection options.
  const connection = {
    host,
    password,
    port,
    username: process.env.MIRA_REDIS_USER || undefined,
    retryStrategy: (times: number) => (stopped ? null : Math.min(250 * times, 3000)),
    connectTimeout: 5000,
    tls: local ? undefined : { rejectUnauthorized: true, servername: host },
  } satisfies RedisOptions
  let consume: Consumer | undefined
  let stopped = false,
    healthy = false,
    delivered = 0
  let closing: Promise<void> | undefined
  const pending = new Map<string, number>()
  const publishing = new Set<string>()
  const queue = new Queue<Ticket>(name, {
    connection: { ...connection, maxRetriesPerRequest: 1 },
    streams: { events: { maxLen: 512 } },
  })
  const worker = new Worker<Ticket>(
    name,
    async (job) => {
      const { id, attempt } = job.data
      try {
        if (
          !stopped &&
          consume &&
          job.name === 'run' &&
          /^[\w-]{16}$/.test(id) &&
          Number.isSafeInteger(attempt) &&
          attempt > 0
        ) {
          delivered++
          await consume(id, attempt)
        }
      } finally {
        if (job.id) pending.delete(job.id)
      }
    },
    {
      connection: { ...connection, maxRetriesPerRequest: null },
      autorun: false,
      concurrency: 10,
      drainDelay: 1,
    },
  )
  const down = () => {
    healthy = false
  }
  queue.on('error', down)
  worker.on('error', down)
  const close = () =>
    (closing ??= (async () => {
      stopped = true
      pending.clear()
      if (!healthy) await Promise.allSettled([queue.disconnect(), worker.disconnect()])
      await Promise.allSettled([worker.close(true), queue.close()])
    })())
  const ping = async () => {
    try {
      await queue.getWaitingCount()
      healthy = true
    } catch {
      down()
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.all([queue.waitUntilReady(), worker.waitUntilReady(), queue.getWaitingCount()]),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(offline()), 10000)
      }),
    ])
    healthy = true
  } catch {
    await close()
    throw offline()
  } finally {
    clearTimeout(timer)
  }
  return {
    info: () => ({ online: healthy && !stopped, delivered }),
    ping,
    start(fn: Consumer) {
      check(!consume && !stopped, '任务队列已启动或关闭')
      consume = fn
      void worker.run().catch(down)
    },
    // Only enqueue due rows. Discarding the in-memory throttle on restart is safe.
    offer(id: string, attempt: number) {
      const jobId = id + '-' + attempt
      const now = Date.now()
      for (const [k, expires] of pending) if (expires <= now) pending.delete(k)
      if (stopped || publishing.size >= 32 || publishing.has(jobId) || pending.has(jobId)) return
      pending.set(jobId, now + 4000)
      publishing.add(jobId)
      void queue
        .add('run', { id, attempt }, { jobId, removeOnComplete: true, removeOnFail: true, attempts: 1 })
        .then(
          () => {
            healthy = true
          },
          () => {
            pending.delete(jobId)
            down()
          },
        )
        .finally(() => publishing.delete(jobId))
    },
    close,
  }
}
export type JobDispatcher = Awaited<ReturnType<typeof connectDispatcher>>
