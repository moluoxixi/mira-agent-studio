import { catalogText, type CatalogTerm, type CatalogText } from '@mira/domain/catalog-search'
import { capabilityBatch, capabilityPageSize } from '../capabilities/public.ts'
import type { CatalogOps } from '../catalogops/public.ts'
import {
  Failure,
  asObject,
  bool,
  changed,
  found,
  hash,
  id,
  only,
  positive,
  sha256,
  type Database,
  type Json,
  type Views,
} from '../core/public.ts'
import { snapshot } from './snapshot.ts'
import { type CatalogSources } from './sources.ts'
import { CatalogStore } from './store.generated.ts'

type Fact = Views['CapabilityGetView']
type Slice = { tenantId: string; targetSpace: string }
type Policy = {
  dimensions: number
  approved: boolean
  maxVectors: number
  model: string
  processor: string
  region: string
}
export type Plan = Slice &
  Policy & {
    generation: string
    processorGeneration: string
    terms: CatalogTerm[]
  }
const model = 'local-subword-v1'
function policy(tenant: Json): Policy {
  const cfg = 'catalogIndex' in tenant ? asObject(tenant.catalogIndex) : {}
  only(cfg, 'approved', 'model', 'processor', 'region', 'dimensions', 'maxVectors')
  const dimensions = 'dimensions' in cfg ? positive(cfg, 'dimensions') : 512
  const maxVectors =
    cfg.maxVectors === 0 ? 0 : 'maxVectors' in cfg ? positive(cfg, 'maxVectors') : Number.MAX_SAFE_INTEGER
  if (![256, 512, 1024, 2048].includes(dimensions)) throw Failure.invalid()
  const name = 'model' in cfg ? id(cfg, 'model') : model
  const processor = 'processor' in cfg ? id(cfg, 'processor') : 'local'
  const region = 'region' in cfg ? id(cfg, 'region') : 'local'
  const approved =
    (!('approved' in cfg) || bool(cfg, 'approved')) &&
    name === model &&
    processor === 'local' &&
    region === 'local'
  return { dimensions, model: name, processor, region, approved, maxVectors }
}

export function token(plan: Slice, word: string) {
  return hash('catalog/1', plan.tenantId, plan.targetSpace, word)
}

export class CatalogIndex {
  private readonly sources: CatalogSources
  readonly #catalogStore: CatalogStore
  readonly db: Database
  readonly ops: CatalogOps | null
  private readonly policies = new Map<string, Policy>()
  constructor(db: Database, ops: CatalogOps | null, sources: CatalogSources) {
    this.sources = sources
    this.#catalogStore = new CatalogStore(db)
    this.db = db
    this.ops = ops
    for (const tenant of db.config.tenants) this.policies.set(id(tenant, 'tenant'), policy(tenant))
  }

  plan(scope: Slice): Plan {
    const { tenantId, targetSpace } = scope
    const p = found(this.policies.get(tenantId))
    const terms = this.ops?.terms(tenantId, targetSpace) ?? []
    const vocabulary = terms.map((t) => [t.term, t.definition, t.ambiguous])
    const processorGeneration = hash(
      'processor-v1',
      p.processor,
      p.region,
      p.model,
      String(p.dimensions),
      JSON.stringify(vocabulary),
    )
    const generation = hash('catalog-v1', processorGeneration, String(p.approved), String(p.maxVectors))
    return { ...scope, ...p, terms, generation, processorGeneration }
  }

  private remove(
    tenantId: string,
    capabilityId: string,
    generation: string,
    targetSpace: string,
    revision: number,
    workKey: string | null,
  ) {
    const store = this.#catalogStore
    changed(store.indexRemove({ tenantId, capabilityId, generation, revision }))
    store.indexCleanup({
      tenantId,
      capabilityId,
      generation,
      targetSpace,
      revision,
      cleanedMs: Date.now(),
    })
    if (workKey) store.indexErase({ tenantId, workKey })
  }

