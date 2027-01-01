import type { CapabilityDescription } from '@mira/contracts/capabilities'
import type { ActiveService } from '@mira/contracts/mcp'
import { isUpgradeKey, type UpgradeKey, type UpgradePage, type UpgradeResult } from '@mira/contracts/upgrades'
import type { Access } from '../access/public.ts'
import type { Capabilities } from '../capabilities/public.ts'
import {
  Database,
  Failure,
  amount,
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
  sha256,
  shape,
  space,
  text,
  type Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Enterprise } from '../enterprise/public.ts'
import type { Agents } from '../release/public.ts'
import { inspect, ref, replace, versionKey, type GatewayProof, type Option } from './proof.ts'
import { UpgradeStore } from './store.generated.ts'

const operation = 'creation.upgradeDrafts'
const purpose = 'upgrade-batch'
const rights = [
  operation,
  'agents.list',
  'agents.draft',
  'agents.start',
  'agents.save',
  'capabilities.describe',
]
type Phase = UpgradeResult['phase']
type Check = { phase: Phase; config?: Json }
function key(value: unknown): UpgradeKey {
  if (!isUpgradeKey(value)) throw Failure.invalid()
  return value
}
export class Upgrades {
  readonly #upgradeStore: UpgradeStore
  static readonly ROUTES: Routes = { creation: ['upgradeDrafts'] }
  readonly db: Database
  readonly access: Access
  readonly agents: Agents
  readonly capabilities: Capabilities
  readonly enterprise: Enterprise | null
  constructor(
    db: Database,
    access: Access,
    agents: Agents,
    capabilities: Capabilities,
    enterprise: Enterprise | null,
  ) {
    this.#upgradeStore = new UpgradeStore(db)
    this.db = db
    this.access = access
    this.agents = agents
    this.capabilities = capabilities
    this.enterprise = enterprise
  }
  private scope(a: Actor) {
    if (a.node || a.sessionId.startsWith('staff:')) throw Failure.forbidden()
    const grants = this.access.permissions(a)
    if (rights.some((right) => !grants.has(right))) throw Failure.forbidden()
    const spaceId = space(a)
    return {
      tenantId: a.tenant,
      spaceId,
      actor: a.actor,
      identityEpoch: a.identityEpoch,
      membershipEpoch: this.access.member(a, spaceId),
    }
  }
  private gateway(a: Actor) {
    const rights = this.access.permissions(a)
    return (
      !!this.enterprise &&
      this.db.enabled('onboarding') &&
      rights.has('enterprise.read') &&
      rights.has('onboarding.readResult')
    )
  }
  private option(a: Actor, pick: UpgradeKey) {
    const { eventId, agentId, version, sourceId } = pick
    const row = this.#upgradeStore.upgradeOption({ ...this.scope(a), eventId, agentId, version, sourceId })
    if (!row || row.target_id !== pick.targetId || (row.kind === 'tool' && !this.gateway(a))) return
    return row
  }
  private async proof(a: Actor, rows: Option[]): Promise<GatewayProof> {
    const tools = rows.filter((r) => r.kind === 'tool')
    if (!tools.length || !this.db.transaction(() => this.gateway(a)))
      return { descriptions: new Map(), services: [] }
    const references = new Map(
      tools.flatMap((row) =>
        [false, true].map((target) => [target ? row.target_id : row.source_id, ref(row, target)] as const),
      ),
    )
    const descriptions = await this.capabilities.lookup(a, Array.from(references.values()))
    const endpoint = found(this.enterprise).endpoint(a)
    const request = this.db.transaction(() => ({
      ...endpoint.context(a),
      identityEpoch: a.identityEpoch,
      membershipEpoch: this.scope(a).membershipEpoch,
      op: 'readResult',
      input: {},
    }))
    const response = await endpoint.post('onboarding', request)
    this.db.transaction(() => {
      if (!this.gateway(a) || this.scope(a).membershipEpoch !== request.membershipEpoch)
        throw Failure.forbidden()
    })
    return { descriptions, services: list(response, 'items', 50) as ActiveService[] }
  }
  private pageRows(a: Actor, input: Json) {
    const scope = this.scope(a),
      aad = hash(operation, this.db.config.installationId, digest(scope))
    const initial = { eventId: '', agentId: '', version: 0, sourceId: '' }
    const secrets = this.db.config.secrets
    const revision = found(this.agents.draftRevisions({ tenantId: a.tenant, spaceId: space(a) })).revision
    if ('pageToken' in input) {
      const token = text(input, 'pageToken', 1024),
        encoded = token.slice(64),
        bytes = Buffer.from(encoded, 'base64url')
      let cursor: Json
      try {
        if (bytes.toString('base64url') !== encoded) throw Failure.invalid()
        cursor = secrets.open(aad, bytes, token.slice(0, 64))
      } catch {
        throw Failure.invalid()
      }
      if (positive(cursor, 'expiresMs') <= Date.now() || cursor.revision !== revision) throw conflict()
      Object.assign(initial, {
        eventId: id(cursor, 'eventId'),
        agentId: id(cursor, 'agentId'),
        version: positive(cursor, 'version'),
        sourceId: id(cursor, 'sourceId'),
      })
    }
    const rows = this.#upgradeStore.upgradeOptions({ ...scope, ...initial })
    let next: string | undefined
    if (rows.length > 20) {
      const { eventId, agentId, version, sourceId } = versionKey(rows[19])
      const bytes = Buffer.from(
        JSON.stringify({ eventId, agentId, version, sourceId, revision, expiresMs: Date.now() + 900000 }),
      )
      next = sha256(bytes) + secrets.seal(aad, bytes).toString('base64url')
    }
    return { rows: rows.slice(0, 20), next }
  }
  private async page(a: Actor, input: Json): Promise<UpgradePage> {
    only(input, 'step', 'pageToken')
    if (this.db.transaction(() => this.gateway(a)) && (await this.capabilities.syncGateway(a)))
      return { items: [], partial: true }
    const initial = this.db.transaction(() => this.pageRows(a, input))
    const proof = await this.proof(a, initial.rows)
    return this.db.transaction(() => {
      const { rows, next } = this.pageRows(a, input)
      if (digest(rows) !== digest(initial.rows)) throw conflict()
      const cache = new Map<string, CapabilityDescription>()
      const items = rows.flatMap((row) => {
        try {
          return [inspect(a, row, proof, this.capabilities, this.agents, cache)]
        } catch (error) {
          if (error instanceof Failure && error.status < 500) return []
          throw error
        }
      })
      return { items, partial: false, ...(next ? { next } : {}) }
    })
  }
  private record(
    a: Actor,
    row: Option,
    phase: 'created' | 'ignored',
    reason: string | null,
    draftId: string | null,
  ) {
    const { eventId, agentId, version, sourceId, targetId, stamp } = versionKey(row)
    changed(
      this.#upgradeStore.upgradeDecide({
        ...this.scope(a),
        eventId,
        agentId,
        version,
        sourceId,
        targetId,
        stamp,
        phase,
        reason,
        draftId,
        draftRev: draftId ? 1 : null,
        changedMs: Date.now(),
      }),
    )
  }
  private async ignore(a: Actor, input: Json) {
    shape(input, 'step', 'key', 'reason', 'requestId')
    const pick = key(input.key),
      reason = choice(input, 'reason', 'not_needed', 'defer', 'incompatible')
    const before = this.db.transaction(() => found(this.option(a, pick)))
    const proof = await this.proof(a, [before])
    const visible = () => {
      const row = found(this.option(a, pick))
      inspect(a, row, proof, this.capabilities, this.agents)
      return row
    }
    return this.access.command(
      a,
      operation,
      input,
      () => {
        const row = visible()
        if (row.phase || versionKey(row).stamp !== pick.stamp) throw conflict()
        this.record(a, row, 'ignored', reason, null)
        return { phase: 'ignored' }
      },
      operation,
      visible,
    )
  }
  private start(a: Actor, input: Json) {
    shape(input, 'step', 'items', 'requestId')
    const items = list(input, 'items', 20).map(key)
    if (
      !items.length ||
      new Set(items.map((item) => item.agentId + '/' + item.version)).size !== items.length
    )
      throw Failure.invalid()
    return this.access.command(
      a,
      operation,
      input,
      () => {
        const batchId = Database.id()
        const count = items.length
        changed(
          this.#upgradeStore.upgradeBegin({
            ...this.scope(a),
            batchId,
            requestId: id(input, 'requestId'),
            itemCount: count,
            contentId: this.access.putContent(a, purpose, { items }),
            createdMs: Date.now(),
          }),
        )
        return { batchId, count }
      },
      operation,
      (receipt) =>
        found(this.#upgradeStore.upgradeBatch({ ...this.scope(a), batchId: id(receipt, 'batchId') })),
    )
  }
  private history(a: Actor, input: Json) {
    only(input, 'step', 'batchId', 'requestId')
    const batchId = 'batchId' in input ? id(input, 'batchId') : ''
    const requestId = 'requestId' in input ? id(input, 'requestId') : ''
    return this.db.transaction(() => ({
      items: this.#upgradeStore.upgradeHistory({ ...this.scope(a), batchId, requestId }).map((row) => ({
        batchId: row.batch_id,
        count: row.item_count,
        createdMs: row.created_ms,
        processed: row.processed,
      })),
    }))
  }
  private slot(a: Actor, batchId: string, slot: number) {
    const scope = this.scope(a)
    const batch = found(this.#upgradeStore.upgradeBatch({ ...scope, batchId }))
    if (slot >= batch.item_count) throw Failure.invalid()
    const pick = key(list(this.access.content(a, purpose, batch.content_id), 'items', 20)[slot])
    const result = this.#upgradeStore.upgradeResult({ tenantId: a.tenant, spaceId: space(a), batchId, slot })
    return { scope, pick, row: this.option(a, pick), result }
  }
  private check(a: Actor, state: ReturnType<Upgrades['slot']>, proof: GatewayProof): Check {
    const { scope, pick, row, result } = state
    if (!row) return { phase: 'denied' }
    try {
      const visible = inspect(a, row, proof, this.capabilities, this.agents)
      if (result && result.phase !== 'created')
        return { phase: choice({ ...result }, 'phase', 'denied', 'review', 'conflict') }
      if (row.phase) {
        if (row.phase !== 'created') return { phase: 'conflict' }
        if (
          row.actor !== a.actor ||
          row.identity_epoch !== a.identityEpoch ||
          row.membership_epoch !== scope.membershipEpoch
        )
          return { phase: 'denied' }
        this.agents.draft(a, row.agent_id, found(row.draft_id))
        return { phase: 'created' }
      }
      if (visible.key.stamp !== pick.stamp) return { phase: 'conflict' }
      if (visible.difference !== 'compatible') return { phase: 'review' }
      const config = this.access.content(a, 'agent', row.content_id)
      return { phase: 'created', config: replace(a, row, config, proof) }
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      return { phase: error.status === 409 ? 'review' : 'denied' }
    }
  }
  private async item(a: Actor, input: Json): Promise<UpgradeResult> {
    const readOnly = input.step === 'result'
    if (readOnly) shape(input, 'step', 'batchId', 'slot')
    else shape(input, 'step', 'requestId', 'batchId', 'slot')
    const batchId = id(input, 'batchId'),
      slot = amount(input, 'slot')
    const initial = this.db.transaction(() => this.slot(a, batchId, slot))
    if (readOnly) {
      if (!initial.result) throw new Failure(409, 'DELIVERY_UNKNOWN')
    } else if (initial.row?.kind === 'tool' && (await this.capabilities.syncGateway(a)))
      throw Failure.unavailable()
    const proof = await this.proof(a, initial.row ? [initial.row] : [])
    if (readOnly) return this.result(a, batchId, slot, proof)
    const before = this.db.transaction(() => this.check(a, this.slot(a, batchId, slot), proof))
    const tools = before.config?.tools
    let blocked: Check | undefined
    if (Array.isArray(tools) && tools.length) {
      try {
        await found(this.enterprise).refreshTools(a, a.actor, tools)
      } catch (error) {
        if (!(error instanceof Failure) || ![403, 404, 409].includes(error.status)) throw error
        blocked = { phase: error.status === 409 ? 'review' : 'denied' }
      }
    }
    this.access.command(
      a,
      operation,
      input,
      () => {
        const state = this.slot(a, batchId, slot)
        if (!state.result) {
          const checked = this.check(a, state, proof)
          const current = checked.config && blocked ? blocked : checked
          if (current.config) {
            const visible = found(state.row)
            if (!before.config || digest(current.config) !== digest(before.config)) throw conflict()
            if (Array.isArray(current.config.tools) && current.config.tools.length)
              found(this.enterprise).requireTools(a, current.config.tools)
            const draftId = this.agents.saveUpgrade(
              a,
              id(input, 'requestId'),
              visible.agent_id,
              visible.version,
              visible.title,
              current.config,
            )
            this.record(a, visible, 'created', null, draftId)
          }
          changed(
            this.#upgradeStore.upgradeFinish({
              tenantId: a.tenant,
              spaceId: space(a),
              batchId,
              slot,
              phase: current.phase,
              checkedMs: Date.now(),
            }),
          )
        }
        return { batchId, slot }
      },
      operation,
      () => {
        this.slot(a, batchId, slot)
      },
    )
    return this.result(a, batchId, slot, proof)
  }
  private result(a: Actor, batchId: string, slot: number, proof: GatewayProof): UpgradeResult {
    return this.db.transaction(() => {
      const state = this.slot(a, batchId, slot)
      const { phase } = this.check(a, state, proof)
      if (phase !== 'created') return { batchId, slot, phase }
      const row = found(state.row)
      return {
        batchId,
        slot,
        phase,
        agentId: row.agent_id,
        version: row.version,
        draftId: found(row.draft_id),
        revision: found(row.draft_rev),
      }
    })
  }
  async handle(a: Actor, op: string, input: Json) {
    if (op !== operation) throw Failure.invisible()
    this.db.transaction(() => this.scope(a))
    switch (choice(input, 'step', 'list', 'ignore', 'start', 'history', 'result', 'advance')) {
      case 'list':
        return this.page(a, input)
      case 'ignore':
        return this.ignore(a, input)
      case 'start':
        return this.start(a, input)
      case 'history':
        return this.history(a, input)
      case 'result':
      case 'advance':
        return this.item(a, input)
    }
  }
}
