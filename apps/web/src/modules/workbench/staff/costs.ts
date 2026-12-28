export type BaselineInput = { from: string; to: string; samples: string; minutes: string; proof: string }
export type Baseline = {
  version: number
  sampleFrom: number
  sampleTo: number
  samples: number
  durationMs: number
  reviewer: string
  reviewedMs: number
  proof: string
}
export type CaseCost = {
  caseId: string
  rounds: number
  mainE8: number
  collaborationE8: number
  toolE8: number
  amountE8: number
  pending: number
  unpriced: number
  baselineVersion?: number
  durationMs?: number
  reviewMs?: number
  estimatedSavingMs?: number
  stage: 'trial' | 'open' | 'manual' | 'unsettled' | 'no_baseline' | 'missing_duration' | 'measured'
}

function beijing(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return
  const ms = Date.parse(value + ':00+08:00')
  if (!Number.isFinite(ms) || ms < 0) return
  return new Date(ms + 28800000).toISOString().slice(0, 16) === value ? ms : undefined
}
export function measuredTime(minutes: string) {
  if (!/^\d+(?:\.\d{1,3})?$/.test(minutes)) return
  const ms = Math.round(Number(minutes) * 60000)
  return Number.isSafeInteger(ms) ? ms : undefined
}
export function benchmark(input: BaselineInput, now: number) {
  const sampleFrom = beijing(input.from),
    sampleTo = beijing(input.to)
  const durationMs = measuredTime(input.minutes),
    samples = Number(input.samples),
    proof = input.proof.trim()
  if (
    sampleFrom === undefined ||
    sampleTo === undefined ||
    sampleFrom >= sampleTo ||
    sampleTo > now ||
    !/^\d+$/.test(input.samples) ||
    !Number.isSafeInteger(samples) ||
    samples <= 0 ||
    durationMs === undefined ||
    !proof ||
    proof.length > 2000
  )
    return
  return { sampleFrom, sampleTo, samples, durationMs, proof }
}
export function savings(cost: CaseCost) {
  const { unpriced, pending, stage, baselineVersion, durationMs, reviewMs, estimatedSavingMs } = cost
  if (
    stage !== 'measured' ||
    !baselineVersion ||
    pending !== 0 ||
    unpriced !== 0 ||
    cost.amountE8 !== cost.mainE8 + cost.collaborationE8 + cost.toolE8 ||
    durationMs === undefined ||
    reviewMs === undefined ||
    !Number.isSafeInteger(durationMs) ||
    durationMs < 0 ||
    !Number.isSafeInteger(reviewMs) ||
    reviewMs < 0 ||
    estimatedSavingMs !== durationMs - reviewMs
  )
    return
  return estimatedSavingMs
}
