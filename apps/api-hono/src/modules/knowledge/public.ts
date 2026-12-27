import {
  Database,
  Failure,
  type Db03Actor,
  type Json,
  type Row,
  type Routes,
  asObject,
  bool,
  changed,
  conflict,
  digest,
  expected,
  found,
  hash,
  id,
  ids,
  list,
  only,
  positive,
  revision,
  shape,
  space,
  string,
  text,
  write,
} from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import type { Db03Connections, ModelTarget } from '../model/public.ts'
import { packageDigests, retrieve } from './products.ts'

type Source = {
  id: string
  title: string
  connection: string
  version: number
  namespace: string
  dataset: string
  spaces: string[]
  expires: number
  browse: boolean
  digest: string
}
type Check = {
  source: Source
  target: ModelTarget
  identity: string
  digest: string
  packageDigest: string
  membership: number
  grant: number
  revision: number
  binding: string | null
  browse: boolean
}
const reconfirm = () => new Failure(409, 'RECONFIRM_REQUIRED')
function searchOrigin(a: Db03Actor, input: Json) {
  return hash(
    'knowledge.search',
    a.tenant,
    a.actor,
    String(a.identityEpoch),
    space(a),
    'basisId' in input ? id(input, 'basisId') : '',
    id(input, 'requestId'),
  )
}
function current(row: Row, plan: Check) {
  if (
    row.text('source_id') !== plan.source.id ||
    row.text('source_digest') !== plan.digest ||
    row.number('membership_epoch') !== plan.membership ||
    row.number('grant_rev') !== plan.grant
  )
    throw reconfirm()
}

export class Db03Knowledge {
  static readonly ROUTES: Routes = {
    knowledge: [
      'catalog',
      'status',
      'probe',
      'bind',
      'repair',
      'disable',
      'search',
      'documents',
      'chunks',
      'citation',
      'issue',
      'withdraw',
    ],
  }
  private readonly sources = new Map<string, Map<string, Source>>()
  private readonly packages = packageDigests()
  private readonly db: Database
  private readonly access: Db03Access
  private readonly budget: Db03Budget
  private readonly connections: Db03Connections
  private chat?: (a: Db03Actor, basis: string, revision: number) => void

  chatScope(scope: (a: Db03Actor, basis: string, revision: number) => void) {
    this.chat = scope
  }

  private requireChat(a: Db03Actor, basis: string, revision: number) {
    if (!this.chat) throw Failure.forbidden()
    this.access.require(a, 'knowledge.citation')
    this.chat(a, basis, revision)
  }

  constructor(db: Database, access: Db03Access, budget: Db03Budget, connections: Db03Connections) {
    this.db = db
    this.access = access
    this.budget = budget
    this.connections = connections
    for (const tenant of db.config.tenants) {
      const sources = new Map<string, Source>()
      if ('knowledgeSources' in tenant)
        for (const raw of list(tenant, 'knowledgeSources', 1000)) {
          const item = asObject(raw)
          shape(
            item,
            'sourceId',
            'title',
            'connectionId',
            'connectionRevision',
            'dataset',
            'namespace',
            'spaces',
            'expiresMs',
            'browse',
          )
          const name = id(item, 'sourceId')
          if (sources.has(name)) throw Failure.invalid()
          sources.set(name, {
            id: name,
            title: text(item, 'title', 120),
            connection: id(item, 'connectionId'),
            version: positive(item, 'connectionRevision'),
            dataset: id(item, 'dataset'),
            namespace: id(item, 'namespace'),
            spaces: ids(item, 'spaces', 1000),
            expires: positive(item, 'expiresMs'),
            browse: bool(item, 'browse'),
            digest: digest(item),
          })
        }
      this.sources.set(id(tenant, 'tenant'), sources)
    }
    db.transaction(() => {
      for (const [name, revision] of this.packages) db.update('kb.package', name, revision, Date.now())
    })
  }

