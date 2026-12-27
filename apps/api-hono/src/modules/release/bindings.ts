import { deploymentChanged } from '../capabilities/public.ts'
import type { Views } from '../core/public.ts'
import {
  requiredColumn,
  Database,
  Failure,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  id,
  ids,
  positive,
  revision,
  shape,
  space,
  string,
  write,
  type Db03Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import { requireSponsor } from '../budget/public.ts'
import type { Db03Access } from '../access/public.ts'

const allowed = new Set(['text', 'files', 'knowledge', 'inventory', 'tools', 'delegate', 'deliver'])
export function fields(row: Views['GrantGetView'] | Views['GrantListView']) {
  return new Set((row.accepted_fields ?? row.allowed_fields).split(','))
}
function projection(input: Json) {
  const values = ids(input, 'fields', allowed.size).sort()
  if (!values.includes('text') || values.some((field) => !allowed.has(field))) throw Failure.invalid()
  return values.join(',')
}
export function direct(row: Views['GrantGetView'] | Views['GrantListView']) {
  return row.target_kind === 'member'
}
export function view(row: Views['GrantGetView'] | Views['GrantListView'], admin = false): Json {
  return {
    basisId: row.basis_id,
    title: row.title,
    agentId: row.agent_id,
    version: row.version,
    revision: row.revision,
    payer: row.payer,
    ...(row.sponsor_space == null
      ? {}
      : {
          payer: 'sponsor',
          sponsorSpace: row.sponsor_space,
          sponsorship:
            row.sponsor_member == null ? 'pending' : row.sponsor_revoked == null ? 'approved' : 'revoked',
        }),
    purpose: row.purpose,
    targetKind: row.target_kind,
    target: row.target_id,
    expiresMs: row.expires_ms,
    state: row.state,
    fields: admin ? row.allowed_fields.split(',') : [...fields(row)].sort(),
    ...(admin ? { digest: row.digest, author: row.author } : {}),
  }
}
function checkSource(row: Views['GrantGetView']) {
  if (row.release_state !== 'active') throw Failure.forbidden()
  checkGrant(row)
}
function checkGrant(row: Views['GrantGetView']) {
  const now = Date.now()
  if (
    row.review_state !== 'approved' ||
    row.grant_state !== 'active' ||
    row.policy_state !== 'active' ||
    now < row.valid_from ||
    now >= row.expires_ms
  )
    throw Failure.forbidden()
}
function source(a: Db03Actor, row: Views['GrantGetView'] | Views['GrantListView']) {
  if (space(a) !== row.source) throw Failure.forbidden()
}

export class Db03Bindings {
  static readonly ROUTES: Routes = {
    grants: ['issue', 'approve', 'restrict', 'revoke', 'impact', 'list', 'sponsors', 'sponsor', 'unsponsor'],
    bindings: ['accept', 'narrow', 'withdraw', 'list'],
  }
  private readonly db: Database
  private readonly access: Db03Access
  constructor(db: Database, access: Db03Access) {
    this.db = db
    this.access = access
  }
  get(tenant: string, basis: string) {
    return found(this.db.release.grantGet({ tenantId: tenant, basisId: basis }))
  }
  list(a: Db03Actor) {
    return this.db.release.grantList({ tenantId: a.tenant, spaceId: a.space, targetIdAlternative: a.actor })
  }
  audience(a: Db03Actor, row: Views['GrantGetView'] | Views['GrantListView']) {
    return row.target_id === (direct(row) ? a.actor : a.space)
  }
  receiver(a: Db03Actor, row: Views['GrantGetView'] | Views['GrantListView']) {
    if (!this.audience(a, row)) throw Failure.forbidden()
    if (direct(row)) return a.identityEpoch
    const member = found(
      this.db.release.grantMember({ tenantId: a.tenant, spaceId: space(a), memberId: a.actor }),
    )
    if (member.role === 'member') throw Failure.forbidden()
    return member.membership_epoch
  }
  private sponsorAdmin(a: Db03Actor) {
    const member = found(
      this.db.release.grantMember({ tenantId: a.tenant, spaceId: space(a), memberId: a.actor }),
    )
    if (member.role === 'member') throw Failure.forbidden()
    return member
  }
  current(a: Db03Actor, row: Views['GrantGetView'], continuing: boolean) {
    checkSource(row)
    if (!continuing) requireSponsor(this.db, this.access, row)
    if (row.state !== 'active' && !(continuing && row.finish_until != null && Date.now() < row.finish_until))
      throw Failure.forbidden()
    this.checkReceiver(a, row)
  }
  receipt(a: Db03Actor, row: Views['GrantGetView'] | Views['GrantListView']) {
    checkGrant(row)
    this.checkReceiver(a, row)
  }
  private checkReceiver(a: Db03Actor, row: Views['GrantGetView']) {
    if (!this.audience(a, row) || !['active', 'stopped'].includes(row.state)) throw Failure.forbidden()
    if (direct(row)) {
      if (a.identityEpoch !== row.receiver_epoch) throw Failure.forbidden()
    } else {
      this.access.member(a, row.target_id)
      const receiver = this.db.release.grantMember({
        tenantId: a.tenant,
        spaceId: space(a),
        memberId: requiredColumn(row.receiver),
      })
      if (!receiver || receiver.membership_epoch !== row.receiver_epoch || receiver.role === 'member')
        throw Failure.forbidden()
    }
  }

  handle(a: Db03Actor, op: string, input: Json): object {
    const { db, access } = this,
      t = a.tenant
    if (op.endsWith('.list') || op === 'grants.impact' || op === 'grants.sponsors')
      return db.transaction(() => {
        access.require(a, op)
        if (op === 'grants.impact') {
          shape(input, 'basisId')
          const row = this.get(t, id(input, 'basisId'))
          source(a, row)
          if (!db.enabled('jobs')) return { ...view(row, true), sessions: 0, unfinishedJobs: 0 }
          const counts = found(db.jobs.jobBasisImpact({ tenantId: t, basisId: row.basis_id }))
          return {
            ...view(row, true),
            sessions: counts.sessions,
            unfinishedJobs: counts.unfinished_jobs,
          }
        }
        shape(input)
        if (op === 'grants.sponsors') {
          this.sponsorAdmin(a)
          return {
            items: db.release
              .grantSponsors({ tenantId: t, sponsorSpace: space(a) })
              .map((r) => view(this.get(t, r.basis_id), true)),
          }
        }
        const owner = op === 'grants.list'
        return {
          items: this.list(a)
            .filter((row) =>
              owner ? row.source === a.space : this.audience(a, row) && row.state !== 'pending',
            )
            .map((row) => view(row, owner)),
        }
      })
    return access.command(a, op, input, () => {
      if (op === 'grants.issue') return this.issue(a, input)
      const key = id(input, 'basisId'),
        row = this.get(t, key),
        previous = row.revision
      revision(input, previous)
      if (op === 'grants.approve') {
        write(input, 'basisId', 'digest')
        source(a, row)
        const person = access.person(t, a.actor)
        if (
          person === access.person(t, row.author) ||
          (direct(row) && person === access.person(t, row.target_id))
        )
          throw Failure.forbidden()
        if (
          row.digest !== string(input, 'digest') ||
          row.release_state !== 'active' ||
          Date.now() >= row.expires_ms
        )
          throw conflict()
        changed(
          db.content.reviewDecide({
            state: 'approved',
            reviewer: a.actor,
            decidedMs: Date.now(),
            tenantId: t,
            spaceId: space(a),
            reviewId: row.review_id,
            kind: 'grant',
            digest: row.digest,
            author: a.actor,
          }),
        )
        changed(
          db.content.policyChange({
            state: 'active',
            tenantId: t,
            policyId: row.policy_id,
            policyRev: 1,
            previousState: 'pending',
          }),
        )
        changed(
          db.content.policyChangeGrant({
            state: 'active',
            tenantId: t,
            grantId: row.grant_id,
            grantRev: 1,
            previousState: 'pending',
          }),
        )
        changed(
          db.release.grantChange({
            state: 'approved',
            tenantId: t,
            basisId: key,
            revision: previous,
            previousState: 'pending',
          }),
        )
      } else if (op === 'grants.sponsor' || op === 'grants.unsponsor') {
        write(input, 'basisId', 'digest')
        const member = this.sponsorAdmin(a)
        if (space(a) !== row.sponsor_space) throw Failure.forbidden()
        if (row.digest !== string(input, 'digest')) throw conflict()
        const now = Date.now()
        if (op === 'grants.sponsor') {
          checkSource(row)
          if (row.state !== 'approved' || row.sponsor_member != null) throw conflict()
          const person = access.person(t, a.actor)
          if (
            person === access.person(t, row.author) ||
            person === access.person(t, requiredColumn(row.reviewer)) ||
            (direct(row) && person === access.person(t, row.target_id))
          )
            throw Failure.forbidden()
          changed(
            db.release.grantSponsor({
              tenantId: t,
              basisId: key,
              sponsorSpace: space(a),
              approver: a.actor,
              identityEpoch: a.identityEpoch,
              membershipEpoch: member.membership_epoch,
              approvedMs: now,
            }),
          )
        } else
          changed(db.release.grantUnsponsor({ revokedMs: now, revoker: a.actor, tenantId: t, basisId: key }))
        changed(
          db.release.grantChange({
            state: row.state,
            tenantId: t,
            basisId: key,
            revision: previous,
            previousState: row.state,
          }),
        )
      } else if (op === 'bindings.accept' || op === 'bindings.narrow') {
        write(input, 'basisId', 'fields')
        const epoch = this.receiver(a, row)
        checkSource(row)
        if (op === 'bindings.accept' && row.sponsor_space != null) {
          requireSponsor(db, access, row)
          if (access.person(t, a.actor) === access.person(t, requiredColumn(row.sponsor_member)))
            throw Failure.forbidden()
        }
        const choices = projection(input),
          granted = fields(row)
        if (choices.split(',').some((key) => !granted.has(key))) throw Failure.forbidden()
        changed(
          op === 'bindings.accept'
            ? db.release.grantAccept({
                receiver: a.actor,
                receiverEpoch: epoch,
                acceptedFields: choices,
                tenantId: t,
                basisId: key,
                revision: previous,
              })
            : db.release.grantNarrow({
                acceptedFields: choices,
                tenantId: t,
                basisId: key,
                revision: previous,
              }),
        )
      } else if (op === 'grants.restrict') {
        write(input, 'basisId', 'fields')
        source(a, row)
        checkSource(row)
        const reduced = projection(input)
        const permitted = row.allowed_fields.split(',')
        const keep = reduced.split(',')
        if (!keep.every((field) => permitted.includes(field))) throw Failure.forbidden()
        if (reduced === row.allowed_fields) throw Failure.invalid()
        const accepted =
          row.accepted_fields == null
            ? null
            : [...fields(row)]
                .filter((field) => keep.includes(field))
                .sort()
                .join(',')
        changed(
          db.release.grantRestrict({
            allowedFields: reduced,
            acceptedFields: accepted,
            tenantId: t,
            basisId: key,
            revision: previous,
          }),
        )
      } else if (op === 'grants.revoke') {
        write(input, 'basisId')
        source(a, row)
        const pending = row.state === 'pending'
        if (pending) {
          if (a.actor !== row.author) throw Failure.forbidden()
          changed(
            db.release.agentCancel({
              decidedMs: Date.now(),
              tenantId: t,
              reviewId: row.review_id,
              author: a.actor,
            }),
          )
        }
        const initial = pending ? 'pending' : 'active'
        changed(
          db.content.policyChange({
            state: 'revoked',
            tenantId: t,
            policyId: row.policy_id,
            policyRev: 1,
            previousState: initial,
          }),
        )
        changed(
          db.content.policyChangeGrant({
            state: 'revoked',
            tenantId: t,
            grantId: row.grant_id,
            grantRev: 1,
            previousState: initial,
          }),
        )
        changed(
          db.release.grantChange({
            state: 'revoked',
            tenantId: t,
            basisId: key,
            revision: previous,
            previousState: row.state,
          }),
        )
      } else if (op === 'bindings.withdraw') {
        write(input, 'basisId')
        this.receiver(a, row)
        if (!['accepted', 'active', 'stopped'].includes(row.state)) throw conflict()
        changed(
          db.release.grantChange({
            state: 'withdrawn',
            tenantId: t,
            basisId: key,
            revision: previous,
            previousState: row.state,
          }),
        )
      } else throw Failure.invisible()
      const updated = this.get(t, key)
      deploymentChanged(db, a, updated)
      return view(updated, op.startsWith('grants.'))
    })
  }

  private issue(a: Db03Actor, input: Json) {
    write(
      input,
      'agentId',
      'version',
      'targetKind',
      'target',
      'purpose',
      'payer',
      'sponsorSpace',
      'fields',
      'expiresMs',
    )
    revision(input, 0)
    const { db } = this,
      t = a.tenant,
      agent = id(input, 'agentId'),
      version = positive(input, 'version')
    const release = found(db.release.agentRelease({ tenantId: t, agentId: agent, version }))
    if (space(a) !== release.space_id || release.state !== 'active') throw Failure.forbidden()
    const kind = choice(input, 'targetKind', 'space', 'member'),
      target = id(input, 'target')
    found(
      kind === 'space'
        ? db.content.catalogActive({ tenantId: t, spaceId: target })
        : db.release.grantDirect({ tenantId: t, memberId: target }),
    )
    const purpose = choice(input, 'purpose', 'chat', 'delegate', 'a2a', 'staff'),
      payer = choice(input, 'payer', 'source', 'consumer', 'sponsor')
    if ((payer === 'sponsor') !== Object.hasOwn(input, 'sponsorSpace')) throw Failure.invalid()
    const sponsor = payer === 'sponsor' ? id(input, 'sponsorSpace') : null
    if (sponsor !== null) {
      if (sponsor === a.space || (kind === 'space' && sponsor === target)) throw Failure.invalid()
      found(db.content.catalogActive({ tenantId: t, spaceId: sponsor }))
    }
    const allowed = projection(input),
      now = Date.now(),
      expires = positive(input, 'expiresMs')
    if (expires <= now || (allowed.includes('deliver') && (kind !== 'space' || purpose !== 'chat')))
      throw Failure.invalid()
    const basis = Database.id(),
      review = Database.id(),
      grant = Database.id(),
      stamp = hash(digest(input), release.digest)
    changed(
      db.content.reviewStart({
        tenantId: t,
        reviewId: review,
        spaceId: space(a),
        kind: 'grant',
        target: basis,
        digest: stamp,
        author: a.actor,
        submittedMs: now,
      }),
    )
    changed(
      db.content.policyStart({
        tenantId: t,
        policyId: grant,
        resourceKind: 'agent',
        resourceId: basis,
        action: purpose,
        state: 'pending',
      }),
    )
    changed(
      db.content.policyGrant({
        tenantId: t,
        grantId: grant,
        policyId: grant,
        targetKind: kind,
        targetId: target,
        state: 'pending',
        validFrom: now,
        expiresMs: expires,
      }),
    )
    changed(
      db.release.grantIssue({
        tenantId: t,
        basisId: basis,
        agentId: agent,
        version,
        reviewId: review,
        grantId: grant,
        targetKind: kind,
        targetId: target,
        purpose,
        payer: sponsor == null ? payer : 'consumer',
        allowedFields: allowed,
        sponsorSpace: sponsor,
      }),
    )
    return view(this.get(t, basis), true)
  }
}
