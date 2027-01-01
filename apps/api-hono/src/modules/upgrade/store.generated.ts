// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  UpgradeOptionsView: { event_id: 'text', agent_id: 'text', version: 'int', asset_id: 'text', title: 'text', content_id: 'text', digest: 'text', next_version: 'int', kind: 'text', resource_id: 'text', reference_id: 'text', source_id: 'text', source_version: 'int', source_ref: 'int', source_digest: 'text', target_id: 'text', target_version: 'int', target_ref: 'int', target_digest: 'text', edits: 'int', modified: 'int', phase: 'text?', draft_id: 'text?', draft_rev: 'int?', actor: 'text?', identity_epoch: 'int?', membership_epoch: 'int?' },
  UpgradeBatchView: { batch_id: 'text', content_id: 'text', item_count: 'int' },
  UpgradeHistoryView: { batch_id: 'text', created_ms: 'int', item_count: 'int', processed: 'int' },
  UpgradeResultView: { phase: 'text' },
  UpgradeTrialView: { agent_id: 'text' },
} as const

export class UpgradeStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  upgradeOptions(q: Readonly<{ tenantId: string, spaceId: string, actor: string, identityEpoch: number, membershipEpoch: number, eventId: string, agentId: string, version: number, sourceId: string }>) {
    return this.#db.listBound('upgrade.options', 'text int int text tenant text text text text text int text', [q.actor, q.identityEpoch, q.membershipEpoch, q.spaceId, q.tenantId, q.spaceId, q.spaceId, q.spaceId, q.eventId, q.agentId, q.version, q.sourceId], views.UpgradeOptionsView)
  }
  upgradeOption(q: Readonly<{ tenantId: string, spaceId: string, actor: string, identityEpoch: number, membershipEpoch: number, eventId: string, agentId: string, version: number, sourceId: string }>) {
    return this.#db.readBound('upgrade.option', 'text int int text tenant text text text text text int text', [q.actor, q.identityEpoch, q.membershipEpoch, q.spaceId, q.tenantId, q.spaceId, q.spaceId, q.spaceId, q.eventId, q.agentId, q.version, q.sourceId], views.UpgradeOptionsView)
  }
  upgradeDecide(q: Readonly<{ tenantId: string, spaceId: string, eventId: string, agentId: string, version: number, actor: string, identityEpoch: number, membershipEpoch: number, sourceId: string, targetId: string, stamp: string, phase: string, reason: string | null, draftId: string | null, draftRev: number | null, changedMs: number }>) {
    return this.#db.writeBound('upgrade.decide', 'tenant text text text int text int int text text text text text? text? int? int', [q.tenantId, q.spaceId, q.eventId, q.agentId, q.version, q.actor, q.identityEpoch, q.membershipEpoch, q.sourceId, q.targetId, q.stamp, q.phase, q.reason, q.draftId, q.draftRev, q.changedMs])
  }
  upgradeBegin(q: Readonly<{ tenantId: string, spaceId: string, actor: string, identityEpoch: number, membershipEpoch: number, batchId: string, requestId: string, contentId: string, itemCount: number, createdMs: number }>) {
    return this.#db.writeBound('upgrade.begin', 'tenant text text int int text text text int int', [q.tenantId, q.spaceId, q.actor, q.identityEpoch, q.membershipEpoch, q.batchId, q.requestId, q.contentId, q.itemCount, q.createdMs])
  }
  upgradeBatch(q: Readonly<{ tenantId: string, spaceId: string, actor: string, identityEpoch: number, membershipEpoch: number, batchId: string }>) {
    return this.#db.readBound('upgrade.batch', 'tenant text text int int text', [q.tenantId, q.spaceId, q.actor, q.identityEpoch, q.membershipEpoch, q.batchId], views.UpgradeBatchView)
  }
  upgradeHistory(q: Readonly<{ tenantId: string, spaceId: string, actor: string, identityEpoch: number, membershipEpoch: number, batchId: string, requestId: string }>) {
    return this.#db.listBound('upgrade.history', 'tenant text text int int text text text text', [q.tenantId, q.spaceId, q.actor, q.identityEpoch, q.membershipEpoch, q.batchId, q.batchId, q.requestId, q.requestId], views.UpgradeHistoryView)
  }
  upgradeResult(q: Readonly<{ tenantId: string, spaceId: string, batchId: string, slot: number }>) {
    return this.#db.readBound('upgrade.result', 'tenant text text int', [q.tenantId, q.spaceId, q.batchId, q.slot], views.UpgradeResultView)
  }
  upgradeFinish(q: Readonly<{ tenantId: string, spaceId: string, batchId: string, slot: number, phase: string, checkedMs: number }>) {
    return this.#db.writeBound('upgrade.finish', 'tenant text text int text int', [q.tenantId, q.spaceId, q.batchId, q.slot, q.phase, q.checkedMs])
  }
  upgradeTrial(q: Readonly<{ tenantId: string, spaceId: string, draftId: string }>) {
    return this.#db.readBound('upgrade.trial', 'tenant text text', [q.tenantId, q.spaceId, q.draftId], views.UpgradeTrialView)
  }
}
