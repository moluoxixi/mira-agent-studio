import { createHash, createHmac, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { parseStrict } from './providers/strict-json.ts'
import { packages, type ProviderId, ProviderError } from './providers/index.ts'

export const errors = {
  INVALID_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_VISIBLE: 404,
  SUBMISSION_CONFLICT: 409,
  RECONFIRM_REQUIRED: 409,
  SOURCE_LOCKED: 409,
  SCOPE_CONFLICT: 409,
  SOURCE_MISMATCH: 409,
  DIRECTORY_CONFLICT: 409,
  RATE_LIMITED: 429,
  UPSTREAM_INVALID: 502,
  CAPABILITY_UNAVAILABLE: 503,
  TARGET_AUTHORIZATION_UNAVAILABLE: 503,
  UPSTREAM_TIMEOUT: 504,
} as const
type ErrorCode = keyof typeof errors
export class Failure extends Error {
  readonly code: ErrorCode
  #suspended = false
  constructor(code: ErrorCode) {
    super(code)
    this.code = code
  }
  // A known unavailable binding only blocks its own candidate. I/O failures
  // keep the same public status, but must abort the whole transaction.
  static suspended() {
    const error = new Failure('CAPABILITY_UNAVAILABLE')
    error.#suspended = true
    return error
  }
  isSuspended() {
    return this.#suspended
  }
}
export function requireThat(ok: unknown, code: ErrorCode = 'INVALID_REQUEST'): asserts ok {
  if (!ok) throw new Failure(code)
}
export function errorCode(err: unknown): ErrorCode {
  return err instanceof Failure || err instanceof ProviderError ? err.code : 'CAPABILITY_UNAVAILABLE'
}
type FieldMap = Record<string, unknown>
export function shape(obj: unknown, ...keys: string[]): asserts obj is FieldMap {
  requireThat(
    !!obj &&
      typeof obj === 'object' &&
      !Array.isArray(obj) &&
      Object.keys(obj).length === keys.length &&
      keys.every((k) => Object.hasOwn(obj, k)),
  )
}
export function id(value: unknown, local = false): string {
  requireThat(
    typeof value === 'string' && (local ? /^[a-z0-9_-]{1,64}$/ : /^[A-Za-z0-9_-]{1,96}$/).test(value),
  )
  return value
}
export function positive(value: unknown): number {
  requireThat(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  return value
}
export function hash(...values: string[]) {
  return createHash('sha256').update(values.join('\n'), 'utf8').digest('hex')
}
function envName(value: unknown) {
  requireThat(typeof value === 'string' && /^[A-Z_][A-Z0-9_]{0,95}$/.test(value))
  return value
}
function boolean(value: unknown) {
  requireThat(typeof value === 'boolean')
  return value
}
function token(input: unknown): input is string {
  return typeof input === 'string' && /^[!-~]+$/.test(input)
}
function endpoint(raw: unknown, loopback: boolean) {
  requireThat(typeof raw === 'string' && !/[\s?#\\]/.test(raw))
  const url = new URL(raw)
  const authority = raw.split('/')[2]
  requireThat(!!authority && !authority.includes('@') && !authority.endsWith(':') && url.port !== '0')
  requireThat(
    /^https:\/\//i.test(raw) || (loopback && /^http:\/\/127\.0\.0\.1:[1-9][0-9]*(?:\/|$)/.test(raw)),
  )
  const parts = decodeURIComponent(raw).split('/')
  requireThat(!parts.some((p) => p === '.' || p === '..' || p.includes('\\')))
  return raw
}
export type Actor = { tenant: string; team: string; actor: string; admin: boolean; read: boolean }
export type Source = {
  tenant: string
  id: string
  provider: string
  dataset: string
  url: string
  tokenEnv: string
  namespace: string
  owner: string
  scopes: string[]
  proof: string
  expiresAt: number
  browse: boolean
}
export type Session = { identity: Actor; sources: Map<string, Source>; timeoutMs: number }
export type ActiveSource = Source & { provider: ProviderId }
export function originHash(s: Source) {
  return hash(s.provider, s.namespace, s.owner, s.dataset)
}
export function scopeHashes(s: Source) {
  return s.scopes.map((scope) => hash(scope)).sort()
}
export function mode(s: Source) {
  requireThat(
    packages().some((p) => p === s.provider),
    'CAPABILITY_UNAVAILABLE',
  )
  return 'direct'
}
export function parseObject(data: Uint8Array) {
  try {
    return parseStrict(new TextDecoder('utf-8', { fatal: true }).decode(data))
  } catch {
    throw new Failure('INVALID_REQUEST')
  }
}
function load(file: string, env: NodeJS.ProcessEnv) {
  const cfg = parseObject(readFileSync(file))
  shape(cfg, 'version', 'keyEnv', 'timeoutMs', 'allowLoopback', 'actors', 'sources')
  const keyName = envName(cfg.keyEnv),
    timeoutMs = positive(cfg.timeoutMs),
    loopback = boolean(cfg.allowLoopback)
  requireThat(
    cfg.version === 1 &&
      timeoutMs >= 100 &&
      timeoutMs <= 30000 &&
      Array.isArray(cfg.actors) &&
      Array.isArray(cfg.sources),
  )
  const key = env[keyName]
  requireThat(key && /^[a-f0-9]{64}$/.test(key))
  const users = new Map<string, Actor>(),
    subjects = new Set<string>()
  for (const u of cfg.actors as unknown[]) {
    shape(u, 'tenant', 'team', 'actor', 'admin', 'read', 'tokenEnv')
    const identity: Actor = {
      tenant: id(u.tenant, true),
      team: id(u.team, true),
      actor: id(u.actor),
      admin: boolean(u.admin),
      read: boolean(u.read),
    }
    const subject = [identity.tenant, identity.team, identity.actor].join('/')
    const value = env[envName(u.tokenEnv)]
    requireThat(
      token(value) &&
        value.length >= 32 &&
        value !== key &&
        !users.has(hash(value)) &&
        !subjects.has(subject),
    )
    users.set(hash(value), identity)
    subjects.add(subject)
  }
  const authorized = new Map<string, Map<string, Source>>(),
    credentials = new Map<string, string>()
  for (const raw of cfg.sources as unknown[]) {
    const browse = !!raw && typeof raw === 'object' && Object.hasOwn(raw, 'browse')
    shape(
      raw,
      'tenant',
      'id',
      'provider',
      'dataset',
      'url',
      'tokenEnv',
      'namespace',
      'owner',
      'scopes',
      'proof',
      'expiresAt',
      ...(browse ? ['browse'] : []),
    )
    requireThat(Array.isArray(raw.scopes) && raw.scopes.length > 0)
    const scopes = (raw.scopes as unknown[]).map((v) => id(v)).sort()
    requireThat(new Set(scopes).size === scopes.length)
    const src: Source = {
      tenant: id(raw.tenant, true),
      id: id(raw.id),
      provider: id(raw.provider),
      dataset: id(raw.dataset),
      url: endpoint(raw.url, loopback),
      tokenEnv: envName(raw.tokenEnv),
      namespace: id(raw.namespace),
      owner: id(raw.owner),
      scopes,
      proof: id(raw.proof),
      expiresAt: positive(raw.expiresAt),
      browse: browse && boolean(raw.browse),
    }
    requireThat(!src.browse || ['ragflow', 'dify'].includes(src.provider))
    const sources = authorized.get(src.tenant) ?? new Map<string, Source>()
    requireThat(!sources.has(src.id))
    const secret = env[src.tokenEnv]
    if (secret) {
      const k = hash(secret)
      const owner = src.tenant
      requireThat(secret !== key && !users.has(k) && (!credentials.has(k) || credentials.get(k) === owner))
      credentials.set(k, owner)
    }
    sources.set(src.id, src)
    authorized.set(src.tenant, sources)
  }
  return { keyName, key, timeoutMs, users, authorized }
}

// Installation data is trusted, but authority is never cached across an external call.
export class Deployment {
  readonly keyName: string
  readonly keyHash: string
  readonly #file: string
  readonly #env: NodeJS.ProcessEnv
  readonly #key: Buffer
  constructor(file: string, env: NodeJS.ProcessEnv = process.env) {
    this.#file = file
    this.#env = { ...env }
    const cfg = load(file, this.#env)
    this.keyName = cfg.keyName
    this.keyHash = hash(cfg.key)
    this.#key = Buffer.from(cfg.key, 'hex')
  }
  private current() {
    let cfg: ReturnType<typeof load>
    try {
      cfg = load(this.#file, this.#env)
    } catch {
      throw new Failure('CAPABILITY_UNAVAILABLE')
    }
    requireThat(cfg.keyName === this.keyName && hash(cfg.key) === this.keyHash, 'CAPABILITY_UNAVAILABLE')
    return cfg
  }
  directoryActors(tenant: string): Actor[] {
    return [...this.current().users.values()].filter((actor) => actor.tenant === tenant)
  }
  // Only server-owned records may supply this identity, e.g. an existing job owner.
  principal(tenant: string, team: string, actor: string): Session {
    const cfg = this.current()
    const identity = [...cfg.users.values()].find(
      (row) => row.tenant === tenant && row.team === team && row.actor === actor,
    )
    requireThat(identity, 'FORBIDDEN')
    return { identity, sources: cfg.authorized.get(tenant) ?? new Map(), timeoutMs: cfg.timeoutMs }
  }
  authorizeNode(header: string | undefined, name: string) {
    const cfg = this.current()
    const value = this.#env[envName(name)]
    requireThat(
      token(value) &&
        value.length >= 32 &&
        value !== cfg.key &&
        !cfg.users.has(hash(value)) &&
        ![...cfg.authorized.values()].some((s) =>
          [...s.values()].some((row) => this.#env[row.tokenEnv] === value),
        ),
      'CAPABILITY_UNAVAILABLE',
    )
    requireThat(header?.startsWith('Bearer ') && hash(header.slice(7)) === hash(value), 'UNAUTHENTICATED')
  }
  readonly #requests = new Map<string, Actor>()
  // A request-scoped reference never leaves the server or crosses an HTTP boundary.
  bindRequest(tenant: string, team: string, actor: string) {
    const u = this.principal(tenant, team, actor).identity
    const header = 'Session ' + randomBytes(32).toString('base64url')
    this.#requests.set(header, u)
    return { header, release: () => this.#requests.delete(header) }
  }
  authenticate(header: string | undefined): Session {
    const local = this.#requests.get(header ?? '')
    if (local) return this.principal(local.tenant, local.team, local.actor)
    requireThat(header?.startsWith('Bearer ') && header.length >= 39, 'UNAUTHENTICATED')
    const cfg = this.current()
    const identity = cfg.users.get(hash(header!.slice(7)))
    requireThat(identity, 'UNAUTHENTICATED')
    return { identity, sources: cfg.authorized.get(identity.tenant) ?? new Map(), timeoutMs: cfg.timeoutMs }
  }
  usable(s: Source | undefined): s is ActiveSource {
    return (
      !!s &&
      packages().some((p) => p === s.provider) &&
      Date.now() < s.expiresAt &&
      token(this.#env[s.tokenEnv])
    )
  }
  connection(s: ActiveSource, timeoutMs: number) {
    const secret = this.#env[s.tokenEnv]
    requireThat(token(secret) && this.usable(s), 'CAPABILITY_UNAVAILABLE')
    return { provider: s.provider, dataset: s.dataset, url: s.url, token: secret, timeoutMs }
  }
  credentialTag(s: Source) {
    const secret = this.#env[s.tokenEnv]
    requireThat(token(secret), 'CAPABILITY_UNAVAILABLE')
    return (
      '@' +
      createHmac('sha256', this.#key)
        .update(['kb-credential-v1', hash(secret)].join('\n'))
        .digest('hex')
    )
  }
  confirmation(u: Actor, s: Source, rev: number) {
    const scope = ['kb-probe-v1', u.tenant, u.team, u.actor, s.id, String(rev), hash(this.receiver(s))]
    return createHmac('sha256', this.#key).update(scope.join('\n')).digest('hex')
  }
  receiver(s: Source) {
    const secret = this.#env[s.tokenEnv]
    requireThat(token(secret), 'CAPABILITY_UNAVAILABLE')
    return [
      originHash(s),
      s.url,
      s.tokenEnv,
      s.proof,
      String(s.expiresAt),
      ...s.scopes,
      hash(secret),
      ...(s.browse ? ['browse'] : []),
    ].join('\n')
  }
  seal(u: Actor, citationId: string, payload: object) {
    const data = JSON.stringify(payload),
      iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
    cipher.setAAD(aad(u, citationId))
    const blob = Buffer.concat([iv, cipher.update(data, 'utf8'), cipher.final(), cipher.getAuthTag()])
    return { digest: hash(data), size: Buffer.byteLength(data), blob }
  }
  open(u: Actor, citationId: string, blob: Uint8Array, digest: string) {
    const decipher = createDecipheriv('aes-256-gcm', this.#key, blob.subarray(0, 12))
    decipher.setAAD(aad(u, citationId))
    decipher.setAuthTag(blob.subarray(-16))
    const data = Buffer.concat([decipher.update(blob.subarray(12, -16)), decipher.final()]).toString('utf8')
    requireThat(hash(data) === digest, 'CAPABILITY_UNAVAILABLE')
    return parseStrict(data)
  }
}
function aad(u: Actor, id: string) {
  return Buffer.from([u.tenant, u.team, u.actor, id].join('\n'))
}
