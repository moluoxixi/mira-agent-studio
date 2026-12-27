import type { RuntimeGrant, RuntimeReclaim, RuntimeReclaimPlan } from '@mira/contracts/execution'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { allow, check, digest } from './guards.ts'

const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(v)
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const invalid = '执行许可已失效，请按原申请核对'
type Expiry = Pick<RuntimeGrant, 'jobExpiresAt' | 'instanceExpiresAt'>

function canonical(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(canonical)
  if (data && typeof data === 'object')
    return Object.fromEntries(
      Object.entries(data)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    )
  return data
}

// Recovery may issue a cleanup-only ticket. It must never pass ordinary claim validation.
type SignedPlan = Omit<RuntimeGrant, 'signature' | 'state'> & {
  state: RuntimeGrant['state'] | 'pending' | 'releasing'
}
export function grantSignature(data: SignedPlan, workloadDigest: string) {
  allow(hash(workloadDigest), invalid)
  return createHmac('sha256', workloadDigest)
    .update(JSON.stringify(canonical(data)))
    .digest('hex')
}

function checkSignedPlan(plan: RuntimeGrant | RuntimeReclaimPlan, token: string) {
  const { signature, ...data } = plan
  const actual = grantSignature(data, digest(token))
  allow(hash(signature) && timingSafeEqual(Buffer.from(actual), Buffer.from(signature)), invalid)
  const { ticket: t, scope, suiteId, reuse, base, provider, engine } = plan
  check(
    t &&
      Object.keys(t).length === 9 &&
      hash(scope) &&
      id(t.jobId) &&
      [
        t.runId,
        t.instanceId,
        t.jobLease,
        t.instanceLease,
        plan.candidateId,
        plan.mountId,
        plan.workspaceId,
        plan.allocationId,
        plan.resourceKey,
      ].every(id) &&
      t.jobLease !== t.instanceLease &&
      [
        t.jobEpoch,
        t.instanceEpoch,
        t.writerEpoch,
        t.ownerEpoch,
        plan.revision,
        plan.timeoutSeconds,
        plan.saveReserveSeconds,
        plan.deadline,
        plan.jobExpiresAt,
        plan.instanceExpiresAt,
      ].every(positive),
    invalid,
  )
  check(
    ['E1', 'E2', 'E3', 'E4'].includes(suiteId) &&
      (suiteId === 'E1' || suiteId === 'E2' ? provider === 'aliyun' : provider === 'fast') &&
      (suiteId === 'E1' || suiteId === 'E3' ? engine === 'codex' : engine === 'dsh') &&
      (provider === 'fast'
        ? plan.idleDestroySeconds === 0 && (!reuse || plan.state === 'releasing')
        : plan.synthetic) &&
      (reuse ? id(plan.providerReceipt) : plan.providerReceipt === undefined) &&
      (base
        ? id(base.id) &&
          hash(base.digest) &&
          positive(base.version) &&
          positive(base.bytes) &&
          id(plan.threadId) &&
          positive(plan.offset!)
        : !plan.threadId && !plan.offset),
    invalid,
  )
  check(
    typeof plan.reuse === 'boolean' &&
      typeof plan.synthetic === 'boolean' &&
      plan.timeoutSeconds <= 86400 &&
      plan.saveReserveSeconds < plan.timeoutSeconds &&
      Number.isSafeInteger(plan.idleDestroySeconds) &&
      plan.idleDestroySeconds >= 0,
    invalid,
  )
}

export function checkReclaim(
  plan: RuntimeReclaimPlan,
  request: RuntimeReclaim,
  token: string,
  now = Date.now(),
) {
  checkSignedPlan(plan, token)
  const { ticket } = plan
  check(
    (plan.provider === 'fast' || plan.synthetic) &&
      plan.state === (plan.reuse ? 'releasing' : 'pending') &&
      ticket.jobEpoch > 1 &&
      ticket.jobEpoch === ticket.instanceEpoch &&
      ticket.ownerEpoch === request.ownerEpoch &&
      plan.resourceKey === request.resourceKey &&
      plan.jobExpiresAt > now &&
      plan.instanceExpiresAt > now &&
      plan.jobExpiresAt <= now + 120000 &&
      plan.instanceExpiresAt <= now + 90000,
    invalid,
  )
}

export function checkGrant(plan: RuntimeGrant, token: string, now = Date.now()) {
  checkSignedPlan(plan, token)
  check(
    plan.ticket.jobEpoch === 1 &&
      plan.ticket.instanceEpoch === 1 &&
      plan.state === (plan.reuse ? 'allocated' : 'creating') &&
      plan.deadline <= now + plan.timeoutSeconds * 1000 &&
      plan.deadline > now + plan.saveReserveSeconds * 1000 &&
      plan.jobExpiresAt > now &&
      plan.instanceExpiresAt > now &&
      Math.max(plan.jobExpiresAt, plan.instanceExpiresAt) <= plan.deadline,
    invalid,
  )
}

// Expiry of either holder stops writes, even when the other lease was renewed.
export function runtimeWindow(plan: RuntimeGrant, now = Date.now) {
  let until = Math.min(plan.jobExpiresAt, plan.instanceExpiresAt)
  let deadline = plan.deadline
  function permitted(finishing: boolean) {
    const at = now()
    return at < until && at + (finishing ? 0 : plan.saveReserveSeconds * 1000) < deadline
  }
  return {
    permitted,
    remaining() {
      const at = now()
      const work = deadline - at - plan.saveReserveSeconds * 1000
      check(at < until && positive(work) && work <= 86400000, invalid)
      return work
    },
    limit(expiresAt: number) {
      check(Number.isSafeInteger(expiresAt) && expiresAt <= deadline && expiresAt > now(), invalid)
      deadline = expiresAt
    },
    update(next: Expiry) {
      check(
        permitted(true) &&
          positive(next.jobExpiresAt) &&
          positive(next.instanceExpiresAt) &&
          Math.max(next.jobExpiresAt, next.instanceExpiresAt) <= deadline &&
          Math.min(next.jobExpiresAt, next.instanceExpiresAt) > now(),
        invalid,
      )
      until = Math.min(next.jobExpiresAt, next.instanceExpiresAt)
    },
  }
}
