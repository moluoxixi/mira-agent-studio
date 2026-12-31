import {
  Database,
  Failure,
  asObject,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  id,
  positive,
  shape,
  string,
  text,
} from '../core/public.ts'
import type { AccessPolicy } from './access.ts'
import { consume, time, type DeliveryProof } from './delivery.ts'
import { AccessStore } from './store.generated.ts'

function restrict(store: AccessStore, tenant: string, member: string, scope: string, deny: boolean) {
  const now = Date.now()
  if (scope === 'enterprise') {
    store.identityFrozen({ identityFrozen: Number(deny), tenantId: tenant })
    store.identityExpire({ revokedMs: now, tenantId: tenant })
    return
  }
  if (scope !== 'identity' && scope !== 'application') return
  store.identityClose({ revokedMs: now, tenantId: tenant, memberId: member })
  if (deny && scope === 'identity') {
    store.identityOwnerLost({ tenantId: tenant, memberId: member })
    store.identityDropMemberships({ tenantId: tenant, memberId: member })
  }
  changed(
    scope === 'identity'
      ? store.identityDenyAccount({ identityDenied: Number(deny), tenantId: tenant, memberId: member })
      : store.identityDenyApplication({
          applicationDenied: Number(deny),
          tenantId: tenant,
          memberId: member,
        }),
  )
}

export function receive(db: Database, access: AccessPolicy, proof: DeliveryProof) {
  const store = new AccessStore(db)
  const { input, tenant } = proof
  shape(
    input,
    'contractVersion',
    'requestId',
    'eventId',
    'idempotencyKey',
    'type',
    'scope',
    'tenantId',
    'authorityEpoch',
    'appId',
    'subject',
    'occurredAt',
    'revision',
    'sequence',
    'payload',
    'payloadHash',
  )
  const eventId = id(input, 'eventId')
  id(input, 'requestId')
  const subject = asObject(input.subject)
  shape(subject, 'issuer', 'id')
  if (
    input.contractVersion !== 'iam/2' ||
    proof.source !== string(subject, 'issuer') ||
    proof.audience !== id(input, 'appId') ||
    eventId !== id(input, 'idempotencyKey') ||
    proof.epoch !== positive(input, 'authorityEpoch') ||
    tenant !== id(input, 'tenantId') ||
    digest(asObject(input.payload)) !== string(input, 'payloadHash') ||
    time(input, 'occurredAt') > Date.now() + 30000
  )
    throw Failure.forbidden()
  const subjectId = text(subject, 'id', 255)
  const scope = text(input, 'scope', 96)
  const deny = choice(input, 'type', 'disable', 'recover') === 'disable'
  const revision = positive(input, 'revision'),
    sequence = positive(input, 'sequence')
  const source = hash('I5', proof.source, proof.audience, String(proof.epoch))
  const fingerprint = digest(input)
  const apply = () => {
    consume(db, 'identity', proof)
    const prior = store.identityPrevious({ tenantId: tenant, source, eventId })
    if (prior && prior.digest === fingerprint) return true
    if (!deny) db.requireRecovery()
    const row = store.identitySubject({
      tenantId: tenant,
      issuerKey: proof.source,
      subjectKey: subjectId,
    })
    const next = 1 + found(store.identitySequence({ tenantId: tenant, source })).seq
    if (prior || !row || sequence !== next || !['identity', 'application', 'enterprise'].includes(scope)) {
      store.identityBlock({ sequence: Math.max(next, sequence), tenantId: tenant })
      if (deny && row && !prior && sequence > next) restrict(store, tenant, row.member_id, scope, true)
      return false
    }
    const member = row.member_id
    if (
      revision <= found(store.identityWatermark({ tenantId: tenant, source, memberId: member, scope })).rev
    ) {
      store.identityBlock({ sequence, tenantId: tenant })
      return false
    }
    restrict(store, tenant, member, scope, deny)
    store.identityDelivered({
      tenantId: tenant,
      memberId: member,
      source,
      revision,
      eventId,
      digest: fingerprint,
      sequence,
      scope,
    })
    store.identityAdvance({ tenantId: tenant, identityGap: sequence })
    access.audit(tenant, member, 'identity.' + scope, hash(source, eventId), fingerprint, {
      revision,
      denied: deny,
    })
    return true
  }
  if (!(deny ? db.deny(apply) : db.transaction(apply))) throw conflict()
  return { eventId, revision, status: 'applied' }
}
