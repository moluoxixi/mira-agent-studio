import { decodeJwt } from 'jose'
import { randomBytes } from 'node:crypto'
import {
  Database,
  Failure,
  bool,
  hash,
  id,
  only,
  parseObject,
  requiredColumn,
  stable,
  string,
  type Actor,
  type Json,
} from '../core/public.ts'
import { cookie, sessionCookie, type AccessPolicy } from './access.ts'
import { receive } from './authority.ts'
import { readBytes } from './delivery.ts'
import { Issuer, allow } from './issuer.ts'
import type { Spaces } from './spaces.ts'
import { AccessStore } from './store.generated.ts'

function sessionName(issuer: Issuer) {
  return issuer.origin.startsWith('https:') ? '__Host-mira' : 'mira_db03'
}
function set(headers: Headers, issuer: Issuer, name: string, value: string, ttl: number) {
  headers.append(
    'Set-Cookie',
    name +
      '=' +
      value +
      '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' +
      ttl +
      (issuer.origin.startsWith('https:') ? '; Secure' : ''),
  )
}
function decode(query: string) {
  if (query.length > 16384) throw Failure.invalid()
  const params = new Map<string, string>()
  const value = (encoded: string) => decodeURIComponent(encoded.replaceAll('+', ' '))
  try {
    for (const field of query.split('&')) {
      const split = field.indexOf('=')
      if (split < 0) throw Failure.invalid()
      const key = value(field.slice(0, split))
      if (params.has(key)) throw Failure.invalid()
      params.set(key, value(field.slice(split + 1)))
    }
  } catch {
    throw Failure.invalid()
  }
  return params
}
function token() {
  return randomBytes(32).toString('base64url')
}

export class Identity {
  readonly #accessStore: AccessStore
  private readonly providers = new Map<string, Issuer>()
  private readonly db: Database
  private readonly access: AccessPolicy
  private readonly spaces: Spaces
  constructor(db: Database, access: AccessPolicy, spaces: Spaces) {
    this.#accessStore = new AccessStore(db)
    this.db = db
    this.access = access
    this.spaces = spaces
    for (const company of db.config.tenants) {
      if (company.oidc !== undefined)
        this.providers.set(id(company, 'tenant'), new Issuer(db.config, company))
    }
  }
  private provider(tenant: string) {
    const found = this.providers.get(tenant)
    if (!found) throw Failure.unavailable()
    return found
  }
  async handle(request: Request, input?: Json): Promise<Response | undefined> {
    const url = new URL(request.url)
    const path = url.pathname
    if (request.method === 'GET' && path === '/api/oidc/callback') {
      const html = (request.headers.get('accept') ?? '')
        .split(',')
        .some((type) => type.split(';', 1)[0].trim().toLowerCase() === 'text/html')
      const headers = new Headers({ 'referrer-policy': 'no-referrer' })
      try {
        return await this.callback(request, url.search.slice(1), headers, html)
      } catch (error) {
        if (!html || !(error instanceof Failure)) throw error
        headers.set('location', '/#login-failed')
        return new Response(null, { status: 303, headers })
      }
    }
    if (
      this.db.enabled('sp1') &&
      ((request.method === 'GET' && path.startsWith('/api/enterprise/space-events/')) ||
        (request.method === 'POST' &&
          ['/api/enterprise/space-events', '/api/v1/directory/events'].includes(path)))
    )
      return this.spaces.directoryRequest(request, await this.access.delivery(request, 'space'))
    if (request.method !== 'POST') return undefined
    if (path === '/api/enterprise/events') {
      const proof = await this.access.delivery(request, 'identity')
      return Response.json(receive(this.db, this.access, proof))
    }
    const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    if (path === '/api/backchannel/logout') {
      if (type !== 'application/x-www-form-urlencoded') throw Failure.invalid()
      return Response.json(await this.backchannel((await readBytes(request.body, 16384)).toString('utf8')))
    }
    if (path !== '/api/oidc' && path !== '/api/logout') return undefined
    if (type !== 'application/json') throw Failure.invalid()
    const data = input ?? parseObject(await readBytes(request.body, 8388608))
    return path === '/api/oidc' ? this.begin(request, data) : this.logout(request, data)
  }
  tenantChoice(actor: Actor, action: string) {
    if (!action.startsWith('tenant.switch.') || actor.node || actor.sessionId.startsWith('w-')) return false
    const target = action.slice('tenant.switch.'.length)
    const from = this.providers.get(actor.tenant),
      to = this.providers.get(target)
    if (!from || !to || actor.tenant === target || from.origin !== to.origin) return false
    const binding = this.#accessStore.identityBinding({ tenantId: target })
    return binding?.gap === 0 && binding.binding_id === to.binding
  }

