import { platformApi as paths } from './api.ts'
import { checked, endpoint, rows } from '../governance/public.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const status = endpoint(paths.status, {
  policies: 'array',
  holds: 'array',
  more: 'boolean',
  recoveryPoint: 'number',
  writerEpoch: 'number',
  ready: 'boolean',
  journal: 'boolean',
})
const preview = endpoint(paths.preview, {
  previewId: 'string',
  digest: 'string',
  eligible: 'number',
  skipped: 'number',
  expiresAt: 'number',
  reasons: 'object',
  candidates: 'array',
})

export async function recoveryStatus(last?: { createdMs: number; holdId: string }) {
  const data = await status({ afterCreatedMs: last?.createdMs, afterHoldId: last?.holdId })
  const holds = rows(data.holds, {
    holdId: 'string',
    category: 'string',
    reason: 'string',
    revision: 'number',
    objectId: 'string',
    createdMs: 'number',
  })
  if (holds.length > 100 || (data.more && holds.length !== 100)) throw new PlatformError(502, 'BAD_RESPONSE')
  let previous = last
  for (const hold of holds) {
    if (
      hold.createdMs <= 0 ||
      (previous &&
        (hold.createdMs < previous.createdMs ||
          (hold.createdMs === previous.createdMs && hold.holdId <= previous.holdId)))
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
    previous = hold
  }
  return {
    ...data,
    holds,
    policies: rows(data.policies, {
      category: 'string',
      revision: 'number',
      days: 'number',
      automatic: 'boolean',
    }),
  }
}

export async function previewCleanup(body: object) {
  const data = await preview(body)
  const reasons = checked(data.reasons, {
    hold: 'number?',
    shared: 'number?',
    pending: 'number?',
    evidence: 'number?',
  })
  const counts = [reasons.hold ?? 0, reasons.shared ?? 0, reasons.pending ?? 0, reasons.evidence ?? 0]
  const candidates = rows(data.candidates, { objectId: 'string' })
  if (
    data.eligible < 0 ||
    counts.some((n) => n < 0) ||
    counts.reduce((a, b) => a + b, 0) !== data.skipped ||
    !/^[a-f0-9]{64}$/.test(data.digest) ||
    candidates.length > Math.min(data.eligible, 50) ||
    candidates.some((item) => !/^[a-zA-Z0-9_-]{1,96}$/.test(item.objectId)) ||
    new Set(candidates.map((item) => item.objectId)).size !== candidates.length
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return { ...data, reasons, candidates }
}

export const savePolicy = endpoint(paths.policy, {
  category: 'string',
  revision: 'number',
  nextCheck: 'number',
})
export const createHold = endpoint(paths.hold, { holdId: 'string', revision: 'number' })
export const releaseHold = endpoint(paths.release, { released: 'boolean', revision: 'number' })
export const clean = endpoint(paths.cleanup, {
  workId: 'string',
  removed: 'number',
  externalCopiesVerified: 'boolean',
})
