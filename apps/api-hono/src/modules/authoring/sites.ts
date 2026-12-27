import {
  Database,
  Failure,
  bool,
  changed,
  conflict,
  digest,
  found,
  id,
  ids,
  positive,
  revision,
  shape,
  space,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import { AuthoringPart, type AuthoringEnterprise, type AuthoringJobs } from './services.ts'

const content = 'sites.version'
const header =
  '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">\n' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">\n"
export function frame(raw: string) {
  return header + raw
}
export function requireInventorySku(data: Json) {
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(id(data, 'sku'))) throw Failure.invalid()
}
function owner(a: Db03Actor, site: Row) {
  return a.actor === site.text('author')
}
function liveVersion(site: Row) {
  return site.fields.live_version != null ? { liveVersion: site.number('live_version') } : {}
}

// The outer page can request an approved projection. Published HTML has no gateway credentials.
export class Sites extends AuthoringPart {
  private readonly enterprise?: AuthoringEnterprise | null
  constructor(
    db: Database,
    access: Db03Access,
    jobs: AuthoringJobs,
    enterprise?: AuthoringEnterprise | null,
  ) {
    super(db, access, jobs)
    this.enterprise = enterprise
  }

  handle(a: Db03Actor, op: string, input: Json) {
    if (op === 'sites.query') return this.query(a, input)
    if (op === 'sites.list' || op === 'sites.read') {
      return this.db.transaction(() => {
        this.access.require(a, op)
        if (op === 'sites.list') {
          shape(input)
          return this.list(a)
        }
        shape(input, 'siteId', 'version')
        const site = this.site(a, id(input, 'siteId'))
        return this.describe(a, site, this.live(a, site, positive(input, 'version')), true, false)
      })
    }
    // Only the original decision is retained. A later draft cannot change its revision or state.
    const recheck = () => {
      if (op === 'sites.saveDraft' && 'siteId' in input) {
        if (!this.access.config.capabilities.has('siteedit')) throw Failure.forbidden()
        this.access.require(a, 'siteedit.saveDraft')
      }
    }
    const receipt = this.access.command(
      a,
      op,
      input,
      () => {
        recheck()
        return this.stamp(a, this.change(a, op, input))
      },
      op,
      recheck,
    )
    if (op === 'sites.review' || op === 'sites.withdraw') return receipt
    return this.db.transaction(() => {
      this.access.require(a, op)
      if (op !== 'sites.preview') return this.draft(a, receipt)
      const site = this.site(a, receipt.siteId),
        isOwner = owner(a, site)
      if (!isOwner) this.reviewer(a, site)
      const version = site.number('current_version')
      if (positive(input, 'version') !== version) throw conflict()
      return this.describe(a, site, this.version(a, site, version), true, isOwner)
    })
  }

  private site(a: Db03Actor, key: string) {
    return found(this.db.one('sites.get', a.tenant, a.space, key))
  }

  edit(a: Db03Actor, input: Json) {
    const site = this.site(a, id(input, 'siteId'))
    if (!owner(a, site)) throw Failure.invisible()
    revision(input, site.number('revision'))
    if (site.text('state') === 'pending') throw conflict()
    return site
  }

  private independent(a: Db03Actor, site: Row) {
    return this.access.person(a.tenant, a.actor) !== this.access.person(a.tenant, site.text('author'))
  }

  private reviewer(a: Db03Actor, site: Row) {
    this.access.require(a, 'sites.review')
    if (!this.independent(a, site) || site.text('state') !== 'pending') throw Failure.forbidden()
  }

  version(a: Db03Actor, site: Row, version: number) {
    const t = a.tenant,
      s = a.space,
      author = site.text('author'),
      now = Date.now()
    const row = found(this.db.one('sites.version', t, s, site.text('site_id'), version))
    const identity = found(this.db.one('access.current', t, author))
    const member = found(this.db.one('access.space', t, s, author, now))
    const grant = found(this.db.one('grant.get', t, row.text('basis_id')))
    if (
      author !== row.text('actor') ||
      identity.number('identity_epoch') !== site.number('identity_epoch') ||
      member.number('membership_epoch') !== site.number('membership_epoch') ||
      row.text('job_state') !== 'succeeded' ||
      row.text('attempt_id') !== row.text('last_attempt') ||
      grant.text('state') !== 'active' ||
      grant.text('review_state') !== 'approved' ||
      grant.text('release_state') !== 'active' ||
      grant.text('grant_state') !== 'active' ||
      grant.text('policy_state') !== 'active' ||
      grant.number('valid_from') > now ||
      grant.number('expires_ms') <= now
    )
      throw Failure.invisible()
    if (owner(a, site)) this.jobs.requireJob(a, row.text('job_id'))
    return row
  }

  body(a: Db03Actor, r: Row) {
    const data = this.access.content(a, content, r.text('content_id'))
    if (digest(data) !== r.text('digest')) throw Failure.unavailable()
    return data
  }