  private loginTenants(request: Request) {
    const origin = request.headers.get('origin')
    return [...this.providers].filter(([, issuer]) => issuer.origin === origin)
  }

  loginHint(request: Request) {
    const count = this.loginTenants(request).length
    return count ? count > 1 : undefined
  }

  private async begin(request: Request, input: Json) {
    const available = this.loginTenants(request)
    const requiresTenant = available.length > 1
    if (Object.hasOwn(input, 'discover')) {
      only(input, 'discover')
      if (!bool(input, 'discover')) throw Failure.invalid()
      allow(available.length > 0)
      return Response.json({ requiresTenant })
    }
    if (Object.hasOwn(input, 'requiresTenant')) {
      only(input, 'tenant', 'returnTo', 'requiresTenant')
      const expected = bool(input, 'requiresTenant')
      if (expected !== Object.hasOwn(input, 'tenant')) throw Failure.invalid()
      allow(available.length > 0)
      if (expected !== requiresTenant) throw new Failure(409, 'LOGIN_SCOPE_CHANGED')
    } else only(input, 'tenant', 'returnTo', 'switch')
    const tenant = Object.hasOwn(input, 'tenant')
      ? id(input, 'tenant')
      : available.length === 1
        ? available[0][0]
        : ''
    let switching: Actor | undefined
    const action = 'tenant.switch.' + tenant
    const source = Object.hasOwn(input, 'switch')
      ? sessionCookie(request.headers, this.access.rehearsal())
      : null
    if (Object.hasOwn(input, 'switch')) {
      await this.refresh(request)
      switching = this.db.transaction(() => this.access.authenticate(request.headers))
      if (!bool(input, 'switch') || !Object.hasOwn(input, 'tenant')) throw Failure.invalid()
      allow(source && this.tenantChoice(switching, action))
      this.access.require(switching, action)
    }
    const issuer = this.provider(tenant)
    allow(request.headers.get('origin') === issuer.origin)
    const returnTo = Object.hasOwn(input, 'returnTo') ? id(input, 'returnTo') : 'home'
    if (!['home', 'chat', 'tasks', 'knowledge', 'gateway', 'business'].includes(returnTo))
      throw Failure.invalid()
    const state = token(),
      browser = token(),
      nonce = token(),
      verifier = token()
    const url = await issuer.authorize(state, nonce, Buffer.from(hash(verifier), 'hex').toString('base64url'))
    const { db, access } = this
    db.transaction(() => {
      const now = Date.now()
      const binding = this.#accessStore.identityBinding({ tenantId: tenant })
      allow(binding && binding.gap === 0 && binding.binding_id === issuer.binding)
      if (switching && source) {
        access.require(switching, action)
        allow(
          this.#accessStore.identityLogout({
            revokedMs: now,
            tenantId: switching.tenant,
            tokenHash: hash(source),
          }) === 1,
        )
      }
      this.#accessStore.identitySweepContent({ tenantId: tenant, expiresMs: now })
      this.#accessStore.identitySweep({ tenantId: tenant, expiresMs: now })
      this.#accessStore.identityPurge({ tenantId: tenant })
      const content = access.store(tenant, 'oidc.attempt', { verifier, returnTo })
      this.#accessStore.identityOpen({
        tenantId: tenant,
        bindingId: issuer.binding,
        stateHash: hash(state),
        browserHash: hash(browser),
        nonceHash: hash(nonce),
        contentId: content,
        expiresMs: now + 300000,
      })
    })
    const headers = new Headers()
    if (switching) set(headers, issuer, sessionName(issuer), '', 0)
    set(headers, issuer, 'mira_attempt_' + hash(state), browser, 300)
    return Response.json({ url }, { headers })
  }
  private async callback(request: Request, query: string, headers: Headers, html: boolean) {
    const { db, access } = this
    const params = decode(query)
    const state = params.get('state') ?? ''
    allow(/^[A-Za-z0-9_-]{43}$/.test(state))
    const key = hash(state)
    const browser = cookie(request.headers, 'mira_attempt_' + key)
    allow(browser)
    const attempt = db.transaction(() => {
      const now = Date.now()
      const row = this.#accessStore.identityAttempt({
        stateHash: key,
        browserHash: hash(browser),
        expiresMs: now,
      })
      allow(row)
      const tenant = row.tenant_id
      allow(
        row.binding_id === this.provider(tenant).binding &&
          this.#accessStore.identityClaim({
            claimedMs: now,
            tenantId: tenant,
            stateHash: key,
            expiresMs: now,
          }) === 1,
      )
      const ref = row.content_id
      const data = access.load(tenant, 'oidc.attempt', ref)
      this.#accessStore.identityClearClaim({ tenantId: tenant, stateHash: key })
      this.#accessStore.identityErase({ tenantId: tenant, contentId: ref })
      return {
        tenant,
        nonce: row.nonce_hash,
        destination: id(data, 'returnTo'),
        verifier: string(data, 'verifier'),
      }
    })
    const { tenant } = attempt
    const issuer = this.provider(tenant)
    set(headers, issuer, 'mira_attempt_' + key, '', 0)
    const code = params.get('code')
    allow((params.get('iss') ?? issuer.issuer) === issuer.issuer)
    if (html && !params.has('code') && params.get('error') === 'access_denied') {
      headers.set('location', '/#login-denied')
      return new Response(null, { status: 303, headers })
    }
    allow(code && code.trim() && !params.has('error'))
    const { sub, sid } = await issuer.redeem(code, attempt.verifier, attempt.nonce)
    const before = db.transaction(() =>
      this.#accessStore.identitySubject({ tenantId: tenant, issuerKey: issuer.issuer, subjectKey: sub }),
    )
    allow(before && before.active === 1)
    const rights = await issuer.rights(sub, sid, 0)
    const value = token(),
      old = sessionCookie(request.headers, access.rehearsal())
    db.transaction(() => {
      db.requireRecovery()
      const now = Date.now()
      const member = this.#accessStore.identitySubject({
        tenantId: tenant,
        issuerKey: issuer.issuer,
        subjectKey: sub,
      })
      const binding = this.#accessStore.identityBinding({ tenantId: tenant })
      allow(
        member &&
          member.active === 1 &&
          stable(member) === stable(before) &&
          this.#accessStore.accessCurrent({ tenantId: tenant, memberId: member.member_id }) &&
          binding &&
          binding.gap === 0 &&
          binding.binding_id === issuer.binding &&
          rights.until > now,
      )
      if (old !== null) {
        const previous = this.#accessStore.identitySession({ tokenHash: hash(old), expiresMs: now })
        if (previous) {
          const prior = previous.tenant_id
          allow(this.provider(prior).origin === issuer.origin)
          this.#accessStore.identityLogout({ revokedMs: now, tenantId: prior, tokenHash: hash(old) })
        }
      }
      const content = access.store(tenant, 'oidc.sid', { sid })
      this.#accessStore.identityLogin({
        tenantId: tenant,
        memberId: member.member_id,
        sessionId: Database.id(),
        bindingId: issuer.binding,
        identityEpoch: member.identity_epoch,
        tokenHash: hash(value),
        sidHash: hash(sid),
        expiresMs: now + 28800000,
        sidRef: content,
        granted: rights.grants,
        rightsUntil: rights.until,
        rightsRev: rights.revision,
      })
    })
    set(headers, issuer, sessionName(issuer), value, 28800)
    headers.set('Location', '/#' + attempt.destination)
    return new Response(null, { status: 303, headers })
  }
  async refresh(request: Request) {
    const token = sessionCookie(request.headers, this.access.rehearsal())
    if (token === null) return
    await this.refreshSession(() => {
      const row = this.#accessStore.identitySession({ tokenHash: hash(token), expiresMs: Date.now() })
      if (!row) throw Failure.unauthorized()
      const tenant = row.tenant_id
      if (request.method === 'POST') allow(this.provider(tenant).origin === request.headers.get('origin'))
      return {
        tenant,
        actor: row.member_id,
        space: null,
        sessionId: row.session_id,
        identityEpoch: row.identity_epoch,
        node: false,
      }
    })
  }
  private live(actor: Actor, issuer: Issuer) {
    const row = this.#accessStore.identityPrincipal({
      tenantId: actor.tenant,
      memberId: actor.actor,
      sessionId: actor.sessionId,
      identityEpoch: actor.identityEpoch,
      expiresMs: Date.now(),
    })
    if (!row || issuer.binding !== row.binding_id) throw Failure.unauthorized()
    const sid = string(this.access.load(actor.tenant, 'oidc.sid', requiredColumn(row.sid_ref)), 'sid')
    if (hash(sid) !== row.sid_hash) throw Failure.unauthorized()
    return { row, sid }
  }
  refreshPrincipal(actor: Actor) {
    return this.refreshSession(() => actor)
  }
  private async refreshSession(resolve: () => Actor) {
    const { db } = this
    if (db.inTransaction()) throw Failure.forbidden()
    const { actor, issuer, before } = db.transaction(() => {
      const actor = resolve()
      if (actor.node) throw Failure.forbidden()
      const issuer = this.provider(actor.tenant)
      return { actor, issuer, before: this.live(actor, issuer) }
    })
    const grant = await issuer.rights(before.row.subject_key, before.sid, before.row.rights_rev)
    db.transaction(() => {
      const { row, sid } = this.live(actor, issuer)
      const now = Date.now()
      if (
        before.row.subject_key !== row.subject_key ||
        before.sid !== sid ||
        grant.until <= now ||
        row.expires_ms <= now ||
        row.rights_rev > grant.revision
      )
        throw Failure.unauthorized()
      if (
        row.rights_rev === grant.revision &&
        row.rights_until === grant.until &&
        row.granted === grant.grants
      )
        return
      if (
        this.#accessStore.identityRefresh({
          granted: grant.grants,
          rightsUntil: grant.until,
          rightsRev: grant.revision,
          tenantId: actor.tenant,
          sessionId: actor.sessionId,
          previousRightsRev: grant.revision,
          expiresMs: now,
        }) !== 1
      )
        throw Failure.unauthorized()
    })
  }
  assignment(tenant: string, space: string, assignment: string) {
    return this.provider(tenant).assignment(space, assignment)
  }
  private async logout(request: Request, input: Json) {
    only(input, 'enterprise')
    const enterprise = Object.hasOwn(input, 'enterprise') && bool(input, 'enterprise')
    const value = sessionCookie(request.headers, this.access.rehearsal())
    const done = { local: true, enterprise: false }
    if (value === null) return Response.json(done)
    const key = hash(value)
    const { db } = this
    const row = db.deny(() => {
      const now = Date.now()
      const current = this.#accessStore.identitySession({ tokenHash: key, expiresMs: now })
      if (!current) return null
      const tenant = current.tenant_id
      allow(this.provider(tenant).origin === request.headers.get('origin'))
      this.#accessStore.identityLogout({ revokedMs: now, tenantId: tenant, tokenHash: key })
      return current
    })
    if (!row) {
      const known = [...this.providers.values()].find(
        (issuer) => issuer.origin === request.headers.get('origin'),
      )
      if (!known) throw Failure.forbidden()
      const headers = new Headers()
      set(headers, known, sessionName(known), '', 0)
      return Response.json(done, { headers })
    }
    const tenant = row.tenant_id
    const issuer = this.provider(tenant)
    const headers = new Headers()
    set(headers, issuer, sessionName(issuer), '', 0)
    if (enterprise) {
      try {
        const sid = string(this.access.load(tenant, 'oidc.sid', requiredColumn(row.sid_ref)), 'sid')
        const endSessionUrl = await issuer.logout(row.subject_key, sid)
        return Response.json(
          { local: true, enterprise, scope: 'application_device', endSessionUrl },
          { headers },
        )
      } catch (error) {
        if (!(error instanceof Failure)) throw error
        return Response.json({ code: error.code }, { status: error.status, headers })
      }
    }
    return Response.json({ local: true, enterprise }, { headers })
  }
  private async backchannel(body: string) {
    const params = decode(body)
    const raw = params.get('logout_token')
    if (!raw || params.size !== 1) throw Failure.invalid()
    let claims
    try {
      claims = decodeJwt(raw)
    } catch {
      throw Failure.forbidden()
    }
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    const providers = [...this.providers.values()].filter(
      (p) => p.issuer === claims.iss && audience.length === 1 && audience[0] === p.client,
    )
    allow(providers.length === 1)
    const issuer = providers[0],
      tenant = issuer.tenant
    const jwt = await issuer.backchannel(raw)
    const { db } = this
    return db.deny(() => {
      const subject = this.#accessStore.identitySubject({
        tenantId: tenant,
        issuerKey: issuer.issuer,
        subjectKey: jwt.sub,
      })
      allow(subject)
      const old = this.#accessStore.identityPrevious({ tenantId: tenant, source: 'logout', eventId: jwt.jti })
      if (old) allow(hash(raw) === old.digest)
      else {
        const member = subject.member_id
        this.#accessStore.identityDevice({
          revokedMs: Date.now(),
          tenantId: tenant,
          bindingId: issuer.binding,
          memberId: member,
          sidHash: hash(jwt.sid),
        })
        const revision = this.#accessStore.identityRevision({
          tenantId: tenant,
          source: 'logout',
          memberId: member,
        })
        allow(revision)
        this.#accessStore.identityReceive({
          tenantId: tenant,
          memberId: member,
          source: 'logout',
          revision: revision.rev + 1,
          eventId: jwt.jti,
          digest: hash(raw),
          sequence: null,
        })
      }
      return { ended: true }
    })
  }
}
