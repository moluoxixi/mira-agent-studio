import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  bool,
  changed,
  conflict,
  digest,
  found,
  id,
  positive,
  revision,
  shape,
  space,
  string,
  text,
  write,
  type Db03Actor,
  type Json,
  type Routes,
} from '../core/public.ts'
import type { Db03Access, DeliveryProof } from '../access/public.ts'
import type { Db03Budget } from '../budget/public.ts'
import type { ConnectionGrant, Db03Connections, ModelTarget } from '../model/public.ts'
import { plain } from '../content/public.ts'
import { Inbound, standalone, type A2aDeployments, type A2aJobs } from './inbound.ts'
import { call, inspect, task, type Method, type Outcome } from './protocol.ts'
export type { A2aDeployments, A2aJobs } from './inbound.ts'

const terminal = new Set(['done', 'cancelled', 'failed'])
const pending: Outcome = { state: 'unknown', task: null, context: null, text: null }
type Target = { card: Views['A2aCardView']; remote: ModelTarget }

function sameTarget(a: ModelTarget, b: ModelTarget) {
  return (
    a.kind === b.kind &&
    a.baseUrl === b.baseUrl &&
    a.token === b.token &&
    a.timeoutMs === b.timeoutMs &&
    a.unitE8 === b.unitE8
  )
}
function sameGrant(a: ConnectionGrant, b: ConnectionGrant) {
  return a.revision === b.revision && sameTarget(a.target, b.target)
}
function summary(r: Views['A2aListView'] | Views['A2aGetView']) {
  return {
    delegationId: r.delegation_id,
    messageId: r.message_id,
    cardId: r.basis_id,
    state: r.state,
    revision: r.revision,
    createdMs: r.created_ms,
  }
}
function visible<T>(rows: Views['A2aCardView'][], read: (r: Views['A2aCardView']) => T) {
  const items: T[] = []
  for (const row of rows) {
    try {
      items.push(read(row))
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
    }
  }
  return items
}

export class Db03A2a {
  static readonly ROUTES: Routes = { a2a: ['cards', 'inspect', 'bind', 'send', 'read', 'cancel'] }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly budget: Db03Budget
  private readonly connections: Db03Connections
  private readonly deployments: A2aDeployments
  private readonly inbound: Inbound

  constructor(
    db: Database,
    access: Db03Access,
    budget: Db03Budget,
    connections: Db03Connections,
    deployments: A2aDeployments,
    jobs: A2aJobs,
  ) {
    this.db = db
    this.access = access
    this.budget = budget
    this.connections = connections
    this.deployments = deployments
    this.inbound = new Inbound(db, access, deployments, jobs)
  }

  handle(a: Db03Actor, op: string, input: Json): object | Promise<object> {
    space(a)
    if (a.node) throw Failure.forbidden()
    switch (op) {
      case 'a2a.inspect':
      case 'a2a.bind':
        return this.discover(a, op, input)
      case 'a2a.cards':
        return this.db.transaction(() => this.cards(a, input))
      case 'a2a.send':
        return this.send(a, input)
      case 'a2a.read':
      case 'a2a.cancel':
        return this.follow(a, input, op === 'a2a.cancel')
      default:
        throw Failure.invisible()
    }
  }

  private grant(a: Db03Actor, key: string, version: number) {
    const grant = this.connections.grant(a, key, version, space(a), 'a2a', '')
    if (grant.target.kind !== 'a2a') throw Failure.forbidden()
    return grant
  }

