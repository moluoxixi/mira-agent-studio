import { rmSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { openAliyun, agenticMetadata, type StorageWitness } from '@mira/runner/aliyun'
import { allow, check, uid } from '@mira/runner/guards'
import type { LocalAdapter } from './db03-runtime.ts'

type Account = Parameters<typeof openAliyun>[0]
const pending = '本地存储或清场证据尚未确认'
const maximumCopy = 12 * 1024 * 1024

async function witness(data: object): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = uid()
    const timeout = setTimeout(() => finish(false), 10000)
    const accept = (message: unknown) => {
      if (!message || typeof message !== 'object' || !('id' in message) || message.id !== id) return
      if ('result' in message && !('failed' in message)) finish(true, message.result)
      else finish(false)
    }
    function finish(pass: boolean, result?: unknown) {
      clearTimeout(timeout)
      process.off('message', accept)
      if (pass) resolve(result)
      else reject(Error(pending))
    }
    process.on('message', accept)
    if (!process.connected || !process.send) return finish(false)
    process.send({ id, ...data }, (error) => {
      if (error) finish(false)
    })
  })
}

function mountFor(binding: string) {
  return {
    storage: {
      userID: 65532,
      groupID: 65532,
      mountPoints: [{ serverAddr: 'ap.mock.invalid:/' + binding, mountDir: '/mnt/mira' }],
    },
    vpc: { vpcId: 'vpc-local', securityGroupId: 'sg-local', vSwitchIds: ['vsw-local'] },
    role: 'acs:ram::0000000000000000:role/simulation',
  }
}

