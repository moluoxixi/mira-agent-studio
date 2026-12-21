import { WarmPool, type WarmOptions } from './warm-pool.ts'
import { negotiate, type OpenChannel } from './runtime-protocol.ts'
import { channel, connectHarness, type HarnessGenerate } from './harness.ts'
import { runtimeVersion, standardEnvironment } from '@mira/domain/execution'
import type { Harness, Environment, SandboxMode } from '@mira/contracts/execution'
import { Leases } from './leases.ts'
import type { CleanupJournal, ExecutionOwner, Generate } from './ports.ts'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import type { IsolationRecord, Run } from '@mira/domain/types'
import type { SandboxInfo } from '@mira/contracts/platform'
import { AppError, check, digest, uid } from './guards.ts'

const file = promisify(execFile)
const budget = 512 * 1024 * 1024
const binary = ['python', '-IBu', '/opt/mira/worker.py']
const failure = '运行隔离检查未通过，任务已停止。请在平台管理中检查执行环境。'
const noDocker = '隔离服务不可用，请确认 Docker 已启动、执行镜像已准备好，然后重试。'
// A failed start can be saved in a shared job, including when the initiator is an operator.
// Only an explicit diagnostic probe should receive the underlying service error.
class WorkspaceStartError extends AppError {
  diagnostic: string
  constructor(diagnostic: string, status = 503) {
    super('无法启动独立工作区，请联系部署管理员检查运行环境后重试。', status)
    this.diagnostic = diagnostic
  }
}
type Mode = Exclude<SandboxMode, 'text'>
export type SandboxOptions = {
  mode: Mode
  directory: string
  image: string
  host: string
  config: string
  limit: number
  warm?: WarmOptions
  controller?: (op: 'start' | 'warm' | 'release' | 'ping', nonce: string) => Promise<string>
  shutdown?: () => Promise<void>
}
export type Reservation = {
  ownership?: ExecutionOwner
  size: number
  busy: number
  release: () => void
}
export type ExecutionLease = {
  generate: HarnessGenerate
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

export const offlineContainerArgs = Object.freeze([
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
])

// The lifecycle server never receives prompts or credentials for model and business services.
// Only the local Docker transport can enter this specific offline worker.
async function allocate(opts: SandboxOptions, nonce: string, warm = false) {
  const entry = ['/bin/sleep', warm ? '255' : '155']
  if (opts.mode === 'docker') {
    const name = 'mira-run-' + nonce
    const id = await docker(opts, [
      'create',
      '--rm',
      '--pull=never',
      '--name',
      name,
      ...offlineContainerArgs,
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
  const ref = await opts.controller(warm ? 'warm' : 'start', nonce)
  check(/^sandbox-[a-f0-9-]{36}$/.test(ref), failure, 503)
  return {
    ref,
    cleanup: async () => {
      await opts.controller!('release', nonce)
    },
  }
}

export type Runner = Pick<
  Sandboxes,
  'info' | 'health' | 'probe' | 'restore' | 'available' | 'reserve' | 'start' | 'shutdown'
>

export abstract class RunnerBase {
  readonly limit: number
  constructor(limit: number) {
    check(Number.isInteger(limit) && limit >= 1 && limit <= 64, '独立工作区容量配置不正确')
    this.limit = limit
  }
  abstract health(): Promise<void>
  abstract start(
    run: Run,
    signal: AbortSignal,
    gateway: Generate,
    reservation?: Reservation,
    persist?: () => Promise<void>,
    profile?: Environment,
  ): Promise<ExecutionLease>
  private reserved = 0
  protected grants = new Set<Reservation>()
  // The parent holds its own container during delegation. Reserve room for its
  // deepest local child up front. Sibling calls run sequentially and reuse the slots.
  available(size: number) {
    check(
      Number.isInteger(size) && size > 0 && size <= this.limit,
      '协作层数超出独立工作区上限，请调整协作关系或并发配置',
      409,
    )
    return this.reserved + size <= this.limit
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
  private probing = false
  async probe(engine: Harness = 'dsh', sandbox: Environment['sandbox'] = 'default') {
    check(!this.probing, '自检正在进行，请稍后再试', 429)
    this.probing = true
    try {
      const run = {} as Run
      await this.health()
      const signal = AbortSignal.timeout(45000)
      const challenge = uid()
      const lease = await this.start(
        run,
        signal,
        async () => ({ text: challenge, tokens: 1 }),
        undefined,
        undefined,
        { ...standardEnvironment, engine, sandbox },
      )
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
    } catch (error) {
      if (error instanceof WorkspaceStartError) throw new AppError(error.diagnostic, error.status)
      throw error
    } finally {
      this.probing = false
    }
  }
}

type Clean = { issued: ReturnType<Leases['issue']>; lease: Awaited<ReturnType<typeof allocate>> }
async function inspectLease(opts: SandboxOptions, lease: Clean['lease'], nonce: string) {
  const c = JSON.parse(await docker(opts, ['inspect', '--type=container', lease.ref]))[0]
  assertPolicy(c, opts.image)
  check(c.Config.Labels?.['mira-lease'] === nonce, failure, 503)
  return c.Id as string
}
export class Sandboxes extends RunnerBase {
  private warm?: WarmPool<Clean>
  private draining = false
  private options: SandboxOptions
  private leases: Leases
  private active = 0
  private problem = ''
  constructor(opts: SandboxOptions) {
    super(opts.limit)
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
    if (opts.warm) {
      this.warm = new WarmPool<Clean>({
        ...opts.warm,
        directory: opts.directory,
        limit: opts.limit,
        active: () => this.active,
        idleMs: opts.mode === 'docker' ? 90000 : 20000,
        create: async () => {
          const issued = this.leases.issue(opts.image)
          let lease: Clean['lease'] | undefined
          try {
            lease = await allocate(opts, issued.nonce, true)
            await inspectLease(opts, lease, issued.nonce)
            return { lease, issued }
          } catch (e) {
            if (lease) await lease.cleanup().catch(() => {})
            else await opts.controller?.('release', issued.nonce).catch(() => {})
            await this.leases.finish(issued.nonce)
            throw e
          }
        },
        healthy: async ({ lease, issued }) => !!(await inspectLease(opts, lease, issued.nonce)),
        release: async ({ lease, issued }) => {
          await lease.cleanup().catch(() => {})
          if (!(await this.leases.finish(issued.nonce))) this.problem = '预热工作区回收待确认，请检查隔离服务'
        },
      })
    }
  }
  info(): SandboxInfo {
    return {
      mode: this.options.mode,
      ...(this.warm ? { warm: this.warm.info() } : {}),
      cleanup: this.leases.count(),
      active: this.active,
      limit: this.options.limit,
      online: !this.problem,
      problem: this.problem || undefined,
    }
  }
  async cleanupOld() {
    if (!this.leases.count()) return true
    await this.leases.reconcile(false)
    return this.leases.count() === 0
  }
  async restore(store: CleanupJournal) {
    const rows = store.pendingCleanup().filter((r) => !r.isolation?.remote?.length)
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
    profile: Environment = standardEnvironment,
  ): Promise<ExecutionLease> {
    const { pipe, close } = await this.open(run, signal, reservation, persist, profile)
    const generate = connectHarness(
      pipe,
      gateway,
      run.isolation!,
      profile,
      () => run.isolation?.state !== 'active',
    )
    return { generate, close }
  }
  async open(
    run: Run,
    signal: AbortSignal,
    reservation?: Reservation,
    persist?: () => Promise<void>,
    profile: Environment = standardEnvironment,
  ): Promise<OpenChannel> {
    signal.throwIfAborted()
    check(!this.draining, '执行节点正在排空，请稍后再试', 503)
    check(profile.sandbox, '运行环境缺少沙箱配置，请重新验证', 409)
    const opts = profile.sandbox === 'default' ? this.options : { ...this.options, mode: profile.sandbox }
    check(
      profile.enabled &&
        Object.hasOwn(runtimeVersion, profile.engine) &&
        (!profile.image || profile.image === opts.image),
      '运行环境已停用或镜像已变更，请重新检查',
      409,
    )
    if (opts.mode !== 'docker' && !opts.controller)
      throw new WorkspaceStartError('此部署未安装 OpenSandbox 控制器', 409)
    const slots = reservation || this.reserve(1)
    check(this.grants.has(slots) && slots.busy < slots.size, failure, 503)
    slots.busy++
    this.active++
    const started = Date.now()
    const audit: IsolationRecord = {
      provider: opts.mode,
      engine: profile.engine,
      environment: profile.name,
      revision: profile.revision,
      image: opts.image,
      state: 'creating',
    }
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
          void this.warm?.refresh()
          slots.busy--
          if (!reservation) slots.release()
        }
      })())
    try {
      // OpenSandbox label values must start and end with an alphanumeric character.
      const clean = await this.warm?.take(opts.mode === this.options.mode)
      issued = clean?.issued ?? this.leases.issue(opts.image)
      lease = clean?.lease
      if (clean) audit.prewarmed = true
      const { nonce, receipt } = issued
      audit.receipt = receipt
      if (persist) await persist()
      signal.throwIfAborted()
      lease ??= await allocate(opts, nonce)
      signal.throwIfAborted()
      id = await inspectLease(opts, lease, nonce)
      void this.warm?.refresh()
      audit.worker = digest(id).slice(0, 16)
      proc = spawn('docker', ['exec', '-i', '--user', '65532:65532', id, ...binary, profile.engine], {
        env: dockerEnv(opts.host, opts.config),
        stdio: 'pipe',
      })
      const pipe = channel(proc, signal)
      const ready = await pipe.receive(['ready'], 20000)
      negotiate(ready, profile, audit)
      audit.policyChecked = true
      audit.state = 'active'
      this.problem = ''
      return { pipe, ready, close }
    } catch (e) {
      await close()
      if (signal.aborted) throw signal.reason
      this.problem = e instanceof AppError ? e.message : noDocker
      throw new WorkspaceStartError(this.problem)
    }
  }
  async shutdown() {
    this.draining = true
    await this.warm?.drain()
    await this.options.shutdown?.()
  }
}
