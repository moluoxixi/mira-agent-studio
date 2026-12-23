import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { FencedDatabase, ensure, sha, seconds, secret, id } from '../../shared/src/authority.ts'
import {
  config,
  owner,
  policy,
  packageHash,
  rules,
  validate,
  writes,
  type Config,
  type Action,
  type Principal,
  type Policy,
} from './config.ts'
import { z } from 'zod'
import { closeWaiting, queueCleanup } from './first-use.ts'

export interface Order {
  operation: string
  owner: string
  action: Action
  business: string
  digest: string
  status: string
  revision: number
  intent: number
  fact: string | null
  origin: string | null
}
export interface Interaction {
  id: string
  call: string
  domain: string
  owner: string
  display: string
  actor: string
  action: Action
  redirect: string
  state: string
  revision: number
  round: number
  expires: number
  operation: string | null
  digest: string
  kind: string
  authorization: string
}
export const reference = z.strictObject({
  interactionId: id,
  interactionRevision: z.int().positive(),
  stateRevision: z.int().positive(),
  command: id,
})
export type Reference = z.infer<typeof reference>
export const terminal = (s: string) => ['done', 'rejected', 'denied', 'cancelled'].includes(s)
export function registrationDigest(cfg: Config) {
  const { folder, guard, sharedVault, ...registered } = cfg
  return sha(
    JSON.stringify({ ...registered, vault: sharedVault?.key, rotateReads: sharedVault?.rotateReads }),
  )
}
export class Journal extends FencedDatabase {
  readonly cfg: Config
  private readonly registered?: string
  constructor(cfg: Config, create = false) {
    super(join(cfg.folder, 'gateway.sqlite'), cfg.guard, create)
    this.cfg = cfg
    if (create)
      this.write(() => {
        this.db.exec(`
    CREATE TABLE registration(digest TEXT PRIMARY KEY, tenant TEXT NOT NULL) STRICT;
    CREATE TABLE policies(version INTEGER PRIMARY KEY, rules TEXT NOT NULL, digest TEXT NOT NULL, author TEXT NOT NULL, approver TEXT, created INTEGER NOT NULL) STRICT;
    CREATE TABLE sessions(id TEXT PRIMARY KEY,app TEXT NOT NULL,actor TEXT NOT NULL,grant_id TEXT NOT NULL,url INTEGER NOT NULL,expiry INTEGER NOT NULL) STRICT;
    CREATE TABLE calls(id TEXT PRIMARY KEY,origin TEXT NOT NULL,domain TEXT NOT NULL,owner TEXT NOT NULL,action TEXT NOT NULL,
      digest TEXT NOT NULL,operation TEXT,policy INTEGER NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,source TEXT) STRICT;
    CREATE INDEX calls_usage ON calls(owner,created,state);
    CREATE TABLE orders(operation TEXT PRIMARY KEY,owner TEXT NOT NULL,action TEXT NOT NULL,business TEXT NOT NULL,
      digest TEXT NOT NULL,status TEXT NOT NULL,revision INTEGER NOT NULL,intent INTEGER NOT NULL,fact TEXT,origin TEXT,created INTEGER NOT NULL,UNIQUE(owner,business)) STRICT;
    CREATE TABLE intents(ref TEXT PRIMARY KEY,operation TEXT NOT NULL REFERENCES orders(operation),revision INTEGER NOT NULL,
     expires INTEGER NOT NULL,created INTEGER NOT NULL, UNIQUE(operation,revision)) STRICT;
    CREATE TABLE interactions(id TEXT PRIMARY KEY,call TEXT NOT NULL REFERENCES calls(id),domain TEXT NOT NULL,
      owner TEXT NOT NULL,actor TEXT NOT NULL,display TEXT NOT NULL,redirect TEXT NOT NULL,
      action TEXT NOT NULL,state TEXT NOT NULL,revision INTEGER NOT NULL,expires INTEGER NOT NULL,operation TEXT,digest TEXT NOT NULL,
      kind TEXT NOT NULL,authorization TEXT NOT NULL,command TEXT UNIQUE,round INTEGER NOT NULL,UNIQUE(call,round)) STRICT;
    CREATE INDEX interactions_call ON interactions(call);
    CREATE INDEX interactions_outstanding ON interactions(operation,state);
    CREATE TABLE dispatches(epoch TEXT PRIMARY KEY,call TEXT NOT NULL UNIQUE REFERENCES calls(id),operation TEXT,
      proof TEXT NOT NULL UNIQUE,credential TEXT NOT NULL,exclusive INTEGER NOT NULL,at INTEGER NOT NULL,
      outcome TEXT NOT NULL,elapsed INTEGER) STRICT;
    CREATE UNIQUE INDEX dispatch_once ON dispatches(operation) WHERE operation IS NOT NULL;
    CREATE INDEX credential_use ON dispatches(credential);
    CREATE TABLE receipts(id TEXT PRIMARY KEY,operation TEXT NOT NULL REFERENCES orders(operation),revision INTEGER NOT NULL,source TEXT NOT NULL,fact TEXT NOT NULL,at INTEGER NOT NULL, UNIQUE(operation,revision)) STRICT;
    CREATE TABLE write_windows(credential TEXT PRIMARY KEY,domain TEXT NOT NULL,deadline INTEGER NOT NULL) STRICT;
    CREATE TABLE blocked(id TEXT PRIMARY KEY,kind TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
    CREATE TABLE audit(seq INTEGER PRIMARY KEY,at INTEGER NOT NULL,kind TEXT NOT NULL,correlation TEXT NOT NULL,detail TEXT) STRICT;
    CREATE TABLE outbox(id TEXT PRIMARY KEY,installation TEXT NOT NULL,operation TEXT NOT NULL,revision INTEGER NOT NULL,kind TEXT NOT NULL,at INTEGER NOT NULL,confirmed INTEGER) STRICT;
    CREATE TABLE events(id TEXT PRIMARY KEY,digest TEXT NOT NULL,received INTEGER NOT NULL) STRICT;
    CREATE TABLE authority(sequence INTEGER PRIMARY KEY,actor TEXT NOT NULL,client TEXT,kind TEXT NOT NULL,at INTEGER NOT NULL,revision INTEGER NOT NULL) STRICT;
    CREATE INDEX authority_actor ON authority(actor,client,sequence);
    CREATE TABLE gaps(source TEXT PRIMARY KEY,expected INTEGER NOT NULL) STRICT;
   `)
        this.db.prepare('INSERT INTO registration VALUES(?,?)').run(registrationDigest(cfg), cfg.tenant)
        const first = JSON.stringify(validate(cfg, cfg.policy ?? rules(cfg)))
        this.db
          .prepare("INSERT INTO policies VALUES(1,?,?,'deployment','installation',?)")
          .run(first, sha(first), seconds())
      })
    this.registered = registrationDigest(cfg)
    try {
      this.check()
      if (!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='interactions_expiry'").get())
        this.write(() =>
          this.db.exec(
            "CREATE INDEX IF NOT EXISTS interactions_expiry ON interactions(expires) WHERE state IN ('waiting','ready')",
          ),
        )
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  override check() {
    super.check()
    // The base constructor verifies its independent witness before assignment.
    // Every subsequent write verifies the registered trust inside its transaction.
    if (this.registered)
      ensure(
        this.db.prepare('SELECT 1 FROM registration WHERE digest=?').get(this.registered),
        503,
        'deployment_changed',
      )
  }
  audit(kind: string, correlation: string, detail?: string) {
    this.db
      .prepare('INSERT INTO audit(at,kind,correlation,detail) VALUES(?,?,?,?)')
      .run(Date.now(), kind, correlation, detail ?? null)
  }
  // Recovery from a changed bundle is restricted to the policy reviewers.
  // Never let an operator replace a damaged or invalid approved snapshot.
  published() {
    const row = this.db
      .prepare('SELECT * FROM policies WHERE approver IS NOT NULL ORDER BY version DESC LIMIT 1')
      .get()
    ensure(row && row.digest === sha(String(row.rules)), 503, 'policy_unavailable')
    const rules = z.array(policy).parse(JSON.parse(String(row.rules)))
    const current = rules.map((r) => ({ ...r, digest: packageHash(r.adapter) }))
    validate(this.cfg, current)
    return {
      version: Number(row.version),
      rules,
      upgradeRequired: rules.some((r, i) => current[i].digest !== r.digest),
    }
  }
  active() {
    const published = this.published()
    ensure(!published.upgradeRequired, 503, 'package_review_required')
    return published
  }
  rule(p: Principal, action: Action) {
    const { version, rules } = this.active()
    const rule = rules.find((x) => x.action === action && x.mode === p.mode)
    ensure(p.actions.includes(action) && rule?.enabled, 403, 'not_authorized')
    return { version, rule }
  }
  block(token: string) {
    this.write(() => {
      this.db.prepare("INSERT OR IGNORE INTO blocked VALUES(?,'credential',?)").run(sha(token), seconds())
      if (this.cfg.sharedVault?.rotateReads)
        this.db
          .prepare("INSERT OR IGNORE INTO blocked SELECT digest,'rotation',? FROM events WHERE id=?")
          .run(seconds(), 'member:' + sha(token))
    })
  }
  valid(p: Principal, version: number, token?: string) {
    if (token && this.cfg.sharedVault?.rotateReads)
      ensure(
        !this.db
          .prepare('SELECT 1 FROM blocked b JOIN events e ON b.id=e.digest WHERE e.id=?')
          .get('member:' + sha(token)),
        403,
        'revoked',
      )
    this.check()
    ensure(!this.db.prepare("SELECT 1 FROM gaps WHERE source='authority'").get(), 503, 'authority_gap')
    // Account, application and downstream credentials have independent
    // revocation scopes. A global enable cannot undo a client revocation.
    const events = this.db
      .prepare(
        `SELECT client,MAX(at) AS at,MAX(revision) AS revision,
      MAX(CASE WHEN kind IN ('disable','revoke') THEN sequence ELSE 0 END) AS denied,
      MAX(CASE WHEN kind='enable' THEN sequence ELSE 0 END) AS granted
      FROM authority WHERE actor=? AND (client IS NULL OR client=? OR client=?) GROUP BY client`,
      )
      .all(p.actor, p.client, this.cfg.downstream.id)
    for (const event of events) {
      ensure(Number(event.denied) <= Number(event.granted), 403, 'revoked')
      if (p.issuedAt)
        ensure(
          p.authorityRevision !== undefined
            ? p.authorityRevision >= Number(event.revision)
            : p.issuedAt > Number(event.at),
          403,
          'revoked',
        )
    }
    ensure(this.active().version === version, 409, 'policy_changed')
    ensure(
      !this.db
        .prepare('SELECT 1 FROM blocked WHERE id IN(?,?,?,?)')
        .get(token ? sha(token) : null, p.authority, 'subject:' + p.actor, 'client:' + p.client),
      403,
      'revoked',
    )
  }
  getOrder(operation: string, principal?: Principal) {
    const row = this.db.prepare('SELECT * FROM orders WHERE operation=?').get(operation) as unknown as
      Order | undefined
    ensure(row && (!principal || row.owner === owner(this.cfg, principal)), 404, 'not_found')
    return row
  }
  find(p: Principal, business: string, digest: string) {
    const row = this.db
      .prepare('SELECT * FROM orders WHERE owner=? AND business=?')
      .get(owner(this.cfg, p), business) as unknown as Order | undefined
    ensure(!row || row.digest === digest, 409, 'business_conflict')
    return row
  }
  private requireHistory(order: Order) {
    // The latest proof alone cannot establish that every earlier revision
    // remains occupied. UNIQUE(operation, revision) prevents duplicates.
    const span = this.db
      .prepare('SELECT count(*) n,min(revision) first,max(revision) last FROM intents WHERE operation=?')
      .get(order.operation)
    ensure(
      span?.first === 1 && span.last === order.intent && span.n === order.intent,
      409,
      'intent_history_gap',
    )
  }
  order(
    p: Principal,
    business: string,
    digest: string,
    action: Action,
    proof: string,
    expiry: number,
    expected: number,
  ) {
    return this.write(() => {
      const previous = this.find(p, business, digest)
      if (previous && previous.status !== 'unsent') return previous
      if (previous) this.requireHistory(previous)
      ensure(expiry > seconds() && expiry <= seconds() + 300, 409, 'intent_expired')
      const operation = previous?.operation ?? secret()
      if (!previous)
        this.db
          .prepare("INSERT INTO orders VALUES(?,?,?,?,?,'unsent',1,0,NULL,?,?)")
          .run(
            operation,
            owner(this.cfg, p),
            action,
            business,
            digest,
            p.channel === 'internal' ? p.client : null,
            seconds(),
          )
      const last = this.db
        .prepare('SELECT * FROM intents WHERE operation=? ORDER BY revision DESC LIMIT 1')
        .get(operation)
      ensure((last?.revision ?? 0) === (previous?.intent ?? 0), 409, 'intent_history_gap')
      if (last && last.ref === sha(proof)) {
        ensure(Number(last.expires) > seconds(), 409, 'intent_expired')
      } else {
        ensure(expected === (previous?.intent ?? 0), 409, 'intent_changed')
        ensure(
          this.db
            .prepare('INSERT OR IGNORE INTO intents VALUES(?,?,?,?,?)')
            .run(sha(proof), operation, expected + 1, expiry, seconds()).changes,
          409,
          'intent_replay',
        )
        this.db.prepare('UPDATE orders SET intent=? WHERE operation=?').run(expected + 1, operation)
        if (last) closeWaiting(this.db, 'reconfirmed', operation)
      }
      return this.getOrder(operation)
    })
  }
  interaction(id: string) {
    const row = this.db.prepare('SELECT * FROM interactions WHERE id=?').get(id) as unknown as
      Interaction | undefined
    ensure(row, 404, 'not_found')
    return row
  }
  wait(call: string, p: Principal, domain: string, action: Action, digest: string, operation?: string) {
    const id = secret(),
      expires = seconds() + 300
    return this.write(() => {
      this.valid(p, this.active().version)
      const round = Number(
        this.db.prepare('SELECT coalesce(max(round),0)+1 n FROM interactions WHERE call=?').get(call)?.n,
      )
      if (operation && writes(action))
        ensure(this.getOrder(operation).status === 'unsent', 409, 'already_dispatched')
      this.db
        .prepare(`INSERT INTO interactions VALUES(?,?,?,?,?,?,?,?,'waiting',1,?,?,?,?,?,NULL,?)`)
        .run(
          id,
          call,
          domain,
          owner(this.cfg, p),
          p.actor,
          p.display,
          p.redirect,
          action,
          expires,
          operation ?? null,
          digest,
          this.rule(p, action).rule.readGroup ?? 'credential',
          p.authority,
          round,
        )
      this.db.prepare("UPDATE calls SET state='waiting' WHERE id=?").run(call)
      this.audit('waiting', call)
      return this.interaction(id)
    })
  }
  transition(i: Interaction, next: string, command?: string) {
    const updated = this.db
      .prepare(
        'UPDATE interactions SET state=?,revision=revision+1,command=? WHERE id=? AND revision=? AND state=? AND expires>?',
      )
      .run(next, command ? sha(command) : null, i.id, i.revision, i.state, seconds())
    ensure(updated.changes, 409, 'stale_interaction')
    if (next === 'cancelled' || next === 'denied') queueCleanup(this.db, i.id, i.round, next)
    this.audit(next, i.call)
  }
  claim(
    ref: Reference,
    domain: string,
    digest: string,
    operation?: string,
    confirmation?: string,
    requestId?: string,
  ) {
    return this.write(() => {
      const i = this.interaction(ref.interactionId)
      ensure(
        i.round === ref.interactionRevision &&
          i.domain === domain &&
          i.digest === digest &&
          i.operation === (operation ?? null) &&
          i.revision === ref.stateRevision &&
          i.state === 'ready',
        409,
        'stale_interaction',
      )
      ensure(!requestId || requestId === i.call, 409, 'stale_interaction')
      if (confirmation) {
        if (operation) this.requireHistory(this.getOrder(operation))
        ensure(
          operation &&
            this.db
              .prepare(
                `SELECT 1 FROM orders o JOIN intents i ON i.operation=o.operation AND i.revision=o.intent
      WHERE o.operation=? AND o.status='unsent' AND i.ref=? AND i.expires>?`,
              )
              .get(operation, sha(confirmation), seconds()),
          409,
          'intent_changed',
        )
      }
      this.transition(i, 'consumed', ref.command)
      ensure(
        this.db.prepare("UPDATE calls SET state='processing' WHERE id=? AND state='waiting'").run(i.call)
          .changes,
        409,
        'stale_interaction',
      )
      return i.call
    })
  }
  record(
    p: Principal,
    domain: string,
    digest: string,
    action: Action,
    version: number,
    operation?: string,
    requestId?: string,
    renew = false,
  ) {
    const call = requestId ?? secret()
    this.write(() => {
      if (renew && requestId) {
        const previous = this.db.prepare('SELECT * FROM calls WHERE id=?').get(call)
        if (previous) {
          ensure(
            previous.origin === 'internal' &&
              previous.owner === owner(this.cfg, p) &&
              previous.digest === digest &&
              previous.action === action &&
              previous.operation === (operation ?? null) &&
              !this.db.prepare('SELECT 1 FROM dispatches WHERE call=?').get(call),
            409,
            'renew_denied',
          )
          const latest = this.db
            .prepare('SELECT * FROM interactions WHERE call=? ORDER BY round DESC LIMIT 1')
            .get(call)
          ensure(
            !latest ||
              Number(latest.expires) <= seconds() ||
              ['cancelled', 'closed', 'denied', 'consumed'].includes(String(latest.state)),
            409,
            'interaction_open',
          )
          closeWaiting(this.db, 'renewed', call)
          this.db
            .prepare("UPDATE calls SET state='processing',domain=?,policy=? WHERE id=?")
            .run(domain, version, call)
          this.audit('renew', call)
          return
        }
      }
      ensure(
        this.db
          .prepare("INSERT OR IGNORE INTO calls VALUES(?,?,?,?,?,?,?,?,'processing',?,NULL)")
          .run(
            call,
            p.channel,
            domain,
            owner(this.cfg, p),
            action,
            digest,
            operation ?? null,
            version,
            seconds(),
          ).changes,
        409,
        'request_replay',
      )
    })
    return call
  }
  send(input: {
    call: string
    epoch: string
    proof: string
    order?: Order
    action: Action
    version: number
    p: Principal
    rule: Policy
    token: string
    deadline: number
    source: string
  }) {
    const { call, epoch, proof, order, action, version, p, rule, token, deadline, source } = input
    this.write(() => {
      this.valid(p, version, token)
      ensure(deadline > Date.now(), 409, 'permit_expired')
      const count = this.db
        .prepare(
          "SELECT count(*) n FROM calls WHERE owner=? AND created>=? AND state IN ('sending','finished','unknown')",
        )
        .get(owner(this.cfg, p), Math.floor(seconds() / 86400) * 86400)
      ensure(Number(count?.n) < this.cfg.quota, 429, 'quota_exhausted')
      const writing = writes(action)
      if (writing) {
        if (order) this.requireHistory(order)
        ensure(
          order &&
            order.status === 'unsent' &&
            this.db
              .prepare('SELECT 1 FROM intents WHERE operation=? AND revision=? AND expires>?')
              .get(order.operation, order.intent, seconds()),
          409,
          'intent_expired',
        )
        ensure(
          this.db
            .prepare("UPDATE orders SET status='unknown' WHERE operation=? AND intent=? AND status='unsent'")
            .run(order.operation, order.intent).changes,
          409,
          'already_dispatched',
        )
      } else if (order) ensure(!terminal(this.getOrder(order.operation).status), 409, 'already_final')
      const exclusive = Number(writing && !rule.writeReuse)
      if (writing && rule.writeReuse) {
        const partition = this.db.prepare('SELECT domain FROM calls WHERE id=?').get(call)?.domain
        ensure(partition)
        this.db
          .prepare('INSERT OR IGNORE INTO write_windows VALUES(?,?,?)')
          .run(sha(token), partition, Date.now() + rule.cache * 1000)
        ensure(
          this.db
            .prepare('SELECT 1 FROM write_windows WHERE credential=? AND domain=? AND deadline>?')
            .get(sha(token), partition, Date.now()),
          409,
          'write_window_closed',
        )
      }
      ensure(
        !this.db
          .prepare('SELECT 1 FROM dispatches WHERE credential=? AND (exclusive=1 OR ?=1)')
          .get(sha(token), exclusive),
        409,
        'credential_consumed',
      )
      ensure(
        this.db
          .prepare("UPDATE calls SET state='sending',source=? WHERE id=? AND state='processing' AND policy=?")
          .run(source, call, version).changes,
        409,
        'request_replay',
      )
      ensure(
        this.db
          .prepare("INSERT OR IGNORE INTO dispatches VALUES(?,?,?,?,?,?,?,'unknown',NULL)")
          .run(epoch, call, writing ? order!.operation : null, sha(proof), sha(token), exclusive, Date.now())
          .changes,
        409,
        'already_dispatched',
      )
      this.audit('dispatch', call, source)
    })
  }
  fact(operation: string, data: Record<string, unknown>, source: string, notify = true) {
    const order = this.getOrder(operation)
    const status = String(data.status)
    ensure(
      data.operationId === operation &&
        ['pending', 'approved', 'rejected', 'done', 'denied', 'cancelled'].includes(status),
      409,
      'invalid_receipt',
    )
    if (order.fact)
      ensure(JSON.parse(order.fact).application === data.application, 409, 'application_mismatch')
    if (terminal(order.status))
      ensure(status === order.status || ['pending', 'approved'].includes(status), 409, 'conflicting_outcome')
    if (
      terminal(order.status) ||
      order.status === status ||
      (order.status === 'approved' && status === 'pending')
    )
      return
    const revision = order.revision + 1,
      fact = JSON.stringify(data)
    this.db
      .prepare('INSERT INTO receipts VALUES(?,?,?,?,?,?)')
      .run(secret(), operation, revision, source, fact, seconds())
    this.db
      .prepare('UPDATE orders SET status=?,revision=?,fact=? WHERE operation=?')
      .run(status, revision, fact, operation)
    if (terminal(status)) closeWaiting(this.db, 'terminal', operation)
    if (notify && order.origin && this.cfg.installations.some((c) => c.id === order.origin && c.notify))
      this.db
        .prepare('INSERT INTO outbox VALUES(?,?,?,?,?,?,NULL)')
        .run(secret(), order.origin, operation, revision, status, seconds())
  }
}
export function initializeGateway(raw: unknown) {
  const cfg = config(raw)
  mkdirSync(cfg.folder, { recursive: true, mode: 0o700 })
  new Journal(cfg, true).db.close()
}
