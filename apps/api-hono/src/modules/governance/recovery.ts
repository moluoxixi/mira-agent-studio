import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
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
  type Actor,
  type Json,
} from '../core/public.ts'
import { type RecoverySources } from './services.ts'
import { GovernanceStore } from './store.generated.ts'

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
  targets: (
    | Views['RecoveryDocumentsView']
    | Views['RecoveryFilesView']
    | Views['RecoveryKnowledgeView']
    | Views['RecoveryMemoryView']
    | Views['RecoveryIntakeFilesView']
  )[]
  skipped: Record<string, number>
}

function category(input: Json) {
  const name = id(input, 'category')
  if (!Object.hasOwn(days, name)) throw Failure.invalid()
  return name
}
export class Recovery {
  private readonly inputs: RecoverySources
  readonly #governanceStore: GovernanceStore
  private readonly db: Database
  private readonly access: Access
  constructor(db: Database, access: Access, inputs: RecoverySources) {
    this.inputs = inputs
    this.#governanceStore = new GovernanceStore(db)
    this.db = db
    this.access = access
  }
  handle(actor: Actor, op: string, input: Json) {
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
  private status(actor: Actor, afterCreatedMs: number, afterHoldId: string) {
    const { db } = this,
      { tenant } = actor
    const policies = new Map(
      Object.keys(days)
        .sort()
        .map((name) => [name, { category: name, days: days[name], automatic: false, revision: 0 }]),
    )
    for (const row of this.#governanceStore.recoveryPlans({ tenantId: tenant })) {
      const category = row.category
      policies.set(category, {
        category,
        days: row.days,
        automatic: row.automatic === 1,
        revision: row.revision,
      })
    }
    const install = db.checkpoint()
    let ready = true
    try {
      db.requireRecovery()
    } catch (e) {
      if (!(e instanceof Failure)) throw e
      ready = false
    }
    if (
      afterCreatedMs &&
      !this.#governanceStore.recoveryHoldCursor({
        tenantId: tenant,
        createdMs: afterCreatedMs,
        holdId: afterHoldId,
      })
    )
      throw Failure.mismatch()
    const holds = this.#governanceStore.recoveryHolds({
      tenantId: tenant,
      createdMs: afterCreatedMs,
      holdId: afterHoldId,
    })
    return {
      policies: [...policies.values()],
      recoveryPoint: install.recovery_point,
      writerEpoch: install.writer_epoch,
      ready,
      journal: db.config.environment.MIRA_DB03_JOURNAL_KEY !== undefined,
      holds: holds.slice(0, 100),
      more: holds.length > 100,
    }
  }
  private change(actor: Actor, op: string, input: Json) {
    const { access } = this,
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
          current = this.#governanceStore.recoveryPolicy({ tenantId: tenant, category: name })
        if (revision !== (current?.revision ?? 0)) throw conflict()
        changed(
          this.#governanceStore.recoverySet({
            tenantId: tenant,
            category: name,
            days,
            automatic: Number(automatic),
            updatedMs: now,
            nextCheckMs: now + day,
            operator: actor.actor,
            revision,
          }),
        )
        return { category: name, revision: revision + 1, nextCheck: now + day }
      }
      case 'recovery.hold': {
        shape(input, 'requestId', 'category', 'objectId', 'reason')
        const holdId = Database.id(),
          name = category(input),
          object = id(input, 'objectId')
        if (!this.objects(tenant, name, now).some((row) => row.object_id === object))
          throw Failure.invisible()
        const reason = choice(input, 'reason', 'dispute', 'billing', 'investigation', 'legal')
        changed(
          this.#governanceStore.recoveryHold({
            tenantId: tenant,
            holdId,
            scope: name,
            objectId: object,
            actor: actor.actor,
            reason,
            createdMs: now,
          }),
        )
        return { holdId, revision: 1 }
      }
      case 'recovery.release': {
        shape(input, 'requestId', 'holdId', 'expectedRevision')
        const revision = positive(input, 'expectedRevision')
        changed(
          this.#governanceStore.recoveryRelease({
            releasedMs: now,
            releasedBy: actor.actor,
            tenantId: tenant,
            holdId: id(input, 'holdId'),
            revision,
          }),
        )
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
            ? plan.targets.slice(0, 50).map((row) => ({ objectId: row.object_id }))
            : [],
          skipped: Object.values(plan.skipped).reduce((sum, n) => sum + n, 0),
          reasons: plan.skipped,
          expiresAt: now + 600000,
        }
      }
      case 'recovery.cleanup': {
        shape(input, 'requestId', 'previewId', 'digest')
        const previewId = id(input, 'previewId')
        const preview = found(
          this.#governanceStore.recoveryPlan({ tenantId: tenant, workId: previewId, actor: actor.actor }),
        )
        if (
          preview.completed_ms !== null ||
          preview.expires_ms <= now ||
          string(input, 'digest') !== preview.digest
        )
          throw conflict()
        const plan = this.plan(tenant, preview.category, now)
        if (plan.digest !== preview.digest) throw conflict()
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
        return db.enabled('intake')
          ? this.inputs.intake.files({ tenantId: tenant, createdMs: cutoff })
          : this.#governanceStore.recoveryFiles({ tenantId: tenant, createdMs: cutoff })
      case 'chats':
      case 'samples':
        return this.#governanceStore.recoveryEvidence({ tenantId: tenant, category, cutoff })
      case 'memories':
        return db.enabled('staff') ? this.inputs.staff.memory({ tenantId: tenant, category, cutoff }) : []
      case 'documents':
      case 'receipts':
        return db.enabled('enterprise')
          ? this.inputs.enterprise.documents({ tenantId: tenant, category, cutoff })
          : []
      case 'knowledge':
        return db.enabled('knowledge')
          ? this.inputs.knowledge.documents({ tenantId: tenant, category, cutoff })
          : []
      default:
        throw Failure.invalid()
    }
  }
  private plan(tenant: string, category: string, now: number): Plan {
    const current = this.#governanceStore.recoveryPolicy({ tenantId: tenant, category })
    const revision = current?.revision ?? 0
    const age = current?.days ?? days[category]
    const pending =
      found(this.#governanceStore.recoveryUncertain({ tenantId: tenant, nowMs: now })).pending === 1
    const targets: (
        | Views['RecoveryDocumentsView']
        | Views['RecoveryFilesView']
        | Views['RecoveryKnowledgeView']
        | Views['RecoveryMemoryView']
      )[] = [],
      skipped: Record<string, number> = {},
      decisions: string[] = []
    for (const row of this.objects(tenant, category, now - age * day)) {
      const key = row.object_id
      const holds = this.#governanceStore
        .recoveryRetained({ tenantId: tenant, scope: category, objectId: key })
        .map((hold) => hold.hold_id)
      const reason = holds.length
        ? 'hold'
        : pending
          ? 'pending'
          : row.shared === 1
            ? 'shared'
            : row.bound === 1
              ? 'evidence'
              : 'remove'
      if (reason === 'remove') targets.push(row)
      else skipped[reason] = (skipped[reason] ?? 0) + 1
      decisions.push(hash(key, row.content_id, row.digest, String(row.created_ms), reason, holds.join(',')))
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
      this.#governanceStore.recoveryWork({
        tenantId: tenant,
        workId: key,
        category,
        actor: operator,
        policyRev: plan.revision,
        digest: plan.digest,
        createdMs: now,
        expiresMs: now + 600000,
      }),
    )
    return key
  }
  private cleanup(tenant: string, workId: string, plan: Plan, now: number) {
    const { db } = this
    db.requireRecovery()
    for (const row of plan.targets) {
      const key = row.object_id,
        ref = row.content_id
      if (plan.category === 'attachments') {
        this.access.load(tenant, 'file', ref)
        changed(
          this.#governanceStore.recoveryUnbind({
            tenantId: tenant,
            fileId: key,
            contentId: ref,
            digest: row.digest,
          }),
        )
        changed(this.#governanceStore.recoveryErase({ tenantId: tenant, contentId: ref }))
      } else {
        const purpose = row.purpose
        this.access.load(tenant, purpose, ref)
        changed(
          this.#governanceStore.recoveryEraseUnlinked({
            tenantId: tenant,
            contentId: ref,
            purpose,
            digest: row.digest,
          }),
        )
      }
      changed(
        this.#governanceStore.recoveryGc({
          tenantId: tenant,
          objectId: key,
          category: plan.category,
          workId,
          objectDigest: row.digest,
          removedMs: now,
        }),
      )
    }
    changed(
      this.#governanceStore.recoveryComplete({
        completedMs: now,
        removed: plan.targets.length,
        tenantId: tenant,
        workId,
        expiresMs: now,
      }),
    )
    return { workId, removed: plan.targets.length, externalCopiesVerified: false }
  }
  tick() {
    const { db, access } = this
    for (const company of db.config.tenants) {
      const tenant = id(company, 'tenant')
      db.transaction(() => {
        const now = Date.now()
        for (const row of this.#governanceStore.recoveryDue({ tenantId: tenant, nextCheckMs: now })) {
          const operator = row.operator
          if (
            !access.eligible(tenant, operator, 'recovery.cleanup') ||
            !access.eligible(tenant, operator, 'recovery.policy')
          )
            continue
          const category = row.category,
            plan = this.plan(tenant, category, now)
          const work = this.save(tenant, operator, category, plan, now)
          const result = this.cleanup(tenant, work, plan, now)
          access.audit(tenant, operator, 'recovery.scheduled', work, plan.digest, result)
          changed(
            this.#governanceStore.recoveryDelay({
              nextCheckMs: now + day,
              tenantId: tenant,
              category,
              revision: plan.revision,
              previousNextCheckMs: now,
            }),
          )
        }
      })
    }
  }
}