  handle(a: Db03Actor, op: string, input: Json): object | Promise<object> {
    if (['knowledge.probe', 'knowledge.search', 'knowledge.documents', 'knowledge.chunks'].includes(op))
      return this.request(a, op, input)
    if (['knowledge.bind', 'knowledge.repair', 'knowledge.disable'].includes(op))
      return this.access.command(a, op, input, () => this.change(a, op, input))
    if (op === 'knowledge.issue' || op === 'knowledge.withdraw')
      return this.access.command(a, op, input, () => {
        write(input, 'documentId', 'documentVersion')
        const plan = this.ready(a, expected(input), 'browse')
        const doc = hash(found(plan.binding), id(input, 'documentId')),
          version = id(input, 'documentVersion')
        found(this.db.one('kb.version', a.tenant, doc, version))
        const active = op === 'knowledge.issue'
        changed(
          active
            ? this.db.update('kb.issue', a.tenant, doc, version, a.space, a.actor, Date.now())
            : this.db.update('kb.unissue', Date.now(), a.tenant, doc, version, a.space),
        )
        return { documentVersion: version, active }
      })
    return this.db.transaction(() => {
      this.access.require(a, op)
      if (op === 'knowledge.citation') {
        only(input, 'citationId', 'basisId')
        return this.citation(
          a,
          id(input, 'citationId'),
          'basisId' in input ? id(input, 'basisId') : undefined,
        )
      }
      shape(input)
      if (op === 'knowledge.status') return this.status(a)
      if (op === 'knowledge.catalog') {
        const sources = []
        for (const source of found(this.sources.get(a.tenant)).values()) {
          if (!source.spaces.includes(space(a))) continue
          const provider = this.db
            .one('conn.version', a.tenant, source.connection, source.version)
            ?.text('kind')
          if (provider && this.packages.has(provider))
            sources.push({ sourceId: source.id, title: source.title, provider })
        }
        return { providers: [...this.packages.keys()].sort(), sources }
      }
      throw Failure.invisible()
    })
  }

  private status(a: Db03Actor) {
    const row = this.db.one('kb.binding', a.tenant)
    if (!row) return { state: 'unbound', revision: 0 }
    const source = this.sources.get(a.tenant)?.get(row.text('source_id'))
    if (!source?.spaces.includes(space(a))) throw Failure.forbidden()
    const version = found(
      this.db.one('conn.version', a.tenant, row.text('connection_id'), row.number('conn_rev')),
    )
    const value: Json = {
      bindingId: row.text('binding_id'),
      revision: row.number('revision'),
      state: row.text('state'),
      sourceId: source.id,
      provider: version.text('kind'),
      title: source.title,
    }
    if (value.state === 'ready') {
      try {
        const plan = this.ready(a, row.number('revision'), 'search')
        const rights = this.access.permissions(a)
        if (plan.browse && rights.has('knowledge.documents')) value.canBrowse = true
        if (!rights.has('knowledge.search')) value.canSearch = false
      } catch (error) {
        if (!(error instanceof Failure)) throw error
        value.state = 'blocked'
        value.canSearch = false
      }
    }
    return value
  }

  private check(a: Db03Actor, name: string, rev: number, binding: Row | null): Check {
    const source = this.sources.get(a.tenant)?.get(name)
    if (!source || !source.spaces.includes(space(a)) || source.expires <= Date.now())
      throw Failure.forbidden()
    const grant = this.connections.grant(a, source.connection, source.version, space(a), 'knowledge', '')
    const target = grant.target,
      installed = this.packages.get(target.kind)
    if (!installed) throw Failure.unavailable()
    const identity = hash(target.kind, target.baseUrl, source.namespace, source.dataset)
    if (binding && binding.text('source_identity') !== identity) throw Failure.mismatch()
    return {
      source,
      target,
      identity,
      digest: hash(identity, source.digest, installed),
      packageDigest: installed,
      membership: this.access.member(a, space(a)),
      grant: grant.revision,
      revision: rev,
      binding: binding?.text('binding_id') ?? null,
      browse: source.browse && target.kind !== 'fastgpt',
    }
  }

  private candidate(a: Db03Actor, input: Json) {
    const binding = this.db.one('kb.binding', a.tenant)
    revision(input, binding?.number('revision') ?? 0)
    return this.check(a, id(input, 'sourceId'), expected(input), binding)
  }

  ready(a: Db03Actor, expectedRevision: number, purpose: 'search' | 'browse') {
    const row = this.db.one('kb.binding', a.tenant)
    if (!row || row.number('revision') !== expectedRevision || row.text('state') !== 'ready')
      throw reconfirm()
    const plan = this.check(a, row.text('source_id'), expectedRevision, row)
    if (plan.digest !== row.text('source_digest')) throw reconfirm()
    if (purpose === 'browse' && !plan.browse) throw new Failure(409, 'BROWSE_UNAVAILABLE')
    if (!this.db.one('kb.allow', a.tenant, plan.binding, expectedRevision, a.space, purpose, Date.now()))
      throw Failure.forbidden()
    return plan
  }

