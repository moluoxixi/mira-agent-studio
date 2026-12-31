import {
  isSearchQuery,
  type CapabilityDescription,
  type CapabilityPage,
  type SearchQuery,
} from '@mira/contracts/capabilities'
import { catalogScores, catalogText } from '@mira/domain/catalog-search'
import type { Access } from '../access/public.ts'
import { capabilityBatch, capabilityPageSize, reference, type Capabilities } from '../capabilities/public.ts'
import type { CatalogOps } from '../catalogops/public.ts'
import {
  Failure,
  conflict,
  digest,
  found,
  hash,
  id,
  positive,
  sha256,
  space,
  type Actor,
  type Database,
  type Json,
  type Routes,
  type Views,
} from '../core/public.ts'
import { CatalogIndex, token } from './indexing.ts'
import { type CatalogSources } from './sources.ts'
import { CatalogStore } from './store.generated.ts'

type Hit = Views['IndexHitsView']
type Candidate = Views['IndexBlockedView']
type Ranked = { item: CapabilityDescription; score: number }

function compareText(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

// Installation-specific IDs only break ties between otherwise identical visible references.
function compareRanked(left: Ranked, right: Ranked) {
  const a = left.item.ref
  const b = right.item.ref
  return (
    right.score - left.score ||
    compareText(a.kind, b.kind) ||
    compareText('id' in a ? a.id : a.itemId, 'id' in b ? b.id : b.itemId) ||
    a.version - b.version ||
    (a.kind === 'tool' &&
      b.kind === 'tool' &&
      (compareText(a.serviceId, b.serviceId) || a.serviceVersion - b.serviceVersion)) ||
    (a.kind === 'agent' && b.kind === 'agent' && compareText(a.basisId ?? '', b.basisId ?? '')) ||
    compareText(left.item.access.path, right.item.access.path) ||
    compareText(left.item.capabilityId, right.item.capabilityId)
  )
}

export class Catalog {
  readonly #catalogStore: CatalogStore
  static readonly ROUTES: Routes = { capabilities: ['search'] }
  private readonly index: CatalogIndex
  private readonly db: Database
  private readonly access: Access
  private readonly source: Capabilities
  constructor(
    db: Database,
    access: Access,
    source: Capabilities,
    ops: CatalogOps | null,
    sources: CatalogSources,
  ) {
    this.#catalogStore = new CatalogStore(db)
    this.db = db
    this.access = access
    this.source = source
    this.index = new CatalogIndex(db, ops, sources)
  }

  tick() {
    for (const t of this.db.config.tenants) {
      const tenantId = id(t, 'tenant')
      for (const target of Array.isArray(t.spaces) ? t.spaces : []) {
        const targetSpace = id(target, 'spaceId')
        this.db.transaction(() => this.index.prepare(tenantId, targetSpace))
      }
    }
  }

  handle(a: Actor, op: string, input: Json) {
    if (op !== 'capabilities.search' || !isSearchQuery(input)) throw Failure.invalid()
    const { config } = this.db
    const collect = config.rehearsal && config.environment.MIRA_CATALOG_METRICS === '1'
    const counter = { queries: 0, lookupMs: 0 }
    const work = async () => {
      this.access.command(a, op, input, () => {
        this.access.require(a, 'capabilities.describe')
        return { requestId: input.requestId }
      })
      return this.search(a, input, 'preferred', counter)
    }
    if (!collect) return work()
    const started = performance.now()
    return this.db.measure(counter, async () => {
      const page = await work()
      console.log(
        'MIRA_CATALOG_METRICS ' +
          JSON.stringify({
            requestHash: sha256(input.requestId),
            elapsedMs: performance.now() - started,
            ...counter,
            visible: page.total,
          }),
      )
      return page
    })
  }

  private guard(a: Actor) {
    this.access.require(a, 'capabilities.search')
    this.access.require(a, 'capabilities.describe')
    return this.access.member(a, space(a))
  }

  private async gateway(a: Actor) {
    if (!this.db.enabled('onboarding')) return 'skip'
    const rights = this.db.transaction(() => this.access.permissions(a))
    if (!rights.has('onboarding.readResult') || !rights.has('enterprise.read')) return 'skip'
    try {
      return await this.source.syncGateway(a)
    } catch (e) {
      if (!(e instanceof Failure)) throw e
      return true
    }
  }

  private async lookup(a: Actor, rows: Candidate[], gateway: boolean, metrics: { lookupMs: number }) {
    const refs = gateway ? rows.filter((row) => row.delivery_mode === 'gateway').map(reference) : []
    const empty = new Map<string, CapabilityDescription>()
    if (!refs.length) return { items: empty, partial: false }
    const started = performance.now()
    try {
      return { items: await this.source.lookupGateway(a, refs), partial: false }
    } catch (e) {
      if (!(e instanceof Failure)) throw e
      return { items: empty, partial: e.status >= 500 }
    } finally {
      metrics.lookupMs += performance.now() - started
    }
  }

  private visible(
    a: Actor,
    row: Candidate,
    remote: Map<string, CapabilityDescription>,
    current: Views['CapabilityGetView'] | undefined,
  ) {
    let item: CapabilityDescription | undefined
    try {
      item =
        row.delivery_mode === 'gateway' ? remote.get(row.capability_id) : this.source.local(a, reference(row))
    } catch (e) {
      if (e instanceof Failure && e.status < 500) return
      throw e
    }
    if (item?.capabilityId !== row.capability_id || item.definition.digest !== row.digest) return
    return current?.revision === row.revision &&
      current.state === 'active' &&
      current.target_space === space(a)
      ? item
      : undefined
  }

  // A stream may stall before the first posting. Only visible facts can affect coverage.
  private async blocked(a: Actor, kind: string, gateway: boolean, metrics: { lookupMs: number }) {
    let after = ''
    for (;;) {
      const rows = this.db.transaction(() =>
        this.#catalogStore.indexBlocked({ tenantId: a.tenant, targetSpace: space(a), kind, after }),
      )
      if (!rows.length) return false
      const remote = await this.lookup(a, rows, gateway, metrics)
      if (
        remote.partial ||
        this.db.transaction(() => {
          const facts = capabilityBatch(
            this.db,
            a.tenant,
            rows.map((row) => row.capability_id),
          )
          return rows.some((row) => this.visible(a, row, remote.items, facts.get(row.capability_id)))
        })
      )
        return true
      if (rows.length < 50) return false
      after = rows[rows.length - 1].capability_id
    }
  }

  private select(a: Actor, input: SearchQuery, mode: 'required' | 'preferred' | 'ignore') {
    const context = this.index.prepare(a.tenant, space(a))
    const { plan, active } = context
    const query = catalogText(input.query, plan.terms, plan.dimensions)
    // Browsing may suggest related tools. An automatic plan cannot widen an unconfirmed scope.
    const boundary = query.text.indexOf('。')
    const subject =
      mode !== 'ignore' && input.purpose === 'match' && boundary > 0 && boundary + 1 < query.text.length
        ? query.text.slice(0, boundary).trim()
        : ''
    const keys = new Set(subject ? [subject] : [query.text, ...query.concepts])
    const items = new Map<string, Hit>()
    for (const word of keys) {
      const tokenHash = token(plan, word)
      let after = ''
      for (;;) {
        const rows = this.#catalogStore.indexHits({
          ...plan,
          generation: active,
          tokenHash,
          kind: input.kind ?? '',
          after,
        })
        for (const row of rows) items.set(row.capability_id, row)
        if (rows.length < capabilityPageSize) break
        after = rows[rows.length - 1].capability_id
      }
    }
    return { context, query, subject, items, revisions: this.index.ops?.revisions(a) }
  }

  async search(
    a: Actor,
    input: SearchQuery,
    mode: 'required' | 'preferred' | 'ignore',
    metrics = { lookupMs: 0 },
  ): Promise<CapabilityPage> {
    const { db } = this
    const targetSpace = space(a)
    const epoch = db.transaction(() => this.guard(a))
    const syncStart = performance.now()
    const status = await this.gateway(a)
    metrics.lookupMs += performance.now() - syncStart
    let selection = db.transaction(() => {
      if (epoch !== this.guard(a)) throw conflict()
      return this.select(a, input, mode)
    })
    for (let pass = 0; ; pass++) {
      const initial = selection
      const remote = await this.lookup(a, [...initial.items.values()], status === false, metrics)
      const incomplete =
        status === true ||
        remote.partial ||
        initial.context.pending ||
        !initial.context.plan.approved ||
        (await this.blocked(a, input.kind ?? '', status === false, metrics))
      const page = db.transaction(() => {
        if (epoch !== this.guard(a)) throw conflict()
        // Approval can replace postings and erase the old vector during a gateway lookup.
        const now = this.index.ops?.revisions(a)
        const selected =
          now?.enterprise === initial.revisions?.enterprise && now?.local === initial.revisions?.local
            ? initial
            : this.select(a, input, mode)
        if (selected !== initial && status === false && !remote.partial) {
          for (const row of selected.items.values()) {
            if (row.delivery_mode !== 'gateway') continue
            const prior = initial.items.get(row.capability_id)
            if (
              prior?.delivery_mode !== 'gateway' ||
              prior.revision !== row.revision ||
              prior.digest !== row.digest
            )
              return { recheck: selected }
          }
        }
        const { context, query, subject } = selected
        const { plan, active } = context
        let partial = incomplete || context.pending || !plan.approved
        const ranked: Ranked[] = []
        const rows = [...selected.items.values()]
        for (let start = 0; start < rows.length; start += capabilityPageSize) {
          const batch = rows.slice(start, start + capabilityPageSize)
          const facts = capabilityBatch(
            db,
            a.tenant,
            batch.map((row) => row.capability_id),
          )
          const allowed = new Map<Hit, CapabilityDescription>()
          for (const row of batch) {
            const item = this.visible(a, row, remote.items, facts.get(row.capability_id))
            if (!item) continue
            if (row.delivery_mode === 'gateway') this.source.reviewed(a, item)
            allowed.set(row, item)
          }
          const vectors = this.index.vectors(plan, active, allowed)
          for (const [row, item] of allowed) {
            const vector = row.work_key ? (vectors.get(row.work_key) ?? null) : null
            const title = catalogText(item.description.title, plan.terms, plan.dimensions)
            const score = catalogScores(query, title, row.resource_id, vector).combined
            if (!vector) partial = true
            if (score) ranked.push({ item, score })
          }
        }
        ranked.sort(compareRanked)
        const questions = new Set<string>()
        if (subject && !ranked.length) {
          if (mode === 'preferred') return null
          partial = true
          questions.add('请核对首句中的业务范围，或手动选择可用的工具版本。')
        }
        for (const term of plan.terms) {
          if (questions.size === 20) break
          if (term.ambiguous && input.query.includes(term.term))
            questions.add('请确认“' + term.term + '”采用的业务口径。')
        }
        const scope = hash(
          'catalog.search',
          db.config.installationId,
          a.tenant,
          targetSpace,
          a.actor,
          String(a.identityEpoch),
          String(epoch),
          input.purpose,
          input.kind ?? '',
          input.query,
          String(input.pageSize ?? 20),
          plan.generation,
          active,
          digest(ranked),
        )
        return this.page(scope, ranked, input, partial, [...questions])
      })
      if (!page) return this.search(a, input, 'ignore', metrics)
      if (!('recheck' in page)) return page
      if (pass) throw conflict()
      selection = page.recheck
    }
  }

  private page(
    scope: string,
    ranked: Ranked[],
    input: SearchQuery,
    partial: boolean,
    questions: string[],
  ): CapabilityPage {
    const { secrets } = this.db.config
    let start = 0
    if (input.cursor) {
      try {
        const encoded = input.cursor.slice(64)
        const data = Buffer.from(encoded, 'base64url')
        if (data.toString('base64url') !== encoded) throw conflict()
        const cursor = secrets.open(scope, data, input.cursor.slice(0, 64))
        start = positive(cursor, 'position')
        if (
          start >= ranked.length ||
          ranked[start - 1].item.capabilityId !== cursor.key ||
          positive(cursor, 'expiresMs') <= Date.now()
        )
          throw conflict()
      } catch {
        throw conflict()
      }
    }
    const items = ranked.slice(start, start + (input.pageSize ?? 20)).map((row) => row.item)
    const result: CapabilityPage = {
      items,
      total: ranked.length,
      coverage: partial ? 'partial' : 'complete',
      questions,
    }
    const position = start + items.length
    if (position < ranked.length) {
      const bytes = Buffer.from(
        JSON.stringify({
          position,
          key: ranked[position - 1].item.capabilityId,
          expiresMs: Date.now() + 900000,
        }),
      )
      result.next = sha256(bytes) + secrets.seal(scope, bytes).toString('base64url')
    }
    return result
  }

  repair(a: Actor, rebuild: boolean, expectedRevision: number) {
    const key = { tenantId: a.tenant, targetSpace: space(a) }
    const store = this.#catalogStore
    const version = store.indexScope(key)?.revision ?? 0
    if (rebuild && version !== expectedRevision) throw conflict()
    if (rebuild) this.index.prepare(key.tenantId, key.targetSpace, true)
    const current = store.indexScope(key)
    const plan = this.index.plan(key)
    let after = '',
      missing = 0,
      duplicates = 0,
      watermark = 0,
      head = 0,
      cleaned = 0
    const counts = { backlog: 0, invalid: 0, processed: 0 }
    const titles = new Set<string>()
    for (;;) {
      const rows = store.indexSnapshot({ ...key, after })
      for (const row of rows) {
        const fact = found(
          this.source.fact({
            tenantId: a.tenant,
            capabilityId: row.capability_id,
          }),
        )
        if (fact.delivery_mode === 'gateway') continue
        try {
          const item = this.source.local(a, reference(fact))
          if (item.capabilityId !== fact.capability_id) continue
          if (!item.description.title) missing++
          if (titles.has(item.description.title)) duplicates++
          titles.add(item.description.title)
          const capabilityId = fact.capability_id
          const health = found(store.indexHealth({ tenantId: a.tenant, capabilityId }))
          watermark += health.watermark
          head += health.head
          cleaned += found(store.indexCleaned({ ...key, capabilityId })).n
          if (health.watermark !== health.head || !health.head) counts.backlog++
          else counts[this.index.check(plan, fact)]++
        } catch (e) {
          if (!(e instanceof Failure) || e.status >= 500) throw e
        }
      }
      if (rows.length < capabilityPageSize) break
      after = rows[rows.length - 1].capability_id
    }
    return {
      revision: current?.revision ?? 0,
      ...counts,
      missing,
      duplicates,
      cleaned,
      watermark,
      head,
      checkedMs: current?.checked_ms ?? 0,
      costE8: 0,
    }
  }
}
