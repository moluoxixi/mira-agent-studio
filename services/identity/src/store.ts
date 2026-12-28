import { installDirectory, installIdentity } from './schema.ts'
import { identityQueries } from './repository.generated.ts'
import type { Connection } from '../../shared/src/repository.ts'
import { applicationAction, directory, entitlements } from './entitlements.ts'
import { join } from 'node:path'
import { generateKeyPairSync, scrypt, timingSafeEqual } from 'node:crypto'
import type { Adapter, AdapterPayload } from 'oidc-provider'
import { errors } from 'oidc-provider'
import { z } from 'zod'
import {
  FencedDatabase,
  ensure,
  seal,
  open,
  id,
  baseUrl,
  key,
  secret,
  seconds,
  sha,
  url,
} from '../../shared/src/authority.ts'

const client = z
  .strictObject({
    id,
    name: z.string().min(1).max(70),
    redirect: url.optional(),
    secret: z
      .string()
      .regex(/^[A-Za-z0-9_-]{32,120}$/)
      .optional(),
    resource: url.optional(),
    dpopJkt: key.optional(),
    machine: z.boolean().optional(),
    refresh: z.boolean().optional(),
    inspect: z.array(url).optional(),
    scopes: z.array(z.string().regex(/^[a-z_.:-]+$/)),
    actionCatalog: z.array(applicationAction).optional(),
    logout: url.optional(),
    events: url.optional(),
  })
  .refine(
    (c) =>
      !c.actionCatalog ||
      !!(c.redirect && !c.resource && new Set(c.actionCatalog).size === c.actionCatalog.length),
  )
  .refine((c) => !c.dpopJkt || (c.secret && c.resource && c.redirect && !c.machine && !c.refresh))
  .refine((c) =>
    c.machine
      ? !!(c.secret && c.resource && !c.redirect && !c.refresh)
      : !!(c.redirect || (c.inspect?.length && c.secret)) && (!c.inspect?.length || !!c.secret),
  )
  .refine((c) => (c.resource ? !c.scopes.includes('openid') : c.scopes.every((s) => s === 'openid')))
const custody = z
  .strictObject({
    id,
    allowWriteReuse: z.boolean().default(false),
    adapter: z.enum(['existing', 'enterprise', 'exchange']),
    subject: id,
    application: id,
    client: id,
    resource: url,
    scope: z.string(),
    mode: z.enum(['portal', 'user', 'delegated', 'position']),
    chain: id,
    duty: z
      .strictObject({
        team: id,
        position: id,
        sku: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/),
        until: z.int().positive(),
        parent: id.optional(),
      })
      .optional(),
  })
  .refine((c) => {
    const d = c.duty
    if (!d) return c.mode !== 'position' && c.mode !== 'delegated'
    return (
      c.adapter === 'enterprise' &&
      !c.allowWriteReuse &&
      c.scope === 'stock.read' &&
      c.chain === sha(JSON.stringify([d.team, c.id])) &&
      (c.mode === 'position'
        ? c.subject === d.position && !d.parent
        : c.mode === 'delegated' && c.subject !== d.position && !!d.parent)
    )
  })