  private change(a: Db03Actor, op: string, input: Json) {
    const { db } = this,
      t = a.tenant,
      previous = expected(input),
      now = Date.now()
    const row = db.one('kb.binding', t),
      key = row?.text('binding_id') ?? Database.id()
    if (op === 'knowledge.disable') {
      write(input)
      if (!row) throw conflict()
      if (!db.one('kb.allow', t, key, previous, space(a), 'search', now)) throw Failure.forbidden()
      changed(db.update('kb.disable', t, previous))
    } else {
      write(input, 'sourceId', 'confirmation')
      if ((op === 'knowledge.bind') !== !row) throw conflict()
      const plan = this.candidate(a, input),
        source = plan.source,
        test = id(input, 'confirmation')
      const proof = db.one('kb.proof', t, test, a.actor, a.space, previous, now)
      if (
        !proof ||
        plan.digest !== proof.text('source_digest') ||
        plan.membership !== proof.number('membership_epoch') ||
        plan.grant !== proof.number('grant_rev')
      )
        throw reconfirm()
      changed(db.update('kb.consume', now, t, test))
      changed(
        !row
          ? db.update(
              'kb.create',
              t,
              key,
              source.id,
              plan.identity,
              plan.digest,
              source.connection,
              source.version,
              test,
            )
          : db.update(
              'kb.repair',
              source.id,
              plan.digest,
              source.connection,
              source.version,
              test,
              t,
              plan.identity,
              previous,
            ),
      )
      for (const target of source.spaces) {
        changed(db.update('kb.scope', t, key, previous + 1, target, source.expires))
        changed(db.update('kb.authorize', t, key, previous + 1, target, 'search'))
        if (plan.browse) changed(db.update('kb.authorize', t, key, previous + 1, target, 'browse'))
      }
      db.update('kb.folder', t, key, key)
    }
    changed(db.update('kb.event', t, key, previous + 1, a.actor, op, now))
    return this.status(a)
  }

  citation(a: Db03Actor, citation: string, basis?: string) {
    this.access.require(a, 'knowledge.citation')
    const row = found(this.db.one('kb.cite', a.tenant, citation, a.actor, space(a)))
    current(row, this.ready(a, row.number('revision'), 'search'))
    const original = this.db.one('kb.chatBasis', a.tenant, citation)
    if (original) {
      const bound = original.text('subject_id')
      if (basis !== undefined && basis !== bound) throw Failure.forbidden()
      basis = bound
    }
    if (basis !== undefined) this.requireChat(a, basis, row.number('revision'))
    return this.access.content(a, 'citation', row.text('content_id'))
  }

  private async request(a: Db03Actor, op: string, input: Json) {
    if (op === 'knowledge.probe') write(input, 'sourceId')
    else if (op === 'knowledge.search') {
      if ('lookupOnly' in input) {
        only(input, 'requestId', 'lookupOnly', 'basisId')
        if (!bool(input, 'lookupOnly')) throw Failure.invalid()
        return this.result(a, op, input, searchOrigin(a, input))
      }
      write(input, 'query', 'basisId')
      const query = string(input, 'query').trim()
      if (!query || Array.from(query).length > 5000) throw Failure.invalid()
    } else {
      if (positive(input, 'page') > 10000) throw Failure.invalid()
      if (op === 'knowledge.documents') write(input, 'page')
      else {
        write(input, 'page', 'documentPage', 'documentId')
        const key = id(input, 'documentId'),
          page = positive(input, 'documentPage')
        if (page > 10000) throw Failure.invalid()
        this.db.transaction(() => this.access.require(a, op))
        const docs = await this.once(a, 'knowledge.documents', {
          requestId: hash('page', id(input, 'requestId')),
          expectedRevision: expected(input),
          page,
        })
        if (
          !list(docs, 'items', 12).some((value) => {
            const row = asObject(value)
            return row.id === key && row.ready === true
          })
        )
          throw Failure.invisible()
      }
    }
    return this.once(a, op, input)
  }

  private plan(a: Db03Actor, op: string, input: Json, revision = expected(input)) {
    this.access.require(a, op)
    if ('basisId' in input) this.requireChat(a, id(input, 'basisId'), revision)
    return op === 'knowledge.probe'
      ? this.candidate(a, input)
      : this.ready(a, revision, op === 'knowledge.search' ? 'search' : 'browse')
  }

  private async once(a: Db03Actor, op: string, input: Json) {
    const { db, access, budget } = this,
      t = a.tenant
    let pending: Check | undefined
    const { origin } = access.command(a, op, input, () => {
      const plan = this.plan(a, op, input)
      const origin = op === 'knowledge.search' ? searchOrigin(a, input) : Database.id(),
        now = Date.now()
      if (op === 'knowledge.probe')
        changed(
          db.update(
            'test.start',
            t,
            origin,
            'knowledge',
            plan.source.id,
            expected(input),
            plan.digest,
            a.actor,
            a.space,
            now,
          ),
        )
      budget.reserve(
        a,
        origin,
        op,
        plan.target.unitE8,
        'basisId' in input ? { basisId: id(input, 'basisId') } : undefined,
      )
      changed(
        db.update(
          'kb.use',
          t,
          origin,
          a.actor,
          a.space,
          plan.membership,
          op,
          plan.source.id,
          plan.digest,
          expected(input),
          plan.grant,
          now,
        ),
      )
      budget.sent(a, origin)
      pending = plan
      return { origin }
    })
    if (pending) await this.deliver(a, op, input, origin, pending)
    return this.result(a, op, input, origin)
  }

