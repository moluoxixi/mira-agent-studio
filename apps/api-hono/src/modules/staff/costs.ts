import type { Views } from '../core/public.ts'
import {
  space,
  requiredColumn,
  Failure,
  amount,
  changed,
  found,
  id,
  positive,
  revision,
  shape,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
} from '../core/public.ts'
import type { StaffDirectory } from './directory.ts'

export function staffCosts(staff: StaffDirectory, a: Db03Actor, op: string, input: Json) {
  const { db, access } = staff
  const supervisor = (key: string) => {
    access.require(a, 'staff.read')
    staff.requireSupervisor(a, staff.profile(a, key))
  }
  if (op === 'staff.costs.record') {
    return access.command(
      a,
      op,
      input,
      () => {
        write(input, 'staffId', 'sampleFrom', 'sampleTo', 'samples', 'durationMs', 'proof')
        const key = id(input, 'staffId')
        supervisor(key)
        const from = amount(input, 'sampleFrom'),
          to = positive(input, 'sampleTo'),
          now = Date.now()
        if (to <= from || to > now) throw Failure.invalid()
        const version = revision(
          input,
          found(db.staff.staffCostVersion({ tenantId: a.tenant, spaceId: space(a), staffId: key })).ver,
        )
        const reference = access.putContent(a, 'staff.costProof', { proof: text(input, 'proof', 2000) })
        changed(
          db.staff.staffCostRecord({
            tenantId: a.tenant,
            spaceId: space(a),
            staffId: key,
            baselineVer: version,
            sampleFrom: from,
            sampleTo: to,
            sampleCount: positive(input, 'samples'),
            durationMs: amount(input, 'durationMs'),
            reviewer: a.actor,
            reviewedMs: now,
            proofRef: reference,
            createdMs: now,
          }),
        )
        return { staffId: key, version, reviewedMs: now }
      },
      'budget.baseline',
      () => supervisor(id(input, 'staffId')),
    )
  }
  return db.transaction(() => {
    if (op === 'staff.costs.report') {
      shape(input, 'caseId')
      access.require(a, 'budget.ledger')
      const item = found(
        db.staff.staffCase({ tenantId: a.tenant, spaceId: space(a), caseId: id(input, 'caseId') }),
      )
      if (item.private_owner !== null) throw Failure.invisible()
      supervisor(item.staff_id)
      return report(staff, a, item)
    }
    shape(input, 'staffId')
    access.require(a, 'budget.baseline')
    const key = id(input, 'staffId')
    supervisor(key)
    return {
      items: db.staff
        .staffCostVersions({ tenantId: a.tenant, spaceId: space(a), staffId: key })
        .map((row) => ({
          version: row.baseline_ver,
          sampleFrom: row.sample_from,
          sampleTo: row.sample_to,
          samples: row.sample_count,
          durationMs: row.duration_ms,
          reviewer: row.reviewer,
          reviewedMs: row.reviewed_ms,
          proof: string(access.content(a, 'staff.costProof', row.proof_ref), 'proof'),
        })),
    }
  })
}

function report(staff: StaffDirectory, a: Db03Actor, item: Views['StaffCaseView']) {
  const { db, access } = staff
  const caseId = item.case_id
  const rounds = db.staff.staffRounds({ tenantId: a.tenant, caseId })
  const seen = new Set<string>()
  let pending = 0,
    unpriced = 0
  const sum = (origins: Views['CollabCostOriginsView'][]) => {
    let total = 0
    for (const origin of origins) {
      const key = requiredColumn(origin.origin)
      if (seen.has(key)) continue
      seen.add(key)
      const row = db.budget.budgetCall({ tenantId: a.tenant, originKey: key })
      if (!row) {
        unpriced++
        continue
      }
      if (row.state === 'released') continue
      if (row.state !== 'settled' || row.amount_e8 == null) {
        pending++
        continue
      }
      if (origin.uncertain) pending++
      total += row.amount_e8
    }
    return total
  }
  let mainE8 = 0,
    collaborationE8 = 0,
    toolE8 = 0
  for (const round of rounds) {
    const job = round.job_id
    mainE8 += sum(db.staff.staffCostMain({ tenantId: a.tenant, jobId: job }))
    if (access.config.capabilities.has('collaboration'))
      collaborationE8 += sum(db.collaboration.collabCostOrigins({ tenantId: a.tenant, jobId: job }))
    if (access.config.capabilities.has('enterprise'))
      toolE8 += sum(db.enterprise.enterpriseCostOrigins({ tenantId: a.tenant, jobId: job }))
  }
  const amountE8 = mainE8 + collaborationE8 + toolE8
  if (!Number.isSafeInteger(amountE8)) throw Failure.unavailable()
  const out: Json = {
    caseId,
    rounds: rounds.length,
    mainE8,
    collaborationE8,
    toolE8,
    amountE8,
    pending,
    unpriced,
  }
  const measure = db.staff.staffCostMeasure({
    tenantId: a.tenant,
    spaceId: space(a),
    staffId: item.staff_id,
    caseId,
  })
  if (measure?.baseline_ver != null) {
    out.baselineVersion = measure.baseline_ver
    out.durationMs = measure.duration_ms
  }
  if (measure?.review_ms != null) out.reviewMs = measure.review_ms
  if (item.trial) return { ...out, stage: 'trial' }
  if (item.state !== 'closed') return { ...out, stage: 'open' }
  if (item.verified_job == null) return { ...out, stage: 'manual' }
  if (pending || unpriced || !seen.size) return { ...out, stage: 'unsettled' }
  if (!measure || !('baselineVersion' in out)) return { ...out, stage: 'no_baseline' }
  if (!('reviewMs' in out)) return { ...out, stage: 'missing_duration' }
  return {
    ...out,
    stage: 'measured',
    estimatedSavingMs: requiredColumn(measure.duration_ms) - requiredColumn(measure.review_ms),
  }
}
