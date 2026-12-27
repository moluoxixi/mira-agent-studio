import { resourcePath } from './config.ts'
import { z } from 'zod'
import { createLocalJWKSet, jwtVerify, SignJWT, calculateJwkThumbprint } from 'jose'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import { basic, ensure, seconds, sha, secret, Denied } from '../../shared/src/authority.ts'
import type { Config, Principal } from './config.ts'

type Client = { id: string; secret: string }
const metadata = z.object({
  issuer: z.string(),
  grant_types_supported: z.array(z.string()).optional(),
  dpop_signing_alg_values_supported: z.array(z.string()).optional(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  introspection_endpoint: z.string(),
  jwks_uri: z.string(),
  code_challenge_methods_supported: z.array(z.string()),
})
export class Deferred extends Denied {
  readonly until: number
  constructor(header: string | null) {
    super(429, 'resolution_throttled')
    const wait = Number(header)
    this.until = Date.now() + 1000 * (Number.isFinite(wait) ? Math.max(1, Math.min(60, wait)) : 1)
  }
}
export async function request(endpoint: string, options: RequestInit = {}) {
  try {
    const response = await fetch(endpoint, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
    })
    if (response.status === 429) throw new Deferred(response.headers.get('retry-after'))
    ensure(
      response.ok,
      response.status === 429 ? 429 : response.status >= 500 ? 503 : 403,
      'authority_rejected',
    )
    return (await response.json()) as unknown
  } catch (e) {
    if (e instanceof Denied) throw e
    throw new Denied(503, 'authority_unavailable')
  }
}
export async function discover(
  issuer: string,
  document: 'openid-configuration' | 'oauth-authorization-server' = 'openid-configuration',
) {
  const md = metadata.parse(await request(issuer + '/.well-known/' + document))
  ensure(
    md.issuer === issuer && md.code_challenge_methods_supported.includes('S256'),
    503,
    'invalid_discovery',
  )
  for (const value of [
    md.token_endpoint,
    md.authorization_endpoint,
    md.introspection_endpoint,
    md.jwks_uri,
  ]) {
    const u = new URL(value)
    ensure(u.origin === issuer && !u.hash && !u.search && !u.username && !u.password, 503, 'invalid_endpoint')
  }
  return md
}
export async function validateMcp(login: z.infer<typeof metadata>) {
  const mcp = await discover(login.issuer, 'oauth-authorization-server')
  ensure(
    mcp.authorization_endpoint === login.authorization_endpoint &&
      mcp.token_endpoint === login.token_endpoint &&
      mcp.introspection_endpoint === login.introspection_endpoint &&
      mcp.jwks_uri === login.jwks_uri,
    503,
    'inconsistent_discovery',
  )
}
// This profile only understands its registered action, resource and duty.
// Do not silently discard restrictions on a particular order or parameter.
const unsupportedRestrictions = { authorization_details: z.never().optional(), act: z.never().optional() }
const grant = z.object({
  ...unsupportedRestrictions,
  active: z.literal(true),
  iss: z.string(),
  aud: z.string(),
  client_id: z.string(),
  tenant: z.string(),
  exp: z.int(),
  iat: z.int(),
  token_type: z.string().refine((s) => ['bearer', 'dpop'].includes(s.toLowerCase())),
  scope: z.string(),
  sub: z.string().optional(),
  actor_id: z.string().optional(),
  authority_revision: z.int().positive().optional(),
  origin_client: z.string().optional(),
  custody_id: z.string().optional(),
  assigned_mode: z.enum(['position', 'delegated']).optional(),
  assigned_team: z.string().optional(),
  assigned_sku: z.string().optional(),
  assigned_position: z.string().optional(),
  transaction_reuse: z.boolean().optional(),
  cnf: z.strictObject({ jkt: z.string().regex(/^[a-zA-Z0-9_-]{43}$/) }).optional(),
  sid: z.string().optional(),
})
export const tokenResponse = z.object({
  ...unsupportedRestrictions,
  token_type: z.string().refine((v) => v.toLowerCase() === 'bearer'),
  access_token: z.string().min(8),
  issued_token_type: z.string().optional(),
  id_token: z.string().optional(),
  refresh_token: z.string().min(8).optional(),
  scope: z.string().optional(),
})
const evidenceContract = z.strictObject({
  issuer: z.string(),
  tenant: z.string(),
  appId: z.string(),
  binding: z.literal('IAM-2'),
  evidence: z.strictObject({
    introspection: z.literal('online'),
    resource: z.string(),
    issuedMs: z.int().positive(),
    expiresMs: z.int().positive(),
    lowRiskReadSeconds: z.int().nonnegative().max(300),
    watermark: z.int().nonnegative(),
  }),
})
type Evidence = z.infer<typeof evidenceContract>['evidence']
type Claims = z.infer<typeof grant>
export class Authority {
  measure?: (kind: string) => void
  private contract?: Evidence
  private pendingContract?: Promise<Evidence>
  private readonly facts = new Map<string, { claims: Claims; deadline: number }>()
  private generation = 0
  invalidateEvidence() {
    this.facts.clear()
    this.contract = undefined
    this.pendingContract = undefined
    this.generation++
  }
  private async evidence() {
    if (this.contract && this.contract.expiresMs > Date.now()) return this.contract
    if (this.pendingContract) return this.pendingContract
    const { cfg } = this
    const generation = this.generation
    this.measure?.('capabilities_http')
    const pending = request(cfg.issuer + '/iam/v1/capabilities', {
      headers: {
        authorization: basic(cfg.downstream.id, cfg.downstream.secret),
      },
    }).then((raw) => {
      const result = evidenceContract.parse(raw)
      const e = result.evidence
      const now = Date.now()
      ensure(
        generation === this.generation &&
          result.tenant === cfg.tenant &&
          result.appId === cfg.downstream.id &&
          result.issuer === cfg.issuer &&
          e.resource === cfg.resource &&
          e.issuedMs <= now + 1000 &&
          e.expiresMs > now &&
          e.expiresMs - e.issuedMs <= 5000,
        503,
        'unverified_evidence',
      )
      this.contract = e
      return e
    })
    this.pendingContract = pending
    try {
      return await pending
    } finally {
      if (this.pendingContract === pending) this.pendingContract = undefined
    }
  }
  async forDispatch(token: string, scope: string, secondsRequested: number, watermark: number) {
    const { cfg } = this
    const online = async () => ({ claims: await this.inspect(token, cfg.resource), deadline: Infinity })
    if (!secondsRequested || !cfg.eventsKey || !cfg.compatibility?.lowRiskEvidenceSeconds) return online()
    const generation = this.generation
    const proof = await this.evidence()
    ensure(watermark >= proof.watermark, 503, 'authority_gap')
    if (!proof.lowRiskReadSeconds) return online()
    const key = sha(JSON.stringify([scope, sha(token), watermark, proof.issuedMs]))
    const existing = this.facts.get(key)
    const before = Date.now()
    if (existing && existing.deadline > before) {
      this.measure?.('evidence_hit')
      return existing
    }
    const claims = await this.inspect(token, cfg.resource)
    const deadline = Math.min(
      proof.expiresMs,
      (claims.exp - 5) * 1000,
      before +
        1000 *
          Math.min(
            secondsRequested,
            proof.lowRiskReadSeconds,
            cfg.maxPropagationSeconds,
            cfg.compatibility.lowRiskEvidenceSeconds,
          ),
    )
    ensure(generation === this.generation && deadline > Date.now(), 409, 'evidence_expired')
    if (this.facts.size >= 2048) this.facts.delete(this.facts.keys().next().value!)
    this.facts.set(key, { claims, deadline })
    return { claims, deadline }
  }
  readonly cfg: Config
  readonly md: z.infer<typeof metadata>
  constructor(cfg: Config, md: z.infer<typeof metadata>) {
    this.cfg = cfg
    this.md = md
  }
  async validateBinding() {
    if (this.cfg.sharedVault?.rotateReads)
      ensure(this.md.grant_types_supported?.includes('refresh_token'), 400, 'rotation_unsupported')
    const binding = this.cfg.dpop
    if (!binding) return
    const privateKey = createPrivateKey(binding.privateKey)
    const jwk = createPublicKey(privateKey).export({ format: 'jwk' })
    ensure(
      this.md.dpop_signing_alg_values_supported?.includes('ES256') &&
        jwk.kty === 'EC' &&
        jwk.crv === 'P-256' &&
        (await calculateJwkThumbprint(jwk)) === binding.jkt,
      400,
      'unsupported_binding',
    )
    this.prover = (endpoint, jti, iat, token) =>
      new SignJWT({
        htu: endpoint,
        htm: 'POST',
        ...(token ? { ath: sha(token) } : {}),
      })
        .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk })
        .setIssuedAt(iat)
        .setJti(jti)
        .sign(privateKey)
  }
  private prover?: (endpoint: string, jti: string, iat: number, token?: string) => Promise<string>
  async prove(endpoint: string, jti: string, iat: number, token?: string) {
    ensure(this.prover, 403, 'holder_required')
    return this.prover(endpoint, jti, iat, token)
  }
  private publishUntil = 0
  private pending?: Promise<void>
  async checkMcp() {
    if (this.publishUntil > seconds()) return
    if (!this.pending)
      this.pending = validateMcp(this.md)
        .then(() => {
          this.publishUntil = seconds() + 30
        })
        .catch(() => {
          throw new Denied(503, 'mcp_discovery_unavailable')
        })
        .finally(() => {
          this.pending = undefined
        })
    return this.pending
  }
  async inspect(token: string, resource: string) {
    this.measure?.(
      resource === this.cfg.resource
        ? 'downstream_introspection'
        : resource.startsWith(this.cfg.origin + '/api/mcp/t/' + this.cfg.tenant + '/svc-')
          ? 'external_introspection'
          : 'remote_introspection',
    )
    const data = await request(this.md.introspection_endpoint, {
      method: 'POST',
      headers: { authorization: basic(this.cfg.downstream.id, this.cfg.downstream.secret) },
      body: new URLSearchParams({ token, token_type_hint: 'access_token' }),
    })
    const g = grant.safeParse(data)
    ensure(
      g.success &&
        g.data.iss === this.cfg.issuer &&
        g.data.aud === resource &&
        g.data.tenant === this.cfg.tenant &&
        g.data.iat <= seconds() + 2 &&
        g.data.iat < g.data.exp &&
        g.data.exp > seconds() + 1,
      401,
      'invalid_token',
    )
    const binding =
      resource === this.cfg.resource && g.data.client_id === this.cfg.downstream.id
        ? this.cfg.dpop
        : undefined
    ensure(
      binding
        ? g.data.token_type.toLowerCase() === 'dpop' && g.data.cnf?.jkt === binding.jkt
        : !g.data.cnf && g.data.token_type.toLowerCase() === 'bearer',
      401,
      'invalid_token',
    )
    return g.data
  }
  async external(
    token: string,
    resource = this.cfg.origin + resourcePath(this.cfg.tenant),
  ): Promise<Principal> {
    const { cfg } = this
    const grant = await this.inspect(token, resource)
    ensure(grant.exp - seconds() <= 300, 401, 'invalid_token')
    const app = cfg.applications.find((a) => a.id === grant.client_id)
    ensure(app, 401, 'invalid_client')
    const human = app.mode === 'portal'
    const actor = human ? cfg.subjects.find((x) => x.sub === grant.sub)?.actor : app.actor
    ensure(
      actor && (human ? !grant.actor_id || actor === grant.actor_id : !grant.sub || grant.sub === app.id),
      403,
      'unmapped_subject',
    )
    const scopes = grant.scope.split(' ')
    return {
      channel: 'external',
      actor,
      application: app.actor,
      client: app.id,
      mode: app.mode,
      authority: sha(token),
      issuedAt: grant.iat,
      authorityRevision: grant.authority_revision,
      chain: app.actor,
      actions: app.actions.filter((a) =>
        scopes.includes(a === 'stock.read' || a === 'stock.receipt' ? 'mcp.read' : 'mcp.write'),
      ),
      display: app.name,
      interactive: human,
      redirect: app.redirect ?? '',
      check: async () => {
        const current = await this.inspect(token, resource)
        ensure(
          current.scope === grant.scope &&
            current.client_id === grant.client_id &&
            current.sub === grant.sub &&
            current.actor_id === grant.actor_id &&
            current.authority_revision === grant.authority_revision &&
            current.iat === grant.iat &&
            current.exp === grant.exp,
          403,
          'authorization_changed',
        )
      },
    }
  }
  async token(client: Client, params: Record<string, string>, endpoint = this.md.token_endpoint) {
    const bound = !!this.cfg.dpop && client.id === this.cfg.downstream.id
    this.measure?.(
      params.grant_type === 'refresh_token'
        ? 'refresh_http'
        : params.grant_type === 'authorization_code'
          ? 'code_http'
          : params.grant_type === 'client_credentials'
            ? 'machine_http'
            : 'exchange_http',
    )
    const value = await request(endpoint, {
      method: 'POST',
      headers: {
        authorization: basic(client.id, client.secret),
        ...(bound ? { DPoP: await this.prove(endpoint, secret(), seconds()) } : {}),
      },
      body: new URLSearchParams(params),
    })
    return (
      bound
        ? tokenResponse.extend({ token_type: z.string().refine((v) => v.toLowerCase() === 'dpop') })
        : tokenResponse
    ).parse(value)
  }
  async identity(code: string, verifier: string, nonce: string) {
    const { cfg } = this
    const token = await this.token(cfg.login, {
      grant_type: 'authorization_code',
      redirect_uri: cfg.origin + '/identity/callback',
      code,
      code_verifier: verifier,
    })
    ensure(token.id_token, 403)
    const keys = createLocalJWKSet((await request(this.md.jwks_uri)) as { keys: [] })
    const { payload, protectedHeader } = await jwtVerify(token.id_token, keys, {
      issuer: cfg.issuer,
      audience: cfg.login.id,
      algorithms: ['RS256', 'ES256'],
      requiredClaims: ['iat', 'exp', 'nonce', 'sub'],
      maxTokenAge: '5m',
    })
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    ensure(
      protectedHeader.kid?.trim() &&
        payload.nonce === nonce &&
        aud.length === 1 &&
        aud[0] === cfg.login.id &&
        (payload.azp === undefined || payload.azp === cfg.login.id),
      403,
    )
    return cfg.subjects.find((x) => x.sub === payload.sub)?.actor
  }
}
