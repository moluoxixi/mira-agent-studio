import type { Access } from '../access/public.ts'
import {
  Failure,
  amount,
  asObject,
  changed,
  choice,
  conflict,
  envName,
  found,
  hash,
  id,
  positive,
  revision,
  shape,
  string,
  write,
  type Actor,
  type Database,
  type Json,
  type Routes,
} from '../core/public.ts'
import { ModelStore } from './store.generated.ts'

export type ModelTarget = Readonly<{
  kind: string
  baseUrl: string
  token: string
  timeoutMs: number
  unitE8: number
}>
export type ConnectionGrant = { target: ModelTarget; revision: number }

function endpoint(raw: string, rehearsal: boolean) {
  // Match a configured origin exactly. URL alone normalizes paths, ports and
  // alternate spellings of loopback, none of which are accepted from config.
  if (!/^(?:https?):\/\/(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::\d{1,5})?$/.test(raw)) throw Failure.invalid()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw Failure.invalid()
  }
  if (!url.hostname || url.port === '0' || raw.endsWith(':0')) throw Failure.invalid()
  if (rehearsal ? !/^http:\/\/127\.0\.0\.1(?::\d+)?$/.test(raw) : url.protocol !== 'https:')
    throw Failure.invalid()
  return raw
}

function targetOf(access: Access, input: Json): ModelTarget {
  shape(input, 'ref', 'kind', 'url', 'keyEnv', 'timeoutMs', 'unitE8')
  const kind = choice(input, 'kind', 'local', 'openai', 'ragflow', 'dify', 'fastgpt', 'a2a')
  const token = access.config.environment[envName(input, 'keyEnv')]
  const timeoutMs = positive(input, 'timeoutMs'),
    unitE8 = amount(input, 'unitE8')
  if (
    !token ||
    !/^[!-~]{1,8192}$/.test(token) ||
    timeoutMs < 100 ||
    timeoutMs > 30000 ||
    unitE8 > 1_000_000_000
  )
    throw Failure.invalid()
  return Object.freeze({
    kind,
    token,
    baseUrl: endpoint(string(input, 'url'), access.rehearsal()),
    timeoutMs,
    unitE8,
  })
}

function fingerprint(target: ModelTarget) {
  return hash(target.kind, target.baseUrl, target.token, String(target.timeoutMs), String(target.unitE8))
}

export class Connections {
  readonly #modelStore: ModelStore
  static readonly ROUTES: Routes = {
    connections: ['register', 'rotate', 'grant', 'revoke', 'list', 'disable', 'impact'],
  }
  private readonly db: Database
  private readonly access: Access
  private readonly targets = new Map<string, Map<string, ModelTarget>>()
  constructor(db: Database, access: Access) {
    this.#modelStore = new ModelStore(db)
    this.db = db
    this.access = access
    for (const tenant of access.config.tenants) {
      const name = id(tenant, 'tenant')
      const targets = new Map<string, ModelTarget>()
      const configured = 'targets' in tenant ? tenant.targets : []
      if (!Array.isArray(configured) || this.targets.has(name)) throw Failure.invalid()
      for (const candidate of configured) {
        const input = asObject(candidate),
          ref = id(input, 'ref')
        if (targets.has(ref)) throw Failure.invalid()
        targets.set(ref, targetOf(access, input))
      }
      this.targets.set(name, targets)
    }
  }

  private installed(tenant: string, ref: string) {
    const target = this.targets.get(tenant)?.get(ref)
    if (!target) throw new Failure(409, 'CONNECTION_UNAVAILABLE')
    return target
  }

  version(a: Actor, key: string, version: number): ModelTarget {
    const row = found(
      this.#modelStore.connVersion({ tenantId: a.tenant, connectionId: key, connRev: version }),
    )
    const target = this.installed(a.tenant, row.target_ref)
    if (row.state !== 'active' || fingerprint(target) !== row.fingerprint)
      throw new Failure(409, 'CONNECTION_UNAVAILABLE')
    return target
  }

  grant(
    a: Actor,
    key: string,
    version: number,
    source: string,
    purpose: string,
    agent: string,
  ): ConnectionGrant {
    const target = this.version(a, key, version)
    return { target, revision: this.grantRevision(a, key, version, source, purpose, agent) }
  }

