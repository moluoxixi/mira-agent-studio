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
import { consume, time, type DeliveryProof } from './delivery.ts'
import type { Db03Access } from './access.ts'

function restrict(db: Database, tenant: string, member: string, scope: string, deny: boolean) {
  const now = Date.now()
  if (scope === 'enterprise') {
    db.update('identity.frozen', Number(deny), tenant)
    db.update('identity.expire', now, tenant)
    return
  }
  if (scope !== 'identity' && scope !== 'application') return
  db.update('identity.close', now, tenant, member)
  if (deny && scope === 'identity') {
    db.update('identity.ownerLost', tenant, tenant, member)
    db.update('identity.dropMemberships', tenant, member)
  }
  changed(
    db.update(
      scope === 'identity' ? 'identity.denyAccount' : 'identity.denyApplication',
      Number(deny),
      Number(deny),
      tenant,
      member,
    ),
  )
}

export function receive(db: Database, access: Db03Access, proof: DeliveryProof) {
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
    const prior = db.one('identity.previous', tenant, source, eventId)
    if (prior && prior.text('digest') === fingerprint) return true
    if (!deny) db.requireRecovery()
    const row = db.one('identity.subject', tenant, proof.source, subjectId)
    const next = 1 + found(db.one('identity.sequence', tenant, source)).number('seq')
    if (prior || !row || sequence !== next || !['identity', 'application', 'enterprise'].includes(scope)) {
      db.update('identity.block', Math.max(next, sequence), tenant)
      if (deny && row && !prior && sequence > next) restrict(db, tenant, row.text('member_id'), scope, true)
      return false
    }
    const member = row.text('member_id')
    if (revision <= found(db.one('identity.watermark', tenant, source, member, scope)).number('rev')) {
      db.update('identity.block', sequence, tenant)
      return false
    }
    restrict(db, tenant, member, scope, deny)
    db.update('identity.delivered', tenant, member, source, revision, eventId, fingerprint, sequence, scope)
    db.update('identity.advance', tenant, sequence)
    access.audit(tenant, member, 'identity.' + scope, hash(source, eventId), fingerprint, {
      revision,
      denied: deny,
    })
    return true
  }
  if (!(deny ? db.deny(apply) : db.transaction(apply))) throw conflict()
  return { eventId, revision, status: 'applied' }
}
