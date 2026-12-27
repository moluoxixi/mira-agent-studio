import {
  Database,
  Failure,
  bool,
  changed,
  choice,
  conflict,
  digest,
  expected,
  found,
  hash,
  id,
  positive,
  shape,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'

const day = 86400000
const days: Record<string, number> = {
  chats: 90,
  attachments: 30,
  memories: 180,
  knowledge: 365,
  documents: 365,
  samples: 90,
  receipts: 730,
}
type Plan = {
  category: string
  digest: string
  revision: number
  targets: Row[]
  skipped: Record<string, number>
}

function category(input: Json) {
  const name = id(input, 'category')
  if (!Object.hasOwn(days, name)) throw Failure.invalid()
  return name
}
export class Recovery {
  private readonly db: Database
  private readonly access: Db03Access
  constructor(db: Database, access: Db03Access) {
    this.db = db
    this.access = access
  }
  handle(actor: Db03Actor, op: string, input: Json) {
    if (op === 'recovery.status')
      return this.db.transaction(() => {
        this.access.require(actor, op)
        if (!Object.keys(input).length) return this.status(actor, 0, '')
        shape(input, 'afterCreatedMs', 'afterHoldId')
        return this.status(actor, positive(input, 'afterCreatedMs'), id(input, 'afterHoldId'))
      })
    return this.access.command(
      actor,
      op,
      input,
      () => this.change(actor, op, input),
      op,
      (receipt) => {
        if (op === 'recovery.preview' && Array.isArray(receipt.candidates) && receipt.candidates.length)
          this.access.require(actor, 'recovery.hold')
      },
    )
  }
  private status(actor: Db03Actor, afterCreatedMs: number, afterHoldId: string) {
    const { db } = this,
      { tenant } = actor
    const policies = new Map(
      Object.keys(days)
        .sort()
        .map((name) => [name, { category: name, days: days[name], automatic: false, revision: 0 }]),
    )
    for (const row of db.all('recovery.plans', tenant)) {
      const category = row.text('category')
      policies.set(category, {
        category,
        days: row.number('days'),
        automatic: row.number('automatic') === 1,
        revision: row.number('revision'),
      })
    }
    const install = found(db.one('installation'))
    let ready = true
    try {
      db.requireRecovery()
    } catch (e) {
      if (!(e instanceof Failure)) throw e
      ready = false
    }
    if (afterCreatedMs && !db.one('recovery.holdCursor', tenant, afterCreatedMs, afterHoldId))
      throw Failure.mismatch()
    const holds = db.all('recovery.holds', tenant, afterCreatedMs, afterHoldId)
    return {
      policies: [...policies.values()],
      recoveryPoint: install.number('recovery_point'),
      writerEpoch: install.number('writer_epoch'),
      ready,
      journal: db.config.environment.MIRA_DB03_JOURNAL_KEY !== undefined,
      holds: holds.slice(0, 100).map((r) => r.fields),
      more: holds.length > 100,
    }
  }
  private change(actor: Db03Actor, op: string, input: Json) {
    const { db, access } = this,
      { tenant } = actor,
      now = Date.now()
    switch (op) {
      case 'recovery.policy': {
        shape(input, 'requestId', 'category', 'expectedRevision', 'days', 'automatic')
        const name = category(input),
          days = positive(input, 'days')
        if (days > 3650) throw Failure.invalid()
        const automatic = bool(input, 'automatic')
        if (automatic) access.require(actor, 'recovery.cleanup')
        const revision = expected(input),
          current = db.one('recovery.policy', tenant, name)
        if (revision !== (current?.number('revision') ?? 0)) throw conflict()
        changed(
          db.update(
            'recovery.set',
            tenant,
            name,
            days,
            Number(automatic),
            now,
            now + day,
            actor.actor,
            revision,
          ),
        )
        return { category: name, revision: revision + 1, nextCheck: now + day }
      }
      case 'recovery.hold': {
        shape(input, 'requestId', 'category', 'objectId', 'reason')
        const holdId = Database.id(),
          name = category(input),
          object = id(input, 'objectId')
        if (!this.objects(tenant, name, now).some((row) => row.text('object_id') === object))
          throw Failure.invisible()
        const reason = choice(input, 'reason', 'dispute', 'billing', 'investigation', 'legal')
        changed(db.update('recovery.hold', tenant, holdId, name, object, actor.actor, reason, now))
        return { holdId, revision: 1 }
      }
      case 'recovery.release': {
        shape(input, 'requestId', 'holdId', 'expectedRevision')
        const revision = positive(input, 'expectedRevision')
        changed(db.update('recovery.release', now, actor.actor, tenant, id(input, 'holdId'), revision))
        return { released: true, revision: revision + 1 }
      }
      case 'recovery.preview': {
        shape(input, 'requestId', 'category')
        const name = category(input)
        const plan = this.plan(tenant, name, now)
        const previewId = this.save(tenant, actor.actor, name, plan, now)
        return {
          previewId,
          digest: plan.digest,
          eligible: plan.targets.length,
          candidates: access.permissions(actor).has('recovery.hold')
            ? plan.targets.slice(0, 50).map((row) => ({ objectId: row.text('object_id') }))
            : [],
          skipped: Object.values(plan.skipped).reduce((sum, n) => sum + n, 0),
          reasons: plan.skipped,
          expiresAt: now + 600000,
        }
      }
      case 'recovery.cleanup': {
        shape(input, 'requestId', 'previewId', 'digest')
        const previewId = id(input, 'previewId')
        const preview = found(db.one('recovery.plan', tenant, previewId, actor.actor))
        if (
          preview.fields.completed_ms !== null ||
          preview.number('expires_ms') <= now ||
          string(input, 'digest') !== preview.text('digest')
        )
          throw conflict()
        const plan = this.plan(tenant, preview.text('category'), now)
        if (plan.digest !== preview.text('digest')) throw conflict()
        return this.cleanup(tenant, previewId, plan, now)
      }
      default:
        throw Failure.invisible()
    }
  }
  private objects(tenant: string, category: string, cutoff: number) {
    const { db } = this
    switch (category) {
      case 'attachments':
        return db.all(db.enabled('intake') ? 'recovery.intakeFiles' : 'recovery.files', tenant, cutoff)
      case 'chats':
      case 'samples':
        return db.all('recovery.evidence', tenant, category, cutoff)
      case 'memories':
        return db.enabled('staff') ? db.all('recovery.memory', tenant, category, cutoff) : []
      case 'documents':
      case 'receipts':
        return db.enabled('enterprise') ? db.all('recovery.documents', tenant, category, cutoff) : []
      case 'knowledge':
        return db.enabled('knowledge') ? db.all('recovery.knowledge', tenant, category, cutoff) : []
      default:
        throw Failure.invalid()
    }
  }
  private plan(tenant: string, category: string, now: number): Plan {
    const { db } = this
    const current = db.one('recovery.policy', tenant, category)
    const revision = current?.number('revision') ?? 0
    const age = current?.number('days') ?? days[category]
    const pending = found(db.one('recovery.uncertain', tenant, now)).number('pending') === 1
    const targets: Row[] = [],
      skipped: Record<string, number> = {},
      decisions: string[] = []
    for (const row of this.objects(tenant, category, now - age * day)) {
      const key = row.text('object_id')
      const holds = db.all('recovery.retained', tenant, category, key).map((hold) => hold.text('hold_id'))
      const reason = holds.length
        ? 'hold'
        : pending
          ? 'pending'
          : row.number('shared') === 1
            ? 'shared'
            : row.number('bound') === 1
              ? 'evidence'
              : 'remove'
      if (reason === 'remove') targets.push(row)
      else skipped[reason] = (skipped[reason] ?? 0) + 1
      decisions.push(
        hash(
          key,
          row.text('content_id'),
          row.text('digest'),
          String(row.number('created_ms')),
          reason,
          holds.join(','),
        ),
      )
    }
    return {
      category,
      digest: hash(tenant, category, String(revision), digest(decisions)),
      revision,
      targets,
      skipped,
    }
  }
  private save(tenant: string, operator: string, category: string, plan: Plan, now: number) {
    const key = Database.id()
    changed(
      this.db.update(
        'recovery.work',
        tenant,
        key,
        category,
        operator,
        plan.revision,
        plan.digest,
        now,
        now + 600000,
      ),
    )
    return key
  }
  private cleanup(tenant: string, workId: string, plan: Plan, now: number) {
    const { db } = this
    db.requireRecovery()
    for (const row of plan.targets) {
      const key = row.text('object_id'),
        ref = row.text('content_id')
      if (plan.category === 'attachments') {
        this.access.load(tenant, 'file', ref)
        changed(db.update('recovery.unbind', tenant, key, ref, row.text('digest'), tenant, key))
        changed(db.update('recovery.erase', tenant, ref))
      } else {
        const purpose = row.text('purpose')
        this.access.load(tenant, purpose, ref)
        changed(db.update('recovery.eraseUnlinked', tenant, ref, purpose, row.text('digest')))
      }
      changed(db.update('recovery.gc', tenant, key, plan.category, workId, row.text('digest'), now))
    }
    changed(db.update('recovery.complete', now, plan.targets.length, tenant, workId, now))
    return { workId, removed: plan.targets.length, externalCopiesVerified: false }
  }
  tick() {
    const { db, access } = this
    for (const company of db.config.tenants) {
      const tenant = id(company, 'tenant')
      db.transaction(() => {
        const now = Date.now()
        for (const row of db.all('recovery.due', tenant, now)) {
          const operator = row.text('operator')
          if (
            !access.eligible(tenant, operator, 'recovery.cleanup') ||
            !access.eligible(tenant, operator, 'recovery.policy')
          )
            continue
          const category = row.text('category'),
            plan = this.plan(tenant, category, now)
          const work = this.save(tenant, operator, category, plan, now)
          const result = this.cleanup(tenant, work, plan, now)
          access.audit(tenant, operator, 'recovery.scheduled', work, plan.digest, result)
          changed(db.update('recovery.delay', now + day, tenant, category, plan.revision, now))
        }
      })
    }
  }
}