  grantRevision(a: Actor, key: string, version: number, source: string, purpose: string, agent: string) {
    const find = (who: string) =>
      this.#modelStore.connGrant({
        tenantId: a.tenant,
        connectionId: key,
        connRev: version,
        spaceId: source,
        purpose,
        agentId: who,
      })
    // An explicit, revoked grant masks a space-wide one.
    const row = find(agent) ?? (agent ? find('') : null)
    if (!row || row.state !== 'active' || Date.now() >= row.expires_ms) throw Failure.forbidden()
    return row.revision
  }

  private impact(a: Actor, key: string) {
    return this.#modelStore.connImpact({ tenantId: a.tenant, connectionId: key })
  }

  handle(a: Actor, operation: string, input: Json): object {
    const { db, access } = this
    if (operation === 'connections.impact' || operation === 'connections.list')
      return db.transaction(() => {
        access.require(a, operation)
        if (operation === 'connections.impact') {
          shape(input, 'id')
          return { items: this.impact(a, id(input, 'id')) }
        }
        shape(input)
        const permissions = access.permissions(a)
        const available = permissions.has('connections.register') || permissions.has('connections.rotate')
        const targets = available
          ? Array.from(this.targets.get(a.tenant) ?? [], ([ref, target]) => ({ ref, kind: target.kind }))
          : []
        return {
          items: this.#modelStore.connList({ tenantId: a.tenant }),
          grants: this.#modelStore.connGrants({ tenantId: a.tenant }),
          targets,
        }
      })
    return access.command(a, operation, input, () => {
      const key = id(input, 'id')
      if (operation === 'connections.grant' || operation === 'connections.revoke')
        return this.changeGrant(a, input, key, operation === 'connections.revoke')
      const current = this.#modelStore.connHead({ tenantId: a.tenant, connectionId: key })
      const next = revision(input, current?.revision ?? 0)
      const disabled = operation === 'connections.disable'
      if (disabled) write(input, 'id')
      else write(input, 'id', 'ref')
      if (operation === 'connections.register') {
        if (current) throw conflict()
        changed(this.#modelStore.connStart({ tenantId: a.tenant, connectionId: key }))
      } else if (disabled || operation === 'connections.rotate') {
        changed(
          this.#modelStore.connChange({
            state: disabled ? 'disabled' : 'active',
            tenantId: a.tenant,
            connectionId: key,
            revision: next - 1,
          }),
        )
      } else throw Failure.invisible()
      if (disabled) this.#modelStore.connClear({ tenantId: a.tenant, connectionId: key })
      else {
        const ref = id(input, 'ref'),
          target = this.installed(a.tenant, ref)
        changed(
          this.#modelStore.connSave({
            tenantId: a.tenant,
            connectionId: key,
            connRev: next,
            kind: target.kind,
            targetRef: ref,
            fingerprint: fingerprint(target),
            createdMs: Date.now(),
          }),
        )
      }
      return { id: key, revision: next, affected: this.impact(a, key) }
    })
  }

  private changeGrant(a: Actor, input: Json, key: string, revoke: boolean) {
    write(input, 'id', 'version', 'purpose', 'agentId', 'target', 'expiresMs')
    const purpose = choice(
      input,
      'purpose',
      'probe',
      'knowledge',
      'trial',
      'chat',
      'quality',
      'edit',
      'creation',
      'a2a',
    )
    const agent = 'agentId' in input ? id(input, 'agentId') : '',
      target = id(input, 'target'),
      version = positive(input, 'version')
    this.access.member(a, target)
    const old = this.#modelStore.connGrant({
      tenantId: a.tenant,
      connectionId: key,
      connRev: version,
      spaceId: target,
      purpose,
      agentId: agent,
    })
    const next = revision(input, old?.revision ?? 0)
    if (revoke && old?.state !== 'active') throw conflict()
    if (!revoke && (this.version(a, key, version).kind === 'a2a') !== (purpose === 'a2a'))
      throw Failure.invalid()
    const expires = revoke ? found(old).expires_ms : positive(input, 'expiresMs')
    if (!revoke && expires <= Date.now()) throw Failure.invalid()
    const state = revoke ? 'revoked' : 'active'
    changed(
      this.#modelStore.connIssue({
        tenantId: a.tenant,
        connectionId: key,
        connRev: version,
        spaceId: target,
        purpose,
        agentId: agent,
        revision: next,
        state,
        expiresMs: expires,
      }),
    )
    return { id: key, revision: next, state }
  }

  definition(q: Readonly<{ tenantId: string; connectionId: string; connRev: number }>) {
    return this.#modelStore.connVersion(q)
  }
}
