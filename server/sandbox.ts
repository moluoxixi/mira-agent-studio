import { Leases } from './leases.ts'
import type { Store } from './store.ts'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import type { IsolationRecord, Run, SandboxMode } from '../shared/types.ts'
import type { SandboxInfo } from '../shared/web.ts'
import { AppError, check, digest, uid } from './core.ts'
import type { Generate } from './models.ts'

const file = promisify(execFile)
const budget = 512 * 1024 * 1024
const binary = ['python', '-IBu', '/opt/mira/worker.py']
const failure = '运行隔离检查未通过，任务已停止。请在平台管理中检查执行环境。'
const noDocker = '隔离服务不可用，请确认 Docker 已启动、执行镜像已准备好，然后重试。'
type Mode = Exclude<SandboxMode, 'text'>
export type SandboxOptions = {
  mode: Mode
  directory: string
  image: string
  host: string
  config: string
  limit: number
  controller?: (op: 'start' | 'release' | 'ping', nonce: string) => Promise<string>
  shutdown?: () => Promise<void>
}
export type Reservation = { size: number; busy: number; release: () => void }
export type ExecutionLease = {
  generate: Generate
  close: () => Promise<boolean>
}

export function dockerEnv(host: string, config: string): NodeJS.ProcessEnv {
  check(host.startsWith('unix:///') && !/[\n\r]/.test(host), '执行器仅支持本机 Docker Unix 套接字')
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    DOCKER_HOST: host,
    DOCKER_CONFIG: config,
    LANG: 'C.UTF-8',
  }
}
async function docker(opts: SandboxOptions, args: string[], timeout = 15000) {
  try {
    const result = await file('docker', args, {
      env: dockerEnv(opts.host, opts.config),
      timeout,
      maxBuffer: 256 * 1024,
    })
    return result.stdout.trim()
  } catch {
    throw new AppError(noDocker, 503)
  }
}
function assertPolicy(c: any, image: string) {
  const h = c?.HostConfig,
    n = c?.NetworkSettings
  check(
    c?.State?.Running &&
      c.Image === image &&
      c.Config.User === '65532:65532' &&
      h.NetworkMode === 'none' &&
      Object.keys(n.Networks || {}).every((v) => v === 'none') &&
      Object.values(n.Ports || {}).every((p: any) => !p?.length) &&
      !h.Privileged &&
      !h.CapAdd?.length &&
      h.CapDrop?.includes('ALL') &&
      h.SecurityOpt?.some((v: string) => /^no-new-privileges(?:=true)?$/.test(v)) &&
      !h.Binds?.length &&
      !h.Devices?.length &&
      !h.DeviceRequests?.length &&
      !h.PidMode &&
      !['host', 'shareable'].includes(h.IpcMode) &&
      !h.UsernsMode &&
      !h.UTSMode &&
      h.Memory === budget &&
      h.NanoCpus === 1e9 &&
      h.PidsLimit === 64 &&
      c.Mounts?.every((m: any) => m.Type === 'tmpfs' && m.Destination === '/tmp') &&
      h.ReadonlyRootfs &&
      h.AutoRemove &&
      h.MemorySwap === budget &&
      h.Tmpfs?.['/tmp']?.includes('size=64m'),
    failure,
    503,
  )
  check(typeof c.Id === 'string' && /^[a-f0-9]{64}$/.test(c.Id), failure, 503)
}

// The lifecycle server never receives prompts or credentials for model and business services.
// Only the local Docker transport can enter this specific offline worker.
async function allocate(opts: SandboxOptions, nonce: string) {
  const entry = ['/bin/sleep', '155']
  if (opts.mode === 'docker') {
    const name = 'mira-run-' + nonce
    const id = await docker(opts, [
      'create',
      '--rm',
      '--pull=never',
      '--name',
      name,
      '--network=none',
      '--user=65532:65532',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--memory=512m',
      '--memory-swap=512m',
      '--cpus=1',
      '--pids-limit=64',
      '--read-only',
      '--tmpfs',
      '/tmp:rw,nosuid,nodev,size=64m,exec',
      '--label',
      'mira-lease=' + nonce,
      opts.image,
      ...entry,
    ])
    check(/^[a-f0-9]{64}$/.test(id), failure, 503)
    const cleanup = async () => {
      await docker(opts, ['rm', '-f', id])
    }
    try {
      await docker(opts, ['start', id])
      return { ref: id, cleanup }
    } catch (e) {
      await cleanup().catch(() => {})
      throw e
    }
  }
  check(opts.controller, noDocker, 503)
  const ref = await opts.controller('start', nonce)
  check(/^sandbox-[a-f0-9-]{36}$/.test(ref), failure, 503)
  return {
    ref,
    cleanup: async () => {
      await opts.controller!('release', nonce)
    },
  }
}