  private clear(tenantId: string, capabilityId: string) {
    for (const item of this.#catalogStore.indexInstalled({
      tenantId,
      capabilityId,
    }))
      this.remove(tenantId, capabilityId, item.generation, item.target_space, item.revision, item.work_key)
  }

  private work(plan: Plan, fact: Fact, title: string) {
    const { tenantId, targetSpace, processorGeneration } = plan
    const scope = fact.delivery_mode === 'local' ? fact.kind : fact.scope_id
    return hash(
      'embed/1',
      tenantId,
      fact.source_installation,
      fact.source_epoch,
      fact.source_space,
      targetSpace,
      scope,
      'und',
      processorGeneration,
      title,
    )
  }

  private embed(plan: Plan, fact: Fact, title: string, vector: number[], repair: boolean) {
    if (!plan.approved || !vector.length || !plan.maxVectors) return null
    const { tenantId, targetSpace, dimensions, processorGeneration: generation } = plan
    const workKey = this.work(plan, fact, title)
    const store = this.#catalogStore
    const existing = store.indexVector({ tenantId, workKey })
    if (existing && (!repair || this.matches(plan, existing, vector))) return workKey
    if (!store.indexWork({ tenantId, workKey })) {
      if (
        plan.maxVectors < Number.MAX_SAFE_INTEGER &&
        found(store.indexUsage({ tenantId, targetSpace, generation })).n >= plan.maxVectors
      )
        return null
      // The approved processor is local CPU only. A cache miss has no provider charge.
      changed(
        store.indexProcess({
          tenantId,
          workKey,
          targetSpace,
          generation,
          processedMs: Date.now(),
          costE8: 0,
        }),
      )
    }
    const data = Buffer.from(JSON.stringify({ vector }))
    changed(
      store.indexEncode({
        tenantId,
        workKey,
        dimensions,
        payload: this.db.config.secrets.seal(workKey, data),
        digest: sha256(data),
      }),
    )
    return workKey
  }

  vectors(plan: Plan, active: string, visible: ReadonlyMap<Views['IndexHitsView'], unknown>) {
    const result = new Map<string, number[] | null>()
    if (!plan.approved || active !== plan.generation) return result
    if (visible.size > capabilityPageSize) throw Failure.unavailable()
    const keys = new Set<string>()
    for (const hit of visible.keys()) if (hit.work_key) keys.add(hit.work_key)
    if (!keys.size) return result
    for (const row of this.#catalogStore.indexVectors({ ...plan, workKeys: JSON.stringify([...keys]) }))
      result.set(row.work_key, this.vector(plan, row))
    return result
  }

  private vector(plan: Plan, record: Views['IndexVectorView'] | null) {
    if (!plan.approved || !record || record.dimensions !== plan.dimensions) return null
    try {
      const { vector } = this.db.config.secrets.open(record.work_key, record.payload, record.digest)
      return Array.isArray(vector) &&
        vector.length > 0 &&
        vector.length <= plan.dimensions &&
        vector.every(
          (x, n) => Number.isSafeInteger(x) && x >= 0 && x < plan.dimensions && (!n || x > vector[n - 1]),
        )
        ? (vector as number[])
        : null
    } catch {
      return null
    }
  }

  private matches(plan: Plan, record: Views['IndexVectorView'] | null, expected: number[]) {
    const actual = this.vector(plan, record)
    return actual?.length === expected.length && actual.every((value, i) => value === expected[i])
  }

  private postings(fact: Fact, title: CatalogText, semantic: boolean) {
    return new Set([
      fact.resource_id.toLowerCase(),
      fact.reference_id.toLowerCase(),
      title.text,
      ...title.phrases,
      ...(semantic ? title.concepts : title.words),
    ])
  }

  private intact(plan: Plan, fact: Fact, doc: Views['IndexDocumentView'], value: string, revision: number) {
    if (
      doc.revision !== fact.revision ||
      doc.description_digest !== hash(fact.digest, value, String(revision))
    )
      return false
    const title = catalogText(value, plan.terms, plan.dimensions)
    if (
      doc.work_key &&
      (doc.work_key !== this.work(plan, fact, title.text) ||
        !this.matches(
          plan,
          this.#catalogStore.indexVector({ tenantId: plan.tenantId, workKey: doc.work_key }),
          title.vector,
        ))
    )
      return false
    const expected = this.postings(fact, title, !!doc.work_key)
    const existing = new Set(
      this.#catalogStore
        .indexTokens({ ...plan, capabilityId: fact.capability_id })
        .map((row) => row.token_hash),
    )
    return existing.size === expected.size && [...expected].every((word) => existing.has(token(plan, word)))
  }

  check(plan: Plan, fact: Fact) {
    const key = { tenantId: plan.tenantId, capabilityId: fact.capability_id }
    const doc = this.#catalogStore.indexDocument({
      ...key,
      generation: plan.generation,
    })
    if (!doc) return 'backlog'
    const approved =
      this.ops &&
      this.ops.description({
        ...key,
        spaceId: plan.targetSpace,
        digest: fact.digest,
      })
    if (!this.intact(plan, fact, doc, approved?.title ?? fact.title, approved?.revision ?? 0))
      return 'invalid'
    return doc.work_key ? 'processed' : 'backlog'
  }

  private project(plan: Plan, fact: Fact, repair = false) {
    if (fact.state !== 'active') return this.clear(fact.tenant_id, fact.capability_id)
    const { tenantId, targetSpace, generation } = plan
    const capabilityId = fact.capability_id,
      revision = fact.revision
    const approval =
      this.ops &&
      this.ops.description({
        tenantId,
        spaceId: targetSpace,
        capabilityId,
        digest: fact.digest,
      })
    const title = approval?.title ?? fact.title
    const descriptionDigest = hash(fact.digest, title, String(approval?.revision ?? 0))
    const store = this.#catalogStore
    const before = store.indexDocument({ tenantId, capabilityId, generation })
    if (before) {
      if (before.revision === revision && before.description_digest === descriptionDigest && !repair) return
      if (repair && before.work_key && this.intact(plan, fact, before, title, approval?.revision ?? 0)) return
      this.remove(tenantId, capabilityId, generation, targetSpace, before.revision, before.work_key)
    }
    const terms = catalogText(title, plan.terms, plan.dimensions)
    const workKey = this.embed(plan, fact, terms.text, terms.vector, repair)
    changed(
      store.indexIndex({
        tenantId,
        capabilityId,
        generation,
        targetSpace,
        revision,
        descriptionDigest,
        workKey,
        indexedMs: Date.now(),
      }),
    )
    for (const word of this.postings(fact, terms, !!workKey))
      changed(
        store.indexPost({
          tenantId,
          targetSpace,
          generation,
          tokenHash: token(plan, word),
          capabilityId,
        }),
      )
  }

  // Check the original ordered event against its authoritative, immutable resource version.
  private drain(tenantId: string, repairSpace?: string) {
    const store = this.#catalogStore
    const plans = new Map<string, Plan>()
    for (const row of store.indexStreams({ tenantId })) {
      if (repairSpace && row.source_space !== repairSpace) continue
      const scope = {
        tenantId,
        sourceInstallation: row.source_installation,
        sourceEpoch: row.source_epoch,
        sourceSpace: row.source_space,
      }
      const batch = store.indexEvents({ ...scope, after: row.sequence })
      const facts = capabilityBatch(
        this.db,
        tenantId,
        batch.map((event) => event.capability_id),
      )
      if (
        repairSpace &&
        batch.some((event) => found(facts.get(event.capability_id)).target_space !== repairSpace)
      )
        continue
      let sequence = row.sequence,
        state = 'gap'
      for (const event of batch) {
        if (event.sequence !== sequence + 1) break
        const fact = found(facts.get(event.capability_id))
        if (
          fact.source_installation !== row.source_installation ||
          fact.source_epoch !== row.source_epoch ||
          fact.source_space !== row.source_space ||
          fact.kind !== event.kind ||
          event.revision > fact.revision ||
          (event.revision === fact.revision && event.state !== fact.state) ||
          event.event_id !== hash('capability-event', fact.capability_id, String(event.revision)) ||
          event.digest !== hash(event.event_id, event.state, fact.digest)
        ) {
          state = 'quarantined'
          break
        }
        if (fact.state === 'revoked') this.clear(tenantId, fact.capability_id)
        else if (event.revision === fact.revision && fact.target_space !== '@personal') {
          const targetSpace = fact.target_space
          let plan = plans.get(targetSpace)
          if (!plan) {
            plan = this.plan({ tenantId, targetSpace })
            plans.set(targetSpace, plan)
          }
          this.project(plan, fact)
        }
        sequence = event.sequence
        state = sequence === row.head ? 'ready' : 'pending'
      }
      if (sequence < row.head && state !== 'quarantined') {
        state =
          batch.length === capabilityPageSize && sequence === row.sequence + batch.length ? 'pending' : 'gap'
      }
      if (sequence !== row.sequence || state !== row.state)
        changed(
          store.indexCheckpoint({
            ...scope,
            previous: row.sequence,
            sequence,
            head: row.head,
            state,
            checkedMs: Date.now(),
          }),
        )
    }
  }

  private reviews(plan: Plan) {
    if (!this.ops) return false
    const { tenantId, targetSpace: spaceId } = plan
    const family = 'change-' + spaceId
    const after = this.#catalogStore.indexLoad({ tenantId, family })?.position ?? 0
    const changes = this.ops.changes({
      tenantId,
      spaceId,
      after,
      take: capabilityPageSize,
    })
    const facts = capabilityBatch(
      this.db,
      tenantId,
      changes.flatMap((row) => row.capability_id ?? []),
    )
    let position = after
    for (const change of changes) {
      if (change.sequence !== position + 1) return true
      if (change.capability_id) {
        const fact = found(facts.get(change.capability_id))
        if (fact.target_space === spaceId) this.project(plan, fact)
      }
      position++
    }
    if (position > after)
      changed(
        this.#catalogStore.indexAdvance({
          tenantId,
          family,
          position,
          finished: 0,
        }),
      )
    return changes.length === capabilityPageSize
  }

  prepare(tenantId: string, targetSpace: string, repair = false) {
    const tenant = found(this.db.config.tenants.find((t) => t.tenant === tenantId))
    let pending = !repair && snapshot(this.db, tenant, this.sources)
    this.drain(tenantId, repair ? targetSpace : undefined)
    const store = this.#catalogStore
    const plan = this.plan({ tenantId, targetSpace })
    pending = this.reviews(plan) || pending
    const { generation } = plan
    const prior = store.indexScope(plan)
    let active = prior?.active ?? ''
    if (active !== generation || prior?.building || repair) {
      const continuing = prior?.building === generation && !!prior.repairing
      const fixing = repair || continuing
      const after = prior?.building === generation && (!repair || continuing) ? prior.last_id : ''
      // A stalled stream may leave more revoked copies than live rows.
      // Each batch must be able to keep the repair going independently.
      const revoked = fixing ? store.indexRevoked(plan) : []
      for (const item of revoked)
        this.remove(tenantId, item.capability_id, item.generation, targetSpace, item.revision, item.work_key)
      const rows = store.indexSnapshot({ ...plan, after })
      const facts = capabilityBatch(
        this.db,
        tenantId,
        rows.map((row) => row.capability_id),
      )
      for (const row of rows) this.project(plan, found(facts.get(row.capability_id)), fixing)
      const building =
        rows.length === capabilityPageSize || revoked.length === capabilityPageSize ? generation : ''
      if (!building) active = generation
      changed(
        store.indexTrack({
          tenantId,
          targetSpace,
          revision: (prior?.revision ?? 0) + 1,
          active,
          building,
          lastId: building ? (rows.at(-1)?.capability_id ?? after) : '',
          checkedMs: Date.now(),
          repairing: building && fixing ? 1 : 0,
        }),
      )
      if (building) pending = true
    }
    if (active === generation)
      for (const item of store.indexOld(plan))
        this.remove(tenantId, item.capability_id, item.generation, targetSpace, item.revision, item.work_key)
    return { plan, pending, active: active || generation }
  }
}
