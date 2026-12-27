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
  list,
  positive,
  shape,
  string,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from './access.ts'
import type { Channel, Directory } from './directory.ts'
import { CHECKPOINT, hasConflict, integrity, payload, snapshot, type Batch } from './facts.ts'

type Desired = {
  id: string
  external: string
  name: string
  state: string
  localRev: number
  sourceRev: number
  members: Set<string>
}

export class Switch {
  private readonly db: Database
  private readonly access: Db03Access
  private readonly directory: Directory
  constructor(db: Database, access: Db03Access, directory: Directory) {
    this.db = db
    this.access = access
    this.directory = directory
  }
  handle(actor: Db03Actor, op: string, input: Json) {
    const permission = op === 'spaces.mode.commit' ? 'spaces.mode.review' : 'spaces.mode'
    return this.access.command(actor, op, input, () => this.change(actor, op, input), permission)
  }
  private change(actor: Db03Actor, op: string, input: Json) {
    const { db, access, directory } = this,
      { tenant } = actor
    const channel = directory.channel(tenant)
    const st = found(db.one('space.settings', tenant))
    const expected = positive(input, 'expectedRevision')
    if (expected !== st.number('settings_rev')) throw conflict()
    const previous = st.fields.manifest_ref
    const pending = previous === null ? null : access.load(tenant, 'space.preview', st.text('manifest_ref'))
    const epoch = pending ? st.number('pending_epoch') : st.number('last_candidate') + 1
    const person = access.person(tenant, actor.actor)
    if (op === 'spaces.mode.preview') {
      shape(input, 'requestId', 'mode', 'expectedRevision')
      const mode = choice(input, 'mode', 'push', 'manual')
      if (mode === st.text('space_mode') || (pending && pending.proposer !== person)) throw conflict()
      const review = this.inspect(channel, st, epoch, mode)
      const report = {
        ...review.report,
        modeEpoch: epoch,
        mode,
        digest: review.digest,
        expiresAt: Math.min(Date.now() + 300000, review.until > 0 ? review.until : Number.MAX_SAFE_INTEGER),
      }
      const evidence = { ...report, proposer: person, actor: actor.actor, identityEpoch: actor.identityEpoch }
      const previewId = access.store(tenant, 'space.preview', evidence)
      changed(db.update('sp1.preview', previewId, epoch, epoch, tenant, expected, epoch))
      return { ...report, previewId }
    }
    shape(input, 'requestId', 'previewId', 'digest', 'expectedRevision')
    if (!pending || id(input, 'previewId') !== previous || string(input, 'digest') !== pending.digest)
      throw conflict()
    if (op === 'spaces.mode.cancel') {
      if (person !== pending.proposer) throw Failure.forbidden()
      changed(db.update('sp1.cancel', tenant, expected, epoch, previous))
      return { mode: st.text('space_mode'), modeEpoch: st.number('mode_epoch'), cancelled: true }
    }
    if (op !== 'spaces.mode.commit') throw Failure.invisible()
    const proposer = id(pending, 'actor')
    if (
      person === pending.proposer ||
      !access.eligible(tenant, proposer, 'spaces.mode') ||
      access.person(tenant, proposer) !== pending.proposer ||
      db.one('access.current', tenant, proposer)?.number('identity_epoch') !== pending.identityEpoch
    )
      throw Failure.forbidden()
    const mode = choice(pending, 'mode', 'push', 'manual')
    const review = this.inspect(channel, st, epoch, mode)
    if (
      !pending.ready ||
      !review.report.ready ||
      review.digest !== pending.digest ||
      positive(pending, 'expiresAt') <= Date.now()
    )
      throw conflict()
    if (mode === 'push') {
      for (const next of review.spaces) {
        directory.reconcile(tenant, next.id, next.members)
        changed(
          db.update(
            'sp1.assign',
            next.name,
            next.state,
            next.sourceRev,
            next.external,
            tenant,
            next.id,
            next.localRev,
          ),
        )
      }
      for (const batch of review.inbox) directory.finish(channel, epoch, batch)
    } else db.update('sp1.detach', tenant)
    changed(
      db.update(
        'sp1.commit',
        mode,
        epoch,
        mode === 'push' ? review.checkpoint : 0,
        mode === 'push' ? review.until : 0,
        tenant,
        expected,
        epoch,
        previous,
      ),
    )
    return { mode, modeEpoch: epoch, settingsRevision: expected + 1 }
  }
  private inspect(channel: Channel, settings: Row, epoch: number, mode: string) {
    const { db, access, directory } = this,
      { tenant } = channel
    const push = mode === 'push',
      activeEpoch = settings.number('mode_epoch')
    const queue = directory.pending(channel, push ? epoch : activeEpoch)
    const local = new Map<string, Row>()
    const facts: string[] = [],
      changes: Json[] = [],
      unmatched: string[] = [],
      affectedOwners: string[] = [],
      desired: Desired[] = []
    for (const space of db.all('sp1.spaces', tenant)) {
      const key = space.text('space_id')
      local.set(key, space)
      facts.push(digest(space.fields))
      for (const person of db.all('sp1.people', tenant, key)) facts.push(digest(person.fields))
    }
    const snapshots = new Map<string, Batch>()
    let latest = push ? null : db.one('sp1.latest', tenant, channel.source, activeEpoch)
    for (const batch of queue) {
      for (const part of batch.parts) facts.push(part.text('digest'))
      if (!push || hasConflict(batch)) unmatched.push('unresolved')
      if (batch.type === CHECKPOINT) {
        if (!latest || latest.number('revision') < batch.revision) latest = batch.parts[0]
      } else if (snapshots.has(batch.external)) unmatched.push('revision')
      else snapshots.set(batch.external, batch)
    }
    let cutoff = 0,
      checkpoint = 0
    if (!latest) unmatched.push('checkpoint')
    else {
      const cp = payload(access, latest)
      cutoff = directory.validUntil(channel, cp)
      checkpoint = latest.number('revision')
      facts.push(latest.text('digest'))
      const spaces = list(cp, 'spaces', 10000)
      if (mode !== cp.handover || !integrity(cp, spaces) || cutoff <= Date.now()) unmatched.push('handover')
      if (
        !push &&
        (settings.fields.gap !== null ||
          settings.number('valid_until') <= Date.now() ||
          !directory.coverage(channel, cp))
      )
        unmatched.push('cutoff')
      if (push) {
        for (const raw of spaces) {
          const item = asObject(raw)
          const key = id(item, 'spaceId'),
            external = id(item, 'externalSpaceId'),
            state = string(item, 'state')
          const current = local.get(key),
            batch = snapshots.get(external)
          local.delete(key)
          snapshots.delete(external)
          if (
            !current ||
            !batch ||
            batch.revision !== item.revision ||
            (current.fields.external_id !== null && external !== current.fields.external_id) ||
            (current.text('state') === 'disabled' && state !== 'disabled')
          ) {
            unmatched.push(key)
            continue
          }
          const people = snapshot(access, batch)
          if (!people || digest(people) !== item.digest) {
            unmatched.push(key)
            continue
          }
          const members = new Set<string>()
          for (const subject of people) {
            const person = directory.resolve(tenant, subject)
            if (!person || members.has(person)) unmatched.push(key)
            else members.add(person)
          }
          const old = db.all('sp1.people', tenant, key)
          const retained = old.filter((row) => members.has(row.text('member_id'))).length
          const name = string(item, 'name')
          changes.push({
            spaceId: key,
            added: members.size - retained,
            removed: old.length - retained,
            name,
            externalSpaceId: external,
            state,
          })
          if (state !== 'disabled' && (current.fields.owner === null || !members.has(current.text('owner'))))
            affectedOwners.push(key)
          desired.push({
            id: key,
            external,
            name,
            state,
            localRev: current.number('revision'),
            sourceRev: batch.revision,
            members,
          })
        }
        unmatched.push(...[...local.keys()].sort(), ...[...snapshots.keys()].sort())
      }
    }
    const report = { changes, unmatched, affectedOwners, ready: !unmatched.length && !affectedOwners.length }
    const fingerprint = hash(
      tenant,
      channel.source,
      String(epoch),
      mode,
      String(settings.number('settings_rev')),
      digest(facts),
      digest(report),
    )
    return { digest: fingerprint, checkpoint, until: cutoff, spaces: desired, inbox: queue, report }
  }
}
