import { randomUUID } from 'node:crypto'
import { type Actor, Deployment, Failure, hash, id, positive, requireThat, shape } from './access.ts'
import { PlatformDatabase } from './database.ts'
import type { TenantKnowledge } from './knowledge.ts'
import {
  type Admitted,
  type EnvironmentRegistry,
  loadEnvironments,
  suiteKey,
} from './environments-registry.ts'

type Row = Record<string, unknown>
type Ref = { agentId: string; agentVersion: number }
type Draft = {
  name: string
  environmentId?: string
  environmentVersion?: number
  collaborators: Ref[]
  useKnowledge: boolean
}
type Binding = Ref & {
  environmentId: string
  environmentVersion: number
  suiteId: string
  suiteVersion: string
  sandbox: string
  harness: string
  storageMode: string
}
export type EnvironmentBinding = Binding
export type EnvironmentPath = {
  pathId: string
  parentPath: string | null
  linkId: string | null
  binding: Binding
}
type Path = { bindings: EnvironmentPath[]; proofs: string[] }
function code(value: unknown) {
  const key = id(value)
  requireThat(key.length <= 64)
  return key
}
function title(value: unknown) {
  requireThat(
    typeof value === 'string' &&
      /^[^\u0000-\u001f\u007f-\u009f\ud800-\udfff]+$/u.test(value) &&
      !!value.trim() &&
      Array.from(value).length <= 36,
  )
  return value
}
function revision(value: unknown) {
  return value === 0 ? 0 : positive(value)
}
function draft(raw: unknown, agentId: string, request = false): Draft {
  const bound = !!raw && typeof raw === 'object' && Object.hasOwn(raw, 'environmentId')
  const hasKnowledge = !!raw && typeof raw === 'object' && Object.hasOwn(raw, 'useKnowledge')
  shape(
    raw,
    'name',
    'collaborators',
    ...(bound ? ['environmentId', 'environmentVersion'] : []),
    ...(request ? ['agentId', 'revision'] : []),
    ...(hasKnowledge ? ['useKnowledge'] : []),
  )
  const useKnowledge = hasKnowledge ? raw.useKnowledge : false
  requireThat(typeof useKnowledge === 'boolean')
  requireThat(Array.isArray(raw.collaborators) && raw.collaborators.length <= 16)
  const seen = new Set([agentId])
  const collaborators = raw.collaborators.map((item: unknown) => {
    shape(item, 'agentId', 'agentVersion')
    const target = code(item.agentId)
    requireThat(!seen.has(target))
    seen.add(target)
    return { agentId: target, agentVersion: positive(item.agentVersion) }
  })
  return {
    name: title(raw.name),
    ...(bound
      ? { environmentId: code(raw.environmentId), environmentVersion: positive(raw.environmentVersion) }
      : {}),
    collaborators,
    useKnowledge,
  }
}
function policyHash(s: Admitted, steps: number) {
  return hash('env.policy.v1', s.suiteHash, s.policy, String(steps))
}
function same(ok: unknown): asserts ok {
  requireThat(ok, 'RECONFIRM_REQUIRED')
}
function available(ok: unknown): asserts ok {
  requireThat(ok, 'CAPABILITY_UNAVAILABLE')
}

// Each request gets one authenticated team scope and a fresh admission snapshot.
// The API never accepts a tenant, team, check, publisher or runtime override.
export class EnvironmentsService {
  readonly config: Deployment
  readonly db: PlatformDatabase
  readonly knowledge: TenantKnowledge
  constructor(config: Deployment, db: PlatformDatabase, knowledge: TenantKnowledge) {
    this.config = config
    this.db = db
    this.knowledge = knowledge
  }
  // Only for the task service inside its existing transaction, after authenticating the caller.
  resolve(u: Actor, agentId: string, agentVersion: number): EnvironmentBinding[] {
    return this.resolvePaths(u, agentId, agentVersion).map((item) => item.binding)
  }
  resolvePaths(u: Actor, agentId: string, agentVersion: number): EnvironmentPath[] {
    this.db.authorize(u)
    return new Environments(this, u, loadEnvironments(this.db, u)).resolve(
      code(agentId),
      positive(agentVersion),
    )
  }
  handle(bearer: string | undefined, op: string, body: unknown) {
    const u = this.config.authenticate(bearer).identity
    requireThat(u.admin || op === 'resolve', 'FORBIDDEN')
    // Commit deployment withdrawals even when a subsequent user action fails.
    const registry = this.db.transaction(() => {
      this.db.authorize(u)
      return loadEnvironments(this.db, u)
    })
    return this.db.transaction(() => {
      this.db.authorize(u)
      return new Environments(this, u, registry).handle(op, body)
    })
  }
}

