import type { Views } from '../core/public.ts'
import {
  requiredColumn,
  Database,
  Failure,
  bool,
  changed,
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
  text,
  write,
  type Db03Actor,
  type Json,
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
function owner(a: Db03Actor, site: Views['SitesGetView']) {
  return a.actor === site.author
}
function liveVersion(site: Views['SitesGetView']) {
  return site.live_version != null ? { liveVersion: site.live_version } : {}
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
        shape(input, 'siteId', 'version', ...('checkOnly' in input ? ['checkOnly'] : []))
        const check = 'checkOnly' in input && bool(input, 'checkOnly')
        const site = this.site(a, id(input, 'siteId'))
        const page = this.describe(a, site, this.live(a, site, positive(input, 'version')), true, false)
        if (!check) return page
        const { html, ...metadata } = page
        if (html === undefined) throw Failure.unavailable()
        return { ...metadata, htmlDigest: hash(html) }
      })
    }
    // Only the original decision is retained. A later draft cannot change its revision or state.
    const recheck = () => {
      if (op === 'sites.saveDraft' && 'siteId' in input) {
        if (!this.access.config.capabilities.has('siteedit')) throw Failure.forbidden()
        this.access.require(a, 'siteedit.saveDraft')
      }
    }
    const receipt = this.access.resourceCommand(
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
      const version = site.current_version
      if (positive(input, 'version') !== version) throw conflict()
      return this.describe(a, site, this.version(a, site, version), true, isOwner)
    })
  }

  private site(a: Db03Actor, key: string) {
    return found(this.db.sites.sitesGet({ tenantId: a.tenant, spaceId: space(a), siteId: key }))
  }

  edit(a: Db03Actor, input: Json) {
    const site = this.site(a, id(input, 'siteId'))
    if (!owner(a, site)) throw Failure.invisible()
    revision(input, site.revision)
    if (site.state === 'pending') throw conflict()
    return site
  }

  private independent(a: Db03Actor, site: Views['SitesGetView']) {
    return this.access.person(a.tenant, a.actor) !== this.access.person(a.tenant, site.author)
  }

  private reviewer(a: Db03Actor, site: Views['SitesGetView']) {
    this.access.require(a, 'sites.review')
    if (!this.independent(a, site) || site.state !== 'pending') throw Failure.forbidden()
  }

  version(a: Db03Actor, site: Views['SitesGetView'], version: number) {
    const t = a.tenant,
      s = space(a),
      author = site.author,
      now = Date.now()
    const row = found(this.db.sites.sitesVersion({ tenantId: t, spaceId: s, siteId: site.site_id, version }))
    const identity = found(this.db.access.accessCurrent({ tenantId: t, memberId: author }))
    const member = found(
      this.db.access.accessSpace({ tenantId: t, spaceId: s, memberId: author, validUntil: now }),
    )
    const grant = found(this.db.release.grantGet({ tenantId: t, basisId: row.basis_id }))
    if (
      author !== row.actor ||
      identity.identity_epoch !== site.identity_epoch ||
      member.membership_epoch !== site.membership_epoch ||
      row.job_state !== 'succeeded' ||
      row.attempt_id !== row.last_attempt ||
      grant.state !== 'active' ||
      grant.review_state !== 'approved' ||
      grant.release_state !== 'active' ||
      grant.grant_state !== 'active' ||
      grant.policy_state !== 'active' ||
      grant.valid_from > now ||
      grant.expires_ms <= now
    )
      throw Failure.invisible()
    if (owner(a, site)) this.jobs.requireJob(a, row.job_id)
    return row
  }

  body(a: Db03Actor, r: Views['SitesVersionView']) {
    const data = this.access.content(a, content, r.content_id)
    if (digest(data) !== r.digest) throw Failure.unavailable()
    return data
  }

  private live(a: Db03Actor, site: Views['SitesGetView'], version: number) {
    this.access.require(a, 'sites.read')
    if (site.live_version !== version) throw Failure.invisible()
    const v = this.version(a, site, version)
    const publication = found(
      this.db.sites.sitesPublication({
        tenantId: a.tenant,
        spaceId: space(a),
        siteId: site.site_id,
        state: 'active',
      }),
    )
    const now = Date.now()
    if (
      v.digest !== publication.digest ||
      version !== publication.version ||
      publication.policy_state !== 'active' ||
      publication.grant_state !== 'active' ||
      publication.review_state !== 'approved' ||
      publication.valid_from > now ||
      publication.expires_ms <= now
    )
      throw Failure.invisible()
    return v
  }

  private describe(
    a: Db03Actor,
    site: Views['SitesGetView'],
    v: Views['SitesVersionView'],
    html: boolean,
    author: boolean,
  ) {
    const data = this.body(a, v)
    const managed =
      author ||
      (site.state === 'pending' &&
        v.version === site.current_version &&
        this.access.permissions(a).has('sites.review') &&
        this.independent(a, site))
    return {
      siteId: site.site_id,
      version: v.version,
      sku: string(data, 'sku'),
      title: string(data, 'title'),
      state: managed ? site.state : 'published',
      ...(managed ? { revision: site.revision } : {}),
      ...(author ? { jobId: v.job_id } : {}),
      ...liveVersion(site),
      ...(html ? { html: frame(string(data, 'html')) } : {}),
    }
  }

  stamp(a: Db03Actor, key: string) {
    const row = this.site(a, key)
    return {
      siteId: key,
      revision: row.revision,
      version: row.current_version,
      state: row.state,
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
      jobId: version.job_id,
      sku: string(data, 'sku'),
      title: string(data, 'title'),
    }
  }

  private list(a: Db03Actor) {
    const items = [],
      review = this.access.permissions(a).has('sites.review')
    for (const row of this.db.sites.sitesList({
      tenantId: a.tenant,
      spaceId: space(a),
      author: a.actor,
      review: review ? 1 : 0,
    })) {
      try {
        const author = owner(a, row)
        const preview = author || (review && row.state === 'pending' && this.independent(a, row))
        if (!preview && row.live_version == null) continue
        const version = preview
          ? this.version(a, row, row.current_version)
          : this.live(a, row, requiredColumn(row.live_version))
        items.push(this.describe(a, row, version, false, author))
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return { items }
  }

  append(a: Db03Actor, site: Views['SitesGetView'], job: string, data: Json, origin: string, base: number) {
    const key = site.site_id
    const source = this.jobs.requireJob(a, job)
    if (source.state !== 'succeeded') throw new Failure(409, 'ANSWER_PENDING')
    const attempt = id(this.jobs.answer(a, job), 'attemptId')
    if (attempt !== source.attempt_id) throw conflict()
    shape(data, 'sku', 'html', 'title')
    requireInventorySku(data)
    text(data, 'html', 131072)
    text(data, 'title', 128)
    changed(
      this.db.sites.sitesCreateVersion({
        tenantId: a.tenant,
        spaceId: space(a),
        siteId: key,
        version: site.current_version + 1,
        jobId: job,
        attemptId: attempt,
        contentId: this.access.putContent(a, content, data),
        digest: digest(data),
        origin,
        baseVersion: base,
        createdMs: Date.now(),
      }),
    )
    changed(
      this.db.sites.sitesDraft({
        tenantId: a.tenant,
        spaceId: space(a),
        siteId: key,
        revision: site.revision,
        author: a.actor,
      }),
    )
    return key
  }

  private change(a: Db03Actor, op: string, input: Json) {
    const t = a.tenant,
      s = space(a)
    if (op === 'sites.saveDraft') {
      write(input, 'siteId', 'jobId', 'title', 'sku', 'html')
      let site: Views['SitesGetView']
      if ('siteId' in input) {
        site = this.edit(a, input)
        this.version(a, site, site.current_version)
      } else {
        revision(input, 0)
        const key = Database.id()
        changed(
          this.db.sites.sitesStart({
            tenantId: t,
            spaceId: s,
            siteId: key,
            author: a.actor,
            identityEpoch: a.identityEpoch,
            membershipEpoch: this.access.member(a, s),
          }),
        )
        site = this.site(a, key)
      }
      const data = {
        title: text(input, 'title', 128),
        html: text(input, 'html', 131072),
        sku: id(input, 'sku'),
      }
      return this.append(a, site, id(input, 'jobId'), data, 'draft', site.current_version)
    }
    const key = id(input, 'siteId'),
      site = this.site(a, key)
    if (op === 'sites.preview') {
      shape(input, 'requestId', 'siteId', 'version')
      if (positive(input, 'version') !== site.current_version) throw conflict()
      if (!owner(a, site)) this.reviewer(a, site)
      this.version(a, site, site.current_version)
      if (owner(a, site))
        changed(
          this.db.sites.sitesPreview({
            tenantId: t,
            spaceId: s,
            siteId: key,
            currentVersion: site.current_version,
            author: a.actor,
          }),
        )
      return key
    }
    revision(input, site.revision)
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
      changed(
        this.db.sites.sitesWithdraw({
          tenantId: t,
          spaceId: s,
          siteId: key,
          revision: site.revision,
          author: a.actor,
        }),
      )
      return key
    }
    shape(input, 'requestId', 'siteId', 'version', 'expectedRevision')
    const version = positive(input, 'version')
    if (site.preview_version !== version || site.current_version !== version)
      throw new Failure(409, 'PREVIEW_REQUIRED')
    const v = this.version(a, site, version)
    requireInventorySku(this.body(a, v))
    const grant = found(this.db.release.grantGet({ tenantId: t, basisId: v.basis_id }))
    const review = Database.id(),
      policy = Database.id(),
      audience = Database.id(),
      now = Date.now()
    changed(
      this.db.sites.sitesSubmit({
        tenantId: t,
        spaceId: s,
        siteId: key,
        revision: site.revision,
        author: a.actor,
      }),
    )
    changed(
      this.db.content.reviewStart({
        tenantId: t,
        reviewId: review,
        spaceId: s,
        kind: 'site',
        target: key,
        digest: v.digest,
        author: a.actor,
        submittedMs: now,
      }),
    )
    changed(
      this.db.content.policyStart({
        tenantId: t,
        policyId: policy,
        resourceKind: 'site',
        resourceId: key,
        action: 'read',
        state: 'pending',
      }),
    )
    changed(
      this.db.content.policyGrant({
        tenantId: t,
        grantId: audience,
        policyId: policy,
        targetKind: 'space',
        targetId: s,
        state: 'pending',
        validFrom: now,
        expiresMs: grant.expires_ms,
      }),
    )
    changed(
      this.db.sites.sitesRequest({
        tenantId: t,
        spaceId: s,
        siteId: key,
        version,
        reviewId: review,
        policyId: policy,
        grantId: audience,
        createdMs: now,
      }),
    )
    return key
  }

  private transition(a: Db03Actor, p: Views['SitesPublicationView'], next: string) {
    const t = a.tenant,
      prior = p.state
    changed(
      this.db.content.policyChange({
        state: next,
        tenantId: t,
        policyId: p.policy_id,
        policyRev: p.policy_rev,
        previousState: prior,
      }),
    )
    changed(
      this.db.content.policyChangeGrant({
        state: next,
        tenantId: t,
        grantId: p.grant_id,
        grantRev: p.grant_rev,
        previousState: prior,
      }),
    )
    changed(
      this.db.sites.sitesDecision({
        state: next,
        endedMs: next === 'active' ? null : Date.now(),
        tenantId: t,
        spaceId: space(a),
        reviewId: p.review_id,
        previousState: prior,
      }),
    )
  }

  private withdraw(a: Db03Actor, site: Views['SitesGetView']) {
    if (site.live_version == null) throw conflict()
    this.transition(
      a,
      found(
        this.db.sites.sitesPublication({
          tenantId: a.tenant,
          spaceId: space(a),
          siteId: site.site_id,
          state: 'active',
        }),
      ),
      'withdrawn',
    )
  }

  private decide(a: Db03Actor, site: Views['SitesGetView'], approve: boolean) {
    const t = a.tenant,
      s = space(a),
      key = site.site_id
    const pending = found(
      this.db.sites.sitesPublication({ tenantId: t, spaceId: s, siteId: key, state: 'pending' }),
    )
    const snapshot = this.version(a, site, site.current_version)
    if (approve) requireInventorySku(this.body(a, snapshot))
    if (snapshot.digest !== pending.digest || snapshot.version !== pending.version) throw conflict()
    changed(
      this.db.content.reviewDecide({
        state: approve ? 'approved' : 'rejected',
        reviewer: a.actor,
        decidedMs: Date.now(),
        tenantId: t,
        spaceId: s,
        reviewId: pending.review_id,
        kind: 'site',
        digest: snapshot.digest,
        author: a.actor,
      }),
    )
    if (approve && site.live_version != null) this.withdraw(a, site)
    this.transition(a, pending, approve ? 'active' : 'rejected')
    changed(
      this.db.sites.sitesReview({
        state: approve ? 'published' : 'draft',
        approve: approve ? 1 : 0,
        tenantId: t,
        spaceId: s,
        siteId: key,
        revision: site.revision,
        author: a.actor,
      }),
    )
  }

  private async query(a: Db03Actor, input: Json) {
    shape(input, 'requestId', 'siteId', 'version', 'fields', ...('lookupOnly' in input ? ['lookupOnly'] : []))
    const fields = ids(input, 'fields', 2)
    if (!fields.length || fields.some((key) => !['sku', 'quantity'].includes(key))) throw Failure.invalid()
    if (!this.enterprise) throw Failure.unavailable()
    const key = id(input, 'siteId'),
      version = positive(input, 'version')
    const recheck = () => {
      this.access.require(a, 'sites.query')
      this.live(a, this.site(a, key), version)
    }
    const receipt = this.access.resourceCommand(a, 'sites.query', input, () => {
      recheck()
      return { origin: Database.id() }
    })
    const sku = this.db.transaction(() => {
      recheck()
      return id(this.body(a, this.live(a, this.site(a, key), version)), 'sku')
    })
    const projected = await this.enterprise.siteInventory(
      a,
      receipt.origin,
      sku,
      'lookupOnly' in input,
      recheck,
    )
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
