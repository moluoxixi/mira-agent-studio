import type {
  RuntimeCleanup,
  RuntimeCleanupPlan,
  RuntimeGrant,
  RuntimeReclaim,
  RuntimeReclaimPlan,
} from '@mira/contracts/execution'
import { activeFiles, checkpoints, type Checkpoint } from '../runner/checkpoint.ts'
import { rehearsalFast } from '../runner/controller.ts'
import { allow, AppError, check, digest, uid } from '@mira/server/guards'
import { acquireInstance } from '../runner/instance.ts'
import { rehearsal } from '../runner/rehearsal.ts'
import { checkGrant, checkReclaim, runtimeWindow } from '../runner/runtime-wire.ts'
import { evidence } from '../runner/worker-wire.ts'
import { lstatSync, mkdirSync, mkdtempSync, rmdirSync } from 'node:fs'
import { request, type IncomingMessage } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { WorkerLog } from '../journal/worker-log.ts'
import { forgetHost, rehearsalHost } from './rehearsal-host.ts'

type Options = {
  base: string
  headers: Record<string, string>
  directory: string
  vault: string
  compute?: string
  key: string
  jobId?: string
  destroyAfter?: boolean
  cleanup?: RuntimeCleanup
  reclaim?: RuntimeReclaim
}
type Resource = {
  root: string
  providerReceipt: string
  expiresAt: number
  stop: () => Promise<boolean>
  detach?: () => Promise<boolean>
  restore?: (copy: Checkpoint) => Promise<Buffer>
  hydrate?: (entries: ReturnType<typeof activeFiles>) => Promise<void>
  persist?: (copy: Checkpoint, bytes: Buffer) => Promise<void>
}
type Call = <T = Record<string, unknown>>(op: string, data?: object) => Promise<T>
export type LocalAdapter = {
  attach: (
    plan: RuntimeGrant,
    root: string,
    command: Call,
    authorize: () => Promise<boolean>,
    closed?: () => void,
  ) => Promise<Resource | 'unallocated'>
  retire: (plan: RuntimeCleanupPlan, authorize: () => Promise<boolean>, maySend: boolean) => Promise<boolean>
  resolve: (
    plan: RuntimeReclaimPlan,
    authorize: () => Promise<boolean>,
  ) => Promise<
    { providerReceipt: string; terminated: boolean; version: number; expiresAt: number } | undefined
  >
}

function confirmResponse(op: string, status: number, cache: string | null | undefined) {
  const message = '运行操作未确认 ' + op
  check(cache === 'no-store', message + ' (缺少 no-store)', 502)
  check(status >= 200 && status < 300, message + ' (HTTP ' + status + ')', status)
}

function channel(config: Options) {
  const { base, headers } = config
  allow(
    /^http:\/\/127\.0\.0\.1:\d+$/.test(base) &&
      new URL(base).origin === base &&
      /^Bearer [!-~]{32,512}$/.test(headers.Authorization) &&
      /^[a-f0-9]{64}$/.test(config.key),
  )
  const token = headers.Authorization.slice(7)
  const post = async <T = Record<string, unknown>>(op: string, data: object = {}, signal?: AbortSignal) => {
    const url = base + '/api/v1/runtime/' + op
    const auth = {
      Authorization: headers.Authorization,
      'Content-Type': 'application/json',
      ...(headers['X-Mira-Space'] ? { 'X-Mira-Space': headers['X-Mira-Space'] } : {}),
    }
    const body = JSON.stringify(data)
    // Generation can exceed fetch's header timeout. The grant deadline and both leases govern it.
    if (op === 'generate') {
      check(signal)
      const reply = await new Promise<IncomingMessage>((resolve, reject) => {
        request(url, { method: 'POST', agent: false, headers: auth, signal }, resolve)
          .on('error', reject)
          .end(body)
      })
      try {
        confirmResponse(op, reply.statusCode ?? 502, reply.headers['cache-control'])
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of reply) {
          size += chunk.length
          check(size <= 2_097_152, '生成回执过大', 502)
          chunks.push(chunk)
        }
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as T
      } finally {
        reply.destroy()
      }
    }
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: auth,
      body,
    })
    confirmResponse(op, response.status, response.headers.get('cache-control'))
    return (await response.json()) as T
  }
  return { post, token }
}

