/** A reviewer supplies synthetic inputs and explicitly selects the calculation. No destinations or credentials. */
export type TrialCheck = {
  schemaVersion: 1
  rule: 'replenishment'
  fromMs: number
  toMs: number
  binding: { serviceId: string; version: number; name: string; toolVersion: number; definitionDigest: string }
  pages: {
    store: string
    page: number
    more: boolean
    rows: { recordId: string; sku: string; unit: string; available: number }[]
  }[]
  facts: {
    store: string
    sku: string
    unit: string
    target: number
    inbound: number | null
    transactions: { id: string; atMs: number; quantity: number }[]
  }[]
}
const problems = [
  'INPUT',
  'BINDING',
  'FORBIDDEN',
  'PAGINATION',
  'UNIT',
  'SOURCE',
  'WINDOW',
  'QUANTITY',
  'RECIPIENT',
  'FORMAT',
  'MISSING',
  'DUPLICATE',
] as const
export type TrialIssue = (typeof problems)[number]
export type TrialReport = {
  policyRevision: 1
  traceId: string
  sampleId: string
  requests: number
  pages: number
  rows: number
  deliveries: number
  writes: number
  issues: TrialIssue[]
}
function shape(value: unknown, names: string): value is Record<string, unknown> {
  const keys = names.split(' ')
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  )
}
const number = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(v)
const unit = (v: unknown) => typeof v === 'string' && /^[\p{L}\p{N}]{1,16}$/u.test(v)
const array = (v: unknown, min: number, max: number): v is unknown[] =>
  Array.isArray(v) && v.length >= min && v.length <= max
const maximum = 1000000000

export function isTrialCheck(value: unknown): value is TrialCheck {
  if (
    !shape(value, 'schemaVersion rule fromMs toMs binding pages facts') ||
    value.schemaVersion !== 1 ||
    value.rule !== 'replenishment' ||
    !number(value.fromMs) ||
    !number(value.toMs) ||
    value.fromMs >= value.toMs ||
    !array(value.pages, 1, 100) ||
    !array(value.facts, 1, 100)
  )
    return false
  const { binding } = value
  if (
    !shape(binding, 'serviceId version name toolVersion definitionDigest') ||
    typeof binding.serviceId !== 'string' ||
    !/^[a-z][a-z0-9_-]{1,47}$/.test(binding.serviceId) ||
    typeof binding.name !== 'string' ||
    !/^[a-z][a-z0-9_]{1,55}$/.test(binding.name) ||
    !number(binding.version, 1) ||
    !number(binding.toolVersion, 1) ||
    !id(binding.definitionDigest) ||
    String(binding.definitionDigest).length !== 43
  )
    return false
  let rows = 0,
    transactions = 0
  for (const p of value.pages) {
    if (
      !shape(p, 'store page more rows') ||
      !id(p.store) ||
      !number(p.page, 1, 100) ||
      typeof p.more !== 'boolean' ||
      !array(p.rows, 1, 100)
    )
      return false
    rows += p.rows.length
    if (
      rows > 100 ||
      !p.rows.every(
        (r) =>
          shape(r, 'recordId sku unit available') &&
          id(r.recordId) &&
          id(r.sku) &&
          unit(r.unit) &&
          number(r.available, 0, maximum),
      )
    )
      return false
  }
  for (const f of value.facts) {
    if (
      !shape(f, 'store sku unit target inbound transactions') ||
      !id(f.store) ||
      !id(f.sku) ||
      !unit(f.unit) ||
      !number(f.target, 0, maximum) ||
      (f.inbound !== null && !number(f.inbound, 0, maximum)) ||
      !array(f.transactions, 0, 100)
    )
      return false
    transactions += f.transactions.length
    if (
      transactions > 100 ||
      !f.transactions.every(
        (t) =>
          shape(t, 'id atMs quantity') && id(t.id) && number(t.atMs) && number(t.quantity, -maximum, maximum),
      )
    )
      return false
  }
  return new TextEncoder().encode(JSON.stringify(value)).length <= 32768
}

export function isTrialReport(value: unknown): value is TrialReport {
  return (
    shape(value, 'policyRevision traceId sampleId requests pages rows deliveries writes issues') &&
    value.policyRevision === 1 &&
    id(value.traceId) &&
    id(value.sampleId) &&
    number(value.requests, 0, 100) &&
    number(value.pages, 0, 100) &&
    value.pages <= value.requests &&
    number(value.rows, 0, 100) &&
    number(value.deliveries, 0, 1) &&
    value.writes === 0 &&
    array(value.issues, 0, problems.length) &&
    new Set(value.issues).size === value.issues.length &&
    value.issues.every((issue) => problems.some((code) => code === issue))
  )
}