export const settings = z
  .strictObject({
    folder: z.string(),
    guard: z.string(),
    issuer: baseUrl,
    key,
    cookie: key,
    tenant: id,
    directory: directory.optional(),
    subjects: z.array(z.strictObject({ sub: id, actor: id })).optional(),
    custody: z.array(custody).default([]),
    federation: z
      .strictObject({
        issuer: baseUrl,
        client: id,
        secret: key,
        mappings: z.array(z.strictObject({ sub: id, account: id, revision: z.int().positive() })).min(1),
      })
      .optional(),
    clients: z.array(client).min(1),
    events: z
      .array(
        z.strictObject({
          client: id,
          target: url,
          key,
          all: z.boolean().default(false),
          authorityEpoch: z.int().positive().optional(),
        }),
      )
      .default([]),
  })
  .refine((c) => {
    const f = c.federation
    return (
      !f ||
      (f.issuer !== c.issuer &&
        !c.custody.length &&
        new Set(f.mappings.map((m) => m.sub)).size === f.mappings.length &&
        new Set(f.mappings.map((m) => m.account)).size === f.mappings.length)
    )
  })
  .refine(
    (c) =>
      (!c.subjects || new Set(c.subjects.map((x) => x.sub)).size === c.subjects.length) &&
      new Set(c.clients.map((x) => x.id)).size === c.clients.length &&
      new Set(c.events.map((x) => x.client)).size === c.events.length &&
      c.events.every((e) => {
        const app = c.clients.find((a) => a.id === e.client)
        if (!app || !e.authorityEpoch) return !!app
        return (
          !e.all &&
          !!app.redirect &&
          !!app.secret &&
          app.scopes.includes('openid') &&
          e.target === new URL(app.redirect).origin + '/api/enterprise/events' &&
          e.key !== c.key &&
          e.key !== c.cookie &&
          !c.clients.some((a) => a.secret === e.key) &&
          !c.events.some((other) => other !== e && other.key === e.key)
        )
      }),
  )
  .refine(
    (c) =>
      new Set(c.custody.map((x) => x.id)).size === c.custody.length &&
      c.custody.every(
        (g) =>
          c.clients.some(
            (x) =>
              x.id === g.client &&
              !x.dpopJkt &&
              x.secret &&
              x.resource === g.resource &&
              x.scopes.includes(g.scope),
          ) &&
          c.clients.some(
            (x) =>
              x.id === g.application && (!g.duty || (x.secret && x.redirect && x.scopes.includes('openid'))),
          ) &&
          (!g.duty ||
            (!c.subjects?.some((s) => (s.sub === g.subject || s.actor === g.subject) && s.actor !== s.sub) &&
              (g.mode === 'position' ||
                (!c.custody.some((p) => p.duty?.position === g.subject) &&
                  c.custody.some(
                    (p) =>
                      p.id === g.duty?.parent &&
                      p.mode === 'position' &&
                      p.duty &&
                      p.application === g.application &&
                      p.resource === g.resource &&
                      p.client === g.client &&
                      p.duty.team === g.duty?.team &&
                      p.duty.sku === g.duty?.sku &&
                      p.subject === g.duty.position,
                  ))))),
      ),
  )
export type Config = z.infer<typeof settings>
export type App = Config['clients'][number]
// A deployment may temporarily omit a delegated rule. Its approval still
// belongs to one specific parent grant, even across a configuration change.
export function custodyDefinition(c: Config['custody'][number], parentFamily?: string) {
  ensure(!!c.duty?.parent === !!parentFamily, 403, 'assignment_required')
  return sha(JSON.stringify(parentFamily ? [c, parentFamily] : c))
}
export const user = z.strictObject({
  id,
  name: z.string().min(1).max(80),
  password: z.string().min(14).max(256),
  clients: z.array(id),
  actions: z.array(z.string().regex(/^[A-Za-z0-9._:-]+$/)),
  active: z.boolean().default(true),
})
export type User = Omit<z.infer<typeof user>, 'password'> & { hash: string; revision: number }
const derive = (password: string, salt: string) =>
  new Promise<Buffer>((ok, no) =>
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }, (e, b) =>
      e ? no(e) : ok(b),
    ),
  )
export async function passwordHash(input: string) {
  const salt = secret()
  return salt + '.' + (await derive(input, salt)).toString('base64url')
}
export async function passwordMatches(password: string, hash: string) {
  const [salt, expected] = hash.split('.')
  return timingSafeEqual(await derive(password, salt), Buffer.from(expected, 'base64url'))
}
// Native OAuth sessions, one-use codes, grants and refresh families stay in
// the encrypted provider adapter. The enterprise directory owns only access.
function createDirectory(db: Connection, cfg: Config) {
  installDirectory(db)
  identityQueries(db).addIamOrg({ org: cfg.tenant })
  identityQueries(db).addIamSource({
    org: cfg.tenant,
    source: 'directory',
    issuer: cfg.federation?.issuer ?? cfg.issuer,
    purpose: cfg.federation ? 'federated' : 'local',
    definition: sha(JSON.stringify(cfg.directory ?? null)),
  })
}

