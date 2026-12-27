import {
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
  type Row,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import { bytes, merge, packageFiles, plain, publish } from './skill-package.ts'
export { plain } from './skill-package.ts'

function files(snapshot: Json) {
  const tree = new Map<string, unknown>()
  if ('body' in snapshot) tree.set('SOUL.md', snapshot.body)
  else {
    tree.set('SKILL.md', snapshot.manifest)
    for (const file of packageFiles(snapshot)) tree.set(string(file, 'name'), file)
  }
  return tree
}
function owner(a: Db03Actor, r: Row | null) {
  if (r && r.text('author') !== a.actor) throw Failure.forbidden()
}
function receipt(r: Row) {
  return {
    transferId: r.text('transfer_id'),
    localId: r.text('local_id'),
    mode: r.text('delivery_mode'),
    state: r.text('state'),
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

  constructor(db: Database, access: Db03Access, _budget: Db03Budget) {
    this.db = db
    this.access = access
  }

  handle(a: Db03Actor, op: string, input: Json): object {
    space(a)
    if (a.node) throw Failure.forbidden()
    const kind = op.startsWith('souls.') ? 'soul' : 'skill'
    const command = (work: () => object) => this.access.command(a, op, input, work)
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
      case 'souls.list':
      case 'skills.list': {
        shape(input)
        const rows =
          op === 'catalog.list'
            ? this.db.all('catalog.list', t, s, s)
            : this.db.all(kind + '.list', t, s, a.actor)
        if (op === 'catalog.list')
          return { items: rows.map((row) => ({ ...row.fields, portable: this.copyPaths(a, row) })) }
        return { items: rows.map((row) => ({ ...row.fields, imported: row.number('imported') === 1 })) }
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
        return { version: row.number('revision'), title: row.text('title'), digest: row.text('digest') }
      }
      case 'souls.draft':
      case 'skills.draft': {
        shape(input, 'id')
        return this.original(a, kind, found(this.db.one(kind + '.latest', t, s, id(input, 'id'))))
      }
      case 'souls.read':
      case 'souls.export':
      case 'skills.read':
      case 'skills.export':
        shape(input, 'id', 'version')
        this.access.require(a, kind + 's.read')
        return this.original(a, kind, this.version(a, kind, id(input, 'id'), positive(input, 'version')))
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
    return found(this.db.one(kind + '.version', a.tenant, a.space, key, version))
  }

  private copyPaths(a: Db03Actor, item: Row) {
    if (item.text('kind') !== 'skill' || item.text('mode') !== 'copy') return []
    const key = item.text('itemId')
    const local = a.space === item.text('source') || item.fields.received === 'installed'
    let offer: Row
    try {
      offer = local ? found(this.db.one('catalog.get', a.tenant, key)) : this.allowed(a, space(a), key)
    } catch (error) {
      if (error instanceof Failure && [403, 404].includes(error.status)) return []
      throw error
    }
    // Project only approved paths, never the archived source, file contents or storage pointers.
    const snapshot = this.access.content(a, 'portable', offer.text('portable_id'))
    return packageFiles(snapshot).map((file) => string(file, 'name'))
  }

  private original(a: Db03Actor, kind: string, r: Row): Json {
    owner(a, r)
    this.access.require(a, kind + 's.read')
    return {
      ...this.access.content(a, kind, r.text('content_id')),
      revision: r.number('revision'),
      title: r.text('title'),
      state: r.text('state'),
    }
  }

  private save(a: Db03Actor, kind: string, input: Json, importing: boolean) {
    const key = id(input, 'id'),
      title = plain(text(input, 'title', 100), 100)
    const row = this.db.one(kind + '.latest', a.tenant, a.space, key)
    owner(a, row)
    const rev = revision(input, row?.number('revision') ?? 0)
    const transfer = this.db.one('catalog.transfer', a.tenant, a.space, key)
    if (transfer && transfer.text('delivery_mode') !== 'copy') throw Failure.forbidden()
    let data: Json
    if (kind === 'soul') {
      if (importing) {
        write(input, 'id', 'title', 'body', 'overwrite')
        if (!bool(input, 'overwrite') && row) throw new Failure(409, 'OVERWRITE_REQUIRED')
      } else write(input, 'id', 'title', 'body')
      data = { body: plain(text(input, 'body', 6000), 6000) }
    } else {
      write(input, 'id', 'title', 'manifest', 'files', 'deleted')
      data = merge(
        row ? this.original(a, kind, row) : null,
        string(input, 'manifest'),
        list(input, 'files', 64),
        list(input, 'deleted', 64),
      )
    }
    return this.store(a, kind, key, rev, title, data)
  }

  private store(a: Db03Actor, kind: string, key: string, rev: number, title: string, data: Json) {
    const sum = digest(data),
      content = this.access.putContent(a, kind, data)
    changed(
      this.db.update(kind + '.save', a.tenant, a.space, key, rev, a.actor, title, content, sum, Date.now()),
    )
    return { id: key, revision: rev, digest: sum }
  }

  private release(a: Db03Actor, kind: string, input: Json) {
    write(input, 'id')
    const key = id(input, 'id'),
      draft = found(this.db.one(kind + '.latest', a.tenant, a.space, key))
    owner(a, draft)
    const version = draft.number('revision')
    revision(input, version)
    if (draft.text('state') !== 'draft') throw conflict()
    this.freeze(a, kind, key, draft)
    return { id: key, version, digest: draft.text('digest') }
  }

  private freeze(a: Db03Actor, kind: string, key: string, draft: Row) {
    const now = Date.now(),
      rev = draft.number('revision'),
      t = a.tenant,
      s = a.space
    if (kind === 'skill') {
      const data = this.access.content(a, kind, draft.text('content_id'))
      const { slug } = publish(data)
      changed(
        this.db.update(
          'skill.freeze',
          t,
          s,
          key,
          rev,
          draft.text('content_id'),
          slug,
          draft.text('digest'),
          now,
        ),
      )
      for (const file of packageFiles(data)) {
        const data = bytes(file)
        changed(
          this.db.update(
            'skill.file',
            t,
            s,
            key,
            rev,
            hash(string(file, 'name')),
            'encoding' in file ? 'base64' : 'utf8',
            data.length,
            sha256(data),
          ),
        )
      }
      changed(
        this.db.update(
          'skill.receipt',
          t,
          Database.id(),
          s,
          a.actor,
          draft.text('content_id'),
          draft.text('digest'),
          now,
        ),
      )
    }
    changed(this.db.update(kind + '.publish', now, t, s, key, rev, a.actor))
  }

  private submit(a: Db03Actor, input: Json) {
    write(input, 'kind', 'id', 'version', 'mode', 'target', 'expiresMs', 'portable')
    revision(input, 0)
    const t = a.tenant,
      s = a.space,
      kind = choice(input, 'kind', 'soul', 'skill'),
      mode = choice(input, 'mode', 'reference', 'shared', 'copy')
    const target = id(input, 'target'),
      key = id(input, 'id'),
      version = positive(input, 'version'),
      expires = positive(input, 'expiresMs')
    this.access.require(a, kind + 's.grant')
    const now = Date.now()
    if (expires <= now || !this.db.one('catalog.active', t, target)) throw Failure.invalid()
    if (this.db.one('catalog.transfer', t, s, key)) throw Failure.forbidden()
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
          if (typeof name !== 'string' || name === 'SKILL.md' || !available.has(name)) throw Failure.invalid()
          return available.get(name)
        })
        portable = merge(null, string(snapshot, 'manifest'), selected, [])
        publish(portable)
      }
    }
    const item = Database.id(),
      review = Database.id(),
      grant = Database.id()
    const sum = hash(asset.text('digest'), target, mode, digest(input))
    changed(this.db.update('review.start', t, review, s, 'transfer', item, sum, a.actor, now))
    changed(this.db.update('policy.start', t, grant, kind, item, mode, 'pending'))
    changed(this.db.update('policy.grant', t, grant, grant, 'space', target, 'pending', now, expires))
    changed(
      this.db.update(
        'catalog.submit',
        t,
        item,
        review,
        s,
        kind,
        key,
        version,
        asset.text('digest'),
        asset.text('title'),
        target,
        mode,
        grant,
        this.access.putContent(a, 'portable', portable),
        expires,
      ),
    )
    return { itemId: item, revision: 1, digest: sum }
  }

  private decide(a: Db03Actor, input: Json, withdraw: boolean) {
    if (withdraw) write(input, 'itemId')
    else write(input, 'itemId', 'digest', 'decision')
    const t = a.tenant,
      s = a.space,
      item = id(input, 'itemId'),
      row = found(this.db.one('catalog.get', t, item))
    if (s !== row.text('space_id')) throw Failure.forbidden()
    const next = revision(input, row.number('item_rev')),
      now = Date.now()
    const state = withdraw ? 'withdrawn' : choice(input, 'decision', 'approved', 'rejected')
    if (!withdraw) {
      if (this.access.person(t, a.actor) === this.access.person(t, row.text('author')))
        throw Failure.forbidden()
      if (now >= row.number('expires_ms') || row.text('digest') !== string(input, 'digest')) throw conflict()
      changed(
        this.db.update(
          'review.decide',
          state,
          a.actor,
          now,
          t,
          s,
          row.text('review_id'),
          'transfer',
          row.text('digest'),
          a.actor,
        ),
      )
    }
    changed(this.db.update('catalog.change', state, t, s, item, next - 1, withdraw ? 'approved' : 'pending'))
    const policy = state === 'approved' ? 'active' : 'revoked',
      from = withdraw ? 'active' : 'pending'
    changed(this.db.update('policy.change', policy, t, row.text('policy_id'), row.number('policy_rev'), from))
    changed(
      this.db.update('policy.changeGrant', policy, t, row.text('grant_id'), row.number('grant_rev'), from),
    )
    if (withdraw) this.db.update('catalog.revoke', t, item)
    return { itemId: item, revision: next, state }
  }

  private allowed(a: Db03Actor, target: string, item: string) {
    const row = found(this.db.one('catalog.get', a.tenant, item)),
      now = Date.now()
    if (
      row.text('target_id') !== target ||
      row.text('state') !== 'approved' ||
      row.text('review_state') !== 'approved' ||
      row.text('grant_state') !== 'active' ||
      row.text('policy_state') !== 'active' ||
      now < row.number('valid_from') ||
      now >= Math.min(row.number('grant_end'), row.number('expires_ms')) ||
      !this.db.one('catalog.active', a.tenant, row.text('space_id'))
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
    revision(input, row.number('item_rev'))
    if (row.text('digest') !== string(input, 'digest')) throw conflict()
    const prior = this.db.one('catalog.accepted', t, s, item)
    if (prior) return receipt(prior)
    const mode = row.text('delivery_mode'),
      kind = row.text('kind'),
      local = Database.id()
    if (mode === 'copy') {
      this.access.require(a, kind + 's.save')
      this.access.require(a, kind + 's.publish')
      const portable = this.access.content(a, 'portable', row.text('portable_id'))
      this.store(a, kind, local, 1, row.text('title'), portable)
      this.freeze(a, kind, local, found(this.db.one(kind + '.latest', t, s, local)))
    }
    changed(this.db.update('catalog.accept', t, Database.id(), item, s, a.actor, local, mode, Date.now()))
    return receipt(found(this.db.one('catalog.accepted', t, s, item)))
  }

  received(a: Db03Actor) {
    const permissions = this.access.permissions(a)
    const items: Json[] = []
    if (!permissions.has('catalog.list') || !permissions.has('catalog.resolve')) return items
    const target = space(a)
    for (const row of this.db.all('catalog.list', a.tenant, target, target)) {
      if (row.text('target') !== target || row.fields.received !== 'installed' || row.text('mode') === 'copy')
        continue
      const id = row.text('localId'),
        kind = row.text('kind'),
        version = row.number('version')
      try {
        const asset = this.resolve(a, target, kind, id, version)
        items.push({ id, kind, version, mode: row.text('mode'), title: asset.text('title') })
      } catch (error) {
        if (!(error instanceof Failure) || error.status >= 500) throw error
      }
    }
    return items
  }

  private resolve(a: Db03Actor, source: string, kind: string, key: string, version: number) {
    if (kind !== 'skill' && kind !== 'soul') throw Failure.invalid()
    const transfer = this.db.one('catalog.transfer', a.tenant, source, key)
    if (!transfer || transfer.text('delivery_mode') === 'copy')
      return found(this.db.one(kind + '.version', a.tenant, source, key, version))
    if (transfer.text('state') !== 'installed') throw Failure.forbidden()
    const item = this.allowed(a, source, transfer.text('item_id'))
    if (version !== item.number('revision') || kind !== item.text('kind')) throw Failure.forbidden()
    const row = found(
      this.db.one(kind + '.version', a.tenant, item.text('space_id'), item.text('asset_id'), version),
    )
    if (item.text('asset_digest') !== row.text('digest')) throw conflict()
    return row
  }

  context(a: Db03Actor, source: string, kind: string, binding: unknown): string {
    const pin = asObject(binding)
    shape(pin, 'id', 'version')
    const row = this.resolve(a, source, kind, id(pin, 'id'), positive(pin, 'version'))
    const data = this.access.content(a, kind, row.text('content_id'))
    return kind === 'skill' ? publish(data).context : string(data, 'body')
  }
}
