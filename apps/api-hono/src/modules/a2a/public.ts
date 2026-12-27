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
  type Row,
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
type Target = { card: Row; remote: ModelTarget }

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
function summary(r: Row) {
  return {
    delegationId: r.text('delegation_id'),
    messageId: r.text('message_id'),
    cardId: r.text('basis_id'),
    state: r.text('state'),
    revision: r.number('revision'),
    createdMs: r.number('created_ms'),
  }
}
function visible<T>(rows: Row[], read: (r: Row) => T) {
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
    if (bind) write(input, 'id', 'version', 'digest')
    else shape(input, 'id', 'version')
    const key = id(input, 'id'),
      version = positive(input, 'version')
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
        this.db.update(
          'a2a.bind',
          a.tenant,
          cardId,
          a.space,
          key,
          version,
          allowed.revision,
          card.name,
          card.version,
          card.digest,
          this.access.putContent(a, 'agent-card', card.document),
          a.actor,
          Date.now(),
        ),
      )
      return { cardId, digest: card.digest }
    })
  }

  private target(a: Db03Actor, key: string): Target {
    const card = found(this.db.one('a2a.card', a.tenant, a.space, key))
    const grant = this.grant(a, card.text('connection_id'), card.number('conn_rev'))
    if (
      grant.revision !== card.number('grant_rev') ||
      card.text('digest') !== digest(this.access.content(a, 'agent-card', card.text('content_id')))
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
        ? visible(this.db.all('a2a.cards', a.tenant, a.space), (r) => {
            this.target(a, r.text('card_id'))
            return {
              cardId: r.text('card_id'),
              version: r.text('app_version'),
              name: r.text('name'),
              connectionId: r.text('connection_id'),
              connectionRevision: r.number('conn_rev'),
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
    let last: Row | undefined
    for (;;) {
      const rows = this.db.all('a2a.list', priority, before, after, card, message, a.tenant, a.space, a.actor)
      for (const row of rows) {
        if (!allowed.has(row.text('basis_id'))) continue
        if (history.length === 100 && last) {
          return {
            history,
            next: {
              pending: last.number('priority') === 1,
              createdMs: last.number('created_ms'),
              delegationId: last.text('delegation_id'),
            },
          }
        }
        history.push(summary(row))
        last = row
      }
      if (rows.length < 101) return { history }
      const tail = rows[rows.length - 1]!
      before = tail.number('created_ms')
      after = tail.text('delegation_id')
      priority = tail.number('priority')
    }
  }

  private get(tenant: string, key: string) {
    return found(this.db.one('a2a.get', tenant, key))
  }

  private owned(a: Db03Actor, key: string) {
    const r = this.get(a.tenant, key)
    if (a.actor !== r.text('actor')) throw Failure.invisible()
    this.target(a, r.text('basis_id'))
    return r
  }

  private view(a: Db03Actor, key: string) {
    this.access.require(a, 'a2a.read')
    const r = this.owned(a, key)
    return {
      ...summary(r),
      ...(r.fields.remote_task != null ? { remoteTask: r.text('remote_task') } : {}),
      ...(r.fields.result_id != null
        ? { result: string(this.access.content(a, 'remote-result', r.text('result_id')), 'text') }
        : {}),
    }
  }

  private original(a: Db03Actor, input: Json, target: Target) {
    const matches = this.db.all(
      'a2a.original',
      a.tenant,
      a.actor,
      id(input, 'requestId'),
      target.card.text('connection_id'),
      id(input, 'messageId'),
    )
    if (!matches.length) {
      for (const pending of this.db.all('a2a.unresolved', a.tenant, a.actor, id(input, 'cardId'))) {
        const original = {
          ...input,
          requestId: pending.text('step_id'),
          messageId: pending.text('message_id'),
        }
        if (pending.text('request_hash') === digest(original)) throw new Failure(409, 'A2A_PENDING_MESSAGE')
      }
      return null
    }
    if (matches.length !== 1 || matches[0].text('request_hash') !== digest(input))
      throw new Failure(409, 'SUBMISSION_CONFLICT')
    return matches[0].text('delegation_id')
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
    if ((await inspect(target.remote)).digest !== target.card.text('digest'))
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
        this.db.update(
          'collab.start',
          a.tenant,
          key,
          null,
          id(input, 'requestId'),
          1,
          null,
          null,
          'remote',
          a.actor,
          target.card.text('connection_id'),
          target.card.number('conn_rev'),
          card,
          digest(input),
          message,
          null,
          null,
          'sending',
          at,
          at + target.remote.timeoutMs,
        ),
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
    if (terminal.has(start.text('state'))) return this.db.transaction(() => this.view(a, key))
    const target = this.db.transaction(() => this.target(a, start.text('basis_id')))
    if (start.fields.remote_task == null)
      return this.db.transaction(() => {
        const row = this.owned(a, key)
        if (row.text('state') === 'sending' && row.number('deadline_ms') <= Date.now())
          this.record(a, row, pending, target.remote)
        return this.view(a, key)
      })
    const taskId = start.text('remote_task')
    let rev = start.number('revision')
    if (cancel) {
      let dispatch = false
      this.access.command(a, 'a2a.cancel', input, () => {
        const row = this.owned(a, key)
        revision(input, row.number('revision'))
        if (row.number('revision') !== start.number('revision') || row.text('state') === 'cancel_pending')
          throw conflict()
        this.record(
          a,
          row,
          { state: 'cancel_pending', task: taskId, context: row.text('context_id'), text: null },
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
      if (row.number('revision') === rev && !terminal.has(row.text('state')))
        this.record(a, row, outcome, target)
    })
  }

  private record(a: Db03Actor, row: Row, outcome: Outcome, target: ModelTarget) {
    const key = row.text('delegation_id'),
      previous = row.text('state'),
      next = outcome.state
    if (terminal.has(previous)) throw conflict()
    if (
      row.fields.remote_task != null &&
      (row.text('remote_task') !== outcome.task || row.text('context_id') !== outcome.context)
    )
      throw conflict()
    if ((previous === 'cancel_pending' && !terminal.has(next)) || next === previous) return
    if ((previous === 'unknown' || previous === 'sending') && next !== 'unknown')
      this.budget.settle(a, key, target.unitE8)
    const result =
      outcome.text == null ? null : this.access.putContent(a, 'remote-result', { text: outcome.text })
    changed(this.db.update('collab.change', next, a.tenant, key, previous))
    changed(
      this.db.update(
        'collab.receipt',
        a.tenant,
        key,
        row.number('revision') + 1,
        next,
        result,
        outcome.task,
        outcome.context,
        Date.now(),
      ),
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
      if (row.text('basis_id') !== id(input, 'cardId') || row.text('message_id') !== id(input, 'messageId'))
        throw Failure.forbidden()
      const owner = row.text('actor'),
        member = found(this.db.one('access.current', proof.tenant, owner))
      const a = {
        tenant: proof.tenant,
        actor: owner,
        space: id(input, 'space'),
        sessionId: '',
        identityEpoch: member.number('identity_epoch'),
        node: false,
      }
      this.access.member(a, a.space)
      const target = this.target(a, row.text('basis_id'))
      if (target.card.text('name') !== proof.source) throw Failure.forbidden()
      this.record(a, row, task(input.task), target.remote)
      return { accepted: true }
    })
  }
}
