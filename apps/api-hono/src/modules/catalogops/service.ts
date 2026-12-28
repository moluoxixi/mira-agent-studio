import {
  isReviewInput,
  isReviewQueue,
  type PendingReview,
  isRepairInput,
  isTermInput,
  type CatalogHealth,
  type DescriptionReview,
  type TermInput,
} from '@mira/contracts/catalog-maintenance'
import type { Db03Access } from '../access/public.ts'
import { reference, type Db03Capabilities } from '../capabilities/public.ts'
import {
  Failure,
  changed,
  conflict,
  digest,
  found,
  hash,
  positive,
  revision,
  sha256,
  space,
  string,
  type Database,
  type Db03Actor,
  type Json,
  type Routes,
} from '../core/public.ts'

const termsPageSize = 100
const tenant = '@tenant'
const terms = 'capabilities.terms'
const aliases = 'capabilities.aliases'
const review = 'capabilities.reviewDescription'
const repair = 'capabilities.repair'
type Repair = (a: Db03Actor, rebuild: boolean, expectedRevision: number) => CatalogHealth

export class Db03CatalogOps {
  static readonly ROUTES: Routes = { capabilities: ['terms', 'reviewDescription', 'repair'] }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly capabilities: Db03Capabilities
  private repair?: Repair

  attachRepair(value: Repair) {
    this.repair = value
  }

  constructor(db: Database, access: Db03Access, capabilities: Db03Capabilities) {
    this.db = db
    this.access = access
    this.capabilities = capabilities
  }

  handle(a: Db03Actor, op: string, input: Json) {
    space(a)
    if (op === terms) return this.maintain(a, input)
    if (op === review)
      return input.action === 'pending'
        ? this.db.transaction(() => this.queue(a, input))
        : this.review(a, input)
    if (op === repair) return this.rebuild(a, input)
    throw Failure.invisible()
  }

  private rebuild(a: Db03Actor, input: Json) {
    if (!isRepairInput(input)) throw Failure.invalid()
    const status = () => {
      this.access.require(a, repair)
      if (!this.repair) throw Failure.unavailable()
      return this.repair(a, false, 0)
    }
    if (input.action === 'status') return this.db.transaction(status)
    return this.access.resourceCommand(
      a,
      repair,
      input,
      () => {
        if (!this.repair) throw Failure.unavailable()
        return this.repair(a, true, input.expectedRevision)
      },
      repair,
      (receipt) => {
        if (digest(status()) !== digest(receipt)) throw conflict()
      },
    )
  }

  // Callers have already checked the source or authorized a scoped directory read.
  approved(a: Db03Actor, capabilityId: string, digest: string) {
    return (
      this.db.catalogops.catalogOpsApproved({
        tenantId: a.tenant,
        spaceId: space(a),
        capabilityId,
        digest,
      }) ?? null
    )
  }

  terms(tenantId: string, spaceId: string) {
    const result: { term: string; definition: string; ambiguous: boolean }[] = []
    let afterTerm = ''
    let afterSpace = ''
    for (;;) {
      const rows = this.db.catalogops.catalogOpsTerms({
        tenantId,
        spaceId,
        activeOnly: 1,
        afterTerm,
        afterSpace,
        take: termsPageSize,
      })
      for (const row of rows)
        result.push({ term: row.term, definition: row.definition, ambiguous: !!row.ambiguous })
      if (rows.length < termsPageSize) return result
      const last = rows[rows.length - 1]
      afterTerm = last.term
      afterSpace = last.space_id
    }
  }

  private watermark(a: Db03Actor, spaceId: string) {
    return found(this.db.catalogops.catalogOpsWatermark({ tenantId: a.tenant, spaceId })).sequence
  }

  revisions(a: Db03Actor) {
    return { enterprise: this.watermark(a, tenant), local: this.watermark(a, space(a)) }
  }

  private notifyChange(
    a: Db03Actor,
    spaceId: string,
    capabilityId: string | null,
    term: string | null,
    revision: number,
    changedMs: number,
  ) {
    changed(
      this.db.catalogops.catalogOpsNotify({
        tenantId: a.tenant,
        spaceId,
        sequence: this.watermark(a, spaceId) + 1,
        kind: term === null ? 'description' : 'term',
        capabilityId,
        term,
        revision,
        changedMs,
      }),
    )
  }

