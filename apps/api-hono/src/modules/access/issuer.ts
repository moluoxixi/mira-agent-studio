import {
  createLocalJWKSet,
  decodeProtectedHeader,
  jwtVerify,
  type JSONWebKeySet,
  type JWTPayload,
} from 'jose'
import {
  Failure,
  asObject,
  choice,
  digest,
  envName,
  hash,
  id,
  parseObject,
  positive,
  string,
  type ControlConfig,
  type Json,
} from '../core/public.ts'
import { readBytes } from './delivery.ts'

export function allow(condition: unknown): asserts condition {
  if (!condition) throw Failure.forbidden()
}
function origin(raw: string, rehearsal: boolean) {
  const url = new URL(raw)
  if (
    raw !== url.origin ||
    !url.hostname ||
    (url.protocol !== 'https:' &&
      !(
        rehearsal &&
        url.protocol === 'http:' &&
        url.hostname === '127.0.0.1' &&
        url.port &&
        url.port !== '0'
      ))
  )
    throw Failure.invalid()
  return raw
}
function actions(value: unknown): string[] {
  allow(
    Array.isArray(value) &&
      value.length <= 2048 &&
      value.every((item) => typeof item === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(item)),
  )
  return value as string[]
}

export class Issuer {
  readonly issuer: string
  readonly origin: string
  readonly client: string
  readonly tenant: string
  readonly binding: string
  private readonly auth: string
  private readonly profile: 'B' | 'C'
  private readonly config: Json
  private keys?: JSONWebKeySet
  private refreshAt = 0
  constructor(config: ControlConfig, item: Json) {
    this.tenant = id(item, 'tenant')
    const source = (this.config = asObject(item.oidc))
    this.issuer = origin(string(source, 'issuer'), config.rehearsal)
    this.origin = origin(string(source, 'origin'), config.rehearsal)
    this.client = id(source, 'client')
    this.binding = hash(this.tenant, digest(source))
    this.profile = choice(source, 'profile', 'B', 'C')
    const secret = config.environment[envName(source, 'secretEnv')]
    if (!secret || !/^[!-~]{32,}$/.test(secret)) throw Failure.invalid()
    this.auth = 'Basic ' + Buffer.from(this.client + ':' + secret).toString('base64')
  }
  private trusted(endpoint: string) {
    const url = new URL(endpoint)
    allow(url.origin === this.issuer && !url.username && !url.password && !url.search && !url.hash)
    return endpoint
  }
  private async remote(endpoint: string, authorization?: string, body?: Json | URLSearchParams) {
    const url = this.trusted(endpoint)
    const headers = new Headers()
    if (authorization) headers.set('Authorization', authorization)
    if (body)
      headers.set(
        'Content-Type',
        body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json',
      )
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(4000),
        redirect: 'error',
        headers,
        method: body ? 'POST' : 'GET',
        body: body instanceof URLSearchParams ? body.toString() : body ? JSON.stringify(body) : undefined,
      })
      if (response.status !== 200) {
        await response.body?.cancel()
        if (response.status === 401 || response.status === 403) throw Failure.forbidden()
        throw Failure.unavailable()
      }
      return parseObject(await readBytes(response.body, 1048576))
    } catch (error) {
      if (error instanceof Failure && error.status === 403) throw error
      throw Failure.unavailable()
    }
  }
  private async metadata() {
    const meta = await this.remote(this.issuer + '/.well-known/openid-configuration')
    allow(
      meta.issuer === this.issuer &&
        Array.isArray(meta.code_challenge_methods_supported) &&
        meta.code_challenge_methods_supported.includes('S256'),
    )
    for (const field of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri'])
      this.trusted(string(meta, field))
    return meta
  }
  async authorize(state: string, nonce: string, challenge: string) {
    const meta = await this.metadata()
    return (
      string(meta, 'authorization_endpoint') +
      '?' +
      new URLSearchParams({
        client_id: this.client,
        response_type: 'code',
        redirect_uri: this.origin + '/api/oidc/callback',
        scope: 'openid',
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })
    )
  }
  private async verify(
    token: string,
    keyUrl: string,
    logout = false,
  ): Promise<JWTPayload & { sub: string; sid: string }> {
    try {
      const header = decodeProtectedHeader(token)
      allow(header.alg === 'RS256' && header.kid?.trim())
      allow(
        logout
          ? header.typ?.toLowerCase() === 'logout+jwt'
          : header.typ === undefined || header.typ.toUpperCase() === 'JWT',
      )
      if (!this.keys || Date.now() >= this.refreshAt || !this.keys.keys.some((k) => k.kid === header.kid)) {
        const jwks = await this.remote(keyUrl)
        allow(Array.isArray(jwks.keys))
        this.keys = { keys: jwks.keys }
        this.refreshAt = Date.now() + 60000
      }
      const matches = this.keys.keys.filter((k) => k.kid === header.kid)
      allow(matches.length === 1 && !matches[0].d)
      const { payload } = await jwtVerify(token, createLocalJWKSet(this.keys), {
        algorithms: ['RS256'],
        issuer: this.issuer,
        audience: this.client,
        requiredClaims: ['sub', 'sid', 'iat', 'exp'],
      })
      const now = Math.floor(Date.now() / 1000)
      allow(
        (!Array.isArray(payload.aud) || payload.aud.length === 1) &&
          (payload.azp === undefined || payload.azp === this.client) &&
          payload.iat !== undefined &&
          payload.iat <= now &&
          payload.iat >= now - 300 &&
          typeof payload.sub === 'string' &&
          payload.sub.trim() &&
          typeof payload.sid === 'string' &&
          payload.sid.trim() &&
          payload.sid.length <= 160,
      )
      return { ...payload, sub: payload.sub, sid: payload.sid }
    } catch (error) {
      if (error instanceof Failure) throw error
      throw Failure.forbidden()
    }
  }
  async redeem(code: string, verifier: string, nonceHash: string) {
    const meta = await this.metadata()
    const tokens = await this.remote(
      string(meta, 'token_endpoint'),
      this.auth,
      new URLSearchParams({
        code,
        grant_type: 'authorization_code',
        code_verifier: verifier,
        redirect_uri: this.origin + '/api/oidc/callback',
      }),
    )
    allow(tokens.token_type === 'Bearer')
    const claims = await this.verify(string(tokens, 'id_token'), string(meta, 'jwks_uri'))
    allow(typeof claims.nonce === 'string' && hash(claims.nonce) === nonceHash)
    const info = await this.remote(
      string(meta, 'userinfo_endpoint'),
      'Bearer ' + string(tokens, 'access_token'),
    )
    allow(claims.sub === info.sub)
    return claims
  }
  async backchannel(raw: string) {
    const claims = await this.verify(raw, string(await this.metadata(), 'jwks_uri'), true)
    allow(!Object.hasOwn(claims, 'nonce') && !!claims.jti?.trim())
    const events = asObject(claims.events)
    allow(
      Object.keys(events).length === 1 &&
        Object.keys(asObject(events['http://schemas.openid.net/event/backchannel-logout'])).length === 0,
    )
    return { ...claims, jti: claims.jti! }
  }
  private iam(operation: string, subject: string, sid: string, knownRevision: number) {
    return this.remote(this.issuer + '/iam/v1/' + operation, this.auth, {
      subject,
      appId: this.client,
      tenant: this.tenant,
      sid,
      profile: this.profile,
      knownRevision,
    })
  }
  assignment(space: string, assignment: string) {
    return this.remote(this.issuer + '/iam/v1/assignments/resolve', this.auth, {
      tenant: this.tenant,
      team: space,
      assignment,
    })
  }
  async logout(subject: string, sid: string): Promise<string | undefined> {
    const result = await this.iam('logout', subject, sid, 0)
    if (result.ended !== 'application_device') throw Failure.malformed()
    // The optional SSO confirmation belongs to the browser. Never follow the
    // endpoint on the server or let a discovery failure undo device revocation.
    try {
      const endpoint = (await this.metadata()).end_session_endpoint
      if (typeof endpoint !== 'string' || !endpoint.startsWith(this.issuer + '/')) return
      if (new URL(endpoint).href !== endpoint || /[?#]/.test(endpoint)) return
      return this.trusted(endpoint)
    } catch {
      return
    }
  }
  async rights(subject: string, sid: string, revision: number) {
    const grant = await this.iam('access/resolve', subject, sid, revision)
    const rev = positive(grant, 'revision'),
      start = positive(grant, 'issuedAt'),
      end = positive(grant, 'expiresAt')
    const now = Math.floor(Date.now() / 1000)
    allow(
      grant.admitted === true &&
        grant.active === true &&
        grant.subject === subject &&
        grant.issuer === this.issuer &&
        grant.tenant === this.tenant &&
        grant.appId === this.client &&
        grant.profile === this.profile &&
        rev >= revision &&
        start <= now + 1 &&
        end > now &&
        end > start &&
        end - start <= 300 &&
        (grant.complete === undefined || grant.complete === true) &&
        (grant.parts === undefined || grant.parts === 1) &&
        grant.next == null,
    )
    const result = new Set<string>()
    if (this.profile === 'B') {
      const mapping = asObject(this.config.roleMap ?? {})
      for (const role of actions(grant.roles))
        if (Object.hasOwn(mapping, role)) for (const name of actions(mapping[role])) result.add(name)
    } else for (const name of actions(grant.allow)) result.add(name)
    for (const deny of actions(grant.deny)) result.delete(deny)
    allow(result.delete('app.enter'))
    return { revision: rev, until: end * 1000, grants: [...result].sort().join(',') }
  }
}