  private live(a: Db03Actor, site: Row, version: number) {
    this.access.require(a, 'sites.read')
    if (site.fields.live_version !== version) throw Failure.invisible()
    const v = this.version(a, site, version)
    const publication = found(
      this.db.one('sites.publication', a.tenant, a.space, site.text('site_id'), 'active'),
    )
    const now = Date.now()
    if (
      v.text('digest') !== publication.text('digest') ||
      version !== publication.number('version') ||
      publication.text('policy_state') !== 'active' ||
      publication.text('grant_state') !== 'active' ||
      publication.text('review_state') !== 'approved' ||
      publication.number('valid_from') > now ||
      publication.number('expires_ms') <= now
    )
      throw Failure.invisible()
    return v
  }

  private describe(a: Db03Actor, site: Row, v: Row, html: boolean, author: boolean) {
    const data = this.body(a, v)
    const managed =
      author ||
      (site.text('state') === 'pending' &&
        v.number('version') === site.number('current_version') &&
        this.access.permissions(a).has('sites.review') &&
        this.independent(a, site))
    return {
      siteId: site.text('site_id'),
      version: v.number('version'),
      sku: string(data, 'sku'),
      title: string(data, 'title'),
      state: managed ? site.text('state') : 'published',
      ...(managed ? { revision: site.number('revision') } : {}),
      ...(author ? { jobId: v.text('job_id') } : {}),
      ...liveVersion(site),
      ...(html ? { html: frame(string(data, 'html')) } : {}),
    }
  }

  stamp(a: Db03Actor, key: string) {
    const row = this.site(a, key)
    return {
      siteId: key,
      revision: row.number('revision'),
      version: row.number('current_version'),
      state: row.text('state'),
      ...liveVersion(row),
    }
  }

  draft(a: Db03Actor, receipt: ReturnType<Sites['stamp']>) {
    const site = this.site(a, receipt.siteId)
    if (!owner(a, site)) throw Failure.invisible()
    const version = this.version(a, site, positive(receipt, 'version'))
    const data = this.body(a, version)
    return {
      ...receipt,
      jobId: version.text('job_id'),
      sku: string(data, 'sku'),
      title: string(data, 'title'),
    }
  }