  private async discover(a: Db03Actor, op: string, input: Json) {
    const bind = op === 'a2a.bind'
    if (bind) write(input, 'id', 'version', 'digest', 'lookupOnly')
    else shape(input, 'id', 'version')
    const key = id(input, 'id'),
      version = positive(input, 'version')
    if (bind && 'lookupOnly' in input)
      return this.access.resourceCommand(a, op, input, null, op, (receipt) =>
        this.target(a, id(receipt, 'cardId')),
      )
    const allowed = this.db.transaction(() => {
      this.access.require(a, op)
      return this.grant(a, key, version)
    })
    const card = await inspect(allowed.target)
    if (!bind)
      return this.db.transaction(() => {
        this.access.require(a, op)
        if (!sameGrant(allowed, this.grant(a, key, version))) throw conflict()
        return {
          name: card.name,
          version: card.version,
          digest: card.digest,
          endpoint: allowed.target.baseUrl + '/rpc',
        }
      })
    return this.access.command(a, op, input, () => {
      revision(input, 0)
      if (!sameGrant(allowed, this.grant(a, key, version)) || card.digest !== string(input, 'digest'))
        throw new Failure(409, 'A2A_CARD_CHANGED')
      const cardId = Database.id()
      changed(
        this.db.a2a.a2aBind({
          tenantId: a.tenant,
          cardId,
          spaceId: space(a),
          connectionId: key,
          connRev: version,
          grantRev: allowed.revision,
          name: card.name,
          appVersion: card.version,
          digest: card.digest,
          contentId: this.access.putContent(a, 'agent-card', card.document),
          approvedBy: a.actor,
          createdMs: Date.now(),
        }),
      )
      return { cardId, digest: card.digest }
    })
  }

  private target(a: Db03Actor, key: string): Target {
    const card = found(this.db.a2a.a2aCard({ tenantId: a.tenant, spaceId: space(a), cardId: key }))
    const grant = this.grant(a, card.connection_id, card.conn_rev)
    if (
      grant.revision !== card.grant_rev ||
      card.digest !== digest(this.access.content(a, 'agent-card', card.content_id))
    )
      throw Failure.forbidden()
    return { card, remote: grant.target }
  }

  private cards(a: Db03Actor, input: Json) {
    if (Object.hasOwn(input, 'messageId')) shape(input, 'cardId', 'messageId')
    else if (Object.hasOwn(input, 'delegationId')) shape(input, 'pending', 'createdMs', 'delegationId')
    else shape(input)
    this.access.require(a, 'a2a.cards')
    if (Object.keys(input).length) this.access.require(a, 'a2a.read')
    const local = this.deployments
      .visible(a, null, 'a2a')
      .filter((release) => standalone(release.config))
      .map((release) => release.summary())
    const permissions = this.access.permissions(a)
    const remote =
      permissions.has('a2a.send') || permissions.has('a2a.read')
        ? visible(this.db.a2a.a2aCards({ tenantId: a.tenant, spaceId: space(a) }), (r) => {
            this.target(a, r.card_id)
            return {
              cardId: r.card_id,
              version: r.app_version,
              name: r.name,
              connectionId: r.connection_id,
              connectionRevision: r.conn_rev,
            }
          })
        : []
    const page = permissions.has('a2a.read')
      ? this.history(a, input, new Set(remote.map((row) => row.cardId)))
      : { history: [] }
    return { local, remote, ...page }
  }

  private history(a: Db03Actor, input: Json, allowed: Set<string>) {
    const history: ReturnType<typeof summary>[] = []
    const card = input.cardId == null ? null : id(input, 'cardId')
    const message = input.messageId == null ? null : id(input, 'messageId')
    let before = input.createdMs == null ? null : positive(input, 'createdMs')
    let after = input.delegationId == null ? null : id(input, 'delegationId')
    let priority = input.pending != null && bool(input, 'pending') ? 1 : 0
    if (!allowed.size || (card && !allowed.has(card))) return { history }
    // A page of withdrawn cards must not hide later receipts or leak an unauthorized cursor.
    let last: Views['A2aListView'] | undefined
    for (;;) {
      const rows = this.db.a2a.a2aList({
        lastPriority: priority,
        beforeMs: before,
        afterId: after,
        card,
        message,
        tenantId: a.tenant,
        spaceId: space(a),
        actor: a.actor,
      })
      for (const row of rows) {
        if (!allowed.has(row.basis_id)) continue
        if (history.length === 100 && last) {
          return {
            history,
            next: {
              pending: last.priority === 1,
              createdMs: last.created_ms,
              delegationId: last.delegation_id,
            },
          }
        }
        history.push(summary(row))
        last = row
      }
      if (rows.length < 101) return { history }
      const tail = rows[rows.length - 1]
      before = tail.created_ms
      after = tail.delegation_id
      priority = tail.priority
    }
  }

