import {
  Database,
  Failure,
  asObject,
  changed,
  conflict,
  digest,
  found,
  hash,
  id,
  list,
  positive,
  string,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from './access.ts'
import { consume, time, type DeliveryProof } from './delivery.ts'
import {
  ADD,
  CHECKPOINT,
  CREATE,
  DISABLE,
  REMOVE,
  SNAPSHOT,
  UPDATE,
  batches,
  hasConflict,
  integrity,
  payload,
  snapshot,
  validate,
  type Batch,
} from './facts.ts'

export type Channel = { tenant: string; source: string; maxAge: number }

function view(row: Row) {
  const response: Json = {
    eventId: row.text('event_id'),
    status: row.text('status'),
    modeEpoch: row.number('mode_epoch'),
    revision: row.number('revision'),
  }
  if (row.fields.reason !== null) response.reason = row.text('reason')
  return response
}

export class Directory {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly channels = new Map<string, Channel>()
  constructor(db: Database, access: Db03Access) {
    this.db = db
    this.access = access
    for (const item of db.config.tenants) {
      if (item.spaceEvents === undefined) continue
      const config = asObject(item.spaceEvents)
      const tenant = id(item, 'tenant'),
        maxAge = positive(config, 'maxAgeMs')
      if (maxAge > 86400000) throw Failure.invalid()
      this.channels.set(tenant, { tenant, source: string(config, 'source'), maxAge })
    }
    db.transaction(() => {
      for (const item of db.config.tenants) {
        const tenant = id(item, 'tenant')
        const settings = found(db.one('space.settings', tenant))
        if (settings.text('space_mode') !== 'push') continue
        const channel = this.channel(tenant),
          epoch = settings.number('mode_epoch')
        if (!db.one('sp1.latest', tenant, channel.source, epoch)) throw Failure.invalid()
        this.drain(channel, epoch)
      }
    })
  }
  channel(tenant: string) {
    const channel = this.channels.get(tenant)
    if (!channel) throw Failure.forbidden()
    return channel
  }
  pending(channel: Channel, epoch: number) {
    return batches(this.db.all('sp1.inbox', channel.tenant, channel.source, epoch))
  }
  status(request: Request, proof: DeliveryProof) {
    const url = new URL(request.url)
    const event = url.pathname.slice('/api/enterprise/space-events/'.length)
    if (!/^[A-Za-z0-9_-]{1,96}$/.test(event) || !/^\?modeEpoch=[1-9][0-9]{0,15}$/.test(url.search))
      throw Failure.invalid()
    const epoch = Number(url.search.slice(11))
    const receipt = this.db.transaction(() => {
      consume(this.db, 'space', proof)
      return found(this.db.one('sp1.receipt', proof.tenant, proof.source, epoch, event))
    })
    return Response.json(view(receipt))
  }
  receive(proof: DeliveryProof) {
    const { db, access } = this
    const event = validate(proof)
    const { tenant, source, epoch, id, external, revision, part } = event
    const apply = db.deny(() => {
      consume(db, 'space', proof)
      const settings = found(db.one('space.settings', tenant))
      const active = settings.text('space_mode') === 'push'
      if (
        active
          ? epoch !== settings.number('mode_epoch')
          : epoch !== settings.fields.pending_epoch || (event.type !== SNAPSHOT && event.type !== CHECKPOINT)
      )
        throw Failure.forbidden()
      const previous = db.one('sp1.receipt', tenant, source, epoch, id)
      if (previous) {
        if (event.digest !== previous.text('digest')) {
          db.update('sp1.conflict', tenant, source, epoch, id)
          if (active) this.freeze(tenant, 'conflict')
        }
        return false
      }
      const slot = db.one('sp1.slot', tenant, source, epoch, external, revision, part)
      const different = slot && slot.text('fact_digest') !== event.fact
      const state = !slot ? 'pending' : different ? 'conflict' : slot.text('status')
      const ref = access.store(tenant, 'sp1.event', event.body)
      changed(
        db.update(
          'sp1.receive',
          tenant,
          source,
          epoch,
          id,
          event.type,
          external,
          revision,
          part,
          event.digest,
          event.fact,
          ref,
          state,
          Date.now(),
        ),
      )
      if (!active) return false
      if (different) {
        this.freeze(tenant, 'conflict')
        return false
      }
      if (state !== 'applied') {
        if (external) this.mark(tenant, external, 'pending')
        else this.freeze(tenant, 'checkpoint')
      }
      return !slot
    })
    const receipt = db.transaction(() => {
      const settings = found(db.one('space.settings', tenant))
      if (apply && epoch === settings.number('mode_epoch') && settings.text('space_mode') === 'push')
        this.drain(this.channel(tenant), epoch)
      return found(db.one('sp1.receipt', tenant, source, epoch, id))
    })
    if (receipt.text('status') === 'conflict') throw conflict()
    return Response.json(view(receipt), { status: receipt.text('status') === 'applied' ? 200 : 202 })
  }
  private freeze(tenant: string, reason: string) {
    this.db.update('sp1.freeze', reason, tenant, reason)
  }
  private mark(tenant: string, external: string, reason: string | null) {
    this.db.update('sp1.mark', reason, tenant, external, reason)
  }
  finish(channel: Channel, epoch: number, batch: Batch) {
    const { tenant, source } = channel
    const affected = this.db.update(
      'sp1.finish',
      Date.now(),
      tenant,
      source,
      epoch,
      batch.external,
      batch.revision,
    )
    if (!affected) throw conflict()
    const request = hash(source, String(epoch), batch.external, String(batch.revision))
    this.access.audit(tenant, 'sp1', batch.type, request, batch.parts[0].text('fact_digest'), {
      revision: batch.revision,
      received: affected,
    })
  }
  private block(channel: Channel, epoch: number, batch: Batch, reason: string) {
    this.db.update('sp1.block', reason, channel.tenant, channel.source, epoch, batch.external, batch.revision)
    if (!batch.external) this.freeze(channel.tenant, reason)
    else this.mark(channel.tenant, batch.external, reason)
  }
  private drain(channel: Channel, epoch: number) {
    const queue = this.pending(channel, epoch)
    const { tenant } = channel,
      { db } = this
    if (queue.some(hasConflict)) {
      this.freeze(tenant, 'conflict')
      return
    }
    const waiting = new Set<string>()
    for (const batch of queue) {
      if (!batch.external) continue
      if (waiting.has(batch.external) || !this.apply(channel, batch)) {
        waiting.add(batch.external)
        this.block(channel, epoch, batch, 'revision')
        continue
      }
      this.finish(channel, epoch, batch)
      this.mark(tenant, batch.external, null)
    }
    for (const batch of queue) {
      if (batch.external) continue
      const data = payload(this.access, batch.parts[0]),
        until = this.validUntil(channel, data)
      const settings = found(db.one('space.settings', tenant))
      if (batch.revision <= settings.number('checkpoint_seq')) {
        this.finish(channel, epoch, batch)
        continue
      }
      if (waiting.size || until <= Date.now() || !this.coverage(channel, data)) {
        this.block(channel, epoch, batch, 'checkpoint')
        continue
      }
      changed(db.update('sp1.checkpoint', until, batch.revision, tenant, epoch, batch.revision))
      this.finish(channel, epoch, batch)
    }
  }
  validUntil(channel: Channel, data: Json) {
    return Math.min(time(data, 'validUntil'), time(data, 'asOf') + channel.maxAge)
  }
  coverage(channel: Channel, data: Json) {
    const { tenant } = channel,
      { db } = this
    const spaces = list(data, 'spaces', 10000)
    if (!integrity(data, spaces) || spaces.length !== db.all('sp1.spaces', tenant).length) return false
    for (const raw of spaces) {
      const item = asObject(raw)
      const space = db.one('sp1.byExternal', tenant, id(item, 'externalSpaceId'))
      if (
        !space ||
        space.fields.source_gap !== null ||
        space.text('space_id') !== item.spaceId ||
        space.text('name') !== item.name ||
        (space.text('state') === 'disabled') !== (item.state === 'disabled') ||
        space.number('source_rev') !== item.revision
      )
        return false
      const people = db
        .all('sp1.people', tenant, space.text('space_id'))
        .map((row) => ({ issuer: row.text('issuer_key'), subject: row.text('subject_key') }))
      if (digest(people) !== item.digest) return false
    }
    return true
  }
  resolve(tenant: string, subject: Json) {
    const current = this.db.one(
      'identity.subject',
      tenant,
      string(subject, 'issuer'),
      string(subject, 'subject'),
    )
    return current?.number('active') === 1 && this.access.knownHuman(tenant, current.text('member_id'))
      ? current.text('member_id')
      : null
  }
  reconcile(tenant: string, space: string, desired: Set<string>) {
    const remaining = new Set(desired)
    for (const row of this.db.all('sp1.people', tenant, space)) {
      const member = row.text('member_id')
      if (!remaining.delete(member)) changed(this.db.update('space.remove', tenant, space, member))
    }
    for (const member of remaining) changed(this.db.update('space.add', tenant, space, member))
  }
  private apply(channel: Channel, batch: Batch) {
    const { db } = this,
      { tenant } = channel
    const current = db.one('sp1.byExternal', tenant, batch.external)
    const data = payload(this.access, batch.parts[0])
    if (!current && batch.type === CREATE && batch.revision === 1) {
      changed(db.update('sp1.create', tenant, Database.id(), string(data, 'name'), batch.external))
      return true
    }
    if (
      !current ||
      current.number('source_rev') + 1 !== batch.revision ||
      current.text('state') === 'disabled'
    )
      return false
    const space = current.text('space_id')
    let name = current.text('name'),
      state = current.text('state')
    if (batch.type === ADD || batch.type === SNAPSHOT) db.requireRecovery()
    switch (batch.type) {
      case ADD:
      case REMOVE: {
        const member = this.resolve(tenant, data)
        if (!member && batch.type === ADD) return false
        if (member) db.update(batch.type === ADD ? 'space.add' : 'space.remove', tenant, space, member)
        break
      }
      case SNAPSHOT: {
        const people = snapshot(this.access, batch)
        if (!people?.length) return false
        const desired = new Set<string>()
        for (const person of people) {
          const member = this.resolve(tenant, person)
          if (!member || desired.has(member)) return false
          desired.add(member)
        }
        if (desired.size * 2 < db.all('sp1.people', tenant, space).length) return false
        this.reconcile(tenant, space, desired)
        break
      }
      case UPDATE:
        name = string(data, 'name')
        break
      case DISABLE:
        state = 'disabled'
        break
      default:
        return false
    }
    if (state === 'active' && found(db.one('space.get', tenant, space)).fields.owner === null)
      state = 'unclaimed'
    changed(
      db.update('sp1.advance', name, state, batch.revision, tenant, space, current.number('source_rev')),
    )
    return true
  }
}
