import type { Views } from '../core/public.ts'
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
} from '../core/public.ts'
import type { AccessPolicy } from './access.ts'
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
import { AccessStore, Sp1Store } from './store.generated.ts'

export type Channel = { tenant: string; source: string; maxAge: number }

function view(row: Views['Sp1ReceiptView']) {
  const response: Json = {
    eventId: row.event_id,
    status: row.status,
    modeEpoch: row.mode_epoch,
    revision: row.revision,
  }
  if (row.reason !== null) response.reason = row.reason
  return response
}

export class Directory {
  readonly #accessStore: AccessStore
  readonly #sp1Store: Sp1Store
  private readonly db: Database
  private readonly access: AccessPolicy
  private readonly channels = new Map<string, Channel>()
  constructor(db: Database, access: AccessPolicy) {
    this.#accessStore = new AccessStore(db)
    this.#sp1Store = new Sp1Store(db)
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
        const settings = found(this.#accessStore.spaceSettings({ tenantId: tenant }))
        if (settings.space_mode !== 'push') continue
        const channel = this.channel(tenant),
          epoch = settings.mode_epoch
        if (!this.#sp1Store.sp1Latest({ tenantId: tenant, source: channel.source, modeEpoch: epoch }))
          throw Failure.invalid()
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
    return batches(
      this.#sp1Store.sp1Inbox({ tenantId: channel.tenant, source: channel.source, modeEpoch: epoch }),
    )
  }
  status(request: Request, proof: DeliveryProof) {
    const url = new URL(request.url)
    const event = url.pathname.slice('/api/enterprise/space-events/'.length)
    if (!/^[A-Za-z0-9_-]{1,96}$/.test(event) || !/^\?modeEpoch=[1-9][0-9]{0,15}$/.test(url.search))
      throw Failure.invalid()
    const epoch = Number(url.search.slice(11))
    const receipt = this.db.transaction(() => {
      consume(this.db, 'space', proof)
      return found(
        this.#sp1Store.sp1Receipt({
          tenantId: proof.tenant,
          source: proof.source,
          modeEpoch: epoch,
          eventId: event,
        }),
      )
    })
    return Response.json(view(receipt))
  }
  receive(proof: DeliveryProof) {
    const { db, access } = this
    const event = validate(proof)
    const { tenant, source, epoch, id, external, revision, part } = event
    const apply = db.deny(() => {
      consume(db, 'space', proof)
      const settings = found(this.#accessStore.spaceSettings({ tenantId: tenant }))
      const active = settings.space_mode === 'push'
      if (
        active
          ? epoch !== settings.mode_epoch
          : epoch !== settings.pending_epoch || (event.type !== SNAPSHOT && event.type !== CHECKPOINT)
      )
        throw Failure.forbidden()
      const previous = this.#sp1Store.sp1Receipt({ tenantId: tenant, source, modeEpoch: epoch, eventId: id })
      if (previous) {
        if (event.digest !== previous.digest) {
          this.#sp1Store.sp1Conflict({ tenantId: tenant, source, modeEpoch: epoch, eventId: id })
          if (active) this.freeze(tenant, 'conflict')
        }
        return false
      }
      const slot = this.#sp1Store.sp1Slot({
        tenantId: tenant,
        source,
        modeEpoch: epoch,
        externalId: external,
        revision,
        part,
      })
      const different = slot && slot.fact_digest !== event.fact
      const state = !slot ? 'pending' : different ? 'conflict' : slot.status
      const ref = access.store(tenant, 'sp1.event', event.body)
      changed(
        this.#sp1Store.sp1Receive({
          tenantId: tenant,
          source,
          modeEpoch: epoch,
          eventId: id,
          eventType: event.type,
          externalId: external,
          revision,
          part,
          digest: event.digest,
          factDigest: event.fact,
          contentId: ref,
          status: state,
          receivedMs: Date.now(),
        }),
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
      const settings = found(this.#accessStore.spaceSettings({ tenantId: tenant }))
      if (apply && epoch === settings.mode_epoch && settings.space_mode === 'push')
        this.drain(this.channel(tenant), epoch)
      return found(this.#sp1Store.sp1Receipt({ tenantId: tenant, source, modeEpoch: epoch, eventId: id }))
    })
    if (receipt.status === 'conflict') throw conflict()
    return Response.json(view(receipt), { status: receipt.status === 'applied' ? 200 : 202 })
  }
  private freeze(tenant: string, reason: string) {
    this.#sp1Store.sp1Freeze({ gap: reason, tenantId: tenant })
  }
  private mark(tenant: string, external: string, reason: string | null) {
    this.#sp1Store.sp1Mark({ sourceGap: reason, tenantId: tenant, externalId: external })
  }
  finish(channel: Channel, epoch: number, batch: Batch) {
    const { tenant, source } = channel
    const affected = this.#sp1Store.sp1Finish({
      appliedMs: Date.now(),
      tenantId: tenant,
      source,
      modeEpoch: epoch,
      externalId: batch.external,
      revision: batch.revision,
    })
    if (!affected) throw conflict()
    const request = hash(source, String(epoch), batch.external, String(batch.revision))
    this.access.audit(tenant, 'sp1', batch.type, request, batch.parts[0].fact_digest, {
      revision: batch.revision,
      received: affected,
    })
  }
  private block(channel: Channel, epoch: number, batch: Batch, reason: string) {
    this.#sp1Store.sp1Block({
      reason,
      tenantId: channel.tenant,
      source: channel.source,
      modeEpoch: epoch,
      externalId: batch.external,
      revision: batch.revision,
    })
    if (!batch.external) this.freeze(channel.tenant, reason)
    else this.mark(channel.tenant, batch.external, reason)
  }
  private drain(channel: Channel, epoch: number) {
    const queue = this.pending(channel, epoch)
    const { tenant } = channel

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
      const settings = found(this.#accessStore.spaceSettings({ tenantId: tenant }))
      if (batch.revision <= settings.checkpoint_seq) {
        this.finish(channel, epoch, batch)
        continue
      }
      if (waiting.size || until <= Date.now() || !this.coverage(channel, data)) {
        this.block(channel, epoch, batch, 'checkpoint')
        continue
      }
      changed(
        this.#sp1Store.sp1Checkpoint({
          validUntil: until,
          checkpointSeq: batch.revision,
          tenantId: tenant,
          modeEpoch: epoch,
          previousCheckpointSeq: batch.revision,
        }),
      )
      this.finish(channel, epoch, batch)
    }
  }
  validUntil(channel: Channel, data: Json) {
    return Math.min(time(data, 'validUntil'), time(data, 'asOf') + channel.maxAge)
  }
  coverage(channel: Channel, data: Json) {
    const { tenant } = channel

    const spaces = list(data, 'spaces', 10000)
    if (!integrity(data, spaces) || spaces.length !== this.#sp1Store.sp1Spaces({ tenantId: tenant }).length)
      return false
    for (const raw of spaces) {
      const item = asObject(raw)
      const space = this.#sp1Store.sp1ByExternal({
        tenantId: tenant,
        externalId: id(item, 'externalSpaceId'),
      })
      if (
        !space ||
        space.source_gap !== null ||
        space.space_id !== item.spaceId ||
        space.name !== item.name ||
        (space.state === 'disabled') !== (item.state === 'disabled') ||
        space.source_rev !== item.revision
      )
        return false
      const people = this.#sp1Store
        .sp1People({ tenantId: tenant, spaceId: space.space_id })
        .map((row) => ({ issuer: row.issuer_key, subject: row.subject_key }))
      if (digest(people) !== item.digest) return false
    }
    return true
  }
  resolve(tenant: string, subject: Json) {
    const current = this.#accessStore.identitySubject({
      tenantId: tenant,
      issuerKey: string(subject, 'issuer'),
      subjectKey: string(subject, 'subject'),
    })
    return current?.active === 1 && this.access.knownHuman(tenant, current.member_id)
      ? current.member_id
      : null
  }
  reconcile(tenant: string, space: string, desired: Set<string>) {
    const remaining = new Set(desired)
    for (const row of this.#sp1Store.sp1People({ tenantId: tenant, spaceId: space })) {
      const member = row.member_id
      if (!remaining.delete(member))
        changed(this.#accessStore.spaceRemove({ tenantId: tenant, spaceId: space, memberId: member }))
    }
    for (const member of remaining)
      changed(this.#accessStore.spaceAdd({ tenantId: tenant, spaceId: space, memberId: member }))
  }
  private apply(channel: Channel, batch: Batch) {
    const { db } = this,
      { tenant } = channel
    const current = this.#sp1Store.sp1ByExternal({ tenantId: tenant, externalId: batch.external })
    const data = payload(this.access, batch.parts[0])
    if (!current && batch.type === CREATE && batch.revision === 1) {
      changed(
        this.#sp1Store.sp1Create({
          tenantId: tenant,
          spaceId: Database.id(),
          name: string(data, 'name'),
          externalId: batch.external,
        }),
      )
      return true
    }
    if (!current || current.source_rev + 1 !== batch.revision || current.state === 'disabled') return false
    const space = current.space_id
    let name = current.name,
      state = current.state
    if (batch.type === ADD || batch.type === SNAPSHOT) db.requireRecovery()
    switch (batch.type) {
      case ADD:
      case REMOVE: {
        const member = this.resolve(tenant, data)
        if (!member && batch.type === ADD) return false
        if (member) {
          if (batch.type === ADD)
            this.#accessStore.spaceAdd({ tenantId: tenant, spaceId: space, memberId: member })
          else this.#accessStore.spaceRemove({ tenantId: tenant, spaceId: space, memberId: member })
        }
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
        if (desired.size * 2 < this.#sp1Store.sp1People({ tenantId: tenant, spaceId: space }).length)
          return false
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
    if (
      state === 'active' &&
      found(this.#accessStore.spaceGet({ tenantId: tenant, spaceId: space })).owner === null
    )
      state = 'unclaimed'
    changed(
      this.#sp1Store.sp1Advance({
        name,
        state,
        sourceRev: batch.revision,
        tenantId: tenant,
        spaceId: space,
        previousSourceRev: current.source_rev,
      }),
    )
    return true
  }
}