  private get(tenant: string, key: string) {
    return found(this.db.a2a.a2aGet({ tenantId: tenant, delegationId: key }))
  }

  private owned(a: Db03Actor, key: string) {
    const r = this.get(a.tenant, key)
    if (a.actor !== r.actor) throw Failure.invisible()
    this.target(a, r.basis_id)
    return r
  }

  private view(a: Db03Actor, key: string) {
    this.access.require(a, 'a2a.read')
    const r = this.owned(a, key)
    return {
      ...summary(r),
      ...(r.remote_task != null ? { remoteTask: r.remote_task } : {}),
      ...(r.result_id != null
        ? { result: string(this.access.content(a, 'remote-result', r.result_id), 'text') }
        : {}),
    }
  }

  private original(a: Db03Actor, input: Json, target: Target) {
    const matches = this.db.a2a.a2aOriginal({
      tenantId: a.tenant,
      actor: a.actor,
      stepId: id(input, 'requestId'),
      target: target.card.connection_id,
      messageId: id(input, 'messageId'),
    })
    if (!matches.length) {
      for (const pending of this.db.a2a.a2aUnresolved({
        tenantId: a.tenant,
        actor: a.actor,
        basisId: id(input, 'cardId'),
      })) {
        const original = {
          ...input,
          requestId: pending.step_id,
          messageId: pending.message_id,
        }
        if (pending.request_hash === digest(original)) throw new Failure(409, 'A2A_PENDING_MESSAGE')
      }
      return null
    }
    if (matches.length !== 1 || matches[0].request_hash !== digest(input))
      throw new Failure(409, 'SUBMISSION_CONFLICT')
    return matches[0].delegation_id
  }

  // A purely outbound delegation never acquires a local execution slot or job lease.
  private async send(a: Db03Actor, input: Json) {
    shape(input, 'cardId', 'messageId', 'requestId', 'text')
    const card = id(input, 'cardId'),
      message = id(input, 'messageId'),
      body = plain(text(input, 'text', 10000), 10000)
    const target = this.db.transaction(() => {
      this.access.require(a, 'a2a.send')
      this.access.require(a, 'a2a.read')
      return this.target(a, card)
    })
    const existing = this.db.transaction(() => this.original(a, input, target))
    if (existing) return this.db.transaction(() => this.view(a, existing))
    if ((await inspect(target.remote)).digest !== target.card.digest)
      throw new Failure(409, 'A2A_CARD_CHANGED')
    let first = false
    const response = this.access.command(a, 'a2a.send', input, () => {
      this.access.require(a, 'a2a.read')
      const now = this.target(a, card)
      if (!sameTarget(now.remote, target.remote) || this.original(a, input, now) != null) throw conflict()
      const key = Database.id(),
        at = Date.now()
      this.budget.reserve(a, key, 'a2a.send', target.remote.unitE8)
      changed(
        this.db.collaboration.collabStart({
          tenantId: a.tenant,
          delegationId: key,
          jobId: null,
          stepId: id(input, 'requestId'),
          ordinal: 1,
          parentRun: null,
          rootRun: null,
          kind: 'remote',
          actor: a.actor,
          target: target.card.connection_id,
          version: target.card.conn_rev,
          basisId: card,
          requestHash: digest(input),
          messageId: message,
          childRun: null,
          childSpace: null,
          state: 'sending',
          createdMs: at,
          deadlineMs: at + target.remote.timeoutMs,
        }),
      )
      this.budget.sent(a, key)
      first = true
      return { id: key }
    })
    if (first) await this.transact(a, response.id, target.remote, 'SendMessage', message, body, 0)
    return this.db.transaction(() => this.view(a, response.id))
  }