  private maintain(a: Db03Actor, input: Json) {
    if (!isTermInput(input)) throw Failure.invalid()
    if (input.action === 'list') return this.db.transaction(() => this.page(a, input))
    const { scope, reason } = input
    const spaceId = scope === 'enterprise' ? tenant : space(a)
    const term = input.term.normalize('NFKC')
    const key = { tenantId: a.tenant, spaceId, term }
    return this.access.resourceCommand(
      a,
      terms,
      input,
      () => {
        const store = this.db.catalogops
        const prior = store.catalogOpsTerm(key)
        const next = revision(input, prior?.revision ?? 0)
        const state = input.action === 'save' ? 'active' : 'retired'
        const change = { ...key, actor: a.actor, changedMs: Date.now(), reason }
        if (input.action === 'retire' && prior?.state !== 'active') throw conflict()
        if (!prior) {
          if (input.action !== 'save') throw conflict()
          changed(store.catalogOpsInsertTerm({ ...change, definition: input.definition }))
        } else {
          changed(
            store.catalogOpsUpdateTerm({
              ...change,
              expectedRevision: prior.revision,
              state,
              definition: input.action === 'save' ? input.definition : prior.definition,
            }),
          )
        }
        this.notifyChange(a, spaceId, null, term, next, change.changedMs)
        return { term, state, scope, revision: next }
      },
      spaceId === tenant ? terms : aliases,
    )
  }

  private pageCursor(a: Db03Actor, purpose: string, pageToken?: string) {
    const { secrets, installationId } = this.access.config
    const spaceId = space(a)
    const scope = hash(
      purpose,
      installationId,
      a.tenant,
      spaceId,
      a.actor,
      String(a.identityEpoch),
      String(this.access.member(a, spaceId)),
    )
    const { enterprise, local } = this.revisions(a)
    let cursor: Json | undefined
    if (pageToken) {
      const encoded = pageToken.slice(64)
      const sealed = Buffer.from(encoded, 'base64url')
      if (sealed.toString('base64url') !== encoded) throw Failure.invalid()
      try {
        cursor = secrets.open(scope, sealed, pageToken.slice(0, 64))
      } catch {
        throw Failure.invalid()
      }
      if (
        cursor.enterprise !== enterprise ||
        cursor.space !== local ||
        positive(cursor, 'expiresMs') <= Date.now()
      )
        throw conflict()
    }
    function next(payload: Json) {
      const bytes = Buffer.from(
        JSON.stringify({ ...payload, enterprise, space: local, expiresMs: Date.now() + 900_000 }),
      )
      return sha256(bytes) + secrets.seal(scope, bytes).toString('base64url')
    }
    return { cursor, next, spaceId }
  }

  private page(a: Db03Actor, input: Extract<TermInput, { action: 'list' }>) {
    const rights = this.access.permissions(a)
    if (!rights.has(terms) && !rights.has(aliases)) throw Failure.forbidden()
    const size = Math.min(input.pageSize || 20, 100)
    const { cursor, next, spaceId } = this.pageCursor(a, terms, input.pageToken)
    const rows = this.db.catalogops.catalogOpsTerms({
      tenantId: a.tenant,
      spaceId,
      activeOnly: 0,
      afterTerm: cursor ? string(cursor, 'term') : '',
      afterSpace: cursor ? string(cursor, 'area') : '',
      take: size + 1,
    })
    const items = rows.slice(0, size).map(({ space_id, term, definition, state, revision, ambiguous }) => ({
      scope: space_id === tenant ? 'enterprise' : 'space',
      term,
      definition,
      state,
      revision,
      ambiguous: !!ambiguous,
    }))
    if (rows.length <= size) return { items }
    const last = rows[size - 1]
    return { items, nextPageToken: next({ term: last.term, area: last.space_id }) }
  }