  private list(a: Db03Actor) {
    const items = [],
      review = this.access.permissions(a).has('sites.review')
    for (const row of this.db.all('sites.list', a.tenant, a.space, a.actor, review ? 1 : 0)) {
      try {
        const author = owner(a, row)
        const preview = author || (review && row.text('state') === 'pending' && this.independent(a, row))
        if (!preview && row.fields.live_version == null) continue
        const version = preview
          ? this.version(a, row, row.number('current_version'))
          : this.live(a, row, row.number('live_version'))
        items.push(this.describe(a, row, version, false, author))
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return { items }
  }

  append(a: Db03Actor, site: Row, job: string, data: Json, origin: string, base: number) {
    const key = site.text('site_id')
    const source = this.jobs.requireJob(a, job)
    if (source.text('state') !== 'succeeded') throw new Failure(409, 'ANSWER_PENDING')
    const attempt = id(this.jobs.answer(a, job), 'attemptId')
    if (attempt !== source.text('attempt_id')) throw conflict()
    shape(data, 'sku', 'html', 'title')
    requireInventorySku(data)
    text(data, 'html', 131072)
    text(data, 'title', 128)
    changed(
      this.db.update(
        'sites.createVersion',
        a.tenant,
        a.space,
        key,
        site.number('current_version') + 1,
        job,
        attempt,
        this.access.putContent(a, content, data),
        digest(data),
        origin,
        base,
        Date.now(),
      ),
    )
    changed(this.db.update('sites.draft', a.tenant, a.space, key, site.number('revision'), a.actor))
    return key
  }

  private change(a: Db03Actor, op: string, input: Json) {
    const t = a.tenant,
      s = space(a)
    if (op === 'sites.saveDraft') {
      write(input, 'siteId', 'jobId', 'title', 'sku', 'html')
      let site: Row
      if ('siteId' in input) {
        site = this.edit(a, input)
        this.version(a, site, site.number('current_version'))
      } else {
        revision(input, 0)
        const key = Database.id()
        changed(this.db.update('sites.start', t, s, key, a.actor, a.identityEpoch, this.access.member(a, s)))
        site = this.site(a, key)
      }
      const data = {
        title: text(input, 'title', 128),
        html: text(input, 'html', 131072),
        sku: id(input, 'sku'),
      }
      return this.append(a, site, id(input, 'jobId'), data, 'draft', site.number('current_version'))
    }
    const key = id(input, 'siteId'),
      site = this.site(a, key)
    if (op === 'sites.preview') {
      shape(input, 'requestId', 'siteId', 'version')
      if (positive(input, 'version') !== site.number('current_version')) throw conflict()
      if (!owner(a, site)) this.reviewer(a, site)
      this.version(a, site, site.number('current_version'))
      if (owner(a, site))
        changed(this.db.update('sites.preview', t, s, key, site.number('current_version'), a.actor))
      return key
    }
    revision(input, site.number('revision'))
    if (op === 'sites.review') {
      shape(input, 'requestId', 'siteId', 'expectedRevision', 'approve')
      this.reviewer(a, site)
      this.decide(a, site, bool(input, 'approve'))
      return key
    }
    if (!owner(a, site)) throw Failure.invisible()
    if (op === 'sites.withdraw') {
      shape(input, 'requestId', 'siteId', 'expectedRevision')
      this.withdraw(a, site)
      changed(this.db.update('sites.withdraw', t, s, key, site.number('revision'), a.actor))
      return key
    }
    shape(input, 'requestId', 'siteId', 'version', 'expectedRevision')
    const version = positive(input, 'version')
    if (site.fields.preview_version !== version || site.number('current_version') !== version)
      throw new Failure(409, 'PREVIEW_REQUIRED')
    const v = this.version(a, site, version)
    requireInventorySku(this.body(a, v))
    const grant = found(this.db.one('grant.get', t, v.text('basis_id')))
    const review = Database.id(),
      policy = Database.id(),
      audience = Database.id(),
      now = Date.now()
    changed(this.db.update('sites.submit', t, s, key, site.number('revision'), a.actor))
    changed(this.db.update('review.start', t, review, s, 'site', key, v.text('digest'), a.actor, now))
    changed(this.db.update('policy.start', t, policy, 'site', key, 'read', 'pending'))
    changed(
      this.db.update(
        'policy.grant',
        t,
        audience,
        policy,
        'space',
        s,
        'pending',
        now,
        grant.number('expires_ms'),
      ),
    )
    changed(this.db.update('sites.request', t, s, key, version, review, policy, audience, now))
    return key
  }

  private transition(a: Db03Actor, p: Row, next: string) {
    const t = a.tenant,
      prior = p.text('state')
    changed(this.db.update('policy.change', next, t, p.text('policy_id'), p.number('policy_rev'), prior))
    changed(this.db.update('policy.changeGrant', next, t, p.text('grant_id'), p.number('grant_rev'), prior))
    changed(
      this.db.update(
        'sites.decision',
        next,
        next === 'active' ? null : Date.now(),
        t,
        a.space,
        p.text('review_id'),
        prior,
      ),
    )
  }

  private withdraw(a: Db03Actor, site: Row) {
    if (site.fields.live_version == null) throw conflict()
    this.transition(
      a,
      found(this.db.one('sites.publication', a.tenant, a.space, site.text('site_id'), 'active')),
      'withdrawn',
    )
  }

  private decide(a: Db03Actor, site: Row, approve: boolean) {
    const t = a.tenant,
      s = a.space,
      key = site.text('site_id')
    const pending = found(this.db.one('sites.publication', t, s, key, 'pending'))
    const snapshot = this.version(a, site, site.number('current_version'))
    if (approve) requireInventorySku(this.body(a, snapshot))
    if (
      snapshot.text('digest') !== pending.text('digest') ||
      snapshot.number('version') !== pending.number('version')
    )
      throw conflict()
    changed(
      this.db.update(
        'review.decide',
        approve ? 'approved' : 'rejected',
        a.actor,
        Date.now(),
        t,
        s,
        pending.text('review_id'),
        'site',
        snapshot.text('digest'),
        a.actor,
      ),
    )
    if (approve && site.fields.live_version != null) this.withdraw(a, site)
    this.transition(a, pending, approve ? 'active' : 'rejected')
    changed(
      this.db.update(
        'sites.review',
        approve ? 'published' : 'draft',
        approve ? 1 : 0,
        t,
        s,
        key,
        site.number('revision'),
        a.actor,
      ),
    )
  }

  private async query(a: Db03Actor, input: Json) {
    shape(input, 'requestId', 'siteId', 'version', 'fields')
    const fields = ids(input, 'fields', 2)
    if (!fields.length || fields.some((key) => !['sku', 'quantity'].includes(key))) throw Failure.invalid()
    if (!this.enterprise) throw Failure.unavailable()
    const key = id(input, 'siteId'),
      version = positive(input, 'version')
    const recheck = () => {
      this.access.require(a, 'sites.query')
      this.live(a, this.site(a, key), version)
    }
    const receipt = this.access.command(a, 'sites.query', input, () => {
      recheck()
      return { origin: Database.id() }
    })
    const sku = this.db.transaction(() => {
      recheck()
      return id(this.body(a, this.live(a, this.site(a, key), version)), 'sku')
    })
    const projected = await this.enterprise.siteInventory(a, receipt.origin, sku, recheck)
    return this.db.transaction(() => {
      recheck()
      if (sku !== id(projected, 'sku') || !Number.isSafeInteger(projected.available))
        throw Failure.malformed()
      return {
        ...(fields.includes('sku') ? { sku } : {}),
        ...(fields.includes('quantity') ? { quantity: projected.available } : {}),
      }
    })
  }
}
