// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  SoulLatestView: { tenant_id: 'text', space_id: 'text', asset_id: 'text', revision: 'int', author: 'text', title: 'text', content_id: 'text', digest: 'text', state: 'text', created_ms: 'int', published_ms: 'int?' },
  SoulListView: { id: 'text', title: 'text', revision: 'int', state: 'text', author: 'text', digest: 'text', imported: 'int' },
  CatalogActiveView: { present: 'int' },
  CatalogListView: { itemId: 'text', source: 'text', target: 'text', kind: 'text', title: 'text', version: 'int', mode: 'text', state: 'text', expiresMs: 'int', revision: 'int', localId: 'text?', received: 'text?', author: 'text', digest: 'text', submitted_ms: 'int' },
  CatalogTotalsView: { inbound: 'int', sent: 'int', pending: 'int' },
  CatalogGetView: { tenant_id: 'text', item_id: 'text', review_id: 'text', space_id: 'text', kind: 'text', asset_id: 'text', revision: 'int', asset_digest: 'text', title: 'text', target_id: 'text', delivery_mode: 'text', grant_id: 'text', grant_rev: 'int', portable_id: 'text', expires_ms: 'int', state: 'text', item_rev: 'int', author: 'text', digest: 'text', review_state: 'text', grant_state: 'text', policy_state: 'text', policy_id: 'text', policy_rev: 'int', valid_from: 'int', grant_end: 'int' },
  CatalogTransferView: { tenant_id: 'text', transfer_id: 'text', item_id: 'text', space_id: 'text', receiver: 'text', local_id: 'text', delivery_mode: 'text', received_ms: 'int', state: 'text' },
  IndexSkillsView: { position: 'int', space_id: 'text', asset_id: 'text', revision: 'int', title: 'text', digest: 'text' },
  IndexOffersView: { position: 'int', item_id: 'text', expires_ms: 'int', space_id: 'text', kind: 'text', asset_id: 'text', revision: 'int', title: 'text', asset_digest: 'text', target_id: 'text', delivery_mode: 'text', matched: 'int' },
} as const