  private queue(a: Db03Actor, input: Json) {
    this.access.require(a, review)
    this.access.require(a, 'capabilities.describe')
    if (!isReviewQueue(input)) throw Failure.invalid()
    const { mine, kind } = input
    const { cursor, next, spaceId } = this.pageCursor(a, hash(review, kind, String(mine)), input.pageToken)
    let after = cursor ? string(cursor, 'after') : ''
    const items: PendingReview[] = []
    const person = this.access.person(a.tenant, a.actor)
    for (;;) {
      const rows = this.db.catalogops.catalogOpsPending({
        tenantId: a.tenant,
        spaceId,
        person,
        mine: mine ? 1 : 0,
        kind,
        after,
      })
      for (const row of rows) {
        after = row.capability_id
        const ref = reference(row)
        try {
          const local = this.capabilities.local(a, ref)
          if (local.capabilityId !== after || local.definition.digest !== row.source_digest) continue
          if (items.length === 20) return { items, nextPageToken: next({ after: items[19].capabilityId }) }
          items.push({
            capabilityId: after,
            ref,
            sourceTitle: local.definition.title,
            sourceRevision: row.source_revision,
            revision: row.revision,
            title: row.title,
            reason: row.reason,
          })
        } catch (error) {
          if (!(error instanceof Failure) || error.status >= 500) throw error
        }
      }
      if (rows.length < 50) return { items }
    }
  }

  private async review(a: Db03Actor, input: Json) {
    const { db, access, capabilities } = this
    const actor = { tenantId: a.tenant, spaceId: space(a) }
    const membership = db.transaction(() => {
      access.require(a, review)
      return access.member(a, actor.spaceId)
    })
    if (!isReviewInput(input)) throw Failure.invalid()
    const { capabilityId, definition } = await capabilities.describe(a, input.ref, 'lookupOnly' in input)
    const key = { ...actor, capabilityId }
    const { digest } = definition
    const source = () => {
      access.require(a, review)
      access.require(a, 'capabilities.describe')
      const row = found(db.capabilities.capabilityGet({ tenantId: a.tenant, capabilityId }))
      if (
        access.member(a, actor.spaceId) !== membership ||
        row.state !== 'active' ||
        row.digest !== digest ||
        !(
          actor.spaceId === row.source_space ||
          (row.source_space === tenant && row.kind === 'knowledge' && actor.spaceId === row.target_space)
        )
      )
        throw Failure.invisible()
      if (input.action !== 'read' && input.sourceRevision !== row.revision) throw conflict()
      return row.revision
    }
    const store = db.catalogops
    if (input.action === 'read')
      return db.transaction(() => {
        const sourceRevision = source()
        const current = store.catalogOpsDescription(key)
        const result: DescriptionReview = {
          sourceRevision,
          revision: current?.revision ?? 0,
          sourceTitle: definition.title,
        }
        const approved = this.approved(a, capabilityId, digest)
        if (approved) result.approved = approved
        if (current && current.source_revision === sourceRevision && current.source_digest === digest) {
          const { state, title, reason, proposer, decision_reason } = current
          if (state !== 'pending' && state !== 'approved' && state !== 'rejected') throw Failure.mismatch()
          result.review = { state, title, reason, own: proposer === access.person(a.tenant, a.actor) }
          if (decision_reason !== null) result.review.decisionReason = decision_reason
        }
        return result
      })
    return access.resourceCommand(
      a,
      review,
      input,
      () => {
        const sourceRevision = source()
        const current = store.catalogOpsDescription(key)
        const next = revision(input, current?.revision ?? 0)
        const pending =
          current?.source_revision === sourceRevision &&
          current.source_digest === digest &&
          current.state === 'pending'
        const change = {
          ...key,
          digest,
          sourceRevision,
          actor: access.person(a.tenant, a.actor),
          reason: input.reason,
        }
        const now = Date.now()
        if (input.action === 'propose') {
          if (pending) throw conflict()
          changed(store.catalogOpsPropose({ ...change, revision: next, title: input.title, proposedMs: now }))
          return { state: 'pending', revision: next }
        }
        if (!pending) throw conflict()
        if (current.proposer === change.actor) throw Failure.forbidden()
        const state = input.action === 'approve' ? 'approved' : 'rejected'
        changed(
          store.catalogOpsDecide({ ...change, state, expectedRevision: current.revision, decidedMs: now }),
        )
        if (state === 'approved') this.notifyChange(a, actor.spaceId, capabilityId, null, next, now)
        return { state, revision: next }
      },
      review,
      source,
    )
  }
}
