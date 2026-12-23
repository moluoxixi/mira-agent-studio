import { createHmac, createHash, randomBytes } from 'node:crypto'
import { readFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createLocalJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'
import {
  Failure,
  type Deployment,
  type PlatformDatabase,
  type JobFacts,
  type ApprovalsService,
  requireThat,
} from '../tenant-knowledge/public.ts'

const origin = z.string().refine((s) => {
  try {
    const u = new URL(s)
    return (
      u.origin === s && (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'))
    )
  } catch {
    return false
  }
})
export const code = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)
const key = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const settings = z
  .strictObject({
    origin,
    issuer: origin,
    clientId: code,
    secret: key,
    tenant: code,
    team: code,
    teamName: z.string().min(1),
    revision: z.int().positive(),
    controller: z
      .strictObject({
        id: code,
        key,
        grants: z.array(
          z.strictObject({
            agentId: code,
            agentVersion: z.int().positive(),
            actions: z.array(z.string()),
            until: z.int().positive(),
          }),
        ),
      })
      .optional(),
    scheduler: z
      .strictObject({
        id: code,
        key,
        assignments: z
          .array(code)
          .min(1)
          .refine((a) => new Set(a).size === a.length),
      })
      .optional(),
    gateway: origin,
    gatewayKey: key,
    callbackKey: key,
    subjects: z.array(z.strictObject({ sub: code, actor: code })),
  })
  .refine(
    (c) =>
      !c.scheduler ||
      (![c.controller?.key, c.secret, c.gatewayKey, c.callbackKey].includes(c.scheduler.key) &&
        ![c.controller?.id, c.clientId].includes(c.scheduler.id)),
  )
  .refine((c) => new Set(c.subjects.map((p) => p.sub)).size === c.subjects.length)
export const random = () => randomBytes(32).toString('base64url')
export const hash = (v: string) => createHash('sha256').update(v).digest('base64url')
export const basic = (id: string, secret: string) =>
  'Basic ' + Buffer.from(id + ':' + secret).toString('base64')
export const now = () => Math.floor(Date.now() / 1000)
export type Request = {
  path: string
  url: string
  body: unknown
  cookie: string
  origin?: string
  authorization?: string
  actor?: string
}
export type Output = { payload?: unknown; cookie?: string; location?: string }
type Config = z.infer<typeof settings>
type User = {
  session: string
  subject: string
  actor: string
  sid: string
  access_revision: number
  expires: number
}
export type Person = User & { admin: boolean; name: string; actions: string[] }
const granted = z.object({
  issuer: z.string(),
  subject: code,
  tenant: code,
  active: z.boolean(),
  appId: code,
  admitted: z.boolean(),
  allow: z.array(z.string()),
  deny: z.array(z.string()),
  revision: z.int().positive(),
  name: z.string().optional(),
  issuedAt: z.int(),
  expiresAt: z.int(),
  profile: z.literal('C'),
})
const metadata = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
  userinfo_endpoint: z.string(),
  code_challenge_methods_supported: z.array(z.string()),
})
function getCookie(value: string, name: string) {
  return (
    value
      .split(/;\s*/)
      .find((s) => s.startsWith(name + '='))
      ?.slice(name.length + 1) ?? ''
  )
}
export async function remote(url: string, init?: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(4000) })
  requireThat(res.ok, res.status === 403 ? 'FORBIDDEN' : 'CAPABILITY_UNAVAILABLE')
  return await res.json()
}

