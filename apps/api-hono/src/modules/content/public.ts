import { isBrief } from '@mira/contracts/agent-brief'
import { recordCapability, localFact, offerFact } from '../capabilities/public.ts'
import { isSkillRequirements, skillRequirementsFile } from '@mira/contracts/skills'
import { matchRequirements, supplyMismatch, type SkillEvidence } from '@mira/domain/skill-requirements'
import { brokenSkillLinks } from '@mira/domain/skill-links'
import type { Views } from '../core/public.ts'
import {
  requiredColumn,
  Database,
  Failure,
  asObject,
  bool,
  changed,
  choice,
  conflict,
  digest,
  found,
  hash,
  id,
  list,
  only,
  positive,
  revision,
  sha256,
  shape,
  space,
  stable,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import { bytes, merge, packageFiles, plain, publish, validateSkillFiles } from './skill-package.ts'
export { plain } from './skill-package.ts'

function files(snapshot: Json) {
  const tree = new Map<string, unknown>()
  if ('body' in snapshot) tree.set('SOUL.md', snapshot.body)
  else {
    tree.set('SKILL.md', snapshot.manifest)
    tree.set(skillRequirementsFile, snapshot.requirements)
    for (const file of packageFiles(snapshot)) tree.set(string(file, 'name'), file)
  }
  return tree
}
function owner(a: Db03Actor, r: Views['SoulLatestView'] | null) {
  if (r && r.author !== a.actor) throw Failure.forbidden()
}
function receipt(r: Views['CatalogTransferView']) {
  return {
    transferId: r.transfer_id,
    localId: r.local_id,
    mode: r.delivery_mode,
    state: r.state,
  }
}

export class Db03Content {
  static readonly ROUTES: Routes = {
    souls: ['save', 'import', 'publish', 'list', 'draft', 'read', 'export', 'diff'],
    skills: ['save', 'publish', 'list', 'draft', 'read', 'export', 'diff', 'distribute', 'revoke'],
    catalog: ['submit', 'review', 'accept', 'withdraw', 'list', 'resolve'],
  }
  private readonly db: Database
  private readonly access: Db03Access

  constructor(db: Database, access: Db03Access) {
    this.db = db
    this.access = access
  }

  handle(a: Db03Actor, op: string, input: Json): object {
    space(a)
    if (a.node) throw Failure.forbidden()
    const kind = op.startsWith('souls.') ? 'soul' : 'skill'
    const command = (work: () => object) => this.access.resourceCommand(a, op, input, work)
    switch (op) {
      case 'souls.save':
      case 'souls.import':
      case 'skills.save':
        return command(() => this.save(a, kind, input, op === 'souls.import'))
      case 'souls.publish':
      case 'skills.publish':
        return command(() => this.release(a, kind, input))
      case 'catalog.submit':
      case 'skills.distribute':
        return command(() => this.submit(a, input))
      case 'catalog.review':
        return command(() => this.decide(a, input, false))
      case 'catalog.withdraw':
      case 'skills.revoke':
        return command(() => this.decide(a, input, true))
      case 'catalog.accept':
        return command(() => this.accept(a, input))
      default:
        return this.db.transaction(() => {
          this.access.require(a, op)
          return this.read(a, op, kind, input)
        })
    }
  }

  private read(a: Db03Actor, op: string, kind: string, input: Json) {
    const t = a.tenant,
      s = space(a)
    switch (op) {
      case 'catalog.list':
        return this.offers(a, input)
      case 'souls.list':
      case 'skills.list': {
        shape(input)
        const query = { tenantId: t, spaceId: s, author: a.actor }
        const rows = kind === 'skill' ? this.db.content.skillList(query) : this.db.content.soulList(query)
        return { items: rows.map((row) => ({ ...row, imported: row.imported === 1 })) }
      }
      case 'catalog.resolve': {
        shape(input, 'kind', 'id', 'version')
        const row = this.resolve(
          a,
          s,
          choice(input, 'kind', 'skill', 'soul'),
          id(input, 'id'),
          positive(input, 'version'),
        )
        return { version: row.revision, title: row.title, digest: row.digest }
      }
      case 'souls.draft':
      case 'skills.draft': {
        shape(input, 'id')
        return this.original(
          a,
          kind,
          found(
            kind === 'skill'
              ? this.db.content.skillLatest({ tenantId: t, spaceId: s, assetId: id(input, 'id') })
              : this.db.content.soulLatest({ tenantId: t, spaceId: s, assetId: id(input, 'id') }),
          ),
        )
      }
      case 'souls.read':
      case 'souls.export':
      case 'skills.read':
      case 'skills.export': {
        const names = op === 'skills.read' && Object.hasOwn(input, 'view')
        if (names) {
          shape(input, 'id', 'version', 'view')
          choice(input, 'view', 'files')
        } else shape(input, 'id', 'version')
        this.access.require(a, kind + 's.read')
        const snapshot = this.original(
          a,
          kind,
          this.version(a, kind, id(input, 'id'), positive(input, 'version')),
        )
        if (!names) return snapshot
        return {
          revision: snapshot.revision,
          state: snapshot.state,
          files: packageFiles(snapshot).map((file) => ({ name: string(file, 'name') })),
        }
      }
      case 'souls.diff':
      case 'skills.diff': {
        shape(input, 'id', 'before', 'after')
        this.access.require(a, kind + 's.read')
        const snapshot = (key: string) =>
          files(this.original(a, kind, this.version(a, kind, id(input, 'id'), positive(input, key))))
        const before = snapshot('before'),
          after = snapshot('after')
        return {
          changed: [...after.keys()]
            .sort()
            .filter((k) => !before.has(k) || stable(after.get(k)) !== stable(before.get(k))),
          removed: [...before.keys()].sort().filter((k) => !after.has(k)),
        }
      }
      default:
        throw Failure.invisible()
    }
  }

  private version(a: Db03Actor, kind: string, key: string, version: number) {
    return found(
      kind === 'skill'
        ? this.db.content.skillVersion({
            tenantId: a.tenant,
            spaceId: space(a),
            assetId: key,
            revision: version,
          })
        : this.db.content.soulVersion({
            tenantId: a.tenant,
            spaceId: space(a),
            assetId: key,
            revision: version,
          }),
    )
  }

  private offers(a: Db03Actor, input: Json) {
    const scope = { tenantId: a.tenant, spaceId: space(a) }
    const { content } = this.db
    if (Object.hasOwn(input, 'itemId')) {
      shape(input, 'itemId')
      const item = content.catalogByItem({ ...scope, itemId: id(input, 'itemId') })
      if (!item) return { items: [] }
      const { submitted_ms: _, ...offer } = item
      return { items: [{ ...offer, portable: this.copyPaths(a, item) }] }
    }
    only(input, 'view', 'after')
    const view = Object.hasOwn(input, 'view') ? choice(input, 'view', 'in', 'out', 'review') : 'all'
    const afterId = Object.hasOwn(input, 'after') ? id(input, 'after') : ''
    let beforeMs = Number.MAX_SAFE_INTEGER
    if (afterId) {
      const anchor = found(content.catalogByItem({ ...scope, itemId: afterId }))
      if (
        (view === 'in' && scope.spaceId !== anchor.target) ||
        (view === 'out' && scope.spaceId !== anchor.source) ||
        (view === 'review' && (scope.spaceId !== anchor.source || anchor.state !== 'pending'))
      )
        throw conflict()
      beforeMs = anchor.submitted_ms
    }
    const rows = content.catalogList({ ...scope, view, afterId, beforeMs })
    return {
      items: rows.slice(0, 50).map(({ submitted_ms: _, ...offer }) => offer),
      ...(rows.length > 50 ? { next: rows[49].itemId } : {}),
      totals: found(content.catalogTotals(scope)),
    }
  }
  private copyPaths(a: Db03Actor, item: Views['CatalogListView']) {
    if (item.kind !== 'skill' || item.mode !== 'copy') return []
    const key = item.itemId
    const local = a.space === item.source || item.received === 'installed'
    let offer: Views['CatalogGetView']
    try {
      offer = local
        ? found(this.db.content.catalogGet({ tenantId: a.tenant, itemId: key }))
        : this.allowed(a, space(a), key)
    } catch (error) {
      if (error instanceof Failure && [403, 404].includes(error.status)) return []
      throw error
    }
    // Project only approved paths, never the archived source, file contents or storage pointers.
    const snapshot = this.access.content(a, 'portable', offer.portable_id)
    return packageFiles(snapshot).map((file) => string(file, 'name'))
  }

  private original(a: Db03Actor, kind: string, r: Views['SoulLatestView']): Json {
    owner(a, r)
    this.access.require(a, kind + 's.read')
    return {
      ...this.access.content(a, kind, r.content_id),
      revision: r.revision,
      title: r.title,
      state: r.state,
    }
  }

  skillDraft(a: Db03Actor, assetId: string) {
    this.access.require(a, 'skills.save')
    this.access.require(a, 'skills.draft')
    const row = found(this.db.content.skillLatest({ tenantId: a.tenant, spaceId: space(a), assetId }))
    const document = this.original(a, 'skill', row)
    return { id: assetId, revision: row.revision, digest: row.digest, document }
  }

  saveCreation(a: Db03Actor, input: Json) {
    this.access.require(a, 'skills.save')
    this.save(a, 'skill', input, false, true)
    return this.skillDraft(a, id(input, 'id'))
  }

  private save(a: Db03Actor, kind: string, input: Json, importing: boolean, assisted = false) {
    const key = id(input, 'id'),
      title = plain(text(input, 'title', 100), 100)
    const row =
      kind === 'skill'
        ? this.db.content.skillLatest({ tenantId: a.tenant, spaceId: space(a), assetId: key })
        : this.db.content.soulLatest({ tenantId: a.tenant, spaceId: space(a), assetId: key })
    owner(a, row)
    const rev = revision(input, row?.revision ?? 0)
    const transfer = this.db.content.catalogTransfer({ tenantId: a.tenant, spaceId: space(a), localId: key })
    if (transfer && transfer.delivery_mode !== 'copy') throw Failure.forbidden()
    let data: Json
    if (kind === 'soul') {
      if (importing) {
        write(input, 'id', 'title', 'body', 'overwrite')
        if (!bool(input, 'overwrite') && row) throw new Failure(409, 'OVERWRITE_REQUIRED')
      } else write(input, 'id', 'title', 'body')
      data = { body: plain(text(input, 'body', 6000), 6000) }
    } else {
      write(input, 'id', 'title', 'manifest', 'requirements', 'files', 'deleted')
      data = merge(
        row ? this.original(a, kind, row) : null,
        string(input, 'manifest'),
        input.requirements,
        list(input, 'files', 64),
        list(input, 'deleted', 64),
      )
      if (assisted) {
        validateSkillFiles(data)
        const files = packageFiles(data).map((f) => ({
          name: string(f, 'name'),
          ...('text' in f && { text: string(f, 'text') }),
        }))
        if (brokenSkillLinks(string(data, 'manifest'), files).length) throw Failure.invalid()
      }
    }
    return this.store(a, kind, key, rev, title, data)
  }

  private store(a: Db03Actor, kind: string, key: string, rev: number, title: string, data: Json) {
    const sum = digest(data),
      content = this.access.putContent(a, kind, data)
    changed(
      kind === 'skill'
        ? this.db.content.skillSave({
            tenantId: a.tenant,
            spaceId: space(a),
            assetId: key,
            revision: rev,
            author: a.actor,
            title,
            contentId: content,
            digest: sum,
            createdMs: Date.now(),
          })
        : this.db.content.soulSave({
            tenantId: a.tenant,
            spaceId: space(a),
            assetId: key,
            revision: rev,
            author: a.actor,
            title,
            contentId: content,
            digest: sum,
            createdMs: Date.now(),
          }),
    )
    return { id: key, revision: rev, digest: sum }
  }

  private release(a: Db03Actor, kind: string, input: Json) {
    write(input, 'id')
    const key = id(input, 'id'),
      draft = found(
        kind === 'skill'
          ? this.db.content.skillLatest({ tenantId: a.tenant, spaceId: space(a), assetId: key })
          : this.db.content.soulLatest({ tenantId: a.tenant, spaceId: space(a), assetId: key }),
      )
    owner(a, draft)
    const version = draft.revision
    revision(input, version)
    if (draft.state !== 'draft') throw conflict()
    this.freeze(a, kind, key, draft)
    return { id: key, version, digest: draft.digest }
  }

  private freeze(a: Db03Actor, kind: string, key: string, draft: Views['SoulLatestView']) {
    const now = Date.now(),
      rev = draft.revision,
      t = a.tenant,
      s = space(a)
    if (kind === 'skill') {
      const data = this.access.content(a, kind, draft.content_id)
      const { slug } = publish(data)
      changed(
        this.db.content.skillFreeze({
          tenantId: t,
          spaceId: s,
          assetId: key,
          revision: rev,
          contentId: draft.content_id,
          slug,
          digest: draft.digest,
          publishedMs: now,
        }),
      )
      for (const file of packageFiles(data)) {
        const data = bytes(file)
        changed(
          this.db.content.skillFile({
            tenantId: t,
            spaceId: s,
            assetId: key,
            revision: rev,
            pathHash: hash(string(file, 'name')),
            encoding: 'encoding' in file ? 'base64' : 'utf8',
            sizeBytes: data.length,
            digest: sha256(data),
          }),
        )
      }
      changed(
        this.db.content.skillReceipt({
          tenantId: t,
          receiptId: Database.id(),
          spaceId: s,
          actor: a.actor,
          contentId: draft.content_id,
          digest: draft.digest,
          receivedMs: now,
        }),
      )
    }
    changed(
      kind === 'skill'
        ? this.db.content.skillPublish({
            publishedMs: now,
            tenantId: t,
            spaceId: s,
            assetId: key,
            revision: rev,
            author: a.actor,
          })
        : this.db.content.soulPublish({
            publishedMs: now,
            tenantId: t,
            spaceId: s,
            assetId: key,
            revision: rev,
            author: a.actor,
          }),
    )
    if (this.db.enabled('capabilities'))
      recordCapability(
        this.db,
        localFact(this.db, a, kind, key, rev, draft.title, draft.digest),
        true,
        false,
        now,
      )
  }

  private submit(a: Db03Actor, input: Json) {
    write(input, 'kind', 'id', 'version', 'mode', 'target', 'expiresMs', 'portable')
    revision(input, 0)
    const t = a.tenant,
      s = space(a),
      kind = choice(input, 'kind', 'soul', 'skill'),
      mode = choice(input, 'mode', 'reference', 'shared', 'copy')
    const target = id(input, 'target'),
      key = id(input, 'id'),
      version = positive(input, 'version'),
      expires = positive(input, 'expiresMs')
    this.access.require(a, kind + 's.grant')
    const now = Date.now()
    if (expires <= now || !this.db.content.catalogActive({ tenantId: t, spaceId: target }))
      throw Failure.invalid()
    if (this.db.content.catalogTransfer({ tenantId: t, spaceId: s, localId: key })) throw Failure.forbidden()
    const asset = this.version(a, kind, key, version)
    owner(a, asset)
    let portable: Json = {}
    const allowedFiles = list(input, 'portable', 64)
    if (mode !== 'copy' && allowedFiles.length) throw Failure.invalid()
    if (mode === 'copy') {
      this.access.require(a, kind + 's.copy')
      const snapshot = this.original(a, kind, asset)
      if (kind === 'soul') {
        if (allowedFiles.length) throw Failure.invalid()
        portable = { body: string(snapshot, 'body') }
      } else {
        const available = files(snapshot)
        const selected = allowedFiles.map((name) => {
          if (
            typeof name !== 'string' ||
            name === 'SKILL.md' ||
            name === skillRequirementsFile ||
            !available.has(name)
          )
            throw Failure.invalid()
          return available.get(name)
        })
        portable = merge(null, string(snapshot, 'manifest'), snapshot.requirements, selected, [])
        publish(portable)
      }
    }
    const item = Database.id(),
      review = Database.id(),
      grant = Database.id()
    const sum = hash(asset.digest, target, mode, digest(input))
    changed(
      this.db.content.reviewStart({
        tenantId: t,
        reviewId: review,
        spaceId: s,
        kind: 'transfer',
        target: item,
        digest: sum,
        author: a.actor,
        submittedMs: now,
      }),
    )
    changed(
      this.db.content.policyStart({
        tenantId: t,
        policyId: grant,
        resourceKind: kind,
        resourceId: item,
        action: mode,
        state: 'pending',
      }),
    )
    changed(
      this.db.content.policyGrant({
        tenantId: t,
        grantId: grant,
        policyId: grant,
        targetKind: 'space',
        targetId: target,
        state: 'pending',
        validFrom: now,
        expiresMs: expires,
      }),
    )
    changed(
      this.db.content.catalogSubmit({
        tenantId: t,
        itemId: item,
        reviewId: review,
        spaceId: s,
        kind,
        assetId: key,
        revision: version,
        assetDigest: asset.digest,
        title: asset.title,
        targetId: target,
        deliveryMode: mode,
        grantId: grant,
        portableId: this.access.putContent(a, 'portable', portable),
        expiresMs: expires,
      }),
    )
    return { itemId: item, revision: 1, digest: sum }
  }

  private decide(a: Db03Actor, input: Json, withdraw: boolean) {
    if (withdraw) write(input, 'itemId')
    else write(input, 'itemId', 'digest', 'decision')
    const t = a.tenant,
      s = space(a),
      item = id(input, 'itemId'),
      row = found(this.db.content.catalogGet({ tenantId: t, itemId: item }))
    if (s !== row.space_id) throw Failure.forbidden()
    const next = revision(input, row.item_rev),
      now = Date.now()
    const state = withdraw ? 'withdrawn' : choice(input, 'decision', 'approved', 'rejected')
    if (!withdraw) {
      if (this.access.person(t, a.actor) === this.access.person(t, row.author)) throw Failure.forbidden()
      if (now >= row.expires_ms || row.digest !== string(input, 'digest')) throw conflict()
      changed(
        this.db.content.reviewDecide({
          state,
          reviewer: a.actor,
          decidedMs: now,
          tenantId: t,
          spaceId: s,
          reviewId: row.review_id,
          kind: 'transfer',
          digest: row.digest,
          author: a.actor,
        }),
      )
    }
    changed(
      this.db.content.catalogChange({
        state,
        tenantId: t,
        spaceId: s,
        itemId: item,
        itemRev: next - 1,
        previousState: withdraw ? 'approved' : 'pending',
      }),
    )
    const policy = state === 'approved' ? 'active' : 'revoked',
      from = withdraw ? 'active' : 'pending'
    changed(
      this.db.content.policyChange({
        state: policy,
        tenantId: t,
        policyId: row.policy_id,
        policyRev: row.policy_rev,
        previousState: from,
      }),
    )
    changed(
      this.db.content.policyChangeGrant({
        state: policy,
        tenantId: t,
        grantId: row.grant_id,
        grantRev: row.grant_rev,
        previousState: from,
      }),
    )
    if (withdraw) this.db.content.catalogRevoke({ tenantId: t, itemId: item })
    if (this.db.enabled('capabilities') && state !== 'rejected')
      recordCapability(this.db, offerFact(this.db, a, row), !withdraw, false, now)
    return { itemId: item, revision: next, state }
  }

  allowed(a: Db03Actor, target: string, item: string) {
    const row = found(this.db.content.catalogGet({ tenantId: a.tenant, itemId: item })),
      now = Date.now()
    if (
      row.target_id !== target ||
      row.state !== 'approved' ||
      row.review_state !== 'approved' ||
      row.grant_state !== 'active' ||
      row.policy_state !== 'active' ||
      now < row.valid_from ||
      now >= Math.min(row.grant_end, row.expires_ms) ||
      !this.db.content.catalogActive({ tenantId: a.tenant, spaceId: row.space_id })
    )
      throw Failure.forbidden()
    return row
  }

  private accept(a: Db03Actor, input: Json) {
    write(input, 'itemId', 'digest')
    const item = id(input, 'itemId'),
      t = a.tenant,
      s = space(a)
    const row = this.allowed(a, s, item)
    revision(input, row.item_rev)
    if (row.digest !== string(input, 'digest')) throw conflict()
    const prior = this.db.content.catalogAccepted({ tenantId: t, spaceId: s, itemId: item })
    if (prior) return receipt(prior)
    const mode = row.delivery_mode,
      kind = row.kind,
      local = Database.id()
    if (mode === 'copy') {
      this.access.require(a, kind + 's.save')
      this.access.require(a, kind + 's.publish')
      const portable = this.access.content(a, 'portable', row.portable_id)
      this.store(a, kind, local, 1, row.title, portable)
      this.freeze(
        a,
        kind,
        local,
        found(
          kind === 'skill'
            ? this.db.content.skillLatest({ tenantId: t, spaceId: s, assetId: local })
            : this.db.content.soulLatest({ tenantId: t, spaceId: s, assetId: local }),
        ),
      )
    }
    changed(
      this.db.content.catalogAccept({
        tenantId: t,
        transferId: Database.id(),
        itemId: item,
        spaceId: s,
        receiver: a.actor,
        localId: local,
        deliveryMode: mode,
        receivedMs: Date.now(),
      }),
    )
    if (this.db.enabled('capabilities')) recordCapability(this.db, offerFact(this.db, a, row), true, true)
    return receipt(found(this.db.content.catalogAccepted({ tenantId: t, spaceId: s, itemId: item })))
  }

  received(a: Db03Actor) {
    const permissions = this.access.permissions(a)
    const items: Json[] = []
    if (!permissions.has('catalog.list') || !permissions.has('catalog.resolve')) return items
    const target = space(a)
    let beforeMs = Number.MAX_SAFE_INTEGER,
      afterId = ''
    for (;;) {
      const rows = this.db.content.catalogList({
        tenantId: a.tenant,
        spaceId: target,
        view: 'received',
        beforeMs,
        afterId,
      })
      for (const row of rows) {
        const { localId: id, kind, version, mode } = row
        try {
          const asset = this.resolve(a, target, kind, requiredColumn(id), version)
          items.push({ id, kind, version, mode, title: asset.title })
        } catch (error) {
          if (!(error instanceof Failure) || error.status >= 500) throw error
        }
      }
      if (rows.length < 51) return items
      beforeMs = rows[rows.length - 1].submitted_ms
      afterId = rows[rows.length - 1].itemId
    }
  }

  private resolve(a: Db03Actor, source: string, kind: string, key: string, version: number) {
    if (kind !== 'skill' && kind !== 'soul') throw Failure.invalid()
    const transfer = this.db.content.catalogTransfer({ tenantId: a.tenant, spaceId: source, localId: key })
    if (!transfer || transfer.delivery_mode === 'copy')
      return found(
        kind === 'skill'
          ? this.db.content.skillVersion({
              tenantId: a.tenant,
              spaceId: source,
              assetId: key,
              revision: version,
            })
          : this.db.content.soulVersion({
              tenantId: a.tenant,
              spaceId: source,
              assetId: key,
              revision: version,
            }),
      )
    if (transfer.state !== 'installed') throw Failure.forbidden()
    const item = this.allowed(a, source, transfer.item_id)
    if (version !== item.revision || kind !== item.kind) throw Failure.forbidden()
    const row = found(
      kind === 'skill'
        ? this.db.content.skillVersion({
            tenantId: a.tenant,
            spaceId: item.space_id,
            assetId: item.asset_id,
            revision: version,
          })
        : this.db.content.soulVersion({
            tenantId: a.tenant,
            spaceId: item.space_id,
            assetId: item.asset_id,
            revision: version,
          }),
    )
    if (item.asset_digest !== row.digest) throw conflict()
    return row
  }

  // Drafts can remain incomplete. Check each pin without rendering any protected content.
  checkReferences(a: Db03Actor, config: Json) {
    if ('soul' in config) {
      const soul = asObject(config.soul)
      this.resolve(a, space(a), 'soul', id(soul, 'id'), positive(soul, 'version'))
    }
    if ('skills' in config)
      for (const item of list(config, 'skills', 32)) {
        const pin = asObject(item)
        const row = this.resolve(a, space(a), 'skill', id(pin, 'id'), positive(pin, 'version'))
        if (isBrief(config.brief) && config.brief.restrictions.length) {
          const { restrictions } = config.brief
          const { requirements } = this.access.content(a, 'skill', row.content_id)
          if (!isSkillRequirements(requirements)) throw Failure.invalid()
          if (requirements.items.some((item) => item.required && restrictions.includes(item.action)))
            throw new Failure(409, 'CREATION_RESTRICTION')
        }
      }
  }

  soulContext(a: Db03Actor, source: string, binding: unknown) {
    return string(this.snapshot(a, source, 'soul', binding), 'body')
  }

  dependencySkill(a: Db03Actor, binding: Json) {
    this.access.require(a, 'catalog.resolve')
    const data = this.snapshot(a, space(a), 'skill', binding)
    if (!isSkillRequirements(data.requirements) || !data.requirements.confirmed) throw Failure.forbidden()
    return data.requirements
  }

  skillContext(
    a: Db03Actor,
    source: string,
    binding: unknown,
    config: Json,
    supplies: readonly SkillEvidence[],
  ) {
    const data = this.snapshot(a, source, 'skill', binding)
    const declaration = data.requirements
    if (!isSkillRequirements(declaration)) throw Failure.invalid()
    const blocked = new Set<string>(declaration.items.flatMap((row) => row.forbidden))
    for (const item of list(config, 'tools', 32)) {
      const action = string(asObject(asObject(item).policy), 'action')
      if (blocked.has(action)) throw new Failure(409, 'SKILL_ACTION_FORBIDDEN')
    }
    const selected: Record<string, SkillEvidence> = Object.create(null)
    for (const row of declaration.items) {
      const matches = supplies.filter(
        (proof) => !supplyMismatch(row, declaration.vocabularyRevision, source, proof),
      )
      if (matches.length === 1) selected[row.id] = matches[0]
    }
    if (matchRequirements(declaration, source, selected).some((issue) => issue.required))
      throw new Failure(409, 'SKILL_REQUIREMENTS_MISSING')
    return publish(data).context
  }

  private snapshot(a: Db03Actor, source: string, kind: string, binding: unknown) {
    const pin = asObject(binding)
    shape(pin, 'id', 'version')
    const row = this.resolve(a, source, kind, id(pin, 'id'), positive(pin, 'version'))
    return this.access.content(a, kind, row.content_id)
  }
}