async function retire(
  post: Call,
  request: RuntimeCleanup,
  adapter: LocalAdapter,
  resume?: RuntimeCleanupPlan,
) {
  const plan = resume ?? (await post<RuntimeCleanupPlan>('cleanup', request))
  const { resourceKey, ownerEpoch, revision } = plan
  check(
    plan.state === 'cleaning' &&
      resourceKey === request.resourceKey &&
      ownerEpoch === request.ownerEpoch &&
      revision === request.expectedRevision + 1 &&
      Number.isSafeInteger(plan.version) &&
      plan.version > 0,
  )
  const data = { resourceKey, ownerEpoch, expectedRevision: revision, cleanupRequest: request.requestId }
  type Confirmation = { state: string; sent: boolean }
  const current = () => post<Confirmation>('status', data)
  const status = await current()
  check(status.state === 'cleaning' && typeof status.sent === 'boolean')
  // Once marked sent, any later process can only ask the independent witness for a terminal receipt.
  if (!status.sent) {
    const marked = await post<Confirmation>('cleanup', { ...data, dispatch: true, requestId: uid() })
    check(marked.state === 'cleaning' && marked.sent === true)
  }
  const authorize = async () => {
    const result = await current()
    return result.state === 'cleaning' && result.sent === true
  }
  check(await adapter.retire(plan, authorize, !status.sent), '资源待核对', 409)
  return post('cleanup', {
    ...data,
    requestId: uid(),
    stop: true,
    terminated: true,
    cleaned: true,
    detached: true,
    providerReceipt: plan.providerReceipt,
  })
}

// A definite delivery refusal after termination must not strand the metered resource.
// Keep the original termination proof. Never retry a provider call or an ambiguous delivery.
async function confirmStopped(command: Call, providerReceipt: string) {
  const receipt = { providerReceipt, stop: true, detached: true, cleaned: true, terminated: true }
  try {
    return await command('release', receipt)
  } catch (error) {
    if (!(error instanceof AppError) || error.status !== 403) throw error
    check((await command('abort')).state === 'releasing')
    const result = await command('release', receipt)
    check(result.state === 'aborted')
    return result
  }
}

// A replacement only reconciles the original allocation. It never starts a guest or replays a turn.
async function reclaim(
  post: Call,
  request: RuntimeReclaim,
  token: string,
  config: Options,
  adapter?: LocalAdapter,
) {
  allow(config.compute)
  const plan = await post<RuntimeReclaimPlan>('reclaim', request)
  checkReclaim(plan, request, token)
  allow(plan.provider === (adapter ? 'aliyun' : 'fast'))
  const { ticket, resourceKey, allocationId, scope } = plan
  const until = Math.min(plan.jobExpiresAt, plan.instanceExpiresAt)
  const status = () => post<{ state: string }>('status', { ticket })
  let { state } = await status()
  if (state === 'released' || state === 'aborted') return { state: state === 'released' ? 'done' : 'aborted' }
  check(state === plan.state || (plan.state === 'pending' && state === 'releasing'))
  const authorize = async () => Date.now() < until && (await status()).state === state && Date.now() < until
  const host = rehearsalHost(config.compute, config.key, plan, false)
  let confirmed = false
  try {
    const resolved = adapter
      ? await adapter.resolve(plan, authorize)
      : { providerReceipt: host.receipt(), terminated: false, version: 0, expiresAt: plan.deadline }
    if (!resolved) return { state: 'pending' }
    const { providerReceipt, version, expiresAt } = resolved
    if (adapter) host.reconcile(providerReceipt)
    if (state === 'pending') {
      const found = await post('observe', { requestId: uid(), ticket, outcome: 'unique', providerReceipt })
      check(found.state === 'releasing')
      state = 'releasing'
    }
    allow(await authorize())
    host.stopOrphan()
    if (adapter) {
      // A provider terminal record alone does not confirm storage cleanup.
      let maySend = false
      if (!resolved.terminated) {
        const permit = await post('release', { ticket, requestId: uid(), dispatch: true })
        check(permit.state === 'releasing' && typeof permit.maySend === 'boolean')
        maySend = permit.maySend
      }
      const intent: RuntimeCleanupPlan = {
        state: 'cleaning',
        resourceKey,
        allocationId,
        scope,
        providerReceipt,
        ownerEpoch: ticket.ownerEpoch,
        revision: request.expectedRevision + 1,
        version,
        expiresAt,
      }
      if (!(await adapter.retire(intent, authorize, maySend))) return { state: 'pending' }
    }
    allow(await authorize())
    const command: Call = <T>(op: string, data = {}) => post<T>(op, { ...data, ticket, requestId: uid() })
    const done = await confirmStopped(command, providerReceipt)
    confirmed = done.state === 'done' || done.state === 'aborted'
    return done
  } finally {
    host.close()
    if (confirmed) forgetHost(config.compute, config.key, plan.ticket)
  }
}

