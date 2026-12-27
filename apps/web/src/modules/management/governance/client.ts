import { platformApi as paths } from './api.ts'
import { checked, endpoint, rows } from './composables/useRecords.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const base = { incidentId: 'string', revision: 'number', state: 'string' } as const
const record = { ...base, traceId: 'string', category: 'string' } as const
const summary = { ...record, occurredMs: 'number', expected: 'number?', observed: 'number?' } as const
const list = endpoint(paths.list, { items: 'array' })
const inspect = endpoint(paths.inspect, {
  ...summary,
  facts: 'array',
  independentReviewRequired: 'boolean',
  allowedDecisions: 'array',
  jobId: 'string?',
  submissionId: 'string?',
  version: 'number?',
  jobState: 'string?',
  attemptId: 'string?',
  alertId: 'string?',
  reference: 'string?',
  callId: 'string?',
  stepId: 'string?',
  operationId: 'string?',
  charges: 'array?',
})
const generate = endpoint(paths.export, { exportId: 'string', summary: 'object' })

export const scanIncidents = endpoint(paths.scan, {
  batchId: 'string',
  created: 'number',
  scannedAt: 'number',
})
export const assignIncident = endpoint(paths.assign, base)
export const resolveIncident = endpoint(paths.resolve, base)

export async function listIncidents(after?: string) {
  return rows((await list({ after })).items, { ...record, updatedMs: 'number', latest: 'string' })
}

const actions = new Set(['reviewed', 'follow_up', 'remediated', 'restored', 'closed', 'false_positive'])

export async function inspectIncident(incidentId: string) {
  const data = await inspect({ incidentId })
  const allowedDecisions = data.allowedDecisions.filter(
    (key): key is string => typeof key === 'string' && actions.has(key),
  )
  const originalOnly =
    !!data.jobId &&
    !!data.operationId &&
    (data.category.startsWith('budget.') || data.category === 'meter.pending')
  const charges = rows(data.charges ?? [], {
    reference: 'string',
    purpose: 'string',
    priceRevision: 'number',
    state: 'string',
    maximumE8: 'number',
    actualE8: 'number?',
  })
  if (
    data.incidentId !== incidentId ||
    data.revision < 1 ||
    new Set(allowedDecisions).size !== data.allowedDecisions.length ||
    (data.state === 'resolved' && allowedDecisions.length > 0) ||
    (data.independentReviewRequired && allowedDecisions.some((key) => key !== 'follow_up')) ||
    (data.submissionId != null && (!data.jobId || !/^[\w-]{1,96}$/.test(data.submissionId))) ||
    (data.stepId != null &&
      (!data.callId ||
        (!data.attemptId && !originalOnly) ||
        !['tool', 'purchase', 'reserve', 'ship'].includes(data.stepId))) ||
    charges.some(
      (item) =>
        !/^[0-9a-f]{64}$/.test(item.reference) ||
        item.priceRevision < 1 ||
        item.maximumE8 < 0 ||
        (item.actualE8 ?? 0) < 0 ||
        !['held', 'sent', 'settled', 'released'].includes(item.state) ||
        (item.state === 'settled') !== (item.actualE8 != null),
    )
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return {
    ...data,
    allowedDecisions,
    charges,
    facts: rows(data.facts, { revision: 'number', decision: 'string', occurredMs: 'number' }),
  }
}

export async function exportIncident(body: object) {
  const data = await generate(body)
  const report = checked(data.summary, summary)
  if (!('incidentId' in body) || body.incidentId !== report.incidentId)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return { id: data.exportId, summary: report }
}