// Only the loopback fixture accepts this account type. The host-side witness is independent of envd.
export function localAliyun(account: Account): LocalAdapter {
  allow(
    process.connected &&
      account.account === 'simulation' &&
      account.region === 'cn-test' &&
      account.templateID === 'template-aliyun' &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(account.apiUrl) &&
      /^mira-mock-[a-f0-9-]{36}$/.test(account.apiKey),
  )
  const attach: LocalAdapter['attach'] = async (plan, root, command, authorize, closed) => {
    allow(plan.synthetic && plan.provider === 'aliyun')
    const binding = plan.scope,
      request = plan.allocationId
    const mount = mountFor(binding)
    const metadata = agenticMetadata(mount)
    let version = plan.base?.version ?? 0
    const { workspaceId, candidateId, mountId } = plan
    const writer = {
      binding,
      request,
      workspaceId,
      candidateId,
      mountId,
      writerEpoch: plan.ticket.writerEpoch,
    }
    const call = async (action: string, extra: object = {}) => {
      allow(await authorize())
      return witness({ ...writer, version, action, ...extra })
    }
    const adapter = openAliyun(
      account,
      { requestId: request, binding, mount, timeoutSeconds: plan.timeoutSeconds, deadline: plan.deadline },
      { authorize, transportReserveMs: 400 },
    )
    const profile = { clientID: account.clientID, binding, version, metadata }
    let prepared: unknown
    allow(await authorize())
    try {
      prepared = await witness({
        ...writer,
        version,
        action: 'prepare',
        metadata,
        base: plan.base,
        sandboxID: plan.providerReceipt,
      })
    } catch (error) {
      // Only this preflight precedes all provider calls. Reuse already has an allocation.
      if (plan.reuse) throw error
      return 'unallocated'
    }
    check(isDeepStrictEqual(prepared, profile), pending)
    const store: StorageWitness = {
      ...profile,
      async read(name) {
        const data = await call('read', { name })
        check(data === null || typeof data === 'string', pending)
        return data === null ? undefined : Buffer.from(data, 'base64')
      },
      async write(name, bytes) {
        check((await call('write', { name, value: bytes.toString('base64') })) === true, pending)
      },
      async remove(name) {
        check((await call('remove', { name })) === true, pending)
      },
    }
    async function attach() {
      if (!plan.reuse) return adapter.create()
      const prior = await adapter.reconcile()
      check(prior && prior.id === plan.providerReceipt && prior.expiresAt === plan.deadline, pending)
      await command('connect', { providerReceipt: prior.id, expiresAt: prior.expiresAt })
      return adapter.connect(prior)
    }
    const receipt = await attach()
    check(receipt && (await adapter.prove(store, version)), pending, 409)
    const proof = { sandboxID: receipt.id }
    return {
      root,
      providerReceipt: receipt.id,
      expiresAt: receipt.expiresAt,
      async restore(copy) {
        check(copy === plan.base && copy.bytes > 0 && copy.bytes <= maximumCopy, pending)
        // The sealed copy travels only over the trusted host channel, never via guest envd.
        const value = await call('restore', { ...proof, copy })
        check(typeof value === 'string' && value.length === Math.ceil(copy.bytes / 3) * 4, pending)
        return Buffer.from(value, 'base64')
      },
      async hydrate(entries) {
        check((await call('hydrate', { ...proof, entries })) === true, pending)
        for (const entry of entries) {
          const bytes = await adapter.read(entry.name)
          check(bytes.length === entry.bytes && bytes.toString('base64') === entry.content, pending)
        }
      },
      async persist(copy, bytes) {
        check(copy.id === candidateId && copy.bytes === bytes.length && bytes.length <= maximumCopy, pending)
        const sealed = await call('seal', { ...proof, copy, value: bytes.toString('base64') })
        check(sealed === copy.digest, pending)
        version++
      },
      async stop() {
        rmSync(root, { recursive: true })
        closed?.()
        if ((await adapter.release(receipt)) !== 'accepted') return false
        return (await call('terminated', proof)) === true
      },
      async detach() {
        rmSync(root, { recursive: true })
        closed?.()
        return (await call('revoke', proof)) === true
      },
    }
  }
  const retire: LocalAdapter['retire'] = async (plan, authorize, maySend) => {
    const { scope: binding, allocationId: request, providerReceipt: sandboxID, version, expiresAt } = plan
    const adapter = openAliyun(
      account,
      { requestId: request, binding, timeoutSeconds: 1, deadline: expiresAt, mount: mountFor(binding) },
      { authorize },
    )
    const terminated = async () => {
      allow(await authorize())
      return (await witness({ binding, request, sandboxID, version, action: 'terminated' })) === true
    }
    if (await terminated()) return true
    if (!maySend) return false
    const prior = await adapter.reconcile()
    if (!prior || prior.id !== sandboxID || prior.expiresAt !== expiresAt) return false
    await adapter.release(prior)
    return terminated()
  }
  const resolve: LocalAdapter['resolve'] = async (plan, authorize) => {
    allow(await authorize())
    const { scope: binding, allocationId: request, deadline } = plan
    const version = plan.base?.version ?? 0
    const proof = await witness({ binding, request, version, action: 'recovery' })
    if (
      !proof ||
      typeof proof !== 'object' ||
      !('id' in proof && 'version' in proof && 'terminated' in proof) ||
      typeof proof.id !== 'string' ||
      typeof proof.terminated !== 'boolean' ||
      !/^[a-zA-Z0-9_-]{1,96}$/.test(proof.id) ||
      (plan.providerReceipt && plan.providerReceipt !== proof.id) ||
      (proof.version !== version && proof.version !== version + 1)
    )
      return
    if (proof.terminated === true)
      return { providerReceipt: proof.id, terminated: true, version: proof.version, expiresAt: deadline }
    const adapter = openAliyun(
      account,
      { requestId: request, binding, timeoutSeconds: 1, deadline, mount: mountFor(binding) },
      { authorize },
    )
    const prior = await adapter.reconcile()
    if (!prior || prior.id !== proof.id) return
    return {
      providerReceipt: prior.id,
      terminated: false,
      version: proof.version,
      expiresAt: prior.expiresAt,
    }
  }
  return { attach, retire, resolve }
}
