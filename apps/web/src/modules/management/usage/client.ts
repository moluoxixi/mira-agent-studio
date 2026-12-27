import { platformApi as paths } from './api.ts'
import { checked, endpoint, rows } from '../governance/public.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const page = { items: 'array' } as const
const ledger = endpoint(paths.ledger, page)
const alerts = endpoint(paths.alerts, page)
const requests = endpoint(paths.requests, page)
const baselines = endpoint(paths.baselines, page)
const revision = { exceptionId: 'string', state: 'string', revision: 'number' } as const
const mine = endpoint(paths.mine, { ...page, totals: 'object' })
const quota = { limitE8: 'number', revision: 'number', ruleRevision: 'number' } as const
const info = endpoint(paths.quotaInfo, quota)
const save = endpoint(paths.quota, quota)
const receipt = endpoint(paths.quotaReceipt, quota)
const readRule = endpoint(paths.exceptionRule, { ruleRevision: 'number' })

export async function exceptionRule() {
  const { ruleRevision } = await readRule()
  if (ruleRevision < 1) throw new PlatformError(502, 'BAD_RESPONSE')
  return ruleRevision
}

export async function quotaInfo() {
  const data = await info()
  if (data.limitE8 < 0 || data.revision < 1 || data.ruleRevision < 1)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return data
}

export async function changeQuota(
  body: { expectedRevision: number; limitE8: number },
  requestId: string,
  lookup: boolean,
) {
  const data = await (lookup ? receipt : save)({
    expectedRevision: body.expectedRevision,
    limitE8: body.limitE8,
    requestId,
  })
  if (data.limitE8 !== body.limitE8 || data.revision !== body.expectedRevision + 1 || data.ruleRevision < 2)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return data
}

export async function myUsage(last?: { reservedMs: number; reference: string }) {
  const data = await mine({ before: last?.reservedMs, after: last?.reference })
  const totals = checked(data.totals, {
    calls: 'number',
    covered: 'number',
    spentE8: 'number',
    heldE8: 'number',
  })
  if (
    Object.values(totals).some((value) => value < 0) ||
    totals.covered > totals.calls ||
    data.items.length > Math.min(100, totals.calls)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  const seen = new Set([last?.reference])
  const items = rows(data.items, {
    reference: 'string',
    purpose: 'string',
    state: 'string',
    reservedMs: 'number',
    covered: 'boolean',
    ruleRevision: 'number?',
    priceRevision: 'number?',
    maximumE8: 'number?',
    actualE8: 'number?',
    revision: 'number?',
  })
  for (const item of items) {
    if (
      !/^[a-f0-9]{64}$/.test(item.reference) ||
      seen.has(item.reference) ||
      !['held', 'sent', 'released', 'settled'].includes(item.state) ||
      item.reservedMs <= 0 ||
      item.reservedMs > (last?.reservedMs ?? 8640000000000000)
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
    seen.add(item.reference)
    const { ruleRevision, priceRevision, maximumE8, actualE8, revision } = item
    if (item.covered) {
      if ([ruleRevision, priceRevision, maximumE8, actualE8, revision].some((v) => v != null))
        throw new PlatformError(502, 'BAD_RESPONSE')
    } else if (
      (ruleRevision ?? 0) < 1 ||
      (priceRevision ?? 0) < 1 ||
      (maximumE8 ?? -1) < 0 ||
      (actualE8 ?? 0) < 0 ||
      (revision ?? 1) < 1 ||
      (item.state === 'settled') !== (revision != null) ||
      (revision != null) !== (actualE8 != null)
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
  }
  return { totals, items }
}

export const balance = endpoint(paths.balance, {
  limitE8: 'number',
  heldE8: 'number',
  spentE8: 'number',
  revision: 'number',
  ruleRevision: 'number',
  currency: 'string',
})
export const correctCharge = endpoint(paths.correct, { revision: 'number', deltaE8: 'number' })
export const correctStatement = endpoint(paths.correct, { count: 'number', deltaE8: 'number' })
export const setBaseline = endpoint(paths.baseline, { baselineId: 'string' })
export const requestException = endpoint(paths.exception, revision)
export const decideException = endpoint(paths.decide, revision)

export async function listCharges(last?: { reservedMs: number; reference: string }) {
  return rows((await ledger({ before: last?.reservedMs, after: last?.reference })).items, {
    reference: 'string',
    purpose: 'string',
    priceRevision: 'number',
    state: 'string',
    reservedMs: 'number',
    maximumE8: 'number',
    revision: 'number?',
    actualE8: 'number?',
    origin: 'string?',
    receipt: 'string?',
    unit: 'string?',
    unitE8: 'number?',
  })
}
export async function listAlerts(last?: { createdAt: number; alertId: string }) {
  return rows((await alerts({ before: last?.createdAt, after: last?.alertId })).items, {
    alertId: 'string',
    rule: 'number',
    kind: 'string',
    createdAt: 'number',
  })
}
export async function listBaselines(last?: { recordedMs: number; baselineId: string }) {
  return rows((await baselines({ before: last?.recordedMs, after: last?.baselineId })).items, {
    baselineId: 'string',
    purpose: 'string',
    amountE8: 'number',
    startMs: 'number',
    endMs: 'number',
    samples: 'number',
    recordedMs: 'number',
  })
}

export async function listRequests(
  filter: { before?: number; after?: string; exceptionId?: string; pendingOnly?: boolean } = {},
) {
  const items = rows((await requests(filter)).items, {
    ...revision,
    applicant: 'string',
    purpose: 'string',
    requestedMs: 'number',
    amountE8: 'number',
    expiresMs: 'number',
    ruleRevision: 'number?',
    currentRule: 'number?',
  })
  if (
    items.some(
      (item) =>
        (item.currentRule == null) !== (item.ruleRevision == null) ||
        (item.ruleRevision ?? 1) < 1 ||
        ![0, 1].includes(item.currentRule ?? 0),
    )
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return items
}