function accessLists(row: { clients: string; actions: string }): Pick<User, 'clients' | 'actions'> {
  return { clients: JSON.parse(row.clients), actions: JSON.parse(row.actions) }
}

export class Directory extends FencedDatabase {
  readonly cfg: Config
  constructor(cfg: Config, create = false) {
    super(join(cfg.folder, 'authority.sqlite'), cfg.guard, create)
    this.cfg = cfg
    // Removing an assignment must never turn a service position into a
    // password-login account. Reserve the position identities at installation.
    const positions = [...new Set(cfg.custody.flatMap((c) => (c.duty ? [c.duty.position] : [])))].sort()
    const registration = (app: App) => {
      // Keep pending deliveries bound to the original protocol and authority epoch.
      const authorityEpoch = cfg.events.find((e) => e.client === app.id)?.authorityEpoch
      const bound = authorityEpoch ? { ...app, authorityEpoch } : app
      return sha(
        JSON.stringify([
          bound,
          cfg.issuer,
          cfg.tenant,
          cfg.subjects,
          cfg.federation,
          positions,
          cfg.directory,
        ]),
      )
    }
    if (create)
      this.write(() => {
        installIdentity(this.db)
        for (const c of cfg.clients)
          identityQueries(this.db).addRegistrations({ client: c.id, definition: registration(c) })
        createDirectory(this.db, cfg)
        this.newKey()
      })
    const registered = identityQueries(this.db).hasRegistrationsByClientDefinition
    if (cfg.clients.some((c) => !registered({ client: c.id, definition: registration(c) }))) {
      this.db.close()
      ensure(false, 503, 'registration_mismatch')
    }
  }
  newKey() {
    identityQueries(this.db).removeSigningByState({ endAt: seconds() })
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const key = { ...privateKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: secret() }
    identityQueries(this.db).updateSigningStateEndAtByState({ endAt: seconds() + 300 })
    identityQueries(this.db).addSigning({ kid: key.kid, key: seal(this.cfg.key, key.kid, key) })
  }
  keys() {
    return identityQueries(this.db)
      .listSigningKidKeyByState({ endAt: seconds() })
      .map((row) => open<Record<string, string>>(this.cfg.key, String(row.kid), row.key))
  }
  get(subject: string): User | undefined {
    const row = identityQueries(this.db).getPeopleById({ id: subject })
    if (!row) return
    return { ...row, active: row.active === 1, ...accessLists(row) }
  }
  people(after: string) {
    const limit = 20
    const rows = identityQueries(this.db).listPeoplePage({ after, limit: limit + 1 })
    const items = rows
      .slice(0, limit)
      .map((row) => ({ ...row, active: row.active === 1, ...accessLists(row) }))
    return { items, next: rows.length > limit ? rows[limit - 1].id : undefined }
  }
  enabled(client: string) {
    return !!identityQueries(this.db).hasRegistrationsByOrgClientEnabled({ org: this.cfg.tenant, client })
  }
  admitted(account: string, client: string) {
    const person = this.get(account)
    if (!person?.active || !person.clients.includes(client) || !this.enabled(client)) return
    const grant = entitlements(this.db, this.cfg.tenant, client, account)
    return { ...person, actions: grant.allow, deny: grant.deny, expiresAt: grant.expiresAt }
  }
  scopeAllowed(subject: string, client: string, scope: string) {
    const app = this.cfg.clients.find((item) => item.id === client)
    const p = this.admitted(subject, client)
    if (!app?.resource || !p) return false
    // Legacy MCP consent is resource-specific. Explicit directories always
    // require the exact application action, including for mcp.read/write.
    return scope
      .split(' ')
      .every(
        (action) =>
          app.scopes.includes(action) &&
          ((!this.cfg.directory && ['mcp.read', 'mcp.write'].includes(action)) || p.actions.includes(action)),
      )
  }
  isCurrent(subject: string, client: string, sid: string) {
    const sessions = identityQueries(this.db).listSessionsLocatorDataByKindAccount({
      account: subject,
      expiry: seconds(),
    })
    return sessions.some(
      (row) =>
        open<AdapterPayload>(this.cfg.key, 'Session:' + row.locator, row.data).authorizations?.[client]
          ?.sid === sid,
    )
  }
  use(id: string, expiry: number) {
    return this.write(() => {
      identityQueries(this.db).removeUsed({ expiry: seconds() })
      return !!identityQueries(this.db).addUsed({ id: sha(id), expiry }).changes
    })
  }
  // The provider encrypts no app data itself. Both handles and serialized
  // grants must stay within its own storage, including the adapter's jti.
  adapter(kind: string, upstreamLive: (cfg: Config, account: string) => Promise<boolean>): Adapter {
    const db = this.db
    const find = (index: 'locator' | 'uid', id: string) => {
      this.check()
      const row =
        index === 'locator'
          ? identityQueries(db).getSessionsByKindLocator({ kind, locator: sha(id), expiry: seconds() })
          : identityQueries(db).getSessionsByKindUid({ kind, uid: sha(id), expiry: seconds() })
      if (!row) return
      const value = open<AdapterPayload>(this.cfg.key, kind + ':' + row.locator, row.data)
      if (value.accountId && !this.get(value.accountId)?.active) return
      if (
        value.clientId &&
        (!this.enabled(value.clientId) ||
          (value.accountId && !this.admitted(value.accountId, value.clientId)))
      )
        return
      if (
        value.accountId &&
        value.clientId &&
        typeof value.scope === 'string' &&
        ['AccessToken', 'AuthorizationCode', 'RefreshToken'].includes(kind) &&
        this.cfg.clients.some((c) => c.id === value.clientId && c.resource) &&
        !this.scopeAllowed(value.accountId, value.clientId, value.scope)
      )
        return
      if (kind === 'AccessToken' && value.extra?.custody_id) {
        const c = this.cfg.custody.find((x) => x.id === value.extra?.custody_id)
        if (!c || !value.grantId || this.custodyRow(c)?.family !== sha(value.grantId)) return
      }
      if (row.consumed) value.consumed = row.consumed
      return value
    }
    const live = async (index: 'locator' | 'uid', id: string) => {
      const initial = find(index, id)
      if (!initial?.accountId || !this.cfg.federation) return initial
      if (!(await upstreamLive(this.cfg, initial.accountId))) return
      const current = find(index, id)
      return current?.accountId === initial.accountId ? current : undefined
    }
    return {
      find: (id) => live('locator', id),
      findByUid: (id) => live('uid', id),
      findByUserCode: async () => undefined,
      upsert: async (id, p, ttl) => {
        if (this.cfg.federation && p.accountId && !(await upstreamLive(this.cfg, p.accountId)))
          throw new errors.InvalidGrant()
        return this.write(() => {
          const locator = sha(id)
          const family = p.grantId ? sha(p.grantId) : kind === 'Grant' ? locator : null
          const sid = p.sid ? sha(p.sid) : null
          const device = p.sessionUid ? sha(p.sessionUid) : null
          if (
            (p.accountId && !this.get(p.accountId)?.active) ||
            (p.clientId && !this.enabled(p.clientId)) ||
            identityQueries(db).hasInvalidatedByDimension({ dimension: family, sid, device })
          )
            throw new errors.InvalidGrant()
          identityQueries(db).saveSessions({
            kind,
            locator,
            uid: p.uid ? sha(p.uid) : null,
            account: p.accountId ?? null,
            client: p.clientId ?? null,
            family,
            device,
            sid,
            expiry: seconds() + (ttl ?? 3600),
            data: seal(this.cfg.key, kind + ':' + locator, p),
          })
          identityQueries(db).removeSessions({ expiry: seconds() })
        })
      },
      consume: async (id) =>
        this.write(() => {
          if (
            !identityQueries(db).updateSessionsConsumedByKindLocatorConsumed({
              consumed: seconds(),
              kind,
              locator: sha(id),
              expiry: seconds(),
            }).changes
          )
            throw new errors.InvalidGrant()
        }),
      destroy: async (id) =>
        this.write(() => {
          identityQueries(db).removeSessionsByKindLocator({ kind, locator: sha(id) })
        }),
      revokeByGrantId: async (id) =>
        this.write(() => {
          identityQueries(db).addInvalidated({ dimension: sha(id), at: seconds() })
          identityQueries(db).removeSessionsByFamily({ family: sha(id) })
        }),
    }
  }
  isPosition(subject: string) {
    return this.cfg.custody.some((c) => c.duty?.position === subject)
  }
  // All inspection paths (including the warehouse) see the same current
  // family. A renewed parent must never reactivate a previous delegation.
  custodyRow(
    c: Config['custody'][number],
  ): { family: string; expires: number; material: Uint8Array } | undefined {
    const d = c.duty
    let parentFamily: string | undefined
    if (d) {
      if (
        d.until <= seconds() + 5 ||
        !this.admitted(c.subject, c.application) ||
        !this.admitted(c.subject, c.client)?.actions.includes(c.scope)
      )
        return
      if (d.parent) {
        const parent = this.cfg.custody.find((x) => x.id === d.parent && x.mode === 'position')
        parentFamily = parent && this.custodyRow(parent)?.family
        if (!parentFamily) return
      }
    }
    return identityQueries(this.db).getCustodyByIdDefinition({
      id: c.id,
      definition: custodyDefinition(c, parentFamily),
      expires: seconds() + 5,
    })
  }
  clearConsent(id: string) {
    for (const child of this.cfg.custody.filter((c) => c.duty?.parent === id)) this.clearConsent(child.id)
    const prior = identityQueries(this.db).removeCustodyById({ id })
    if (prior) {
      identityQueries(this.db).addInvalidated({ dimension: prior.family, at: seconds() })
      identityQueries(this.db).removeSessionsByFamily({ family: prior.family })
    }
  }
  invalidate(subject: string, client?: string, sid?: string) {
    for (const c of this.cfg.custody.filter(
      (c) => c.subject === subject && !sid && (!client || client === c.application || client === c.client),
    )) {
      this.clearConsent(c.id)
    }
    const filter = { subject, client: client || null, sid: sid ? sha(sid) : null }
    for (const row of identityQueries(this.db).listSessionsFamilyByAccountClientSid({
      account: filter.subject,
      client: filter.client,
      sid: filter.sid,
    })) {
      if (row.family) identityQueries(this.db).addInvalidated({ dimension: row.family, at: seconds() })
    }
    identityQueries(this.db).removeSessionsByAccountClientSid({
      account: filter.subject,
      client: filter.client,
      sid: filter.sid,
    })
    if (!client) return
    for (const row of identityQueries(this.db).listSessionsLocatorDataByAccountKind({ account: subject })) {
      const context = 'Session:' + row.locator
      const p = open<AdapterPayload>(this.cfg.key, context, row.data)
      if (!p.authorizations?.[client] || (sid && p.authorizations[client].sid !== sid)) continue
      delete p.authorizations[client]
      identityQueries(this.db).updateSessionsDataByKindLocator({
        data: seal(this.cfg.key, context, p),
        locator: row.locator,
      })
    }
  }
}