class Environments {
  readonly #db: PlatformDatabase
  readonly #config: Deployment
  readonly #u: Actor
  readonly #scope: [string, string]
  readonly #registry: EnvironmentRegistry
  readonly #knowledge: TenantKnowledge
  readonly #environments: Row[]
  constructor(service: EnvironmentsService, u: Actor, registry: EnvironmentRegistry) {
    this.#db = service.db
    this.#config = service.config
    this.#u = u
    this.#scope = [u.tenant, u.team]
    this.#knowledge = service.knowledge
    this.#registry = registry
    this.#environments = this.#db.all('envList', ...this.#scope)
  }
  handle(op: string, input: unknown) {
    requireThat(!!input && typeof input === 'object' && !Array.isArray(input))
    const body = input as Row
    switch (op) {
      case 'catalog':
        shape(body)
        return this.catalog()
      case 'create':
        return this.create(body)
      case 'retire':
      case 'revoke':
      case 'default':
        return this.change(op, body)
      case 'draft':
        return this.saveDraft(body)
      case 'publish':
        return this.publish(body)
      case 'resolve': {
        shape(body, 'agentId', 'agentVersion')
        return {
          bindings: this.resolve(code(body.agentId), positive(body.agentVersion)).map((item) => item.binding),
        }
      }
      default:
        requireThat(false, 'NOT_VISIBLE')
    }
  }
  resolve(agentId: string, agentVersion: number) {
    requireThat(this.#u.admin || this.#registry.allowed.size, 'FORBIDDEN')
    const path: Path = { bindings: [], proofs: [] }
    this.append(path, { agentId, agentVersion }, new Set())
    return path.bindings
  }
  private audit(op: string, key: string, before: number, after: number, proof: string) {
    const event = randomUUID()
    this.#db.run(
      'envAudit',
      this.#u.tenant,
      event,
      this.#u.team,
      this.#u.actor,
      event,
      'env.' + op,
      op === 'draft' || op === 'publish' ? 'agent' : 'environment',
      key,
      before,
      after,
      proof,
      Date.now(),
    )
  }
  private store(schema: string, key: string, data: object) {
    // Team content must remain readable by a replacement authorized maintainer.
    const sealed = this.#config.seal({ ...this.#u, actor: '@environments' }, key, data),
      now = Date.now()
    this.#db.run(
      'envContent',
      ...this.#scope,
      key,
      schema,
      sealed.digest,
      sealed.size,
      this.#config.keyName,
      sealed.blob,
      now,
      now,
    )
    const saved = this.#db.get('envPayload', ...this.#scope, key, schema)
    available(saved?.digest === sealed.digest)
    return sealed.digest
  }
  private read(schema: string, key: string) {
    const row = this.#db.get('envPayload', ...this.#scope, key, schema)
    available(row?.cipher_body instanceof Uint8Array && typeof row.digest === 'string')
    const value = this.#config.open({ ...this.#u, actor: '@environments' }, key, row.cipher_body, row.digest)
    return { value, digest: row.digest }
  }
  private find(environmentId: string, environmentVersion: number) {
    const row = this.#environments.find(
      (e) => e.environment_id === environmentId && e.env_ver === environmentVersion,
    )
    requireThat(row, 'NOT_VISIBLE')
    return row
  }
  private access(e: Row) {
    const s = this.#registry.allowed.get(suiteKey(String(e.suite_id), String(e.suite_ver)))
    if (
      !s ||
      s.expires <= Date.now() ||
      e.state !== 'available' ||
      e.suite_hash !== s.suiteHash ||
      Number(e.step_limit) > s.descriptor.maxSteps ||
      e.policy_hash !== policyHash(s, Number(e.step_limit)) ||
      e.policy !== e.policy_hash
    )
      return
    const { value } = this.read('env.policy', String(e.policy))
    shape(value, 'suiteHash', 'policy', 'stepLimit')
    available(
      value.suiteHash === s.suiteHash && value.policy === s.policy && value.stepLimit === e.step_limit,
    )
    return s
  }
  private catalog() {
    const suites = Array.from(this.#registry.allowed.values(), (s) => s.descriptor)
    const environments = this.#environments.map((e) => ({
      environmentId: e.environment_id,
      environmentVersion: e.env_ver,
      name: e.name,
      stepLimit: e.step_limit,
      suiteId: e.suite_id,
      suiteVersion: e.suite_ver,
      sandbox: e.provider,
      harness: e.harness_code,
      storageMode: e.storage_mode,
      state: e.state,
      isDefault: e.is_default === 1,
      revision: e.rev,
      usable: !!this.access(e),
    }))
    const agents = this.#db.all('envAgents', ...this.#scope).map((a) => {
      const agentId = String(a.agent_id)
      const releases = this.#db.all('envReleases', ...this.#scope, agentId).map((r) => ({
        agentVersion: r.agent_ver,
        ...draft(this.read('env.agent', String(r.spec)).value, agentId),
      }))
      return {
        agentId,
        revision: a.rev,
        draft: a.dr_config ? draft(this.read('env.agent', String(a.dr_config)).value, agentId) : null,
        releases,
      }
    })
    return { suites, environments, agents }
  }
  private create(body: Row) {
    shape(body, 'environmentId', 'name', 'suiteId', 'suiteVersion', 'stepLimit', 'expectedVersion')
    const env = code(body.environmentId),
      name = title(body.name),
      expected = revision(body.expectedVersion)
    const key = id(body.suiteId),
      ver = body.suiteVersion,
      steps = positive(body.stepLimit)
    requireThat(typeof ver === 'string' && /^[A-Za-z0-9_.:/-]{1,64}$/.test(ver))
    const s = this.#registry.allowed.get(suiteKey(key, ver))
    available(s && s.expires > Date.now())
    requireThat(steps <= s.descriptor.maxSteps)
    same((this.#environments.find((e) => e.environment_id === env)?.env_ver ?? 0) === expected)
    const version = expected + 1,
      policy = policyHash(s, steps),
      now = Date.now()
    this.store('env.policy', policy, { suiteHash: s.suiteHash, policy: s.policy, stepLimit: steps })
    this.#db.run('envCreate', ...this.#scope, env, version, key, ver, name, steps, policy, policy, now)
    this.#db.run('envAccess', ...this.#scope, env, version, s.proof, now, now)
    this.audit('create', env, expected, version, s.proof)
    return { environmentId: env, environmentVersion: version, revision: 1 }
  }
  private change(op: 'retire' | 'revoke' | 'default', body: Row) {
    shape(body, 'environmentId', 'environmentVersion', 'revision')
    const env = code(body.environmentId),
      ver = positive(body.environmentVersion),
      rev = positive(body.revision)
    const row = this.find(env, ver),
      now = Date.now()
    same(row.rev === rev && (row.state === 'available' || (op === 'revoke' && row.state === 'retired')))
    const state = op === 'default' ? 'available' : op === 'retire' ? 'retired' : 'revoked'
    if (op === 'default') {
      available(this.access(row))
      if (row.is_default === 1) return { revision: rev }
      this.#db.run('envClearDefault', now, ...this.#scope)
    }
    same(this.#db.run('envChange', state, Number(op === 'default'), now, ...this.#scope, env, ver, rev) === 1)
    this.audit(op, env + '@' + ver, rev, rev + 1, String(row.policy_hash))
    return { revision: rev + 1 }
  }
  private releaseHash(
    agentId: string,
    version: number,
    digest: string,
    e: Row,
    model: string,
    proof: string,
  ) {
    return hash(
      'env.release.v1',
      ...this.#scope,
      agentId,
      String(version),
      digest,
      String(e.policy_hash),
      model,
      proof,
    )
  }
  private append(
    path: Path,
    ref: Ref,
    parents: Set<string>,
    proposed?: Draft,
    parentPath: string | null = null,
  ) {
    const { agentId, agentVersion } = ref
    requireThat(!parents.has(agentId) && parents.size < 16 && path.bindings.length < 64)
    const row = proposed ? undefined : this.#db.get('envPublished', ...this.#scope, agentId, agentVersion)
    requireThat(proposed || row, 'NOT_VISIBLE')
    const payload = row && this.read('env.agent', String(row.spec))
    const cfg = proposed ?? draft(payload!.value, agentId)
    same(cfg.environmentId && cfg.environmentVersion)
    if (cfg.useKnowledge && !this.#knowledge.readyBinding(this.#u)) throw Failure.suspended()
    const e = this.find(cfg.environmentId, cfg.environmentVersion)
    const s = this.access(e),
      m = this.#registry.model
    if (!s || !m) throw Failure.suspended()
    if (row && payload) {
      available(
        row.environment_id === cfg.environmentId &&
          row.env_ver === cfg.environmentVersion &&
          row.use_kb === Number(cfg.useKnowledge) &&
          row.suite_id === e.suite_id &&
          row.suite_ver === e.suite_ver &&
          row.config === m.stamp &&
          row.release_hash ===
            this.releaseHash(agentId, agentVersion, payload.digest, e, m.stamp, String(row.proof_ref)),
      )
      const { value } = this.read('env.model', m.stamp)
      shape(value, 'stamp')
      available(value.stamp === m.stamp)
    }
    const { suiteId, suiteVersion, sandbox, harness, storageMode } = s.descriptor
    const pathId = parentPath === null ? 'root' : hash(parentPath, agentId)
    path.bindings.push({
      pathId,
      parentPath,
      linkId: parentPath === null ? null : agentId,
      binding: {
        agentId,
        agentVersion,
        environmentId: cfg.environmentId,
        environmentVersion: cfg.environmentVersion,
        suiteId,
        suiteVersion,
        sandbox,
        harness,
        storageMode,
      },
    })
    path.proofs.push(hash(String(e.policy_hash), s.proof, m.stamp))
    parents.add(agentId)
    for (const child of cfg.collaborators) this.append(path, child, parents, undefined, pathId)
    parents.delete(agentId)
    return s
  }
  private basis(agentId: string, cfg: Draft, digest: string) {
    const path: Path = { bindings: [], proofs: [] }
    let suite: Admitted | undefined
    if (cfg.environmentId) suite = this.append(path, { agentId, agentVersion: 0 }, new Set(), cfg)
    else {
      if (cfg.useKnowledge) available(this.#knowledge.readyBinding(this.#u))
      for (const ref of cfg.collaborators) this.append(path, ref, new Set([agentId]))
    }
    return { suite, stamp: hash('env.draft.v1', ...this.#scope, agentId, digest, ...path.proofs) }
  }
  private agent(agentId: string) {
    return this.#db.all('envAgents', ...this.#scope).find((a) => a.agent_id === agentId)
  }
  private saveDraft(body: Row) {
    const agentId = code(body.agentId),
      rev = revision(body.revision),
      cfg = draft(body, agentId, true)
    const a = this.agent(agentId)
    same((a?.rev ?? 0) === rev)
    const key = randomUUID(),
      digest = this.store('env.agent', key, cfg),
      { stamp } = this.basis(agentId, cfg, digest),
      now = Date.now()
    if (!a)
      this.#db.run(
        'envAgentNew',
        ...this.#scope,
        agentId,
        agentId,
        this.#u.actor,
        now,
        now,
        this.#u.actor,
        cfg.name,
        key,
        stamp,
        now,
        now,
      )
    else
      same(
        this.#db.run(
          'envDraft',
          this.#u.actor,
          Number(a.latest) || null,
          cfg.name,
          key,
          stamp,
          now,
          now,
          now,
          ...this.#scope,
          agentId,
          rev,
        ) === 1,
      )
    this.audit('draft', agentId, rev, rev + 1, stamp)
    return { agentId, revision: rev + 1 }
  }
  private publish(body: Row) {
    shape(body, 'agentId', 'revision')
    const agentId = code(body.agentId),
      rev = positive(body.revision),
      a = this.agent(agentId)
    requireThat(a, 'NOT_VISIBLE')
    same(a.rev === rev && a.dr_rev === rev && a.dr_config)
    const key = String(a.dr_config),
      { value, digest } = this.read('env.agent', key),
      cfg = draft(value, agentId)
    same(cfg.environmentId && cfg.environmentVersion && cfg.name === a.dr_name)
    const { suite, stamp } = this.basis(agentId, cfg, digest)
    same(stamp === a.dr_draft_hash)
    const m = this.#registry.model,
      env = this.find(cfg.environmentId, cfg.environmentVersion)
    available(suite && m)
    const now = Date.now(),
      version = Number(a.latest) + 1
    this.store('env.model', m.stamp, { stamp: m.stamp })
    this.#db.run(
      'envModel',
      ...this.#scope,
      m.modelId,
      m.modelVersion,
      m.providerModel,
      m.contextTokens,
      m.stamp,
      now,
    )
    available(this.#db.get('envModelConfig', ...this.#scope, m.modelId, m.modelVersion)?.config === m.stamp)
    const release = this.releaseHash(agentId, version, digest, env, m.stamp, suite.checkId)
    this.#db.run(
      'envPublish',
      ...this.#scope,
      agentId,
      version,
      rev,
      m.modelId,
      m.modelVersion,
      cfg.environmentId,
      cfg.environmentVersion,
      suite.descriptor.suiteId,
      suite.descriptor.suiteVersion,
      Number(cfg.useKnowledge),
      key,
      release,
      suite.checkId,
      now,
    )
    same(this.#db.run('envFinish', now, ...this.#scope, agentId, rev, stamp) === 1)
    this.audit('publish', agentId, rev, rev + 1, release)
    return { agentId, agentVersion: version, revision: rev + 1 }
  }
}