export async function runRuntimeOnce(config: Options, aliyun?: LocalAdapter) {
  const { post, token } = channel(config)
  const { directory, vault, key, jobId, compute } = config
  allow(!aliyun || compute)
  for (const path of [directory, vault, ...(compute ? [compute] : [])]) {
    check(isAbsolute(path))
    const file = lstatSync(path)
    allow(file.isDirectory() && file.uid === process.getuid?.() && !(file.mode & 0o077))
  }
  const guard = acquireInstance(directory)
  const ledger = new WorkerLog(directory)
  try {
    for (const receipt of ledger.interrupted()) {
      try {
        const { state } = await post<{ state: string }>('status', receipt)
        if (['released', 'aborted', 'detached'].includes(state)) {
          if (compute) forgetHost(compute, key, receipt)
          ledger.state(receipt.runId, 'released')
        }
      } catch (error) {
        // The control plane may have handed the leases to a replacement node.
        // Keep this receipt unconfirmed and do not replay the run.
        if (!(error instanceof AppError)) throw error
      }
    }
    if (config.reclaim) {
      allow(compute && jobId === undefined && !config.destroyAfter && !config.cleanup)
      return await reclaim(post, config.reclaim, token, config, aliyun)
    }
    if (config.cleanup) {
      allow(aliyun && jobId === undefined && !config.destroyAfter)
      return await retire(post, config.cleanup, aliyun)
    }
    const provider = aliyun ? 'aliyun' : 'fast'
    if ((aliyun || compute) && jobId === undefined) {
      type Sweep =
        | { state: 'idle' }
        | { state: 'resume'; cleanupRequest: string; plan: RuntimeCleanupPlan }
        | ({ state: 'takeover'; cleanupRequest: string } & Omit<RuntimeReclaim, 'requestId'>)
        | ({ state: 'cleanup' } & Omit<RuntimeCleanup, 'requestId'>)
        | ({ state: 'reclaim' } & Omit<RuntimeReclaim, 'requestId'>)
      const candidate = await post<Sweep>('status', { sweep: true, provider })
      if (candidate.state === 'resume') {
        allow(aliyun)
        const { resourceKey, ownerEpoch, revision } = candidate.plan
        return await retire(
          post,
          {
            requestId: candidate.cleanupRequest,
            resourceKey,
            ownerEpoch,
            expectedRevision: revision - 1,
            reason: 'retire',
          },
          aliyun,
          candidate.plan,
        )
      }
      if (candidate.state !== 'idle') {
        const { resourceKey, ownerEpoch, expectedRevision } = candidate
        const request = { requestId: uid(), resourceKey, ownerEpoch, expectedRevision }
        if (candidate.state === 'reclaim') return await reclaim(post, request, token, config, aliyun)
        if (candidate.state === 'takeover') {
          allow(aliyun)
          const { cleanupRequest } = candidate
          const plan = await post<RuntimeCleanupPlan>('cleanup', {
            ...request,
            cleanupRequest,
            takeover: true,
          })
          return await retire(post, { ...request, requestId: cleanupRequest, reason: 'retire' }, aliyun, plan)
        }
        check(aliyun && candidate.state === 'cleanup')
        return await retire(post, { ...request, reason: candidate.reason }, aliyun)
      }
    }
    const claim = { requestId: uid(), jobId, provider } as const
    const grant = await post<RuntimeGrant | { state: 'idle' }>('claim', claim)
    if (grant.state === 'idle') return { state: 'idle' }
    checkGrant(grant, token)
    allow(grant.provider === provider)
    const { ticket, scope, base } = grant
    const { runId, instanceId } = ticket
    const clock = runtimeWindow(grant)
    const lost = new AbortController()
    const command: Call = async <T>(op: string, data: object = {}) => {
      const payload = { ...data, requestId: uid(), ticket }
      try {
        const signal =
          op === 'generate'
            ? AbortSignal.any([AbortSignal.timeout(clock.remaining()), lost.signal])
            : undefined
        return await post<T>(op, payload, signal)
      } catch (error) {
        // Only retry the idempotent checkpoint transaction after a transport failure.
        // Generation and provider operations must never be repeated here.
        if (op !== 'save') throw error
        if (error instanceof AppError) {
          // An explicit refusal on first delivery leaves no accepted checkpoint to preserve.
          if (error.status >= 400 && error.status < 500) saveStarted = false
          throw error
        }
        return post<T>(op, payload)
      }
    }
    const status = () => post<{ state: string }>('status', { ticket })
    const stop = async (resource: Resource) => {
      if (aliyun) {
        const permit = await command('release', { dispatch: true })
        check(permit.state === 'releasing' && permit.maySend === true, '资源待核对', 409)
      }
      const stopped = await resource.stop()
      if (stopped && !aliyun) host?.closed()
      return stopped
    }
    let renewing: Promise<void> | undefined
    const allowedStates = new Set([
      'creating',
      'allocated',
      'connecting',
      'active',
      'generating',
      'answered',
      'finalizing',
      'saved',
      'releasing',
    ])
    const authorize = async () => {
      if (lost.signal.aborted || !clock.permitted(true)) return false
      const result = await status()
      return !lost.signal.aborted && clock.permitted(true) && allowedStates.has(result.state)
    }
    ledger.start(runId, scope, grant.deadline, instanceId, claim)
    const renew = async () => {
      try {
        clock.update(await command('renew'))
      } catch {
        lost.abort()
      } finally {
        renewing = undefined
      }
    }
    const pulse = setInterval(() => {
      if (!renewing && !lost.signal.aborted) renewing = renew()
    }, 25000)
    pulse.unref()
    let resource: Resource | undefined
    let saveStarted = false
    let host: ReturnType<typeof rehearsalHost> | undefined
    let confirmed = false
    try {
      allow((await authorize()) && clock.permitted(false))
      host = compute ? rehearsalHost(compute, key, grant, true) : undefined
      let reservation: string | undefined
      const prepare = () => (reservation = host ? host.prepare() : mkdtempSync(join(directory, 'guest-')))
      const attached = aliyun
        ? await aliyun.attach(grant, prepare(), command, authorize, host?.closed)
        : await rehearsalFast(grant, prepare)
      if (attached === 'unallocated') {
        clearInterval(pulse)
        await renewing
        allow(!grant.reuse && ticket.ownerEpoch === 1 && (await status()).state === 'creating')
        allow(!lost.signal.aborted && clock.permitted(true))
        check(reservation)
        if (host) host.cancelReservation(reservation)
        else rmdirSync(reservation)
        const result = await command('observe', { outcome: 'unallocated', finalRefusal: true })
        check(result.state === 'aborted')
        confirmed = true
        ledger.state(runId, 'released')
        return result
      }
      resource = attached
      const { root, providerReceipt, expiresAt } = resource
      host?.opened(root, providerReceipt)
      clock.limit(expiresAt)
      if (!grant.reuse) await command('observe', { outcome: 'unique', providerReceipt })
      const store = checkpoints(resource.restore ? join(root, 'vault') : vault, Buffer.from(key, 'hex'))
      if (base && resource.restore) store.receive(scope, base, await resource.restore(base))
      mkdirSync(join(root, 'mnt'), { mode: 0o700 })
      const mount = join(root, 'mnt', 'mira')
      const previous = base ? store.restore(scope, base, mount) : undefined
      if (!previous) store.initialize(mount)
      else
        check(
          previous.engine === grant.engine &&
            previous.threadId === grant.threadId &&
            previous.offset === grant.offset,
          '原会话与恢复记录不匹配',
        )
      if (resource.hydrate) await resource.hydrate(activeFiles(mount))
      const baseVersion = base?.version ?? 0
      const proof = digest(
        [runId, grant.mountId, scope, baseVersion, base?.digest ?? '', ticket.writerEpoch].join('\n'),
      )
      await command('mount', { mountId: grant.mountId, baseVersion, proof, providerReceipt, expiresAt })
      ledger.state(runId, 'active')
      const worker = { name: 'db03', key: digest(token) }
      const remaining = clock.remaining()
      const nativePosition = await rehearsal(
        root,
        grant.engine,
        previous,
        async (exchange) => {
          allow((await authorize()) && clock.permitted(false))
          const prompt = await post<{ prompt: string; digest: string }>('context', { ticket })
          check(digest(prompt.prompt) === prompt.digest)
          const turn = {
            type: 'turn' as const,
            n: 1,
            plan: false,
            protocol: 1,
            payload: JSON.stringify({ system: '', history: [], text: prompt.prompt }),
          }
          const request = await exchange(turn)
          ledger.record(runId, evidence(worker, runId, 1, turn, request))
          allow((await authorize()) && clock.permitted(false))
          const answer = await command<{ answer: string; digest: string }>('generate', {
            digest: prompt.digest,
          })
          check(digest(answer.answer) === answer.digest)
          ledger.ack(runId, scope, 1)
          allow(await authorize())
          const result = { type: 'result' as const, text: answer.answer, tokens: 0 }
          const done = await exchange(result)
          ledger.record(runId, evidence(worker, runId, 2, result, done))
          await command('freeze', { answerDigest: answer.digest })
          ledger.ack(runId, scope, 2)
        },
        remaining,
      )
      allow(await authorize())
      const checkpoint = store.save(mount, scope, grant.candidateId, nativePosition, base)
      if (resource.persist) await resource.persist(checkpoint, store.transmit(scope, checkpoint))
      const retain = grant.idleDestroySeconds > 0 && !!resource.detach && !config.destroyAfter
      // Saving can atomically transfer ownership to cleanup. Drain renewals before that transfer.
      clearInterval(pulse)
      await renewing
      allow(await authorize())
      saveStarted = true
      await command('save', { checkpoint, nativePosition, retain, quiescent: true })
      allow(await authorize())
      const cleared = retain ? await resource.detach!() : await stop(resource)
      check(cleared, '资源待核对', 409)
      const done = retain
        ? await command('handback', {
            stop: true,
            detached: true,
            cleaned: true,
            channelRevoked: true,
            providerReceipt,
          })
        : await confirmStopped(command, providerReceipt)
      check(done.state === 'done' || (!retain && done.state === 'aborted'), '作业收尾待核对', 409)
      confirmed = true
      ledger.state(runId, 'released')
      check(done.state === 'done', '交付时授权失效，原资源已回收', 403)
      return {
        state: 'done',
        jobId: ticket.jobId,
        instanceId,
        simulated: true,
        version: checkpoint.version,
        threadId: nativePosition.threadId,
        offset: nativePosition.offset,
        retained: retain,
      }
    } catch (error) {
      if (!confirmed) ledger.state(runId, 'pending')
      // Never destroy a resource when a save or handback acknowledgement is missing.
      if (!saveStarted) {
        clearInterval(pulse)
        await renewing
        try {
          // Content access may already be revoked. Abort only through the still-current cleanup ticket.
          if (!resource) {
            if ((await status()).state === 'creating') await command('observe', { outcome: 'unknown' })
          } else if (!lost.signal.aborted && clock.permitted(true)) {
            const result = await command('abort')
            allow(result.state === 'releasing' && (await authorize()))
            if (await stop(resource)) {
              await command('release', {
                providerReceipt: resource.providerReceipt,
                stop: true,
                detached: true,
                cleaned: true,
                terminated: true,
              })
              confirmed = true
              ledger.state(runId, 'released')
            }
          }
        } catch {
          // Retain the receipt and capacity until another authorized owner can prove termination.
        }
      }
      throw error
    } finally {
      clearInterval(pulse)
      host?.close()
      if (confirmed && compute) forgetHost(compute, key, ticket)
    }
  } finally {
    ledger.close()
    guard.close()
  }
}
