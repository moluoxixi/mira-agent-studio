import { upstreamLive } from './federation.ts'
import { createDirectory, directory, entitlements, populateDirectory } from './entitlements.ts'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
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
    actionCatalog: z
      .array(
        z
          .string()
          .regex(/^[A-Za-z0-9._:-]{1,120}$/)
          .refine((x) => x !== 'iam.admin'),
      )
      .optional(),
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
        this.db
          .exec(`CREATE TABLE people(id TEXT PRIMARY KEY,name TEXT NOT NULL,hash TEXT NOT NULL,active INTEGER NOT NULL,revision INTEGER NOT NULL,
     clients TEXT NOT NULL, actions TEXT NOT NULL) STRICT;
    CREATE TABLE registrations(client TEXT PRIMARY KEY, definition TEXT NOT NULL,enabled INTEGER NOT NULL) STRICT;
    CREATE TABLE sessions(kind TEXT NOT NULL,locator TEXT NOT NULL,uid TEXT,account TEXT,client TEXT,family TEXT,device TEXT,sid TEXT,
     consumed INTEGER,expiry INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(kind,locator)) STRICT;
    CREATE INDEX find_uid ON sessions(kind,uid);
    CREATE INDEX find_family ON sessions(family);
    CREATE INDEX find_account ON sessions(account,client,sid);
    CREATE INDEX find_expiry ON sessions(expiry);
    CREATE TABLE invalidated(dimension TEXT PRIMARY KEY,at INTEGER NOT NULL) STRICT;
    CREATE TABLE signing(kid TEXT PRIMARY KEY,state TEXT NOT NULL,end_at INTEGER,key BLOB NOT NULL) STRICT;
    CREATE TABLE history(event TEXT PRIMARY KEY,subject TEXT NOT NULL,client TEXT,kind TEXT NOT NULL,at INTEGER NOT NULL,actor TEXT NOT NULL) STRICT;
    CREATE TABLE delivery(event TEXT REFERENCES history(event),client TEXT NOT NULL,revision INTEGER NOT NULL,confirmed INTEGER,sequence INTEGER NOT NULL,PRIMARY KEY(event,client), UNIQUE(client,sequence)) STRICT;
    CREATE TABLE custody(id TEXT PRIMARY KEY,definition TEXT NOT NULL,family TEXT NOT NULL,expires INTEGER NOT NULL,material BLOB NOT NULL) STRICT;
    CREATE TABLE custody_log(id TEXT PRIMARY KEY,kind TEXT NOT NULL,approval TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
    CREATE TABLE used(id TEXT PRIMARY KEY,expiry INTEGER NOT NULL) STRICT;`)
        for (const c of cfg.clients)
          this.db.prepare('INSERT INTO registrations VALUES(?,?,1)').run(c.id, registration(c))
        createDirectory(this.db, cfg)
        this.newKey()
      })
    const registered = this.db.prepare('SELECT 1 FROM registrations WHERE client=? AND definition=?')
    if (cfg.clients.some((c) => !registered.get(c.id, registration(c)))) {
      this.db.close()
      ensure(false, 503, 'registration_mismatch')
    }
  }
  newKey() {
    this.db.prepare("DELETE FROM signing WHERE state='retiring' AND end_at<=?").run(seconds())
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const key = { ...privateKey.export({ format: 'jwk' }), use: 'sig', alg: 'RS256', kid: secret() }
    this.db.prepare("UPDATE signing SET state='retiring',end_at=? WHERE state='active'").run(seconds() + 300)
    this.db
      .prepare("INSERT INTO signing VALUES(?,'active',NULL,?)")
      .run(key.kid, seal(this.cfg.key, key.kid, key))
  }
  keys() {
    return this.db
      .prepare(
        "SELECT kid,key FROM signing WHERE state='active' OR (state='retiring' AND end_at>?) ORDER BY state",
      )
      .all(seconds())
      .map((row) => open<Record<string, string>>(this.cfg.key, String(row.kid), row.key as Uint8Array))
  }
  get(subject: string): User | undefined {
    const row = this.db.prepare('SELECT * FROM people WHERE id=?').get(subject)
    if (!row) return
    return {
      id: subject,
      name: String(row.name),
      hash: String(row.hash),
      revision: Number(row.revision),
      active: row.active === 1,
      clients: JSON.parse(String(row.clients)),
      actions: JSON.parse(String(row.actions)),
    }
  }
  enabled(client: string) {
    return !!this.db
      .prepare(
        `SELECT 1 FROM registrations r JOIN iam_app a ON a.app=r.client
        JOIN iam_org o ON o.org=a.org WHERE a.org=? AND r.client=? AND r.enabled=1 AND o.enabled=1`,
      )
      .get(this.cfg.tenant, client)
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
    const sessions = this.db
      .prepare("SELECT locator,data FROM sessions WHERE kind='Session' AND account=? AND expiry>?")
      .all(subject, seconds())
    return sessions.some(
      (row) =>
        open<AdapterPayload>(this.cfg.key, 'Session:' + row.locator, row.data as Uint8Array).authorizations?.[
          client
        ]?.sid === sid,
    )
  }
  use(id: string, expiry: number) {
    return this.write(() => {
      this.db.prepare('DELETE FROM used WHERE expiry<=?').run(seconds())
      return !!this.db.prepare('INSERT OR IGNORE INTO used VALUES(?,?)').run(sha(id), expiry).changes
    })
  }
  // The provider encrypts no app data itself. Both handles and serialized
  // grants must stay within its own storage, including the adapter's jti.
  adapter(kind: string): Adapter {
    const db = this.db
    const find = (index: 'locator' | 'uid', id: string) => {
      this.check()
      const row = db
        .prepare('SELECT locator,data,consumed FROM sessions WHERE kind=? AND ' + index + '=? AND expiry>?')
        .get(kind, sha(id), seconds())
      if (!row) return
      const value = open<AdapterPayload>(this.cfg.key, kind + ':' + row.locator, row.data as Uint8Array)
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
      if (current?.accountId === initial.accountId) return current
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
            db.prepare('SELECT 1 FROM invalidated WHERE dimension IN(?,?,?)').get(family, sid, device)
          )
            throw new errors.InvalidGrant()
          db.prepare(
            `INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,NULL,?,?) ON CONFLICT(kind,locator)
        DO UPDATE SET expiry=excluded.expiry,data=excluded.data,account=excluded.account,uid=excluded.uid`,
          ).run(
            kind,
            locator,
            p.uid ? sha(p.uid) : null,
            p.accountId ?? null,
            p.clientId ?? null,
            family,
            device,
            sid,
            seconds() + (ttl ?? 3600),
            seal(this.cfg.key, kind + ':' + locator, p),
          )
          db.prepare('DELETE FROM sessions WHERE expiry<=?').run(seconds())
        })
      },
      consume: async (id) =>
        this.write(() => {
          if (
            !db
              .prepare(
                'UPDATE sessions SET consumed=? WHERE kind=? AND locator=? AND consumed IS NULL AND expiry>?',
              )
              .run(seconds(), kind, sha(id), seconds()).changes
          )
            throw new errors.InvalidGrant()
        }),
      destroy: async (id) =>
        this.write(() => {
          db.prepare('DELETE FROM sessions WHERE kind=? AND locator=?').run(kind, sha(id))
        }),
      revokeByGrantId: async (id) =>
        this.write(() => {
          db.prepare('INSERT OR IGNORE INTO invalidated VALUES(?,?)').run(sha(id), seconds())
          db.prepare('DELETE FROM sessions WHERE family=?').run(sha(id))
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
    return this.db
      .prepare('SELECT family,expires,material FROM custody WHERE id=? AND definition=? AND expires>?')
      .get(c.id, custodyDefinition(c, parentFamily), seconds() + 5) as
      { family: string; expires: number; material: Uint8Array } | undefined
  }
  clearConsent(id: string) {
    for (const child of this.cfg.custody.filter((c) => c.duty?.parent === id)) this.clearConsent(child.id)
    const prior = this.db.prepare('DELETE FROM custody WHERE id=? RETURNING family').get(id)
    if (prior) {
      this.db.prepare('INSERT OR IGNORE INTO invalidated VALUES(?,?)').run(prior.family, seconds())
      this.db.prepare('DELETE FROM sessions WHERE family=?').run(prior.family)
    }
  }
  invalidate(subject: string, client?: string, sid?: string) {
    for (const c of this.cfg.custody.filter(
      (c) => c.subject === subject && !sid && (!client || client === c.application || client === c.client),
    )) {
      this.clearConsent(c.id)
    }
    const params = [subject, ...(client ? [client] : []), ...(sid ? [sha(sid)] : [])]
    const clause = 'account=?' + (client ? ' AND client=?' : '') + (sid ? ' AND sid=?' : '')
    for (const row of this.db
      .prepare('SELECT DISTINCT family FROM sessions WHERE ' + clause)
      .all(...params)) {
      if (row.family)
        this.db.prepare('INSERT OR IGNORE INTO invalidated VALUES(?,?)').run(row.family, seconds())
    }
    this.db.prepare('DELETE FROM sessions WHERE ' + clause).run(...params)
    if (!client) return
    for (const row of this.db
      .prepare("SELECT locator,data FROM sessions WHERE account=? AND kind='Session'")
      .all(subject)) {
      const context = 'Session:' + row.locator
      const p = open<AdapterPayload>(this.cfg.key, context, row.data as Uint8Array)
      if (!p.authorizations?.[client] || (sid && p.authorizations[client].sid !== sid)) continue
      delete p.authorizations[client]
      this.db
        .prepare("UPDATE sessions SET data=? WHERE kind='Session' AND locator=?")
        .run(seal(this.cfg.key, context, p), row.locator)
    }
  }
}
export async function initialize(raw: unknown, accounts: unknown) {
  const cfg = settings.parse(raw)
  const users = z
    .array(user.extend({ password: user.shape.password.optional() }))
    .min(1)
    .parse(accounts)
  const mapped = new Set(cfg.federation?.mappings.map((x) => x.account))
  ensure([...mapped].every((id) => users.some((p) => p.id === id && !p.actions.includes('iam.admin'))))
  for (const p of users) {
    ensure(mapped.has(p.id) ? p.password === undefined : !!p.password)
    if (cfg.federation && !mapped.has(p.id)) ensure(p.clients.length === 0)
  }
  ensure(users.some((p) => p.active && p.actions.includes('iam.admin')))
  const hashed = await Promise.all(users.map((p) => passwordHash(p.password ?? secret())))
  mkdirSync(cfg.folder, { recursive: true, mode: 0o700 })
  const directory = new Directory(cfg, true)
  try {
    directory.write(() => {
      for (const [i, p] of users.entries()) {
        ensure(p.clients.every((c) => cfg.clients.some((client) => client.id === c && client.redirect)))
        directory.db
          .prepare('INSERT INTO people VALUES(?,?,?,?,1,?,?)')
          .run(
            p.id,
            p.name,
            hashed[i],
            Number(p.active),
            JSON.stringify(p.clients),
            JSON.stringify(p.actions),
          )
      }
      populateDirectory(directory.db, cfg, users)
    })
  } finally {
    directory.db.close()
  }
}
