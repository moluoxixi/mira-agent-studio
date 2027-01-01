// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  A2aInboundView: { tenant_id: 'text', channel_hash: 'text', message_id: 'text', digest: 'text', actor: 'text', agent_id: 'text', version: 'int', basis_id: 'text', job_id: 'text', accepted_ms: 'int' },
  A2aCardView: { tenant_id: 'text', card_id: 'text', space_id: 'text', connection_id: 'text', conn_rev: 'int', grant_rev: 'int', name: 'text', app_version: 'text', digest: 'text', content_id: 'text', approved_by: 'text', created_ms: 'int' },
  A2aOriginalView: { tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int' },
  A2aUnresolvedView: { step_id: 'text', message_id: 'text', request_hash: 'text' },
  A2aGetView: { tenant_id: 'text', delegation_id: 'text', job_id: 'text?', step_id: 'text', ordinal: 'int', parent_run: 'text?', root_run: 'text?', kind: 'text', actor: 'text', target: 'text', version: 'int', basis_id: 'text', request_hash: 'text', message_id: 'text', child_run: 'text?', child_space: 'text?', state: 'text', created_ms: 'int', deadline_ms: 'int', remote_task: 'text?', context_id: 'text?', result_id: 'text?', revision: 'int' },
  A2aListView: { tenant_id: 'text', delegation_id: 'text', basis_id: 'text', message_id: 'text', state: 'text', created_ms: 'int', priority: 'int', revision: 'int' },
} as const

export class A2aStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  a2aAccept(q: Readonly<{ tenantId: string, channelHash: string, messageId: string, digest: string, actor: string, agentId: string, version: number, basisId: string, jobId: string, acceptedMs: number }>) {
    return this.#db.writeBound('a2a.accept', 'tenant text text text text text int text text int', [q.tenantId, q.channelHash, q.messageId, q.digest, q.actor, q.agentId, q.version, q.basisId, q.jobId, q.acceptedMs])
  }
  a2aInbound(q: Readonly<{ tenantId: string, channelHash: string, messageId: string }>) {
    return this.#db.readBound('a2a.inbound', 'tenant text text', [q.tenantId, q.channelHash, q.messageId], views.A2aInboundView)
  }
  a2aByJob(q: Readonly<{ tenantId: string, channelHash: string, jobId: string, basisId: string }>) {
    return this.#db.readBound('a2a.byJob', 'tenant text text text', [q.tenantId, q.channelHash, q.jobId, q.basisId], views.A2aInboundView)
  }
  a2aTasks(q: Readonly<{ tenantId: string, channelHash: string, basisId: string, jobId: string, take: number }>) {
    return this.#db.listBound('a2a.tasks', 'tenant text text text limit', [q.tenantId, q.channelHash, q.basisId, q.jobId, q.take], views.A2aInboundView)
  }
  a2aBind(q: Readonly<{ tenantId: string, cardId: string, spaceId: string, connectionId: string, connRev: number, grantRev: number, name: string, appVersion: string, digest: string, contentId: string, approvedBy: string, createdMs: number }>) {
    return this.#db.writeBound('a2a.bind', 'tenant text text text int int text text text text text int', [q.tenantId, q.cardId, q.spaceId, q.connectionId, q.connRev, q.grantRev, q.name, q.appVersion, q.digest, q.contentId, q.approvedBy, q.createdMs])
  }
  a2aCard(q: Readonly<{ tenantId: string, spaceId: string, cardId: string }>) {
    return this.#db.readBound('a2a.card', 'tenant text text', [q.tenantId, q.spaceId, q.cardId], views.A2aCardView)
  }
  a2aCards(q: Readonly<{ tenantId: string, spaceId: string }>) {
    return this.#db.listBound('a2a.cards', 'tenant text', [q.tenantId, q.spaceId], views.A2aCardView)
  }
  a2aOriginal(q: Readonly<{ tenantId: string, actor: string, stepId: string, target: string, messageId: string }>) {
    return this.#db.listBound('a2a.original', 'tenant text text text text', [q.tenantId, q.actor, q.stepId, q.target, q.messageId], views.A2aOriginalView)
  }
  a2aUnresolved(q: Readonly<{ tenantId: string, actor: string, basisId: string }>) {
    return this.#db.listBound('a2a.unresolved', 'tenant text text', [q.tenantId, q.actor, q.basisId], views.A2aUnresolvedView)
  }
  a2aGet(q: Readonly<{ tenantId: string, delegationId: string }>) {
    return this.#db.readBound('a2a.get', 'tenant text', [q.tenantId, q.delegationId], views.A2aGetView)
  }
  a2aList(q: Readonly<{ lastPriority: number, beforeMs: number | null, afterId: string | null, card: string | null, message: string | null, tenantId: string, spaceId: string, actor: string }>) {
    return this.#db.listBound('a2a.list', 'int int? text? text? text? tenant text text', [q.lastPriority, q.beforeMs, q.afterId, q.card, q.message, q.tenantId, q.spaceId, q.actor], views.A2aListView)
  }
}