export class ContentStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  soulLatest(q: Readonly<{ tenantId: string, spaceId: string, assetId: string }>) {
    return this.#db.readBound('soul.latest', 'tenant text text', [q.tenantId, q.spaceId, q.assetId], views.SoulLatestView)
  }
  soulVersion(q: Readonly<{ tenantId: string, spaceId: string, assetId: string, revision: number }>) {
    return this.#db.readBound('soul.version', 'tenant text text int', [q.tenantId, q.spaceId, q.assetId, q.revision], views.SoulLatestView)
  }
  soulSave(q: Readonly<{ tenantId: string, spaceId: string, assetId: string, revision: number, author: string, title: string, contentId: string, digest: string, createdMs: number }>) {
    return this.#db.writeBound('soul.save', 'tenant text text int text text text text int', [q.tenantId, q.spaceId, q.assetId, q.revision, q.author, q.title, q.contentId, q.digest, q.createdMs])
  }
  soulPublish(q: Readonly<{ publishedMs: number | null, tenantId: string, spaceId: string, assetId: string, revision: number, author: string }>) {
    return this.#db.writeBound('soul.publish', 'int? tenant text text int text', [q.publishedMs, q.tenantId, q.spaceId, q.assetId, q.revision, q.author])
  }
  soulList(q: Readonly<{ tenantId: string, spaceId: string, author: string }>) {
    return this.#db.listBound('soul.list', 'tenant text text', [q.tenantId, q.spaceId, q.author], views.SoulListView)
  }
  skillLatest(q: Readonly<{ tenantId: string, spaceId: string, assetId: string }>) {
    return this.#db.readBound('skill.latest', 'tenant text text', [q.tenantId, q.spaceId, q.assetId], views.SoulLatestView)
  }
  skillVersion(q: Readonly<{ tenantId: string, spaceId: string, assetId: string, revision: number }>) {
    return this.#db.readBound('skill.version', 'tenant text text int', [q.tenantId, q.spaceId, q.assetId, q.revision], views.SoulLatestView)
  }
  skillSave(q: Readonly<{ tenantId: string, spaceId: string, assetId: string, revision: number, author: string, title: string, contentId: string, digest: string, createdMs: number }>) {
    return this.#db.writeBound('skill.save', 'tenant text text int text text text text int', [q.tenantId, q.spaceId, q.assetId, q.revision, q.author, q.title, q.contentId, q.digest, q.createdMs])
  }
  skillPublish(q: Readonly<{ publishedMs: number | null, tenantId: string, spaceId: string, assetId: string, revision: number, author: string }>) {
    return this.#db.writeBound('skill.publish', 'int? tenant text text int text', [q.publishedMs, q.tenantId, q.spaceId, q.assetId, q.revision, q.author])
  }
  skillList(q: Readonly<{ tenantId: string, spaceId: string, author: string }>) {
    return this.#db.listBound('skill.list', 'tenant text text', [q.tenantId, q.spaceId, q.author], views.SoulListView)
  }
  skillFreeze(q: Readonly<{ tenantId: string, spaceId: string, assetId: string, revision: number, contentId: string, slug: string, digest: string, publishedMs: number }>) {
    return this.#db.writeBound('skill.freeze', 'tenant text text int text text text int', [q.tenantId, q.spaceId, q.assetId, q.revision, q.contentId, q.slug, q.digest, q.publishedMs])
  }
  skillFile(q: Readonly<{ tenantId: string, spaceId: string, assetId: string, revision: number, pathHash: string, encoding: string, sizeBytes: number, digest: string }>) {
    return this.#db.writeBound('skill.file', 'tenant text text int text text int text', [q.tenantId, q.spaceId, q.assetId, q.revision, q.pathHash, q.encoding, q.sizeBytes, q.digest])
  }
  skillReceipt(q: Readonly<{ tenantId: string, receiptId: string, spaceId: string, actor: string, contentId: string, digest: string, receivedMs: number }>) {
    return this.#db.writeBound('skill.receipt', 'tenant text text text text text int', [q.tenantId, q.receiptId, q.spaceId, q.actor, q.contentId, q.digest, q.receivedMs])
  }
  reviewStart(q: Readonly<{ tenantId: string, reviewId: string, spaceId: string, kind: string, target: string, digest: string, author: string, submittedMs: number }>) {
    return this.#db.writeBound('review.start', 'tenant text text text text text text int', [q.tenantId, q.reviewId, q.spaceId, q.kind, q.target, q.digest, q.author, q.submittedMs])
  }
  reviewDecide(q: Readonly<{ state: string, reviewer: string | null, decidedMs: number | null, tenantId: string, spaceId: string, reviewId: string, kind: string, digest: string, author: string }>) {
    return this.#db.writeBound('review.decide', 'text text? int? tenant text text text text text', [q.state, q.reviewer, q.decidedMs, q.tenantId, q.spaceId, q.reviewId, q.kind, q.digest, q.author])
  }
  policyStart(q: Readonly<{ tenantId: string, policyId: string, resourceKind: string, resourceId: string, action: string, state: string }>) {
    return this.#db.writeBound('policy.start', 'tenant text text text text text', [q.tenantId, q.policyId, q.resourceKind, q.resourceId, q.action, q.state])
  }
  policyGrant(q: Readonly<{ tenantId: string, grantId: string, policyId: string, targetKind: string, targetId: string, state: string, validFrom: number, expiresMs: number }>) {
    return this.#db.writeBound('policy.grant', 'tenant text text text text text int int', [q.tenantId, q.grantId, q.policyId, q.targetKind, q.targetId, q.state, q.validFrom, q.expiresMs])
  }
  policyChange(q: Readonly<{ state: string, tenantId: string, policyId: string, policyRev: number, previousState: string }>) {
    return this.#db.writeBound('policy.change', 'text tenant text int text', [q.state, q.tenantId, q.policyId, q.policyRev, q.previousState])
  }
  policyChangeGrant(q: Readonly<{ state: string, tenantId: string, grantId: string, grantRev: number, previousState: string }>) {
    return this.#db.writeBound('policy.changeGrant', 'text tenant text int text', [q.state, q.tenantId, q.grantId, q.grantRev, q.previousState])
  }
  catalogActive(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.readBound('catalog.active', 'tenant text', [q.tenantId, q.spaceId], views.CatalogActiveView)
  }
  catalogSubmit(q: Readonly<{ tenantId: string, itemId: string, reviewId: string, spaceId: string, kind: string, assetId: string, revision: number, assetDigest: string, title: string, targetId: string, deliveryMode: string, grantId: string, portableId: string, expiresMs: number }>) {
    return this.#db.writeBound('catalog.submit', 'tenant text text text text text int text text text text text text int', [q.tenantId, q.itemId, q.reviewId, q.spaceId, q.kind, q.assetId, q.revision, q.assetDigest, q.title, q.targetId, q.deliveryMode, q.grantId, q.portableId, q.expiresMs])
  }
  catalogList(q: Readonly<{ tenantId: string, spaceId: string, view: string, beforeMs: number, afterId: string }>) {
    return this.#db.listBound('catalog.list', 'tenant text text text text text text text text text text text int int text', [q.tenantId, q.spaceId, q.spaceId, q.view, q.view, q.spaceId, q.view, q.spaceId, q.view, q.spaceId, q.view, q.spaceId, q.beforeMs, q.beforeMs, q.afterId], views.CatalogListView)
  }
  catalogByItem(q: Readonly<{ tenantId: string, spaceId: string, itemId: string }>) {
    return this.#db.readBound('catalog.byItem', 'tenant text text text', [q.tenantId, q.itemId, q.spaceId, q.spaceId], views.CatalogListView)
  }
  catalogTotals(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.readBound('catalog.totals', 'text text text tenant text text', [q.spaceId, q.spaceId, q.spaceId, q.tenantId, q.spaceId, q.spaceId], views.CatalogTotalsView)
  }
  catalogGet(q: Readonly<{ tenantId: string, itemId: string }>) {
    return this.#db.readBound('catalog.get', 'tenant text', [q.tenantId, q.itemId], views.CatalogGetView)
  }
  catalogChange(q: Readonly<{ state: string, tenantId: string, spaceId: string, itemId: string, itemRev: number, previousState: string }>) {
    return this.#db.writeBound('catalog.change', 'text tenant text text int text', [q.state, q.tenantId, q.spaceId, q.itemId, q.itemRev, q.previousState])
  }
  catalogAccept(q: Readonly<{ tenantId: string, transferId: string, itemId: string, spaceId: string, receiver: string, localId: string, deliveryMode: string, receivedMs: number }>) {
    return this.#db.writeBound('catalog.accept', 'tenant text text text text text text int', [q.tenantId, q.transferId, q.itemId, q.spaceId, q.receiver, q.localId, q.deliveryMode, q.receivedMs])
  }
  catalogTransfer(q: Readonly<{ tenantId: string, spaceId: string, localId: string }>) {
    return this.#db.readBound('catalog.transfer', 'tenant text text', [q.tenantId, q.spaceId, q.localId], views.CatalogTransferView)
  }
  catalogAccepted(q: Readonly<{ tenantId: string, spaceId: string, itemId: string }>) {
    return this.#db.readBound('catalog.accepted', 'tenant text text', [q.tenantId, q.spaceId, q.itemId], views.CatalogTransferView)
  }
  catalogRevoke(q: Readonly<{ tenantId: string, itemId: string }>) {
    return this.#db.writeBound('catalog.revoke', 'tenant text', [q.tenantId, q.itemId])
  }
  indexSkills(q: Readonly<{ tenantId: string, after: number }>) {
    return this.#db.listBound('index.skills', 'tenant int', [q.tenantId, q.after], views.IndexSkillsView)
  }
  indexSouls(q: Readonly<{ tenantId: string, after: number }>) {
    return this.#db.listBound('index.souls', 'tenant int', [q.tenantId, q.after], views.IndexSkillsView)
  }
  indexOffers(q: Readonly<{ tenantId: string, after: number }>) {
    return this.#db.listBound('index.offers', 'tenant int', [q.tenantId, q.after], views.IndexOffersView)
  }
}