  private result(a: Db03Actor, op: string, input: Json, origin: string) {
    const { db, access } = this
    return db.transaction(() => {
      access.require(a, op)
      const row = found(db.one('kb.read', a.tenant, origin, a.actor, a.space))
      if (row.text('action') !== op) throw Failure.invisible()
      current(row, this.plan(a, op, input, row.number('revision')))
      switch (row.text('state')) {
        case 'done':
          return access.content(a, 'kb-result', row.text('result_id'))
        case 'mismatch':
          throw Failure.mismatch()
        case 'rejected':
          throw Failure.forbidden()
        default:
          throw new Failure(409, 'DELIVERY_UNKNOWN')
      }
    })
  }

  private async deliver(a: Db03Actor, op: string, input: Json, origin: string, plan: Check) {
    const { db, access } = this,
      t = a.tenant,
      { source, target } = plan,
      probe = op === 'knowledge.probe'
    const finish = (state: string, reply?: Json) => {
      const result = reply ? access.putContent(a, 'kb-result', reply) : null
      changed(db.update('kb.finish', state, result, t, origin))
      if (probe)
        changed(
          db.update(
            'test.finish',
            state === 'done' ? 'verified' : state === 'mismatch' ? 'failed' : state,
            Date.now(),
            null,
            t,
            origin,
          ),
        )
    }
    let response
    try {
      response = await retrieve(
        target,
        source.dataset,
        probe || op === 'knowledge.search'
          ? { query: probe ? 'mira-connectivity-probe' : string(input, 'query').trim() }
          : {
              page: positive(input, 'page'),
              document: op === 'knowledge.chunks' ? id(input, 'documentId') : undefined,
            },
      )
    } catch (error) {
      db.transaction(() =>
        finish(error instanceof Failure && error.code === 'SOURCE_MISMATCH' ? 'mismatch' : 'unknown'),
      )
      return
    }
    const allowed = await access.refreshIfExpiring(a).then(
      () => true,
      () => false,
    )
    db.transaction(() => {
      this.budget.settle(a, origin, target.unitE8)
      try {
        if (!allowed) throw Failure.forbidden()
        const after = this.plan(a, op, input)
        if (
          after.digest !== plan.digest ||
          after.membership !== plan.membership ||
          after.grant !== plan.grant ||
          after.binding !== plan.binding ||
          after.revision !== plan.revision
        )
          throw Failure.forbidden()
      } catch (error) {
        if (!(error instanceof Failure)) throw error
        finish('rejected')
        return
      }
      if (probe) {
        const expiresMs = Math.min(Date.now() + 300000, source.expires)
        changed(
          db.update(
            'kb.test',
            t,
            origin,
            target.kind,
            plan.packageDigest,
            source.id,
            plan.digest,
            expected(input),
            a.actor,
            a.space,
            plan.membership,
            plan.grant,
            expiresMs,
          ),
        )
        finish('done', {
          sourceId: source.id,
          title: source.title,
          provider: target.kind,
          confirmation: origin,
          expiresMs,
        })
      } else if (response.hits) {
        finish('done', {
          items: response.hits.map((hit) => {
            const citationId = Database.id(),
              snapshot = { citationId, ...hit }
            const ref = access.putContent(a, 'citation', snapshot)
            changed(db.update('kb.snapshot', t, citationId, origin, ref, digest(snapshot)))
            changed(db.update('kb.lineage', t, citationId, 'search', origin, Date.now()))
            if ('basisId' in input)
              changed(db.update('kb.lineage', t, citationId, 'chatBasis', id(input, 'basisId'), Date.now()))
            return snapshot
          }),
        })
      } else {
        const { page, more, items } = response.documents
        finish('done', {
          page,
          more,
          items: items.map((raw) => {
            const item = asObject(raw)
            if (op !== 'knowledge.documents' || !item.ready) return item
            const doc = hash(found(plan.binding), id(item, 'id')),
              version = digest(item)
            db.update('kb.doc', t, doc, plan.binding, hash(id(item, 'id')))
            if (!db.one('kb.version', t, doc, version))
              changed(db.update('kb.page', t, doc, version, access.putContent(a, 'kb-doc', item), Date.now()))
            return { ...item, documentVersion: version }
          }),
        })
      }
    })
  }
}