export class Sessions {
  readonly webRoot: string
  readonly cfg: Config
  readonly db: DatabaseSync
  readonly deployment: Deployment
  readonly platform: PlatformDatabase
  readonly facts: JobFacts
  readonly approvals: ApprovalsService
  private timer: ReturnType<typeof setInterval>
  private delivering = false
  private stopped = false
  private keyCache?: { until: number; keys: ReturnType<typeof createLocalJWKSet> }
  constructor(
    root: string,
    path: string,
    file: string,
    deployment: Deployment,
    platform: PlatformDatabase,
    facts: JobFacts,
    approvals: ApprovalsService,
  ) {
    this.facts = facts
    this.approvals = approvals
    const meta = lstatSync(file)
    requireThat(meta.isFile() && (meta.mode & 0o077) === 0)
    const raw = readFileSync(file, 'utf8')
    this.webRoot = join(root, 'apps/web/dist')
    this.cfg = settings.parse(JSON.parse(raw))
    this.deployment = deployment
    this.platform = platform
    this.db = new DatabaseSync(path + '.authorization')
    this.db.exec('PRAGMA busy_timeout=5000;PRAGMA foreign_keys=ON;PRAGMA synchronous=FULL;')
    this.db.exec(readFileSync(join(root, 'platform/authorization/schema.sql'), 'utf8'))
    const c = this.cfg
    const previous = this.db.prepare('SELECT * FROM access_connection ORDER BY revision DESC LIMIT 1').get()
    if (previous)
      requireThat(
        previous.tenant === c.tenant &&
          (Number(previous.revision) < c.revision ||
            (previous.revision === c.revision && previous.digest === hash(raw))),
      )
    this.db
      .prepare('INSERT OR IGNORE INTO access_connection VALUES(?,?,?,?,?)')
      .run(c.tenant, c.issuer, c.clientId, c.revision, hash(raw))
    this.timer = setInterval(() => void this.deliverRevocations(), 500).unref()
  }
  close() {
    this.stopped = true
    clearInterval(this.timer)
    this.db.close()
  }
  // The local decision is durable before any notification. A lost response
  // only replays the revocation, never a business invocation.
  private async deliverRevocations() {
    if (this.delivering || this.stopped) return
    this.delivering = true
    const c = this.cfg
    try {
      const rows = this.db
        .prepare(
          'SELECT actor,session FROM web_session WHERE tenant=? AND revision=? AND revoked IS NOT NULL AND reported IS NULL ORDER BY revoked LIMIT 16',
        )
        .all(c.tenant, c.revision)
      for (const row of rows) {
        if (this.stopped) return
        const result = await remote(c.gateway + '/gateway/v1/sessions/revoke', {
          method: 'POST',
          headers: { authorization: basic(c.clientId, c.gatewayKey), 'content-type': 'application/json' },
          body: JSON.stringify({ tenant: c.tenant, team: c.team, actor: row.actor, session: row.session }),
        })
        if (this.stopped) return
        if (z.object({ ended: z.literal(true) }).safeParse(result).success)
          this.db
            .prepare('UPDATE web_session SET reported=? WHERE session=? AND revoked IS NOT NULL')
            .run(now(), row.session)
      }
    } catch {
      /* offline, retry from the durable revocation index */
    } finally {
      this.delivering = false
    }
  }
  transaction<T>(fn: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }
  private cookie(name: string, value: string, lifetime: number) {
    return (
      name +
      '=' +
      value +
      '; Path=/; HttpOnly; Max-Age=' +
      lifetime +
      '; SameSite=Lax' +
      (this.cfg.origin.startsWith('https:') ? '; Secure' : '')
    )
  }
  private derive(kind: string, state: string) {
    return createHmac('sha256', this.cfg.secret)
      .update(kind + ':' + state)
      .digest('base64url')
  }
  private async metadata() {
    const { issuer } = this.cfg
    const md = metadata.parse(await remote(issuer + '/.well-known/openid-configuration'))
    requireThat(
      md.issuer === issuer &&
        md.code_challenge_methods_supported.includes('S256') &&
        [md.authorization_endpoint, md.token_endpoint, md.jwks_uri, md.userinfo_endpoint].every((s) => {
          const u = new URL(s)
          return u.origin === issuer && !u.search && !u.hash && !u.username && !u.password
        }),
      'CAPABILITY_UNAVAILABLE',
    )
    return md
  }
  async begin(input: unknown): Promise<Output> {
    const { returnTo } = z
      .strictObject({
        code: z.literal('').optional(),
        returnTo: z.enum(['home', 'business', 'chat', 'gateway', 'tasks', 'knowledge']).default('home'),
      })
      .parse(input)
    const md = await this.metadata(),
      state = random(),
      browser = random(),
      c = this.cfg
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: c.clientId,
      redirect_uri: c.origin + '/api/oidc/callback',
      scope: 'openid',
      state,
      nonce: this.derive('nonce', state),
      code_challenge: hash(this.derive('pkce', state)),
      code_challenge_method: 'S256',
    })
    this.db.prepare('DELETE FROM login_transaction WHERE expires<=?').run(now())
    this.db
      .prepare('INSERT INTO login_transaction VALUES(?,?,?,?,?,?,NULL)')
      .run(hash(state), hash(browser), c.tenant, c.revision, returnTo, now() + 300)
    return {
      payload: { url: md.authorization_endpoint + '?' + params },
      cookie: this.cookie('mira_login_' + hash(state), browser, 300),
    }
  }
  private async verify(jwt: string, fromTokenEndpoint = false) {
    // Only a successful code exchange bypasses the short JWKS cache.
    // An arbitrary logout request cannot force a refetch per unknown key.
    if (fromTokenEndpoint || !this.keyCache || this.keyCache.until <= now()) {
      const md = await this.metadata()
      const keys = createLocalJWKSet((await remote(md.jwks_uri)) as { keys: [] })
      this.keyCache = { until: now() + 5, keys }
    }
    const { payload, protectedHeader } = await jwtVerify(jwt, this.keyCache.keys, {
      issuer: this.cfg.issuer,
      audience: this.cfg.clientId,
      algorithms: ['RS256'],
      maxTokenAge: '5m',
      requiredClaims: ['exp', 'iat', 'sub', 'sid'],
    })
    // This installation only trusts its registered client as audience.
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    requireThat(
      protectedHeader.kid?.trim() &&
        aud.length === 1 &&
        aud[0] === this.cfg.clientId &&
        (payload.azp === undefined || payload.azp === this.cfg.clientId) &&
        typeof payload.sid === 'string' &&
        payload.sid.trim().length > 0,
      'FORBIDDEN',
    )
    return payload
  }
  async callback(req: Request): Promise<Output> {
    const q = new URL(req.url, this.cfg.origin).searchParams
    requireThat(q.size === new Set(q.keys()).size)
    const state = key.parse(q.get('state')),
      c = this.cfg
    const row = this.db
      .prepare(
        'UPDATE login_transaction SET claimed=? WHERE state=? AND browser=? AND tenant=? AND revision=? AND expires>? AND claimed IS NULL RETURNING destination',
      )
      .get(
        now(),
        hash(state),
        hash(getCookie(req.cookie, 'mira_login_' + hash(state))),
        c.tenant,
        c.revision,
        now(),
      )
    requireThat(
      row && q.get('code') && !q.has('error') && (!q.has('iss') || q.get('iss') === c.issuer),
      'FORBIDDEN',
    )
    const md = await this.metadata()
    const exchange = await remote(md.token_endpoint, {
      method: 'POST',
      headers: { authorization: basic(c.clientId, c.secret) },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: q.get('code')!,
        redirect_uri: c.origin + '/api/oidc/callback',
        code_verifier: this.derive('pkce', state),
      }),
    })
    const pair = z
      .object({ id_token: z.string(), access_token: z.string(), token_type: z.literal('Bearer') })
      .parse(exchange)
    const identity = await this.verify(pair.id_token, true)
    requireThat(
      identity.nonce === this.derive('nonce', state) && identity.sid && typeof identity.sid === 'string',
      'FORBIDDEN',
    )
    const info = z
      .object({ sub: code })
      .parse(
        await remote(md.userinfo_endpoint, { headers: { authorization: 'Bearer ' + pair.access_token } }),
      )
    const mapping = c.subjects.find((m) => m.sub === info.sub)
    requireThat(info.sub === identity.sub && mapping, 'FORBIDDEN')
    const token = random()
    const person = await this.access({
      actor: mapping.actor,
      subject: info.sub,
      sid: identity.sid,
      session: hash(token),
      expires: now() + 28800,
      access_revision: 0,
    })
    this.transaction(() => {
      this.revoke(this.session(req))
      this.db
        .prepare('INSERT INTO web_session VALUES(?,?,?,?,?,?,?,?,NULL,NULL)')
        .run(
          person.session,
          c.tenant,
          c.revision,
          person.subject,
          person.actor,
          person.sid,
          person.access_revision,
          person.expires,
        )
    })
    return { location: '/#' + row.destination, cookie: this.cookie('mira_session', token, 28800) }
  }
  private iam(action: string, user: User) {
    const c = this.cfg
    return remote(c.issuer + '/iam/v1/' + action, {
      method: 'POST',
      headers: { authorization: basic(c.clientId, c.secret), 'content-type': 'application/json' },
      body: JSON.stringify({
        subject: user.subject,
        tenant: c.tenant,
        appId: c.clientId,
        sid: user.sid,
        profile: 'C',
        knownRevision: user.access_revision,
      }),
    })
  }
  membership(actor: string) {
    const { tenant, team } = this.cfg
    const u = this.deployment.principal(tenant, team, actor).identity
    this.platform.transaction(() => this.platform.authorize(u))
    return u
  }
  private async access(row: User): Promise<Person> {
    const grant = granted.parse(await this.iam('access/resolve', row))
    const c = this.cfg
    requireThat(
      grant.active &&
        grant.admitted &&
        grant.subject === row.subject &&
        grant.tenant === c.tenant &&
        grant.appId === c.clientId &&
        grant.issuer === c.issuer &&
        grant.revision >= row.access_revision &&
        grant.issuedAt <= now() + 1 &&
        grant.expiresAt > now() &&
        grant.expiresAt - grant.issuedAt <= 5,
      'FORBIDDEN',
    )
    const member = this.membership(row.actor)
    return {
      ...row,
      admin: member.admin,
      name: grant.name ?? row.actor,
      actions: grant.allow.filter((a) => !grant.deny.includes(a)),
      access_revision: grant.revision,
    }
  }
  async bind(cookie: string, origin: string | undefined, identity: unknown, path: string) {
    const c = this.cfg
    requireThat(origin === c.origin, 'FORBIDDEN')
    const p = await this.current(hash(getCookie(cookie, 'mira_session')))
    const read =
      /^\/api\/v1\/(session|knowledge\/(status|search|documents|chunks|citation)|conversations\/(agents|status|list|answer|check)|environments\/resolve)$/.test(
        path,
      )
    const action = read
      ? 'platform.read'
      : /^\/api\/v1\/(conversations\/submit|approvals\/(retry|cancel))$/.test(path)
        ? 'platform.run'
        : /^\/api\/v1\/approvals\/(pending|decide)$/.test(path)
          ? 'platform.approve'
          : /^\/api\/v1\/(knowledge\/(catalog|probe|bind|repair|disable)|environments\/(catalog|create|retire|revoke|default|draft|publish))$/.test(
                path,
              )
            ? 'platform.edit'
            : undefined
    requireThat(action && (!['platform.approve', 'platform.edit'].includes(action) || p.admin), 'FORBIDDEN')
    requireThat((!identity || identity === p.actor) && p.actions.includes(action), 'FORBIDDEN')
    return {
      ...this.deployment.bindRequest(c.tenant, c.team, p.actor),
      accept: (result: unknown) => {
        if (!c.controller || path !== '/api/v1/conversations/submit') return
        const { jobId } = z.object({ jobId: code }).parse(result)
        requireThat(this.local(p.session), 'FORBIDDEN')
        this.db
          .prepare('INSERT OR IGNORE INTO agent_origin VALUES(?,?,?,?,?,?)')
          .run(jobId, c.tenant, c.team, p.actor, p.session, now())
      },
    }
  }
  session(req: Request) {
    return hash(getCookie(req.cookie, 'mira_session'))
  }
  local(session: string) {
    return this.db
      .prepare(
        'SELECT * FROM web_session WHERE session=? AND tenant=? AND revision=? AND revoked IS NULL AND expires>?',
      )
      .get(session, this.cfg.tenant, this.cfg.revision, now()) as unknown as User | undefined
  }
  async current(session: string) {
    const row = this.local(session)
    requireThat(row, 'UNAUTHENTICATED')
    try {
      const p = await this.access(row)
      requireThat(this.local(session), 'UNAUTHENTICATED')
      if (p.access_revision > row.access_revision)
        this.db
          .prepare('UPDATE web_session SET access_revision=? WHERE session=? AND access_revision<?')
          .run(p.access_revision, session, p.access_revision)
      return p
    } catch (e) {
      if (e instanceof Failure && e.code === 'FORBIDDEN') this.revoke(session)
      throw e
    }
  }
  private revoke(session: string) {
    this.db
      .prepare('UPDATE web_session SET revoked=? WHERE session=? AND revoked IS NULL')
      .run(now(), session)
  }
  async logout(req: Request) {
    const session = this.session(req),
      user = this.local(session)
    this.revoke(session)
    let ended = false
    if (user)
      try {
        await this.iam('logout', user)
        ended = true
      } catch {
        /* local logout always wins */
      }
    return {
      payload: { ok: true, upstream: ended, global: false },
      cookie: this.cookie('mira_session', '', 0),
    }
  }
  async backchannel(input: string) {
    const form = new URLSearchParams(input)
    requireThat(form.getAll('logout_token').length === 1)
    const signed = form.get('logout_token')!
    const token = await this.verify(signed)
    const eventType = 'http://schemas.openid.net/event/backchannel-logout'
    const events = z.object({ [eventType]: z.record(z.string(), z.unknown()) }).safeParse(token.events)
    requireThat(
      typeof token.sid === 'string' &&
        token.sid.length > 0 &&
        !!token.jti &&
        events.success &&
        !Object.hasOwn(token, 'nonce'),
      'FORBIDDEN',
    )
    const event = code.parse(token.jti),
      sub = code.parse(token.sub),
      sid = token.sid
    this.transaction(() => {
      const source = 'logout:' + this.cfg.issuer + ':' + this.cfg.clientId
      const prior = this.db
        .prepare('SELECT digest FROM authority_event WHERE source=? AND id=?')
        .get(source, event)
      if (prior) {
        requireThat(prior.digest === hash(signed), 'SUBMISSION_CONFLICT')
        return
      }
      this.db.prepare('INSERT INTO authority_event VALUES(?,?,?,?)').run(source, event, hash(signed), now())
      this.db
        .prepare('UPDATE web_session SET revoked=? WHERE tenant=? AND revision=? AND subject=? AND sid=?')
        .run(now(), this.cfg.tenant, this.cfg.revision, sub, sid)
    })
    return { payload: { ok: true } }
  }
}