// A tiny, bounded protocol. Only three frames may arrive, in order. The guest can
// request the authorized turn once and cannot choose a URL, credential or capability.
function channel(proc: ChildProcessWithoutNullStreams, signal: AbortSignal) {
  const killed = new AbortController()
  const stopped = AbortSignal.any([signal, killed.signal])
  let remain = '',
    frames = 0
  type Frame = Record<string, unknown>
  let waiting: ((msg: Frame) => void) | undefined
  const broken = () => killed.abort(new AppError('独立执行器已中断，请检查沙箱与镜像版本', 503))
  proc.on('error', broken)
  proc.stdin.on('error', broken)
  proc.stderr.resume()
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (s: string) => {
    if (stopped.aborted) return
    remain += s
    if (remain.length > 1048576) return broken()
    let nl
    while ((nl = remain.indexOf('\n')) >= 0) {
      const line = remain.slice(0, nl)
      remain = remain.slice(nl + 1)
      try {
        const msg = JSON.parse(line)
        if (!waiting || !msg || ++frames > 3 || msg.type === 'error') return broken()
        waiting(msg)
      } catch {
        broken()
        return
      }
    }
  })
  proc.on('close', () => {
    if (frames !== 3) broken()
  })
  const write = (s: string) => {
    stopped.throwIfAborted()
    check(
      proc.stdin.writable && proc.stdin.writableLength < 1048576 && Buffer.byteLength(s) < 1048576,
      '隔离运行输入过长或通道不可用',
    )
    proc.stdin.write(s + '\n')
  }
  function receive(type: string, timeout: number, send?: string) {
    const stop = AbortSignal.any([stopped, AbortSignal.timeout(timeout)])
    stop.throwIfAborted()
    return new Promise<Frame>((resolve, reject) => {
      const abort = () => {
        waiting = undefined
        reject(stopped.aborted ? stopped.reason : new AppError('等待隔离执行器超时', 504))
      }
      stop.addEventListener('abort', abort, { once: true })
      waiting = (msg) => {
        waiting = undefined
        stop.removeEventListener('abort', abort)
        if (msg.type !== type) reject(new AppError(failure, 503))
        else resolve(msg)
      }
      if (send !== undefined) write(send)
    })
  }
  return { receive, write, stopped }
}

