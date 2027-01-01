import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import { knowledgeFact, recordCapability, withdrawCapabilities } from '../capabilities/public.ts'
import type { Views } from '../core/public.ts'
import {
  asObject,
  bool,
  changed,
  conflict,
  Database,
  digest,
  expected,
  Failure,
  found,
  hash,
  id,
  ids,
  list,
  only,
  positive,
  requiredColumn,
  revision,
  shape,
  space,
  string,
  text,
  write,
  type Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Connections, ModelTarget } from '../model/public.ts'
import { type ModelService } from '../model/public.ts'
import { packageDigests, retrieve } from './products.ts'
import { KnowledgeStore } from './store.generated.ts'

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
function searchOrigin(a: Actor, input: Json) {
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
function current(row: Views['KbCitesView'] | Views['KbReadView'], plan: Check) {
  if (
    row.source_id !== plan.source.id ||
    row.source_digest !== plan.digest ||
    row.membership_epoch !== plan.membership ||
    row.grant_rev !== plan.grant
  )
    throw reconfirm()
}

export class Knowledge {
  private readonly models: ModelService
  readonly #knowledgeStore: KnowledgeStore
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
  private readonly access: Access
  private readonly budget: Budget
  private readonly connections: Connections
  private chat?: (a: Actor, basis: string, revision: number) => void

  chatScope(scope: (a: Actor, basis: string, revision: number) => void) {
    this.chat = scope
  }

  private requireChat(a: Actor, basis: string, revision: number) {
    if (!this.chat) throw Failure.forbidden()
    this.access.require(a, 'knowledge.citation')
    this.chat(a, basis, revision)
  }

  constructor(db: Database, access: Access, budget: Budget, connections: Connections, models: ModelService) {
    this.models = models
    this.#knowledgeStore = new KnowledgeStore(db)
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
      for (const [name, revision] of this.packages)
        this.#knowledgeStore.kbPackage({ provider: name, digest: revision, installedMs: Date.now() })
    })
  }

  handle(a: Actor, op: string, input: Json): object | Promise<object> {
    if (['knowledge.probe', 'knowledge.search', 'knowledge.documents', 'knowledge.chunks'].includes(op))
      return this.request(a, op, input)
    if (['knowledge.bind', 'knowledge.repair', 'knowledge.disable'].includes(op))
      return this.access.resourceCommand(
        a,
        op,
        input,
        () => this.change(a, op, input),
        op,
        (receipt) => {
          if (digest(this.status(a)) !== digest(receipt)) throw reconfirm()
        },
      )
    if (op === 'knowledge.issue' || op === 'knowledge.withdraw')
      return this.access.resourceCommand(
        a,
        op,
        input,
        () => {
          write(input, 'documentId', 'documentVersion')
          const plan = this.ready(a, expected(input), 'browse')
          const doc = hash(found(plan.binding), id(input, 'documentId')),
            version = id(input, 'documentVersion')
          found(this.#knowledgeStore.kbVersion({ tenantId: a.tenant, docId: doc, docVer: version }))
          const active = op === 'knowledge.issue'
          changed(
            active
              ? this.#knowledgeStore.kbIssue({
                  tenantId: a.tenant,
                  docId: doc,
                  docVer: version,
                  spaceId: space(a),
                  actor: a.actor,
                  issuedMs: Date.now(),
                })
              : this.#knowledgeStore.kbUnissue({
                  revokedMs: Date.now(),
                  tenantId: a.tenant,
                  docId: doc,
                  docVer: version,
                  spaceId: space(a),
                }),
          )
          return { documentVersion: version, active }
        },
        op,
        () => this.ready(a, expected(input), 'browse'),
      )
    return this.db.transaction(() => {
      this.access.require(a, op)
      if (op === 'knowledge.citation') {
        const basis = 'basisId' in input ? id(input, 'basisId') : undefined
        if ('citationIds' in input) {
          only(input, 'citationIds', 'basisId')
          const refs = ids(input, 'citationIds', 4)
          if (!refs.length) throw Failure.invalid()
          return { items: this.citations(a, refs, basis) }
        }
        only(input, 'citationId', 'basisId')
        return this.citation(a, id(input, 'citationId'), basis)
      }
      shape(input)
      if (op === 'knowledge.status') return this.status(a)
      if (op === 'knowledge.catalog') {
        const sources = []
        for (const source of found(this.sources.get(a.tenant)).values()) {
          if (!source.spaces.includes(space(a))) continue
          const provider = this.connections.definition({
            tenantId: a.tenant,
            connectionId: source.connection,
            connRev: source.version,
          })?.kind
          if (provider && this.packages.has(provider))
            sources.push({ sourceId: source.id, title: source.title, provider })
        }
        return { providers: [...this.packages.keys()].sort(), sources }
      }
      throw Failure.invisible()
    })
  }

  private status(a: Actor) {
    const row = this.#knowledgeStore.kbBinding({ tenantId: a.tenant })
    if (!row) return { state: 'unbound', revision: 0 }
    const source = this.sources.get(a.tenant)?.get(row.source_id)
    if (!source?.spaces.includes(space(a))) throw Failure.forbidden()
    const version = found(
      this.connections.definition({
        tenantId: a.tenant,
        connectionId: row.connection_id,
        connRev: row.conn_rev,
      }),
    )
    const value: Json = {
      bindingId: row.binding_id,
      revision: row.revision,
      state: row.state,
      sourceId: source.id,
      provider: version.kind,
      title: source.title,
    }
    if (value.state === 'ready') {
      try {
        const plan = this.ready(a, row.revision, 'search')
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

  private check(a: Actor, name: string, rev: number, binding: Views['KbBindingView'] | null): Check {
    const source = this.sources.get(a.tenant)?.get(name)
    if (!source || !source.spaces.includes(space(a)) || source.expires <= Date.now())
      throw Failure.forbidden()
    const grant = this.connections.grant(a, source.connection, source.version, space(a), 'knowledge', '')
    const target = grant.target,
      installed = this.packages.get(target.kind)
    if (!installed) throw Failure.unavailable()
    const identity = hash(target.kind, target.baseUrl, source.namespace, source.dataset)
    if (binding && binding.source_identity !== identity) throw Failure.mismatch()
    return {
      source,
      target,
      identity,
      digest: hash(identity, source.digest, installed),
      packageDigest: installed,
      membership: this.access.member(a, space(a)),
      grant: grant.revision,
      revision: rev,
      binding: binding?.binding_id ?? null,
      browse: source.browse && target.kind !== 'fastgpt',
    }
  }

  private candidate(a: Actor, input: Json) {
    const binding = this.#knowledgeStore.kbBinding({ tenantId: a.tenant })
    revision(input, binding?.revision ?? 0)
    return this.check(a, id(input, 'sourceId'), expected(input), binding)
  }

  ready(a: Actor, expectedRevision: number, purpose: 'search' | 'browse') {
    const row = this.#knowledgeStore.kbBinding({ tenantId: a.tenant })
    if (!row || row.revision !== expectedRevision || row.state !== 'ready') throw reconfirm()
    const plan = this.check(a, row.source_id, expectedRevision, row)
    if (plan.digest !== row.source_digest) throw reconfirm()
    if (purpose === 'browse' && !plan.browse) throw new Failure(409, 'BROWSE_UNAVAILABLE')
    if (
      !this.#knowledgeStore.kbAllow({
        tenantId: a.tenant,
        bindingId: plan.binding,
        revision: expectedRevision,
        spaceId: space(a),
        action: purpose,
        expiresMs: Date.now(),
      })
    )
      throw Failure.forbidden()
    return plan
  }

  private change(a: Actor, op: string, input: Json) {
    const { db } = this,
      t = a.tenant,
      previous = expected(input),
      now = Date.now()
    const row = this.#knowledgeStore.kbBinding({ tenantId: t }),
      key = row?.binding_id ?? Database.id()
    if (op === 'knowledge.disable') {
      write(input)
      if (!row) throw conflict()
      if (
        !this.#knowledgeStore.kbAllow({
          tenantId: t,
          bindingId: key,
          revision: previous,
          spaceId: space(a),
          action: 'search',
          expiresMs: now,
        })
      )
        throw Failure.forbidden()
      changed(this.#knowledgeStore.kbDisable({ tenantId: t, revision: previous }))
    } else {
      write(input, 'sourceId', 'confirmation')
      if ((op === 'knowledge.bind') !== !row) throw conflict()
      const plan = this.candidate(a, input),
        source = plan.source,
        test = id(input, 'confirmation')
      const proof = this.#knowledgeStore.kbProof({
        tenantId: t,
        runId: test,
        actor: a.actor,
        spaceId: space(a),
        expectedRevision: previous,
        expiresMs: now,
      })
      if (
        !proof ||
        plan.digest !== proof.source_digest ||
        plan.membership !== proof.membership_epoch ||
        plan.grant !== proof.grant_rev
      )
        throw reconfirm()
      changed(this.#knowledgeStore.kbConsume({ usedMs: now, tenantId: t, runId: test }))
      changed(
        !row
          ? this.#knowledgeStore.kbCreate({
              tenantId: t,
              bindingId: key,
              sourceId: source.id,
              sourceIdentity: plan.identity,
              sourceDigest: plan.digest,
              connectionId: source.connection,
              connRev: source.version,
              verificationId: test,
            })
          : this.#knowledgeStore.kbRepair({
              sourceId: source.id,
              sourceDigest: plan.digest,
              connectionId: source.connection,
              connRev: source.version,
              verificationId: test,
              tenantId: t,
              sourceIdentity: plan.identity,
              revision: previous,
            }),
      )
      for (const target of source.spaces) {
        if (db.enabled('capabilities'))
          recordCapability(db, knowledgeFact(db, a, key, previous + 1, target, plan), true, false, now)
        changed(
          this.#knowledgeStore.kbScope({
            tenantId: t,
            bindingId: key,
            revision: previous + 1,
            spaceId: target,
            expiresMs: source.expires,
          }),
        )
        changed(
          this.#knowledgeStore.kbAuthorize({
            tenantId: t,
            bindingId: key,
            revision: previous + 1,
            spaceId: target,
            action: 'search',
          }),
        )
        if (plan.browse)
          changed(
            this.#knowledgeStore.kbAuthorize({
              tenantId: t,
              bindingId: key,
              revision: previous + 1,
              spaceId: target,
              action: 'browse',
            }),
          )
      }
      this.#knowledgeStore.kbFolder({ tenantId: t, bindingId: key, folderId: key })
    }
    withdrawCapabilities(db, a, '@tenant', 'knowledge', key, previous)
    changed(
      this.#knowledgeStore.kbEvent({
        tenantId: t,
        bindingId: key,
        revision: previous + 1,
        actor: a.actor,
        action: op,
        occurredMs: now,
      }),
    )
    return this.status(a)
  }

  citation(a: Actor, citation: string, basis?: string) {
    return this.citations(a, [citation], basis)[0]
  }

  private citations(a: Actor, refs: string[], basis?: string) {
    this.access.require(a, 'knowledge.citation')
    const rows = this.#knowledgeStore.kbCites({
      tenantId: a.tenant,
      actor: a.actor,
      spaceId: space(a),
      citationIds: JSON.stringify(refs),
    })
    if (rows.length !== refs.length) throw Failure.invisible()
    const byId = new Map(rows.map((row) => [row.citation_id, row]))
    return refs.map((citation) => {
      const row = found(byId.get(citation))
      current(row, this.ready(a, row.revision, 'search'))
      const bound = row.subject_id ?? basis
      if (basis !== undefined && basis !== bound) throw Failure.forbidden()
      if (bound !== undefined) this.requireChat(a, bound, row.revision)
      const item = this.access.content(a, 'citation', row.content_id)
      if (item.citationId !== citation || digest(item) !== row.digest) throw Failure.invisible()
      return item
    })
  }

  private async request(a: Actor, op: string, input: Json) {
    if (op === 'knowledge.probe') write(input, 'sourceId', 'lookupOnly')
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
      if (op === 'knowledge.documents') write(input, 'page', 'lookupOnly')
      else {
        write(input, 'page', 'documentPage', 'documentId', 'lookupOnly')
        const key = id(input, 'documentId'),
          page = positive(input, 'documentPage')
        if (page > 10000) throw Failure.invalid()
        this.db.transaction(() => this.access.require(a, op))
        const docs = await this.once(a, 'knowledge.documents', {
          requestId: hash('page', id(input, 'requestId')),
          expectedRevision: expected(input),
          page,
          ...('lookupOnly' in input ? { lookupOnly: input.lookupOnly } : {}),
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

  private plan(a: Actor, op: string, input: Json, revision = expected(input)) {
    this.access.require(a, op)
    if ('basisId' in input) this.requireChat(a, id(input, 'basisId'), revision)
    return op === 'knowledge.probe'
      ? this.candidate(a, input)
      : this.ready(a, revision, op === 'knowledge.search' ? 'search' : 'browse')
  }

  private async once(a: Actor, op: string, input: Json) {
    const { access, budget } = this,
      t = a.tenant
    let pending: Check | undefined
    const { origin } = access.resourceCommand(a, op, input, () => {
      const plan = this.plan(a, op, input)
      const origin = op === 'knowledge.search' ? searchOrigin(a, input) : Database.id(),
        now = Date.now()
      if (op === 'knowledge.probe')
        this.models.startTest(a, origin, 'knowledge', plan.source.id, expected(input), plan.digest, now)
      budget.reserve(
        a,
        origin,
        op,
        plan.target.unitE8,
        'basisId' in input ? { basisId: id(input, 'basisId') } : undefined,
      )
      changed(
        this.#knowledgeStore.kbUse({
          tenantId: t,
          useId: origin,
          actor: a.actor,
          spaceId: space(a),
          membershipEpoch: plan.membership,
          action: op,
          sourceId: plan.source.id,
          sourceDigest: plan.digest,
          revision: expected(input),
          grantRev: plan.grant,
          createdMs: now,
        }),
      )
      budget.sent(a, origin)
      pending = plan
      return { origin }
    })
    if (pending) await this.deliver(a, op, input, origin, pending)
    return this.result(a, op, input, origin)
  }

  private result(a: Actor, op: string, input: Json, origin: string) {
    const { db, access } = this
    return db.transaction(() => {
      access.require(a, op)
      const row = found(
        this.#knowledgeStore.kbRead({ tenantId: a.tenant, useId: origin, actor: a.actor, spaceId: space(a) }),
      )
      if (row.action !== op) throw Failure.invisible()
      current(row, this.plan(a, op, input, row.revision))
      switch (row.state) {
        case 'done': {
          const receipt = access.content(a, 'kb-result', requiredColumn(row.result_id))
          if (op !== 'knowledge.search') return receipt
          return {
            items: list(receipt, 'items', 4).map((item) => ({
              citationId: id(asObject(item), 'citationId'),
            })),
          }
        }
        case 'mismatch':
          throw Failure.mismatch()
        case 'rejected':
          throw Failure.forbidden()
        default:
          throw new Failure(409, 'DELIVERY_UNKNOWN')
      }
    })
  }

  private async deliver(a: Actor, op: string, input: Json, origin: string, plan: Check) {
    const { db, access } = this,
      t = a.tenant,
      { source, target } = plan,
      probe = op === 'knowledge.probe'
    const finish = (state: string, reply?: Json) => {
      const result = reply ? access.putContent(a, 'kb-result', reply) : null
      changed(this.#knowledgeStore.kbFinish({ state, resultId: result, tenantId: t, useId: origin }))
      if (probe)
        this.models.finishTest(
          a,
          origin,
          state === 'done' ? 'verified' : state === 'mismatch' ? 'failed' : state,
          Date.now(),
          null,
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
          this.#knowledgeStore.kbTest({
            tenantId: t,
            runId: origin,
            provider: target.kind,
            packageDigest: plan.packageDigest,
            sourceId: source.id,
            sourceDigest: plan.digest,
            expectedRevision: expected(input),
            actor: a.actor,
            spaceId: space(a),
            membershipEpoch: plan.membership,
            grantRev: plan.grant,
            expiresMs,
          }),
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
            changed(
              this.#knowledgeStore.kbSnapshot({
                tenantId: t,
                citationId,
                useId: origin,
                contentId: ref,
                digest: digest(snapshot),
              }),
            )
            changed(
              this.#knowledgeStore.kbLineage({
                tenantId: t,
                citationId,
                subjectKind: 'search',
                subjectId: origin,
                createdMs: Date.now(),
              }),
            )
            if ('basisId' in input)
              changed(
                this.#knowledgeStore.kbLineage({
                  tenantId: t,
                  citationId,
                  subjectKind: 'chatBasis',
                  subjectId: id(input, 'basisId'),
                  createdMs: Date.now(),
                }),
              )
            return { citationId }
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
            this.#knowledgeStore.kbDoc({
              tenantId: t,
              docId: doc,
              folderId: plan.binding,
              remoteDigest: hash(id(item, 'id')),
            })
            if (!this.#knowledgeStore.kbVersion({ tenantId: t, docId: doc, docVer: version }))
              changed(
                this.#knowledgeStore.kbPage({
                  tenantId: t,
                  docId: doc,
                  docVer: version,
                  contentId: access.putContent(a, 'kb-doc', item),
                  createdMs: Date.now(),
                }),
              )
            return { ...item, documentVersion: version }
          }),
        })
      }
    })
  }

  chatSources(q: Readonly<{ tenantId: string; jobIds: string }>) {
    return this.#knowledgeStore.kbChatSources(q)
  }

  linkJob(a: Actor, citationId: string, basis: string, subjectId: string, createdMs: number) {
    this.citation(a, citationId, basis)
    changed(
      this.#knowledgeStore.kbLineage({
        tenantId: a.tenant,
        citationId,
        subjectKind: 'job',
        subjectId,
        createdMs,
      }),
    )
  }
}
