import type { Views } from '../core/public.ts'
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
  requiredColumn,
  shape,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import type { AccessPolicy } from './access.ts'
import type { Channel, Directory } from './directory.ts'
import { CHECKPOINT, hasConflict, integrity, payload, snapshot, type Batch } from './facts.ts'
import { AccessStore, Sp1Store } from './store.generated.ts'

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
  readonly #accessStore: AccessStore
  readonly #sp1Store: Sp1Store
  private readonly access: AccessPolicy
  private readonly directory: Directory
  constructor(db: Database, access: AccessPolicy, directory: Directory) {
    this.#accessStore = new AccessStore(db)
    this.#sp1Store = new Sp1Store(db)
    this.access = access
    this.directory = directory
  }
  handle(actor: Actor, op: string, input: Json) {
    const permission = op === 'spaces.mode.commit' ? 'spaces.mode.review' : 'spaces.mode'
    return this.access.command(actor, op, input, () => this.change(actor, op, input), permission)
  }
  private change(actor: Actor, op: string, input: Json) {
    const { access, directory } = this,
      { tenant } = actor
    const channel = directory.channel(tenant)
    const st = found(this.#accessStore.spaceSettings({ tenantId: tenant }))
    const expected = positive(input, 'expectedRevision')
    if (expected !== st.settings_rev) throw conflict()
    const previous = st.manifest_ref
    const pending = previous === null ? null : access.load(tenant, 'space.preview', previous)
    const epoch = pending ? requiredColumn(st.pending_epoch) : st.last_candidate + 1
    const person = access.person(tenant, actor.actor)
    if (op === 'spaces.mode.preview') {
      shape(input, 'requestId', 'mode', 'expectedRevision')
      const mode = choice(input, 'mode', 'push', 'manual')
      if (mode === st.space_mode || (pending && pending.proposer !== person)) throw conflict()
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
      changed(
        this.#sp1Store.sp1Preview({
          manifestRef: previewId,
          pendingEpoch: epoch,
          lastCandidate: epoch,
          tenantId: tenant,
          settingsRev: expected,
          previousPendingEpoch: epoch,
        }),
      )
      return { ...report, previewId }
    }
    shape(input, 'requestId', 'previewId', 'digest', 'expectedRevision')
    if (!pending || id(input, 'previewId') !== previous || string(input, 'digest') !== pending.digest)
      throw conflict()
    if (op === 'spaces.mode.cancel') {
      if (person !== pending.proposer) throw Failure.forbidden()
      changed(
        this.#sp1Store.sp1Cancel({
          tenantId: tenant,
          settingsRev: expected,
          pendingEpoch: epoch,
          manifestRef: previous,
        }),
      )
      return { mode: st.space_mode, modeEpoch: st.mode_epoch, cancelled: true }
    }
    if (op !== 'spaces.mode.commit') throw Failure.invisible()
    const proposer = id(pending, 'actor')
    if (
      person === pending.proposer ||
      !access.eligible(tenant, proposer, 'spaces.mode') ||
      access.person(tenant, proposer) !== pending.proposer ||
      this.#accessStore.accessCurrent({ tenantId: tenant, memberId: proposer })?.identity_epoch !==
        pending.identityEpoch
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
          this.#sp1Store.sp1Assign({
            name: next.name,
            state: next.state,
            sourceRev: next.sourceRev,
            externalId: next.external,
            tenantId: tenant,
            spaceId: next.id,
            revision: next.localRev,
          }),
        )
      }
      for (const batch of review.inbox) directory.finish(channel, epoch, batch)
    } else this.#sp1Store.sp1Detach({ tenantId: tenant })
    changed(
      this.#sp1Store.sp1Commit({
        spaceMode: mode,
        modeEpoch: epoch,
        checkpointSeq: mode === 'push' ? review.checkpoint : 0,
        validUntil: mode === 'push' ? review.until : 0,
        tenantId: tenant,
        settingsRev: expected,
        pendingEpoch: epoch,
        manifestRef: previous,
      }),
    )
    return { mode, modeEpoch: epoch, settingsRevision: expected + 1 }
  }
  private inspect(channel: Channel, settings: Views['SpaceSettingsView'], epoch: number, mode: string) {
    const { access, directory } = this,
      { tenant } = channel
    const push = mode === 'push',
      activeEpoch = settings.mode_epoch
    const queue = directory.pending(channel, push ? epoch : activeEpoch)
    const local = new Map<string, Views['Sp1SpacesView']>()
    const facts: string[] = [],
      changes: Json[] = [],
      unmatched: string[] = [],
      affectedOwners: string[] = [],
      desired: Desired[] = []
    for (const space of this.#sp1Store.sp1Spaces({ tenantId: tenant })) {
      const key = space.space_id
      local.set(key, space)
      facts.push(digest(space))
      for (const person of this.#sp1Store.sp1People({ tenantId: tenant, spaceId: key }))
        facts.push(digest(person))
    }
    const snapshots = new Map<string, Batch>()
    let latest = push
      ? null
      : this.#sp1Store.sp1Latest({ tenantId: tenant, source: channel.source, modeEpoch: activeEpoch })
    for (const batch of queue) {
      for (const part of batch.parts) facts.push(part.digest)
      if (!push || hasConflict(batch)) unmatched.push('unresolved')
      if (batch.type === CHECKPOINT) {
        if (!latest || latest.revision < batch.revision) latest = batch.parts[0]
      } else if (snapshots.has(batch.external)) unmatched.push('revision')
      else snapshots.set(batch.external, batch)
    }
    let cutoff = 0,
      checkpoint = 0
    if (!latest) unmatched.push('checkpoint')
    else {
      const cp = payload(access, latest)
      cutoff = directory.validUntil(channel, cp)
      checkpoint = latest.revision
      facts.push(latest.digest)
      const spaces = list(cp, 'spaces', 10000)
      if (mode !== cp.handover || !integrity(cp, spaces) || cutoff <= Date.now()) unmatched.push('handover')
      if (
        !push &&
        (settings.gap !== null || settings.valid_until <= Date.now() || !directory.coverage(channel, cp))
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
            (current.external_id !== null && external !== current.external_id) ||
            (current.state === 'disabled' && state !== 'disabled')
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
          const old = this.#sp1Store.sp1People({ tenantId: tenant, spaceId: key })
          const retained = old.filter((row) => members.has(row.member_id)).length
          const name = string(item, 'name')
          changes.push({
            spaceId: key,
            added: members.size - retained,
            removed: old.length - retained,
            name,
            externalSpaceId: external,
            state,
          })
          if (state !== 'disabled' && (current.owner === null || !members.has(current.owner)))
            affectedOwners.push(key)
          desired.push({
            id: key,
            external,
            name,
            state,
            localRev: current.revision,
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
      String(settings.settings_rev),
      digest(facts),
      digest(report),
    )
    return { digest: fingerprint, checkpoint, until: cutoff, spaces: desired, inbox: queue, report }
  }
}