export class Sandboxes {
  private options: SandboxOptions
  private leases: Leases
  private active = 0
  private reserved = 0
  private grants = new Set<Reservation>()
  // The parent holds its own container during delegation. Reserve room for its
  // deepest local child up front. Sibling calls run sequentially and reuse the slots.
  available(size: number) {
    check(
      Number.isInteger(size) && size > 0 && size <= this.options.limit,
      '协作层数超出独立工作区上限，请调整协作关系或并发配置',
      409,
    )
    return this.reserved + size <= this.options.limit
  }
  reserve(size: number) {
    check(this.available(size), '独立运行环境已满，请稍后再试', 429)
    const grant: Reservation = {
      size,
      busy: 0,
      release: () => {
        check(grant.busy === 0, '工作区尚未释放', 503)
        if (this.grants.delete(grant)) this.reserved -= size
      },
    }
    this.grants.add(grant)
    this.reserved += size
    return grant
  }
  private problem = ''
  constructor(opts: SandboxOptions) {
    check(
      ['opensandbox', 'docker'].includes(opts.mode) &&
        /^sha256:[0-9a-f]{64}$/.test(opts.image) &&
        Number.isInteger(opts.limit) &&
        opts.limit >= 1 &&
        opts.limit <= 16,
      '隔离服务配置不正确',
    )
    dockerEnv(opts.host, opts.config)
    this.options = opts
    this.leases = new Leases(opts.directory, (args) => docker(opts, args))
  }
  info(): SandboxInfo {
    return {
      mode: this.options.mode,
      cleanup: this.leases.count(),
      active: this.active,
      limit: this.options.limit,
      online: !this.problem,
      problem: this.problem || undefined,
    }
  }
  async restore(store: Store) {
    const rows = store.pendingCleanup()
    if (!rows.length && !this.leases.count()) return
    try {
      const pending = await this.leases.reconcile(rows.length > 0)
      store.confirmCleanup(rows, pending)
      if (store.control) await store.control.flush()
    } catch {
      this.problem = '无法核对旧工作区，请检查 Docker 和存储连接'
    }
  }
  async health() {
    try {
      const image = await docker(this.options, [
        'image',
        'inspect',
        this.options.image,
        '--format',
        '{{.Id}}',
      ])
      check(image === this.options.image, noDocker, 503)
      if (this.options.mode === 'opensandbox') {
        check(this.options.controller, noDocker, 503)
        await this.options.controller('ping', uid())
      }
      this.problem = ''
    } catch {
      this.problem = noDocker
      throw new AppError(noDocker, 503)
    }
  }
  async start(
    run: Run,
    signal: AbortSignal,
    gateway: Generate,
    reservation?: Reservation,
    persist?: () => Promise<void>,
  ): Promise<ExecutionLease> {
    signal.throwIfAborted()
    const opts = this.options
    const slots = reservation || this.reserve(1)
    check(this.grants.has(slots) && slots.busy < slots.size, failure, 503)
    slots.busy++
    this.active++
    const started = Date.now()
    const audit: IsolationRecord = { provider: opts.mode, state: 'creating' }
    run.isolation = audit
    let proc: ChildProcessWithoutNullStreams | undefined
    let lease: Awaited<ReturnType<typeof allocate>> | undefined
    let id = ''
    let issued: ReturnType<Leases['issue']> | undefined
    let closing: Promise<boolean> | undefined
    const close = () =>
      (closing ??= (async () => {
        proc?.stdin.destroy()
        proc?.kill('SIGTERM')
        try {
          if (!issued) {
            audit.state = 'failed'
            return true
          }
          if (lease) {
            for (let i = 0; i < 2; i++) {
              try {
                await lease.cleanup()
                break
              } catch {
                await delay(100)
              }
            }
          } else if (opts.controller) {
            // The response may have timed out after the controller created a lease.
            await opts.controller('release', issued.nonce).catch(() => {})
          }
          if (await this.leases.finish(issued.nonce)) {
            audit.state = lease ? 'released' : 'failed'
            return true
          }
          audit.state = 'cleanup-pending'
          this.problem = '执行器回收待确认，请检查 Docker 服务'
          return false
        } finally {
          audit.ms = Date.now() - started
          this.active--
          slots.busy--
          if (!reservation) slots.release()
        }
      })())
    try {
      // OpenSandbox label values must start and end with an alphanumeric character.
      issued = this.leases.issue(opts.image)
      const { nonce, receipt } = issued
      audit.receipt = receipt
      if (persist) await persist()
      signal.throwIfAborted()
      lease = await allocate(opts, nonce)
      signal.throwIfAborted()
      const c = JSON.parse(await docker(opts, ['inspect', '--type=container', lease.ref]))[0]
      assertPolicy(c, opts.image)
      check(c.Config.Labels?.['mira-lease'] === nonce, failure, 503)
      id = c.Id
      audit.worker = digest(id).slice(0, 16)
      proc = spawn('docker', ['exec', '-i', '--user', '65532:65532', id, ...binary], {
        env: dockerEnv(opts.host, opts.config),
        stdio: 'pipe',
      })
      const pipe = channel(proc, signal)
      const ready = await pipe.receive('ready', 20000)
      check(
        ready.uid === 65532 &&
          ready.network === 'none' &&
          ready.cpu === 1 &&
          ready.pids === 64 &&
          ready.memory === budget,
        failure,
        503,
      )
      audit.policyChecked = true
      audit.state = 'active'
      this.problem = ''
      let used = false
      const generate: Generate = async (g) => {
        check(!used && !closing, failure, 503)
        used = true
        const payload = JSON.stringify({ system: g.system, text: g.text, history: g.history })
        const grant = await pipe.receive('generate', 15000, payload)
        check(grant.digest === digest(payload), failure, 503)
        const output = await gateway({ ...g, signal: AbortSignal.any([pipe.stopped, g.signal]) })
        // The UI already receives each authorized provider delta directly. Send
        // the exact final text through DSH and verify its terminal event as well.
        pipe.write(JSON.stringify({ type: 'delta', text: output.text }))
        const done = await pipe.receive(
          'done',
          12000,
          JSON.stringify({ type: 'finish', tokens: output.tokens }),
        )
        check(
          typeof done.text === 'string' && done.text.trim() === output.text.trim(),
          '执行结果校验失败，已停止本次运行',
          502,
        )
        audit.harnessCompleted = true
        return output
      }
      return { generate, close }
    } catch (e) {
      await close()
      if (signal.aborted) throw signal.reason
      this.problem = e instanceof AppError ? e.message : noDocker
      throw new AppError(this.problem, 503)
    }
  }
  private probing = false
  async probe() {
    check(!this.probing, '自检正在进行，请稍后再试', 429)
    this.probing = true
    try {
      const run = {} as Run
      await this.health()
      const signal = AbortSignal.timeout(45000)
      const challenge = uid()
      const lease = await this.start(run, signal, async () => ({ text: challenge, tokens: 1 }))
      try {
        const answer = await lease.generate({
          model: { provider: 'local', name: 'selfcheck', id: 'probe', ready: true, context: 1024 },
          text: challenge,
          history: [],
          system: '仅测试隔离通道',
          signal,
          emit: () => {},
        })
        check(answer.text === challenge, failure, 503)
      } finally {
        check(await lease.close(), '执行器回收失败，请检查 Docker 服务', 503)
      }
      const record = run.isolation
      check(record?.policyChecked && record.harnessCompleted && record.state === 'released', failure, 503)
      return record
    } finally {
      this.probing = false
    }
  }
  async shutdown() {
    await this.options.shutdown?.()
  }
}
