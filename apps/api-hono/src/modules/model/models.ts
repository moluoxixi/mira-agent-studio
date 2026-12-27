import type { Db03Access } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import { Db03Connections, type ModelTarget, type ConnectionGrant } from './connections.ts'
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
import { completion } from './provider.ts'

export type ModelBinding = {
  source: string
  agent: string
  id: string
  version: number
  basisId?: string
  jobId?: string
}
type Send = {
  actor: Db03Actor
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

function remainingBytes(row: Row, output: number, prompt: string) {
  return row.number('context_limit') - output - Buffer.byteLength(prompt)
}

function checkKind(target: ModelTarget) {
  if (target.kind !== 'local' && target.kind !== 'openai') throw Failure.invalid()
}

export class Db03Model {
  static readonly ROUTES: Routes = {
    models: ['list', 'draft', 'check', 'probe', 'publish', 'enable', 'setDefault', 'disable', 'impact'],
  }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly budget: Db03Budget
  private readonly connections: Db03Connections

  constructor(db: Database, access: Db03Access, budget: Db03Budget, connections: Db03Connections) {
    this.db = db
    this.access = access
    this.budget = budget
    this.connections = connections
  }

  async handle(a: Db03Actor, operation: string, input: Json): Promise<object> {
    const { db, access } = this
    if (operation === 'models.probe') return this.probe(a, input)
    if (['models.list', 'models.check', 'models.impact'].includes(operation))
      return db.transaction(() => {
        access.require(a, operation)
        if (operation === 'models.list') {
          shape(input)
          const row = found(db.one('model.settings', a.tenant))
          const selected = row.fields.default_model_id
          return {
            settingsRevision: row.number('model_settings_rev'),
            defaultModel:
              selected == null ? null : { id: selected, version: row.number('default_model_ver') },
            items: db.all('model.list', a.tenant).map((row) => row.fields),
            runs: db.all('model.runs', a.tenant).map((row) => row.fields),
          }
        }
        shape(input, 'id', 'version')
        const key = id(input, 'id'),
          version = positive(input, 'version'),
          row = this.model(a, key, version)
        if (operation === 'models.impact') return this.impact(a, key, version)
        this.target(a, row)
        return { state: row.text('state'), version, id: key }
      })
    return access.command(a, operation, input, () =>
      operation === 'models.draft' ? this.draft(a, input) : this.change(a, operation, input),
    )
  }

  private model(a: Db03Actor, key: string, version: number) {
    return found(this.db.one('model.version', a.tenant, key, version))
  }

  private target(a: Db03Actor, row: Row) {
    checkKind(this.connections.version(a, row.text('connection_id'), row.number('conn_rev')))
  }

  private impact(a: Db03Actor, key: string, version: number) {
    const { db, access } = this
    const tenant = a.tenant,
      installed = db.config.capabilities,
      permissions = access.permissions(a),
      now = Date.now()
    const pending = found(db.one('model.pendingImpact', tenant, key, version))
    const dependencies: Json = { pending: pending.number('pending') }
    if (permissions.has('budget.ledger')) dependencies.heldE8 = pending.number('heldE8')
    if (installed.has('release')) {
      Object.assign(dependencies, found(db.one('model.releaseImpact', tenant, key, version, now, now)).fields)
      if (permissions.has('agents.reviewList')) {
        let count = 0
        for (const row of db.all('model.candidateImpact', tenant)) {
          const model = asObject(access.content(a, 'agent', row.text('content_id')).model)
          if (model.id === key && model.version === version) count++
        }
        dependencies.candidates = count
      }
    }
    if (installed.has('jobs'))
      Object.assign(dependencies, found(db.one('model.jobImpact', tenant, key, version)).fields)
    if (installed.has('staff'))
      Object.assign(dependencies, found(db.one('model.planImpact', tenant, key, version, now)).fields)
    return { dependencies, items: db.all('model.impact', tenant, key, version).map((item) => item.fields) }
  }

  private draft(a: Db03Actor, input: Json) {
    write(input, 'id', 'connectionId', 'connectionRevision', 'model', 'contextLimit', 'maxOutput')
    const key = id(input, 'id'),
      connection = id(input, 'connectionId')
    const version = revision(input, found(this.db.one('model.last', a.tenant, key)).number('revision'))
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
      this.db.update(
        'model.save',
        a.tenant,
        key,
        version,
        connection,
        connRev,
        model,
        context,
        output,
        digest,
        a.actor,
        Date.now(),
      ),
    )
    return { id: key, version, state: 'draft' }
  }

  private evidence(a: Db03Actor, input: Json, key: string, version: number, row: Row) {
    const evidence = id(input, 'runId')
    const run = this.db.one('test.get', a.tenant, evidence, 'model')
    if (
      row.text('state') !== 'draft' ||
      run?.text('state') !== 'verified' ||
      row.text('digest') !== run.text('digest') ||
      key !== run.text('target_id') ||
      version !== run.number('target_rev') ||
      space(a) !== run.text('space_id') ||
      Date.now() >= run.number('finished_ms') + evidenceMs
    )
      throw new Failure(409, 'PROBE_REQUIRED')
    const grant = this.connections.grant(
      a,
      row.text('connection_id'),
      row.number('conn_rev'),
      space(a),
      'probe',
      '',
    )
    if (grant.revision !== found(this.db.one('model.delivery', a.tenant, evidence)).number('grant_rev'))
      throw new Failure(409, 'PROBE_REQUIRED')
    return evidence
  }

  private change(a: Db03Actor, operation: string, input: Json) {
    const key = id(input, 'id'),
      version = expected(input)
    const row = this.model(a, key, version),
      from = row.text('state')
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
        changed(this.db.update('model.choose', key, version, a.tenant, settings))
        return { id: key, version, settingsRevision: settings + 1 }
      }
      case 'models.disable':
        write(input, 'id')
        if (from === 'disabled') throw conflict()
        this.db.update('model.clear', a.tenant, key, version)
        state = 'disabled'
        break
      default:
        throw Failure.invisible()
    }
    changed(this.db.update('model.change', state, evidence, a.tenant, key, version, from))
    return { id: key, version, state }
  }

  private async probe(a: Db03Actor, input: Json) {
    write(input, 'id')
    const key = id(input, 'id'),
      version = expected(input)
    let pending: Send | undefined
    const { runId } = this.access.command(a, 'models.probe', input, () => {
      const runId = Database.id(),
        row = this.model(a, key, version)
      const binding = { source: space(a), agent: '', id: key, version }
      changed(
        this.db.update(
          'test.start',
          a.tenant,
          runId,
          'model',
          key,
          version,
          row.text('digest'),
          a.actor,
          a.space,
          Date.now(),
        ),
      )
      pending = this.prepare(a, runId, 'probe', binding, probePrompt)
      return { runId }
    })
    if (pending) await this.send(pending, a, () => this.access.require(a, 'models.probe'), null)
    return this.db.transaction(() => {
      this.access.require(a, 'models.probe')
      const state = found(this.db.one('test.get', a.tenant, runId, 'model')).text('state')
      return { runId, id: key, version, state: state === 'pending' ? 'unknown' : state }
    })
  }

  checkReceiptGrant(a: Db03Actor, binding: ModelBinding) {
    const row = this.model(a, binding.id, binding.version)
    this.connections.grantRevision(
      a,
      row.text('connection_id'),
      row.number('conn_rev'),
      binding.source,
      'chat',
      binding.agent,
    )
  }

  authorize(a: Db03Actor, binding: ModelBinding, purpose: string): ConnectionGrant {
    const row = this.model(a, binding.id, binding.version)
    if (row.text('state') !== 'enabled' && !(purpose === 'probe' && row.text('state') === 'draft'))
      throw new Failure(409, 'MODEL_INACTIVE')
    return this.connections.grant(
      a,
      row.text('connection_id'),
      row.number('conn_rev'),
      binding.source,
      purpose,
      binding.agent,
    )
  }

  remainingInput(a: Db03Actor, binding: ModelBinding, prompt: string) {
    const row = this.model(a, binding.id, binding.version)
    return remainingBytes(row, row.number('max_output'), prompt)
  }

  private prepare(
    a: Db03Actor,
    origin: string,
    purpose: string,
    binding: ModelBinding,
    prompt: string,
  ): Send {
    const grant = this.authorize(a, binding, purpose),
      row = this.model(a, binding.id, binding.version)
    const output = purpose === 'probe' ? Math.min(row.number('max_output'), 16) : row.number('max_output')
    const context = row.number('context_limit')
    if (!prompt.trim() || remainingBytes(row, output, prompt) < 0) throw new Failure(422, 'CONTEXT_LIMIT')
    this.budget.reserveModel(a, origin, purpose, context, grant.target.unitE8, {
      basisId: purpose === 'chat' ? binding.basisId : undefined,
      jobId: binding.jobId,
      agent: binding.agent || undefined,
      model: binding.id,
    })
    changed(
      this.db.update(
        'model.deliver',
        a.tenant,
        origin,
        a.actor,
        binding.source,
        purpose,
        binding.id,
        binding.version,
        grant.revision,
        hash(prompt),
        Date.now(),
      ),
    )
    this.budget.sent(a, origin)
    return { actor: a, origin, purpose, binding, prompt, output, model: row.text('model'), grant }
  }

  // The reservation and origin are durable before any network I/O. Replays read
  // the same result, including unknown outcomes, without issuing another call.
  private async send(out: Send, requester: Db03Actor, recheck: () => void, stream: Stream) {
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
      changed(db.update('model.finish', state, answer, result?.tokens ?? null, now, a.tenant, origin))
      if (purpose === 'probe')
        changed(db.update('test.finish', state === 'done' ? 'verified' : state, now, null, a.tenant, origin))
    })
  }

  async generate(
    a: Db03Actor,
    origin: string,
    purpose: string,
    binding: ModelBinding,
    prompt: string,
    recheck: () => void,
    stream: Stream = null,
    requester: Db03Actor = a,
  ): Promise<string> {
    const { access, db } = this
    if (db.inTransaction()) throw Failure.unavailable()
    await access.refreshIfExpiring(requester)
    const outbound = db.transaction(() => {
      recheck()
      const previous = db.one('model.delivery', a.tenant, origin)
      if (!previous) return this.prepare(a, origin, purpose, binding, prompt)
      if (
        a.actor !== previous.text('actor') ||
        binding.source !== previous.text('space_id') ||
        purpose !== previous.text('purpose') ||
        binding.id !== previous.text('model_id') ||
        binding.version !== previous.number('model_ver') ||
        hash(prompt) !== previous.text('input_digest')
      )
        throw conflict()
      return null
    })
    if (outbound) await this.send(outbound, requester, recheck, stream)
    return db.transaction(() => {
      recheck()
      const row = found(db.one('model.delivery', a.tenant, origin))
      if (this.authorize(a, binding, purpose).revision !== row.number('grant_rev')) throw Failure.forbidden()
      switch (row.text('state')) {
        case 'done':
          return string(access.content(a, 'generation', row.text('response_id')), 'answer')
        case 'rejected':
          throw Failure.forbidden()
        case 'failed':
          throw Failure.malformed()
        default:
          throw new Failure(409, 'DELIVERY_UNKNOWN')
      }
    })
  }
}
