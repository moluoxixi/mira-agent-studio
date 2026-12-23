import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { type Actor, type Deployment, Failure, hash, id, requireThat, shape } from './access.ts'
import type { PlatformDatabase } from './database.ts'
import {
  type Authority,
  type Preview,
  check,
  compare,
  departure,
  readSnapshot,
  stale,
} from './directory-snapshot.ts'

function spec(schema: string, data: Record<string, unknown>) {
  return {
    schema,
    revision: '1',
    items: Object.keys(data)
      .sort()
      .map((key) => ({ key, value: String(data[key]) })),
  }
}

export class DirectoryService {
  readonly #config: Deployment
  readonly #db: PlatformDatabase
  readonly #folder?: string
  #timer?: NodeJS.Timeout

  constructor(config: Deployment, db: PlatformDatabase) {
    this.#config = config
    this.#db = db
    const folder = process.env.MIRA_DIRECTORY_ROOT
    if (folder) {
      requireThat(isAbsolute(folder))
      this.#folder = resolve(folder)
    }
  }

  start() {
    if (!this.#folder || this.#timer) return
    this.#timer = setInterval(() => this.tick(), 500).unref()
  }
  close() {
    clearInterval(this.#timer)
    this.#timer = undefined
  }

  handle(header: string | undefined, op: string, input: unknown) {
    const actor = this.#config.authenticate(header).identity
    requireThat(actor.admin, 'FORBIDDEN')
    requireThat(['status', 'preview', 'apply', 'departure', 'stop'].includes(op), 'NOT_VISIBLE')
    shape(input, ...(op === 'apply' ? ['batchId'] : op === 'stop' ? ['confirmation'] : []))
    const tenant = actor.tenant
    return this.#db.transaction(() => {
      this.#db.authorize(actor)
      const link = this.link(tenant),
        now = Date.now()
      if (op === 'status') return this.status(tenant, link, now)
      requireThat(this.#folder, 'CAPABILITY_UNAVAILABLE')
      if (op === 'departure' || op === 'stop') {
        requireThat(link, 'CAPABILITY_UNAVAILABLE')
        const confirm = op === 'stop' ? id(input.confirmation) : undefined
        try {
          return this.stop(actor, link, confirm, now)
        } catch (err) {
          if (
            confirm &&
            err instanceof Failure &&
            (err.code === 'DIRECTORY_CONFLICT' || err.code === 'CAPABILITY_UNAVAILABLE')
          )
            throw new Failure('RECONFIRM_REQUIRED')
          throw err
        }
      }
      const pending = this.#db.get('dirPending', tenant)
      if (op === 'preview') {
        const plan = this.plan(tenant, link, now)
        const batchId =
          pending?.preview_hash === plan.signature ? String(pending.batch_id) : this.stage(actor, plan, now)
        return {
          batchId,
          sequence: plan.src.sequence,
          departments: plan.src.departments.length,
          people: plan.src.people.length,
          added: plan.add.length,
          changed: plan.changed.length,
          disabled: plan.remove.length,
          pending: plan.pending,
          requiresReview: plan.review,
        }
      }
      const batch = id(input.batchId)
      const prior = this.#db.get('dirBatch', tenant, batch)
      requireThat(prior, 'NOT_VISIBLE')
      if (prior.state !== 'applied') {
        requireThat(pending?.batch_id === batch, 'RECONFIRM_REQUIRED')
        let plan: Preview
        try {
          plan = this.plan(tenant, link, now)
        } catch {
          throw new Failure('RECONFIRM_REQUIRED')
        }
        requireThat(pending.preview_hash === plan.signature, 'RECONFIRM_REQUIRED')
        this.commit(actor, plan, batch, now)
      }
      return this.status(tenant, this.link(tenant), Date.now())
    })
  }

  private stop(actor: Actor, link: Authority, confirm: string | undefined, now: number) {
    const db = this.#db,
      tenant = actor.tenant,
      id = link.link_id
    const src = departure(this.#folder, tenant, link)
    const prior = db.get('dirStopPrior', tenant, id, src.trigger)
    const { externalId, actor: member, sequence } = src
    if (prior) {
      check(prior.digest === src.digest)
      if (!confirm)
        return { externalId, actor: member, sequence, applied: true, confirmation: prior.preview_hash }
      requireThat(confirm === prior.preview_hash && prior.approved_by === actor.actor, 'RECONFIRM_REQUIRED')
      return this.status(tenant, link, now)
    }
    const row = db.get('dirStopTarget', tenant, id, externalId, member)
    check(
      row &&
        row.state === 'matched' &&
        row.member_state === 'active' &&
        now >= link.changed_ms &&
        src.captured >= link.success_ms &&
        src.captured <= now &&
        now - src.captured < link.max_age_ms &&
        sequence > Number(link.snapshot_key) &&
        sequence > Number(row.source_ver),
    )
    const confirmation = hash(
      'departure-v1',
      tenant,
      actor.team,
      actor.actor,
      link.endpoint_ref,
      link.snapshot_key,
      src.digest,
      String(row.stop_rev),
    )
    if (!confirm) return { externalId, actor: member, sequence, applied: false, confirmation }
    requireThat(confirm === confirmation, 'RECONFIRM_REQUIRED')
    const batch = randomUUID(),
      seq = String(sequence),
      object = String(row.object_id)
    const proposal = this.store(
      tenant,
      randomUUID(),
      'sync_batch.proposal',
      {
        add: [],
        remove: [object],
        handover: [object],
        conflict: [],
        rules: link.plan,
      },
      now,
    )
    const page = this.store(
      tenant,
      randomUUID(),
      'sync_page.payload',
      {
        org: [],
        people: [
          spec('verified-departure', {
            actor: member,
            externalId,
            capturedAt: src.captured,
            proof: src.proof,
          }),
        ],
        groups: [],
        edges: [],
        version: seq,
      },
      now,
    )
    db.run('dirRetirePreview', now, tenant)
    db.run(
      'dirStopBatch',
      tenant,
      batch,
      id,
      src.trigger,
      Number(row.stop_rev),
      seq,
      link.scope_hash,
      confirmation,
      proposal,
      actor.actor,
      src.proof,
      now,
      now,
    )
    db.run('dirPage', tenant, batch, seq, page, src.digest, now)
    check(db.run('dirDisable', now, tenant, member) === 1)
    db.run('dirBarrier', id, seq, batch, now, tenant, member)
    check(db.run('dirStopOne', seq, batch, now, tenant, object, member) === 1)
    db.run('dirStopEdges', now, tenant, id, object)
    db.run(
      'dirAudit',
      tenant,
      randomUUID(),
      actor.team,
      actor.actor,
      batch,
      'departure',
      id,
      'allowed',
      src.digest,
      now,
    )
    return this.status(tenant, this.link(tenant), now)
  }

  private link(tenant: string) {
    return this.#db.get('dirLink', tenant) as Authority | undefined
  }

  private plan(tenant: string, link: Authority | undefined, now: number) {
    const src = readSnapshot(this.#folder, tenant, now)
    return compare(this.#db, src, link, this.#config.directoryActors(tenant), now)
  }

  private status(tenant: string, link: Authority | undefined, now: number) {
    const reviewing = !!this.#db.get('dirPending', tenant)
    const counts = link ? this.#db.get('dirStats', tenant, link.link_id) : null
    let state = 'disabled'
    if (this.#folder) {
      if (link && stale(link, now)) state = 'stale'
      else
        try {
          const src = readSnapshot(this.#folder, tenant, now)
          if (link && link.digest === src.digest && link.endpoint_ref === src.endpoint)
            state = reviewing || link.stop_sequence > Number(link.snapshot_key) ? 'blocked' : 'active'
          else {
            const plan = compare(this.#db, src, link, this.#config.directoryActors(tenant), now)
            state = link && (plan.review || reviewing) ? 'blocked' : 'waiting'
          }
        } catch (err) {
          state =
            !link && !reviewing && err instanceof Failure && err.code === 'CAPABILITY_UNAVAILABLE'
              ? 'unconfigured'
              : 'blocked'
        }
    }
    return {
      state,
      reviewing,
      sequence: Number(link?.snapshot_key ?? 0),
      departments: counts?.departments ?? 0,
      people: counts?.people ?? 0,
      inactive: counts?.inactive ?? 0,
      lastSuccessMs: link?.success_ms ?? null,
      dueMs: link?.due_ms ?? null,
    }
  }

  private store(tenant: string, key: string, schema: string, data: object, now: number) {
    const sealed = this.#config.seal(
      { tenant, team: 'directory', actor: 'source', admin: false, read: false },
      key,
      data,
    )
    check(sealed.blob.length <= 262144)
    this.#db.run(
      'dirContent',
      tenant,
      key,
      schema,
      sealed.digest,
      sealed.size,
      this.#config.keyName,
      sealed.blob,
      now,
      now,
    )
    return key
  }

  private stage(actor: Actor | null, p: Preview, now: number) {
    const db = this.#db,
      { tenant, link, endpoint, plan, age, scope, interval, departments, people, edges, cursor, digest } =
        p.src
    const batch = randomUUID(),
      seq = String(p.src.sequence)
    this.store(
      tenant,
      plan,
      'directory_link.plan',
      {
        scope: [scope],
        zone: 'UTC',
        cycle: String(interval),
        full: 'all',
        identity: spec('preprovisioned-actor', { maxAgeSeconds: age }),
      },
      now,
    )
    db.run('dirRetirePreview', now, tenant)
    db.run('dirCreate', tenant, link, endpoint, plan, age * 1000, now, now)
    const proposal = this.store(
      tenant,
      randomUUID(),
      'sync_batch.proposal',
      { add: p.add, remove: p.remove, handover: p.changed, conflict: [], rules: plan },
      now,
    )
    const page = this.store(
      tenant,
      randomUUID(),
      'sync_page.payload',
      {
        org: departments.map((d) => spec('department', d)),
        people: people.map((d) => spec('person', d)),
        groups: [],
        edges: edges.map(([key, relation, id]) => ({ key, value: relation + '/' + id })),
        version: seq,
        next: cursor,
      },
      now,
    )
    db.run(
      'dirStage',
      tenant,
      batch,
      link,
      batch,
      p.floor,
      seq,
      hash(scope),
      p.signature,
      proposal,
      cursor,
      now,
      now,
    )
    db.run('dirPage', tenant, batch, seq, page, digest, now)
    if (actor)
      db.run(
        'dirAudit',
        tenant,
        randomUUID(),
        actor.team,
        actor.actor,
        batch,
        'preview',
        link,
        'allowed',
        p.signature,
        now,
      )
    return batch
  }

  // Only this transaction moves the authority cursor. No default role is inferred from membership.
  private commit(actor: Actor | null, p: Preview, batch: string, now: number) {
    const db = this.#db,
      { tenant, link, plan, age, interval, cursor, captured, edges } = p.src,
      seq = String(p.src.sequence)
    for (const entry of p.entries) {
      const member = entry.member_id
      if (member) {
        const accountId = hash(tenant, member)
        db.run('account', accountId, member, now, now)
        db.run('member', tenant, member, accountId, member, now, now)
        if (entry.state === 'inactive' && db.run('dirDisable', now, tenant, member)) {
          db.run('dirBarrier', link, seq, batch, now, tenant, member)
        }
      }
      db.run(
        'dirObject',
        tenant,
        entry.object_id,
        link,
        entry.kind,
        entry.external_id,
        member,
        entry.candidate_ref,
        seq,
        batch,
        entry.state,
        now,
        now,
      )
    }
    db.run('dirDisableEdges', now, tenant, link)
    for (const edge of edges) db.run('dirEdge', tenant, link, ...edge, batch, now, now)
    check(db.run('dirApprove', actor?.actor ?? null, actor ? p.signature : plan, now, tenant, batch) === 1)
    check(
      db.run(
        'dirAdvance',
        plan,
        age * 1000,
        now + interval * 1000,
        cursor,
        seq,
        captured,
        now,
        tenant,
        link,
      ) === 1,
    )
    db.run(
      'dirAudit',
      tenant,
      randomUUID(),
      actor?.team ?? null,
      actor?.actor ?? 'system:directory',
      batch,
      actor ? 'apply' : 'schedule',
      link,
      'allowed',
      p.signature,
      now,
    )
  }

  private tick() {
    let due
    try {
      due = this.#db.transaction(() => this.#db.all('dirDue', Date.now()))
    } catch {
      return
    }
    for (const row of due) {
      const tenant = String(row.tenant_id)
      try {
        this.#db.transaction(() => this.runDue(tenant))
      } catch {
        // An incomplete page or failed transaction must never move the cursor or block another tenant.
        try {
          this.#db.transaction(() => {
            const link = this.link(tenant),
              now = Date.now()
            if (!link || link.due_ms > now || this.#db.get('dirPending', tenant)) return
            this.#db.run('dirRetry', now + 5000, tenant, link.link_id)
            this.#db.run(
              'dirAudit',
              tenant,
              randomUUID(),
              null,
              'system:directory',
              randomUUID(),
              'schedule',
              link.link_id,
              'failed',
              'check-input',
              now,
            )
          })
        } catch {
          /* Database unavailable. The next tick rechecks the installation. */
        }
      }
    }
  }

  private runDue(tenant: string) {
    const link = this.link(tenant),
      now = Date.now()
    if (!link || link.due_ms > now || this.#db.get('dirPending', tenant)) return
    const src = readSnapshot(this.#folder, tenant, now)
    if (src.digest === link.digest && src.endpoint === link.endpoint_ref) {
      this.#db.run('dirRetry', now + src.interval * 1000, tenant, link.link_id)
      return
    }
    const p = compare(this.#db, src, link, this.#config.directoryActors(tenant), now)
    check(!p.review)
    this.commit(null, p, this.stage(null, p, now), now)
  }
}
