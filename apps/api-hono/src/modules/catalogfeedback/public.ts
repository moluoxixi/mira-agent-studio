import { isFeedbackInput, type FeedbackInput, type FeedbackRecord } from '@mira/contracts/catalog-maintenance'
import type { MatchingPlan } from '@mira/contracts/matching'
import type { Access } from '../access/public.ts'
import { type CatalogOps } from '../catalogops/public.ts'
import {
  Failure,
  conflict,
  digest,
  hash,
  space,
  type Actor,
  type Database,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Matching } from '../matching/public.ts'

const op = 'creation.feedback'
const path = (requirementId: string, kind: string) => requirementId + ':' + kind
const target = (
  item: Pick<MatchingPlan['selections'][number], 'ref' | 'digest'> | { expectedKind: string },
) => ('ref' in item ? hash('selection', digest(item.ref), item.digest) : hash('gap', item.expectedKind))

export class CatalogFeedback {
  private readonly ops: CatalogOps
  static readonly ROUTES: Routes = { creation: ['feedback'] }
  private readonly db: Database
  private readonly access: Access
  private readonly matching: Matching

  constructor(db: Database, access: Access, matching: Matching, ops: CatalogOps) {
    this.ops = ops
    this.db = db
    this.access = access
    this.matching = matching
  }

  private batch(a: Actor, input: FeedbackInput) {
    this.access.require(a, op)
    const { creationId, planId } = input
    const plan = this.matching.current(a, creationId, planId)
    const targets = new Map<string, string>()
    for (const item of plan.selections) targets.set(path(item.requirementId, item.ref.kind), target(item))
    for (const item of plan.gaps) targets.set(path(item.requirementId, item.expectedKind), target(item))
    const scope = { creationId, planId }
    const items = this.ops.feedback(a, creationId, planId).map((row) => {
      if (
        row.revision !== plan.revision ||
        targets.get(path(row.requirement_id, row.kind)) !== row.target_hash
      )
        throw conflict()
      return { requirementId: row.requirement_id, kind: row.kind, reason: row.reason }
    })
    return { scope, plan, targets, items }
  }

  private check(a: Actor, input: FeedbackRecord) {
    const { scope, plan, targets, items } = this.batch(a, input)
    const { requirementId, reason } = input
    const kind = 'ref' in input ? input.ref.kind : input.expectedKind
    const targetHash = target(input)
    if (input.expectedRevision !== plan.revision) throw conflict()
    if (targets.get(path(requirementId, kind)) !== targetHash) throw Failure.invisible()
    const prior = items.find((item) => item.requirementId === requirementId && item.kind === kind)
    if (prior && prior.reason !== reason) throw conflict()
    return {
      scope,
      prior,
      targetHash,
      receipt: { planId: scope.planId, revision: plan.revision, requirementId, kind, reason },
    }
  }

  async handle(a: Actor, operation: string, input: Json) {
    if (operation !== op) throw Failure.invisible()
    space(a)
    if (!isFeedbackInput(input)) throw Failure.invalid()
    this.db.transaction(() => this.access.require(a, op))
    // Check live gateway evidence before the local transaction, even on replay.
    await this.matching.read(a, input.creationId, input.planId)
    if (input.action === 'list')
      return this.db.transaction(() => {
        const { plan, items } = this.batch(a, input)
        return {
          planId: plan.planId,
          revision: plan.revision,
          unmet: plan.gaps.length,
          estimatedE8: plan.costE8,
          items,
        }
      })
    return this.access.resourceCommand(
      a,
      op,
      input,
      () => {
        const { scope, prior, targetHash, receipt } = this.check(a, input)
        if (!prior) this.ops.recordFeedback(a, { ...scope, ...receipt, targetHash })
        return receipt
      },
      op,
      () => {
        if (!this.check(a, input).prior) throw conflict()
      },
    )
  }
}