  private async follow(a: Db03Actor, input: Json, cancel: boolean) {
    if (cancel) write(input, 'delegationId')
    else shape(input, 'delegationId')
    const key = id(input, 'delegationId')
    const start = this.db.transaction(() => {
      this.access.require(a, 'a2a.read')
      if (cancel) this.access.require(a, 'a2a.cancel')
      return this.owned(a, key)
    })
    if (terminal.has(start.state)) return this.db.transaction(() => this.view(a, key))
    const target = this.db.transaction(() => this.target(a, start.basis_id))
    if (start.remote_task == null)
      return this.db.transaction(() => {
        const row = this.owned(a, key)
        if (row.state === 'sending' && row.deadline_ms <= Date.now())
          this.record(a, row, pending, target.remote)
        return this.view(a, key)
      })
    const taskId = start.remote_task
    let rev = start.revision
    if (cancel) {
      let dispatch = false
      this.access.command(a, 'a2a.cancel', input, () => {
        const row = this.owned(a, key)
        revision(input, row.revision)
        if (row.revision !== start.revision || row.state === 'cancel_pending') throw conflict()
        this.record(
          a,
          row,
          { state: 'cancel_pending', task: taskId, context: row.context_id, text: null },
          target.remote,
        )
        dispatch = true
        return { id: key }
      })
      if (!dispatch) return this.db.transaction(() => this.view(a, key))
      rev++
    }
    await this.transact(a, key, target.remote, cancel ? 'CancelTask' : 'GetTask', taskId, null, rev)
    return this.db.transaction(() => this.view(a, key))
  }

  private async transact(
    a: Db03Actor,
    key: string,
    target: ModelTarget,
    method: Method,
    identity: string,
    body: string | null,
    rev: number,
  ) {
    let outcome: Outcome
    try {
      outcome = await call(target, method, identity, body)
    } catch (error) {
      if (!(error instanceof Failure)) throw error
      if (method !== 'SendMessage') return
      outcome = pending
    }
    this.db.transaction(() => {
      const row = this.owned(a, key)
      if (row.revision === rev && !terminal.has(row.state)) this.record(a, row, outcome, target)
    })
  }

  private record(a: Db03Actor, row: Views['A2aGetView'], outcome: Outcome, target: ModelTarget) {
    const key = row.delegation_id,
      previous = row.state,
      next = outcome.state
    if (terminal.has(previous)) throw conflict()
    if (row.remote_task != null && (row.remote_task !== outcome.task || row.context_id !== outcome.context))
      throw conflict()
    if ((previous === 'cancel_pending' && !terminal.has(next)) || next === previous) return
    if ((previous === 'unknown' || previous === 'sending') && next !== 'unknown')
      this.budget.settle(a, key, target.unitE8)
    const result =
      outcome.text == null ? null : this.access.putContent(a, 'remote-result', { text: outcome.text })
    changed(
      this.db.collaboration.collabChange({
        state: next,
        tenantId: a.tenant,
        delegationId: key,
        previousState: previous,
      }),
    )
    changed(
      this.db.collaboration.collabReceipt({
        tenantId: a.tenant,
        delegationId: key,
        revision: row.revision + 1,
        state: next,
        resultId: result,
        remoteTask: outcome.task,
        contextId: outcome.context,
        receivedMs: Date.now(),
      }),
    )
  }

  receive(proof: DeliveryProof, path: string, input: Json) {
    if (path === '/api/v1/a2a/inbound') return this.inbound.receive(proof, input)
    if (path !== '/api/v1/a2a/callback') throw Failure.invisible()
    shape(input, 'application', 'audience', 'space', 'cardId', 'delegationId', 'messageId', 'task')
    if (proof.source !== id(input, 'application') || proof.audience !== id(input, 'audience'))
      throw Failure.forbidden()
    return this.db.transaction(() => {
      this.access.consume('a2a', proof)
      const row = this.get(proof.tenant, id(input, 'delegationId'))
      if (row.basis_id !== id(input, 'cardId') || row.message_id !== id(input, 'messageId'))
        throw Failure.forbidden()
      const owner = row.actor,
        member = found(this.db.access.accessCurrent({ tenantId: proof.tenant, memberId: owner }))
      const a = {
        tenant: proof.tenant,
        actor: owner,
        space: id(input, 'space'),
        sessionId: '',
        identityEpoch: member.identity_epoch,
        node: false,
      }
      this.access.member(a, a.space)
      const target = this.target(a, row.basis_id)
      if (target.card.name !== proof.source) throw Failure.forbidden()
      this.record(a, row, task(input.task), target.remote)
      return { accepted: true }
    })
  }
}
