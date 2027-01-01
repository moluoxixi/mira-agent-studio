import type { RuntimeGrant, RuntimeReclaim, RuntimeReclaimPlan } from '@mira/contracts/execution'
import { timingSafeEqual } from 'node:crypto'
import { grantSignature, isGrantDigest, invalidGrant } from '@mira/server/runtime-grant'
import { allow, check, digest } from '@mira/server/guards'

const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(v)
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
type Expiry = Pick<RuntimeGrant, 'jobExpiresAt' | 'instanceExpiresAt'>

function checkSignedPlan(plan: RuntimeGrant | RuntimeReclaimPlan, token: string) {
  const { signature, ...data } = plan
  const actual = grantSignature(data, digest(token))
  allow(
    isGrantDigest(signature) && timingSafeEqual(Buffer.from(actual), Buffer.from(signature)),
    invalidGrant,
  )
  const { ticket: t, scope, suiteId, reuse, base, provider, engine } = plan
  check(
    t &&
      Object.keys(t).length === 9 &&
      isGrantDigest(scope) &&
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
    invalidGrant,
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
          isGrantDigest(base.digest) &&
          positive(base.version) &&
          positive(base.bytes) &&
          id(plan.threadId) &&
          positive(plan.offset!)
        : !plan.threadId && !plan.offset),
    invalidGrant,
  )
  check(
    typeof plan.reuse === 'boolean' &&
      typeof plan.synthetic === 'boolean' &&
      plan.timeoutSeconds <= 86400 &&
      plan.saveReserveSeconds < plan.timeoutSeconds &&
      Number.isSafeInteger(plan.idleDestroySeconds) &&
      plan.idleDestroySeconds >= 0,
    invalidGrant,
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
    invalidGrant,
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
    invalidGrant,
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
      check(at < until && positive(work) && work <= 86400000, invalidGrant)
      return work
    },
    limit(expiresAt: number) {
      check(Number.isSafeInteger(expiresAt) && expiresAt <= deadline && expiresAt > now(), invalidGrant)
      deadline = expiresAt
    },
    update(next: Expiry) {
      check(
        permitted(true) &&
          positive(next.jobExpiresAt) &&
          positive(next.instanceExpiresAt) &&
          Math.max(next.jobExpiresAt, next.instanceExpiresAt) <= deadline &&
          Math.min(next.jobExpiresAt, next.instanceExpiresAt) > now(),
        invalidGrant,
      )
      until = Math.min(next.jobExpiresAt, next.instanceExpiresAt)
    },
  }
}
