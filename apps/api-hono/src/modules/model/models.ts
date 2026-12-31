import type { Access } from '../access/public.ts'
import type { Budget } from '../budget/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  asObject,
  changed,
  conflict,
  expected,
  found,
  hash,
  id,
  positive,
  requiredColumn,
  revision,
  shape,
  space,
  string,
  write,
  type Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import { Connections, type ConnectionGrant, type ModelTarget } from './connections.ts'
import { type ModelImpact } from './impact.ts'
import { completion } from './provider.ts'
import { ModelStore } from './store.generated.ts'

export type ModelBinding = {
  source: string
  agent: string
  id: string
  version: number
  basisId?: string
  jobId?: string
}
type Send = {
  actor: Actor
  origin: string
  purpose: string
  binding: ModelBinding
  prompt: string
  output: number
  model: string
  grant: ConnectionGrant
}
type Stream = ((answer: string) => void) | null
const probePrompt = 'Reply with the single word OK.'
const evidenceMs = 86_400_000

function remainingBytes(row: Views['ModelVersionView'], output: number, prompt: string) {
  return row.context_limit - output - Buffer.byteLength(prompt)
}

function checkKind(target: ModelTarget) {
  if (target.kind !== 'local' && target.kind !== 'openai') throw Failure.invalid()
}

export class ModelService {
  private readonly impact: ModelImpact
  readonly #modelStore: ModelStore
  static readonly ROUTES: Routes = {
    models: ['list', 'draft', 'check', 'probe', 'publish', 'enable', 'setDefault', 'disable', 'impact'],
  }
  private readonly db: Database
  private readonly access: Access
  private readonly budget: Budget
  private readonly connections: Connections

  constructor(db: Database, access: Access, budget: Budget, connections: Connections, impact: ModelImpact) {
    this.impact = impact
    this.#modelStore = new ModelStore(db)
    this.db = db
    this.access = access
    this.budget = budget
    this.connections = connections
  }

  async handle(a: Actor, operation: string, input: Json): Promise<object> {
    const { db, access } = this
    if (operation === 'models.probe') return this.probe(a, input)
    if (['models.list', 'models.check', 'models.impact'].includes(operation))
      return db.transaction(() => {
        access.require(a, operation)
        if (operation === 'models.list') {
          shape(input)
          const row = found(this.#modelStore.modelSettings({ tenantId: a.tenant }))
          const selected = row.default_model_id
          return {
            settingsRevision: row.model_settings_rev,
            defaultModel: selected == null ? null : { id: selected, version: row.default_model_ver },
            items: this.#modelStore.modelList({ tenantId: a.tenant }),
            runs: this.#modelStore.modelRuns({ tenantId: a.tenant }),
          }
        }
        shape(input, 'id', 'version')
        const key = id(input, 'id'),
          version = positive(input, 'version'),
          row = this.model(a, key, version)
        if (operation === 'models.impact') return this.previewImpact(a, key, version)
        this.target(a, row)
        return { state: row.state, version, id: key }
      })
    return access.command(a, operation, input, () =>
      operation === 'models.draft' ? this.draft(a, input) : this.change(a, operation, input),
    )
  }

  private model(a: Actor, key: string, version: number) {
    return found(this.#modelStore.modelVersion({ tenantId: a.tenant, modelId: key, modelVer: version }))
  }

  private target(a: Actor, row: Views['ModelVersionView']) {
    checkKind(this.connections.version(a, row.connection_id, row.conn_rev))
  }

  private previewImpact(a: Actor, key: string, version: number) {
    const { db, access } = this
    const tenant = a.tenant,
      installed = db.config.capabilities,
      permissions = access.permissions(a),
      now = Date.now()
    const pending = found(
      this.#modelStore.modelPendingImpact({ tenantId: tenant, modelId: key, modelVer: version }),
    )
    const dependencies: Json = { pending: pending.pending }
    if (permissions.has('budget.ledger')) dependencies.heldE8 = pending.heldE8
    if (installed.has('release')) {
      Object.assign(
        dependencies,
        found(
          this.impact.releases.references({
            tenantId: tenant,
            modelId: key,
            modelVer: version,
            expiresMs: now,
          }),
        ),
      )
      if (permissions.has('agents.reviewList')) {
        let count = 0
        for (const row of this.impact.releases.candidates({ tenantId: tenant })) {
          const model = asObject(access.content(a, 'agent', row.content_id).model)
          if (model.id === key && model.version === version) count++
        }
        dependencies.candidates = count
      }
    }
    if (installed.has('jobs'))
      Object.assign(
        dependencies,
        found(this.impact.jobs.modelImpact({ tenantId: tenant, modelId: key, modelVer: version })),
      )
    if (installed.has('staff'))
      Object.assign(
        dependencies,
        found(
          this.impact.staff.modelImpact({
            tenantId: tenant,
            modelId: key,
            modelVer: version,
            expiresMs: now,
          }),
        ),
      )
    return {
      dependencies,
      items: this.#modelStore.modelImpact({ tenantId: tenant, modelId: key, modelVer: version }),
    }
  }

  private draft(a: Actor, input: Json) {
    write(input, 'id', 'connectionId', 'connectionRevision', 'model', 'contextLimit', 'maxOutput')
    const key = id(input, 'id'),
      connection = id(input, 'connectionId')
    const version = revision(
      input,
      found(this.#modelStore.modelLast({ tenantId: a.tenant, modelId: key })).revision,
    )
    const connRev = positive(input, 'connectionRevision'),
      context = positive(input, 'contextLimit')
    const output = positive(input, 'maxOutput'),
      model = string(input, 'model')
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(model) ||
      model.includes('..') ||
      output >= context ||
      output > 32768 ||
      context < 128 ||
      context > 1_048_576
    )
      throw Failure.invalid()
    checkKind(this.connections.version(a, connection, connRev))
    const digest = hash(connection, String(connRev), model, String(context), String(output))
    changed(
      this.#modelStore.modelSave({
        tenantId: a.tenant,
        modelId: key,
        modelVer: version,
        connectionId: connection,
        connRev,
        model,
        contextLimit: context,
        maxOutput: output,
        digest,
        author: a.actor,
        createdMs: Date.now(),
      }),
    )
    return { id: key, version, state: 'draft' }
  }

