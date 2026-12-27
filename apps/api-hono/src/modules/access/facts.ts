import type { Views } from '../core/public.ts'
import {
  Failure,
  amount,
  asObject,
  choice,
  digest,
  hash,
  id,
  list,
  only,
  positive,
  shape,
  string,
  text,
  type Json,
} from '../core/public.ts'
import { time, type DeliveryProof } from './delivery.ts'
import type { AccessPolicy } from './access.ts'

export const CHECKPOINT = 'space.checkpoint',
  SNAPSHOT = 'space.members.snapshot',
  ADD = 'space.member.added'
export const REMOVE = 'space.member.removed',
  CREATE = 'space.created',
  DISABLE = 'space.disabled',
  UPDATE = 'space.updated'
export type Batch = { external: string; revision: number; type: string; parts: Views['Sp1ReceiptView'][] }

function checkHash(item: Json) {
  if (!/^[0-9a-f]{64}$/.test(string(item, 'digest'))) throw Failure.invalid()
}
function count(value: Json) {
  if (amount(value, 'count') > 100000) throw Failure.invalid()
  checkHash(value)
}
function person(value: Json) {
  shape(value, 'issuer', 'subject')
  text(value, 'issuer', 512)
  text(value, 'subject', 255)
}

export function validate(proof: DeliveryProof) {
  const body = proof.input
  only(
    body,
    'contractVersion',
    'source',
    'tenantId',
    'modeEpoch',
    'eventId',
    'type',
    'externalSpaceId',
    'revision',
    'occurredAt',
    'payload',
  )
  const type = choice(body, 'type', CREATE, UPDATE, DISABLE, ADD, REMOVE, SNAPSHOT, CHECKPOINT)
  if (
    body.contractVersion !== 'space/1' ||
    proof.source !== string(body, 'source') ||
    proof.tenant !== id(body, 'tenantId') ||
    time(body, 'occurredAt') > Date.now() + 30000
  )
    throw Failure.forbidden()
  const external = type === CHECKPOINT ? '' : id(body, 'externalSpaceId')
  const revision = positive(body, 'revision')
  const data = asObject(body.payload)
  let part = 1
  switch (type) {
    case CREATE:
    case UPDATE:
      shape(data, 'name')
      text(data, 'name', 120)
      if (type === CREATE && revision !== 1) throw Failure.invalid()
      break
    case DISABLE:
      shape(data)
      break
    case ADD:
    case REMOVE:
      person(data)
      break
    case SNAPSHOT: {
      shape(data, 'snapshotId', 'throughRevision', 'part', 'parts', 'count', 'digest', 'members')
      id(data, 'snapshotId')
      part = positive(data, 'part')
      const parts = positive(data, 'parts')
      if (part > parts || parts > 100 || positive(data, 'throughRevision') !== revision)
        throw Failure.invalid()
      list(data, 'members', 5000).forEach((member) => person(asObject(member)))
      count(data)
      break
    }
    case CHECKPOINT: {
      if (Object.hasOwn(body, 'externalSpaceId')) throw Failure.invalid()
      only(data, 'asOf', 'validUntil', 'count', 'digest', 'spaces', 'handover')
      if (Object.hasOwn(data, 'handover')) choice(data, 'handover', 'push', 'manual')
      const asOf = time(data, 'asOf')
      if (asOf > Date.now() + 30000 || time(data, 'validUntil') <= asOf) throw Failure.forbidden()
      let previous = ''
      const spaces = new Set<string>()
      for (const raw of list(data, 'spaces', 10000)) {
        const item = asObject(raw)
        shape(item, 'externalSpaceId', 'spaceId', 'state', 'name', 'revision', 'digest')
        const key = id(item, 'externalSpaceId'),
          space = id(item, 'spaceId')
        if (previous >= key || spaces.has(space)) throw Failure.invalid()
        spaces.add(space)
        previous = key
        text(item, 'name', 120)
        choice(item, 'state', 'active', 'disabled')
        positive(item, 'revision')
        checkHash(item)
      }
      count(data)
      break
    }
  }
  return {
    tenant: proof.tenant,
    source: proof.source,
    epoch: positive(body, 'modeEpoch'),
    id: id(body, 'eventId'),
    type,
    external,
    revision,
    part,
    digest: digest(body),
    fact: hash(type, digest(data)),
    body,
  }
}
export function batches(rows: Views['Sp1ReceiptView'][]) {
  const result: Batch[] = []
  for (const row of rows) {
    const external = row.external_id,
      revision = row.revision
    const last = result.at(-1)
    if (!last || last.external !== external || last.revision !== revision)
      result.push({ external, revision, type: row.event_type, parts: [row] })
    else last.parts.push(row)
  }
  return result
}
export function hasConflict(batch: Batch) {
  return batch.parts.some((part) => part.status === 'conflict')
}
export function integrity(value: Json, entries: unknown[]) {
  return entries.length === value.count && digest(entries) === value.digest
}
export function payload(access: AccessPolicy, row: Views['Sp1ReceiptView']) {
  const event = access.load(row.tenant_id, 'sp1.event', row.content_id)
  if (digest(event) !== row.digest) throw Failure.unavailable()
  return asObject(event.payload)
}
function header(item: Json) {
  const copy = { ...item }
  delete copy.part
  delete copy.members
  return digest(copy)
}
export function snapshot(access: AccessPolicy, batch: Batch) {
  const joined: Json[] = [],
    seen = new Set<string>()
  const metadata = payload(access, batch.parts[0]),
    expected = header(metadata)
  let previous = 0
  for (const item of batch.parts) {
    if (item.event_type !== SNAPSHOT) return null
    const part = item.part
    if (previous === part) continue
    if (previous + 1 !== part) return null
    previous = part
    const next = payload(access, item)
    if (header(next) !== expected) return null
    for (const member of list(next, 'members', 5000)) {
      const key = digest(member)
      if (seen.has(key) || seen.size >= amount(metadata, 'count')) return null
      seen.add(key)
      joined.push(asObject(member))
    }
  }
  return previous === metadata.parts && integrity(metadata, joined) ? joined : null
}
