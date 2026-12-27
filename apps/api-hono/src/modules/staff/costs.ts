import {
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
  type Row,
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
          found(db.one('staff.costVersion', a.tenant, a.space, key)).number('ver'),
        )
        const reference = access.putContent(a, 'staff.costProof', { proof: text(input, 'proof', 2000) })
        changed(
          db.update(
            'staff.costRecord',
            a.tenant,
            a.space,
            key,
            version,
            from,
            to,
            positive(input, 'samples'),
            amount(input, 'durationMs'),
            a.actor,
            now,
            reference,
            now,
          ),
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
      const item = found(db.one('staff.case', a.tenant, a.space, id(input, 'caseId')))
      if (item.fields.private_owner !== null) throw Failure.invisible()
      supervisor(item.text('staff_id'))
      return report(staff, a, item)
    }
    shape(input, 'staffId')
    access.require(a, 'budget.baseline')
    const key = id(input, 'staffId')
    supervisor(key)
    return {
      items: db.all('staff.costVersions', a.tenant, a.space, key).map((row) => ({
        version: row.number('baseline_ver'),
        sampleFrom: row.number('sample_from'),
        sampleTo: row.number('sample_to'),
        samples: row.number('sample_count'),
        durationMs: row.number('duration_ms'),
        reviewer: row.text('reviewer'),
        reviewedMs: row.number('reviewed_ms'),
        proof: string(access.content(a, 'staff.costProof', row.text('proof_ref')), 'proof'),
      })),
    }
  })
}

function report(staff: StaffDirectory, a: Db03Actor, item: Row) {
  const { db, access } = staff
  const caseId = item.text('case_id')
  const rounds = db.all('staff.rounds', a.tenant, caseId)
  const seen = new Set<string>()
  let pending = 0,
    unpriced = 0
  const sum = (job: string, query: string) => {
    let total = 0
    for (const origin of db.all(query, a.tenant, job)) {
      const key = origin.text('origin')
      if (seen.has(key)) continue
      seen.add(key)
      const row = db.one('budget.call', a.tenant, key)
      if (!row) {
        unpriced++
        continue
      }
      if (row.text('state') === 'released') continue
      if (row.text('state') !== 'settled' || row.fields.amount_e8 == null) {
        pending++
        continue
      }
      if (origin.number('uncertain')) pending++
      total += row.number('amount_e8')
    }
    return total
  }
  let mainE8 = 0,
    collaborationE8 = 0,
    toolE8 = 0
  for (const round of rounds) {
    const job = round.text('job_id')
    mainE8 += sum(job, 'staff.costMain')
    if (access.config.capabilities.has('collaboration')) collaborationE8 += sum(job, 'collab.costOrigins')
    if (access.config.capabilities.has('enterprise')) toolE8 += sum(job, 'enterprise.costOrigins')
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
  const measure = db.one('staff.costMeasure', a.tenant, a.space, item.text('staff_id'), caseId)
  if (measure?.fields.baseline_ver != null) {
    out.baselineVersion = measure.number('baseline_ver')
    out.durationMs = measure.number('duration_ms')
  }
  if (measure?.fields.review_ms != null) out.reviewMs = measure.number('review_ms')
  if (item.number('trial')) return { ...out, stage: 'trial' }
  if (item.text('state') !== 'closed') return { ...out, stage: 'open' }
  if (item.fields.verified_job == null) return { ...out, stage: 'manual' }
  if (pending || unpriced || !seen.size) return { ...out, stage: 'unsettled' }
  if (!measure || !('baselineVersion' in out)) return { ...out, stage: 'no_baseline' }
  if (!('reviewMs' in out)) return { ...out, stage: 'missing_duration' }
  return {
    ...out,
    stage: 'measured',
    estimatedSavingMs: measure.number('duration_ms') - measure.number('review_ms'),
  }
}
