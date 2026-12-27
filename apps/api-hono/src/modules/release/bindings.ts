import {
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
  type Row,
} from '../core/public.ts'
import { requireSponsor } from '../budget/public.ts'
import type { Db03Access } from '../access/public.ts'

const allowed = new Set(['text', 'files', 'knowledge', 'inventory', 'tools', 'delegate', 'deliver'])
export function fields(row: Row) {
  return new Set(
    row.text(row.fields.accepted_fields == null ? 'allowed_fields' : 'accepted_fields').split(','),
  )
}
function projection(input: Json) {
  const values = ids(input, 'fields', allowed.size).sort()
  if (!values.includes('text') || values.some((field) => !allowed.has(field))) throw Failure.invalid()
  return values.join(',')
}
export function direct(row: Row) {
  return row.text('target_kind') === 'member'
}
export function view(row: Row, admin = false): Json {
  return {
    basisId: row.text('basis_id'),
    title: row.text('title'),
    agentId: row.text('agent_id'),
    version: row.number('version'),
    revision: row.number('revision'),
    payer: row.text('payer'),
    ...(row.fields.sponsor_space == null
      ? {}
      : {
          payer: 'sponsor',
          sponsorSpace: row.text('sponsor_space'),
          sponsorship:
            row.fields.sponsor_member == null
              ? 'pending'
              : row.fields.sponsor_revoked == null
                ? 'approved'
                : 'revoked',
        }),
    purpose: row.text('purpose'),
    targetKind: row.text('target_kind'),
    target: row.text('target_id'),
    expiresMs: row.number('expires_ms'),
    state: row.text('state'),
    fields: admin ? row.text('allowed_fields').split(',') : [...fields(row)].sort(),
    ...(admin ? { digest: row.text('digest'), author: row.text('author') } : {}),
  }
}
function checkSource(row: Row) {
  if (row.text('release_state') !== 'active') throw Failure.forbidden()
  checkGrant(row)
}
function checkGrant(row: Row) {
  const now = Date.now()
  if (
    row.text('review_state') !== 'approved' ||
    row.text('grant_state') !== 'active' ||
    row.text('policy_state') !== 'active' ||
    now < row.number('valid_from') ||
    now >= row.number('expires_ms')
  )
    throw Failure.forbidden()
}
function source(a: Db03Actor, row: Row) {
  if (space(a) !== row.text('source')) throw Failure.forbidden()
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
    return found(this.db.one('grant.get', tenant, basis))
  }
  list(a: Db03Actor) {
    return this.db.all('grant.list', a.tenant, a.space, a.space, a.actor)
  }
  audience(a: Db03Actor, row: Row) {
    return row.text('target_id') === (direct(row) ? a.actor : a.space)
  }
  receiver(a: Db03Actor, row: Row) {
    if (!this.audience(a, row)) throw Failure.forbidden()
    if (direct(row)) return a.identityEpoch
    const member = found(this.db.one('grant.member', a.tenant, space(a), a.actor))
    if (member.text('role') === 'member') throw Failure.forbidden()
    return member.number('membership_epoch')
  }
  private sponsorAdmin(a: Db03Actor) {
    const member = found(this.db.one('grant.member', a.tenant, space(a), a.actor))
    if (member.text('role') === 'member') throw Failure.forbidden()
    return member
  }
  current(a: Db03Actor, row: Row, continuing: boolean) {
    checkSource(row)
    if (!continuing) requireSponsor(this.db, this.access, row)
    if (
      row.text('state') !== 'active' &&
      !(continuing && row.fields.finish_until != null && Date.now() < row.number('finish_until'))
    )
      throw Failure.forbidden()
    this.checkReceiver(a, row)
  }
  receipt(a: Db03Actor, row: Row) {
    checkGrant(row)
    this.checkReceiver(a, row)
  }
  private checkReceiver(a: Db03Actor, row: Row) {
    if (!this.audience(a, row) || !['active', 'stopped'].includes(row.text('state')))
      throw Failure.forbidden()
    if (direct(row)) {
      if (a.identityEpoch !== row.number('receiver_epoch')) throw Failure.forbidden()
    } else {
      this.access.member(a, row.text('target_id'))
      const receiver = this.db.one('grant.member', a.tenant, a.space, row.text('receiver'))
      if (
        !receiver ||
        receiver.number('membership_epoch') !== row.number('receiver_epoch') ||
        receiver.text('role') === 'member'
      )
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
          const counts = found(db.one('job.basisImpact', t, row.text('basis_id')))
          return {
            ...view(row, true),
            sessions: counts.number('sessions'),
            unfinishedJobs: counts.number('unfinished_jobs'),
          }
        }
        shape(input)
        if (op === 'grants.sponsors') {
          this.sponsorAdmin(a)
          return {
            items: db
              .all('grant.sponsors', t, a.space)
              .map((r) => view(this.get(t, r.text('basis_id')), true)),
          }
        }
        const owner = op === 'grants.list'
        return {
          items: this.list(a)
            .filter((row) =>
              owner
                ? row.text('source') === a.space
                : this.audience(a, row) && row.text('state') !== 'pending',
            )
            .map((row) => view(row, owner)),
        }
      })
    return access.command(a, op, input, () => {
      if (op === 'grants.issue') return this.issue(a, input)
      const key = id(input, 'basisId'),
        row = this.get(t, key),
        previous = row.number('revision')
      revision(input, previous)
      if (op === 'grants.approve') {
        write(input, 'basisId', 'digest')
        source(a, row)
        const person = access.person(t, a.actor)
        if (
          person === access.person(t, row.text('author')) ||
          (direct(row) && person === access.person(t, row.text('target_id')))
        )
          throw Failure.forbidden()
        if (
          row.text('digest') !== string(input, 'digest') ||
          row.text('release_state') !== 'active' ||
          Date.now() >= row.number('expires_ms')
        )
          throw conflict()
        changed(
          db.update(
            'review.decide',
            'approved',
            a.actor,
            Date.now(),
            t,
            a.space,
            row.text('review_id'),
            'grant',
            row.text('digest'),
            a.actor,
          ),
        )
        changed(db.update('policy.change', 'active', t, row.text('policy_id'), 1, 'pending'))
        changed(db.update('policy.changeGrant', 'active', t, row.text('grant_id'), 1, 'pending'))
        changed(db.update('grant.change', 'approved', t, key, previous, 'pending'))
      } else if (op === 'grants.sponsor' || op === 'grants.unsponsor') {
        write(input, 'basisId', 'digest')
        const member = this.sponsorAdmin(a)
        if (space(a) !== row.fields.sponsor_space) throw Failure.forbidden()
        if (row.text('digest') !== string(input, 'digest')) throw conflict()
        const now = Date.now()
        if (op === 'grants.sponsor') {
          checkSource(row)
          if (row.text('state') !== 'approved' || row.fields.sponsor_member != null) throw conflict()
          const person = access.person(t, a.actor)
          if (
            person === access.person(t, row.text('author')) ||
            person === access.person(t, row.text('reviewer')) ||
            (direct(row) && person === access.person(t, row.text('target_id')))
          )
            throw Failure.forbidden()
          changed(
            db.update(
              'grant.sponsor',
              t,
              key,
              a.space,
              a.actor,
              a.identityEpoch,
              member.number('membership_epoch'),
              now,
            ),
          )
        } else changed(db.update('grant.unsponsor', now, a.actor, t, key))
        changed(db.update('grant.change', row.text('state'), t, key, previous, row.text('state')))
      } else if (op === 'bindings.accept' || op === 'bindings.narrow') {
        write(input, 'basisId', 'fields')
        const epoch = this.receiver(a, row)
        checkSource(row)
        if (op === 'bindings.accept' && row.fields.sponsor_space != null) {
          requireSponsor(db, access, row)
          if (access.person(t, a.actor) === access.person(t, row.text('sponsor_member')))
            throw Failure.forbidden()
        }
        const choices = projection(input),
          granted = fields(row)
        if (choices.split(',').some((key) => !granted.has(key))) throw Failure.forbidden()
        changed(
          op === 'bindings.accept'
            ? db.update('grant.accept', a.actor, epoch, choices, t, key, previous)
            : db.update('grant.narrow', choices, t, key, previous),
        )
      } else if (op === 'grants.restrict') {
        write(input, 'basisId', 'fields')
        source(a, row)
        checkSource(row)
        const reduced = projection(input)
        const permitted = row.text('allowed_fields').split(',')
        const keep = reduced.split(',')
        if (!keep.every((field) => permitted.includes(field))) throw Failure.forbidden()
        if (reduced === row.text('allowed_fields')) throw Failure.invalid()
        const accepted =
          row.fields.accepted_fields == null
            ? null
            : [...fields(row)]
                .filter((field) => keep.includes(field))
                .sort()
                .join(',')
        changed(db.update('grant.restrict', reduced, accepted, t, key, previous))
      } else if (op === 'grants.revoke') {
        write(input, 'basisId')
        source(a, row)
        const pending = row.text('state') === 'pending'
        if (pending) {
          if (a.actor !== row.text('author')) throw Failure.forbidden()
          changed(db.update('agent.cancel', Date.now(), t, row.text('review_id'), a.actor))
        }
        const initial = pending ? 'pending' : 'active'
        changed(db.update('policy.change', 'revoked', t, row.text('policy_id'), 1, initial))
        changed(db.update('policy.changeGrant', 'revoked', t, row.text('grant_id'), 1, initial))
        changed(db.update('grant.change', 'revoked', t, key, previous, row.text('state')))
      } else if (op === 'bindings.withdraw') {
        write(input, 'basisId')
        this.receiver(a, row)
        if (!['accepted', 'active', 'stopped'].includes(row.text('state'))) throw conflict()
        changed(db.update('grant.change', 'withdrawn', t, key, previous, row.text('state')))
      } else throw Failure.invisible()
      return view(this.get(t, key), op.startsWith('grants.'))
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
    const release = found(db.one('agent.release', t, agent, version))
    if (space(a) !== release.text('space_id') || release.text('state') !== 'active') throw Failure.forbidden()
    const kind = choice(input, 'targetKind', 'space', 'member'),
      target = id(input, 'target')
    found(db.one(kind === 'space' ? 'catalog.active' : 'grant.direct', t, target))
    const purpose = choice(input, 'purpose', 'chat', 'delegate', 'a2a', 'staff'),
      payer = choice(input, 'payer', 'source', 'consumer', 'sponsor')
    if ((payer === 'sponsor') !== Object.hasOwn(input, 'sponsorSpace')) throw Failure.invalid()
    const sponsor = payer === 'sponsor' ? id(input, 'sponsorSpace') : null
    if (sponsor !== null) {
      if (sponsor === a.space || (kind === 'space' && sponsor === target)) throw Failure.invalid()
      found(db.one('catalog.active', t, sponsor))
    }
    const allowed = projection(input),
      now = Date.now(),
      expires = positive(input, 'expiresMs')
    if (expires <= now || (allowed.includes('deliver') && (kind !== 'space' || purpose !== 'chat')))
      throw Failure.invalid()
    const basis = Database.id(),
      review = Database.id(),
      grant = Database.id(),
      stamp = hash(digest(input), release.text('digest'))
    changed(db.update('review.start', t, review, a.space, 'grant', basis, stamp, a.actor, now))
    changed(db.update('policy.start', t, grant, 'agent', basis, purpose, 'pending'))
    changed(db.update('policy.grant', t, grant, grant, kind, target, 'pending', now, expires))
    changed(
      db.update(
        'grant.issue',
        t,
        basis,
        agent,
        version,
        review,
        grant,
        kind,
        target,
        purpose,
        sponsor == null ? payer : 'consumer',
        allowed,
        sponsor,
      ),
    )
    return view(this.get(t, basis), true)
  }
}