  private evidence(a: Actor, input: Json, key: string, version: number, row: Views['ModelVersionView']) {
    const evidence = id(input, 'runId')
    const run = this.#modelStore.testGet({ tenantId: a.tenant, runId: evidence, kind: 'model' })
    if (
      row.state !== 'draft' ||
      run?.state !== 'verified' ||
      row.digest !== run.digest ||
      key !== run.target_id ||
      version !== run.target_rev ||
      space(a) !== run.space_id ||
      Date.now() >= requiredColumn(run.finished_ms) + evidenceMs
    )
      throw new Failure(409, 'PROBE_REQUIRED')
    const grant = this.connections.grant(a, row.connection_id, row.conn_rev, space(a), 'probe', '')
    if (
      grant.revision !==
      found(this.#modelStore.modelDelivery({ tenantId: a.tenant, origin: evidence })).grant_rev
    )
      throw new Failure(409, 'PROBE_REQUIRED')
    return evidence
  }

  private change(a: Actor, operation: string, input: Json) {
    const key = id(input, 'id'),
      version = expected(input)
    const row = this.model(a, key, version),
      from = row.state
    let state: string,
      evidence: string | null = null
    switch (operation) {
      case 'models.publish':
        write(input, 'id', 'runId')
        evidence = this.evidence(a, input, key, version, row)
        state = 'published'
        break
      case 'models.enable':
        write(input, 'id')
        this.target(a, row)
        if (from !== 'published') throw conflict()
        state = 'enabled'
        break
      case 'models.setDefault': {
        write(input, 'id', 'settingsRevision')
        if (from !== 'enabled') throw new Failure(409, 'MODEL_INACTIVE')
        this.target(a, row)
        const settings = positive(input, 'settingsRevision')
        changed(
          this.#modelStore.modelChoose({
            defaultModelId: key,
            defaultModelVer: version,
            tenantId: a.tenant,
            modelSettingsRev: settings,
          }),
        )
        return { id: key, version, settingsRevision: settings + 1 }
      }
      case 'models.disable':
        write(input, 'id')
        if (from === 'disabled') throw conflict()
        this.#modelStore.modelClear({ tenantId: a.tenant, defaultModelId: key, defaultModelVer: version })
        state = 'disabled'
        break
      default:
        throw Failure.invisible()
    }
    changed(
      this.#modelStore.modelChange({
        state,
        evidenceId: evidence,
        tenantId: a.tenant,
        modelId: key,
        modelVer: version,
        previousState: from,
      }),
    )
    return { id: key, version, state }
  }

  private async probe(a: Actor, input: Json) {
    write(input, 'id')
    const key = id(input, 'id'),
      version = expected(input)
    let pending: Send | undefined
    const { runId } = this.access.command(a, 'models.probe', input, () => {
      const runId = Database.id(),
        row = this.model(a, key, version)
      const binding = { source: space(a), agent: '', id: key, version }
      this.startTest(a, runId, 'model', key, version, row.digest, Date.now())
      pending = this.prepare(a, runId, 'probe', binding, probePrompt)
      return { runId }
    })
    if (pending) await this.send(pending, a, () => this.access.require(a, 'models.probe'), null)
    return this.db.transaction(() => {
      this.access.require(a, 'models.probe')
      const state = found(this.#modelStore.testGet({ tenantId: a.tenant, runId, kind: 'model' })).state
      return { runId, id: key, version, state: state === 'pending' ? 'unknown' : state }
    })
  }

  checkReceiptGrant(a: Actor, binding: ModelBinding) {
    const row = this.model(a, binding.id, binding.version)
    this.connections.grantRevision(a, row.connection_id, row.conn_rev, binding.source, 'chat', binding.agent)
  }

  authorize(a: Actor, binding: ModelBinding, purpose: string): ConnectionGrant {
    const row = this.model(a, binding.id, binding.version)
    if (row.state !== 'enabled' && !(purpose === 'probe' && row.state === 'draft'))
      throw new Failure(409, 'MODEL_INACTIVE')
    return this.connections.grant(a, row.connection_id, row.conn_rev, binding.source, purpose, binding.agent)
  }

  remainingInput(a: Actor, binding: ModelBinding, prompt: string) {
    const row = this.model(a, binding.id, binding.version)
    return remainingBytes(row, row.max_output, prompt)
  }

  private prepare(a: Actor, origin: string, purpose: string, binding: ModelBinding, prompt: string): Send {
    const grant = this.authorize(a, binding, purpose),
      row = this.model(a, binding.id, binding.version)
    const output = purpose === 'probe' ? Math.min(row.max_output, 16) : row.max_output
    const context = row.context_limit
    if (!prompt.trim() || remainingBytes(row, output, prompt) < 0) throw new Failure(422, 'CONTEXT_LIMIT')
    this.budget.reserveModel(a, origin, purpose, context, grant.target.unitE8, {
      basisId: purpose === 'chat' ? binding.basisId : undefined,
      jobId: binding.jobId,
      agent: binding.agent || undefined,
      model: binding.id,
    })
    changed(
      this.#modelStore.modelDeliver({
        tenantId: a.tenant,
        origin,
        actor: a.actor,
        spaceId: binding.source,
        purpose,
        modelId: binding.id,
        modelVer: binding.version,
        grantRev: grant.revision,
        inputDigest: hash(prompt),
        createdMs: Date.now(),
      }),
    )
    this.budget.sent(a, origin)
    return { actor: a, origin, purpose, binding, prompt, output, model: row.model, grant }
  }

  // The reservation and origin are durable before any network I/O. Replays read
  // the same result, including unknown outcomes, without issuing another call.
  private async send(out: Send, requester: Actor, recheck: () => void, stream: Stream) {
    const { db, access, budget } = this
    const { actor: a, origin, model, prompt, output, purpose, binding, grant } = out
    const verify = () => {
      recheck()
      const current = this.authorize(a, binding, purpose)
      if (current.revision !== grant.revision || current.target !== grant.target) throw Failure.forbidden()
    }
    const publish = stream
      ? async (answer: string) => {
          await access.refreshIfExpiring(requester)
          db.transaction(() => {
            verify()
            stream(answer)
          })
        }
      : undefined
    const result = await completion(grant.target, origin, model, prompt, output, publish).catch(() => null)
    let readable = false
    if (result) {
      try {
        await access.refreshIfExpiring(requester)
        readable = true
      } catch (error) {
        if (!(error instanceof Failure)) throw error
      }
    }
    db.transaction(() => {
      let state = 'unknown',
        answer: string | null = null
      if (result) {
        const actual = result.tokens * grant.target.unitE8
        if (!Number.isSafeInteger(actual)) throw Failure.malformed()
        budget.settle(a, origin, actual)
        state = 'failed'
        if (result.complete && readable) {
          try {
            verify()
            state = 'done'
          } catch (error) {
            if (!(error instanceof Failure)) throw error
            state = 'rejected'
          }
          if (state === 'done') answer = access.putContent(a, 'generation', { answer: result.answer })
        }
      }
      const now = Date.now()
      changed(
        this.#modelStore.modelFinish({
          state,
          responseId: answer,
          tokens: result?.tokens ?? null,
          finishedMs: now,
          tenantId: a.tenant,
          origin,
        }),
      )
      if (purpose === 'probe') this.finishTest(a, origin, state === 'done' ? 'verified' : state, now, null)
    })
  }

  async generate(
    a: Actor,
    origin: string,
    purpose: string,
    binding: ModelBinding,
    prompt: string,
    recheck: () => void,
    stream: Stream = null,
    requester: Actor = a,
  ): Promise<string> {
    const { access, db } = this
    if (db.inTransaction()) throw Failure.unavailable()
    await access.refreshIfExpiring(requester)
    const outbound = db.transaction(() => {
      recheck()
      const previous = this.#modelStore.modelDelivery({ tenantId: a.tenant, origin })
      if (!previous) return this.prepare(a, origin, purpose, binding, prompt)
      if (
        a.actor !== previous.actor ||
        binding.source !== previous.space_id ||
        purpose !== previous.purpose ||
        binding.id !== previous.model_id ||
        binding.version !== previous.model_ver ||
        hash(prompt) !== previous.input_digest
      )
        throw conflict()
      return null
    })
    if (outbound) await this.send(outbound, requester, recheck, stream)
    return db.transaction(() => {
      recheck()
      const row = found(this.#modelStore.modelDelivery({ tenantId: a.tenant, origin }))
      if (this.authorize(a, binding, purpose).revision !== row.grant_rev) throw Failure.forbidden()
      switch (row.state) {
        case 'done':
          return string(access.content(a, 'generation', requiredColumn(row.response_id)), 'answer')
        case 'rejected':
          throw Failure.forbidden()
        case 'failed':
          throw Failure.malformed()
        default:
          throw new Failure(409, 'DELIVERY_UNKNOWN')
      }
    })
  }

  availableModels(q: Readonly<{ tenantId: string }>) {
    return this.#modelStore.modelList(q)
  }

  preferences(q: Readonly<{ tenantId: string }>) {
    return this.#modelStore.modelSettings(q)
  }

  delivery(q: Readonly<{ tenantId: string; origin: string }>) {
    return this.#modelStore.modelDelivery(q)
  }

  startTest(
    a: Actor,
    runId: string,
    kind: 'model' | 'candidate' | 'knowledge',
    targetId: string,
    targetRev: number,
    digest: string,
    createdMs: number,
  ) {
    changed(
      this.#modelStore.testStart({
        tenantId: a.tenant,
        runId,
        kind,
        targetId,
        targetRev,
        digest,
        actor: a.actor,
        spaceId: space(a),
        createdMs,
      }),
    )
  }
  allocateTrial(
    a: Actor,
    runId: string,
    allocationId: string,
    environmentId: string,
    revision: number,
    createdMs: number,
  ) {
    changed(
      this.#modelStore.testAllocate({
        tenantId: a.tenant,
        runId,
        allocationId,
        environmentId,
        revision,
        createdMs,
      }),
    )
  }
  finishTest(a: Actor, runId: string, state: string, finishedMs: number, proofId: string | null) {
    changed(this.#modelStore.testFinish({ state, finishedMs, proofId, tenantId: a.tenant, runId }))
  }
  finishTrial(a: Actor, runId: string, state: string, proofId: string | null) {
    const now = Date.now()
    this.finishTest(a, runId, state, now, proofId)
    changed(this.#modelStore.testRelease({ releasedMs: now, tenantId: a.tenant, runId }))
  }
}
