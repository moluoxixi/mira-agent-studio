import { request } from 'node:http'
import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  asObject,
  bool,
  changed,
  choice,
  conflict,
  envName,
  expected,
  found,
  hash,
  id,
  parseObject,
  positive,
  shape,
  type Actor,
  type Json,
} from '../core/public.ts'
import { GovernanceStore } from './store.generated.ts'

type Receiver = { port: number; token: string; reference: string }
type Delivery = { id: string; send: boolean; state: string }

function exchange(actor: Actor, receiver: Receiver, delivery: Delivery): Promise<string> {
  const body: Json = { deliveryId: delivery.id }
  if (delivery.send) body.recipient = hash(receiver.reference, actor.actor)
  return new Promise<string>((resolve) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: receiver.port,
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(2000),
        path: '/v1/reminders/' + (delivery.send ? 'send' : 'receipt'),
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + receiver.token },
      },
      (response) => {
        response.on('error', () => resolve('unknown'))
        if (response.statusCode == null || response.statusCode < 200 || response.statusCode >= 300) {
          response.destroy()
          resolve('unknown')
          return
        }
        let size = 0
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 1_048_576) {
            response.destroy()
            resolve('unknown')
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          try {
            const data = parseObject(Buffer.concat(chunks))
            shape(data, 'deliveryId', 'state')
            if (id(data, 'deliveryId') !== delivery.id) {
              resolve('unknown')
              return
            }
            resolve(choice(data, 'state', 'delivered', 'declined', 'missing', 'unknown'))
          } catch {
            resolve('unknown')
          }
        })
        response.on('close', () => resolve('unknown'))
      },
    )
    req.on('error', () => resolve('unknown'))
    req.end(JSON.stringify(body))
  })
}

export class Reminders {
  readonly #governanceStore: GovernanceStore
  private readonly db: Database
  private readonly access: Access
  constructor(db: Database, access: Access) {
    this.#governanceStore = new GovernanceStore(db)
    this.db = db
    this.access = access
    for (const tenant of db.config.tenants) this.receiver(id(tenant, 'tenant'))
  }

  private receiver(tenant: string): Receiver | undefined {
    const config = this.db.config
    const row = config.tenants.find((row) => row.tenant === tenant)
    if (!row || !Object.hasOwn(row, 'reminders')) return
    const route = asObject(row.reminders)
    shape(route, 'port', 'tokenEnv')
    const port = positive(route, 'port')
    const name = envName(route, 'tokenEnv'),
      token = config.environment[name]
    if (
      !config.rehearsal ||
      port > 65535 ||
      !token ||
      !/^[a-f0-9]{64}$/.test(token) ||
      !name.startsWith('MIRA_TEST_REMINDER')
    )
      throw Failure.invalid()
    return { port, token, reference: hash(config.installationId, tenant, String(port), token) }
  }

  private enabled(route: Views['ReminderRouteView'] | undefined | null, receiver?: Receiver) {
    return !!(route && receiver && route.enabled === 1 && route.receiver_ref === receiver.reference)
  }

  private settings(actor: Actor, receiver?: Receiver) {
    const route = this.#governanceStore.reminderRoute({ tenantId: actor.tenant })
    const consent = this.#governanceStore.reminderConsent({ tenantId: actor.tenant, actor: actor.actor })
    const enabled = this.enabled(route, receiver)
    const active = !!(
      enabled &&
      consent &&
      consent.enabled === 1 &&
      consent.expires_ms > Date.now() &&
      consent.route_revision === route?.revision
    )
    return {
      available: !!receiver,
      enabled,
      consent: active,
      revision: route?.revision ?? 0,
      consentRevision: consent?.revision ?? 0,
      expiresMs: active && consent ? consent.expires_ms : 0,
    }
  }

  handle(actor: Actor, op: string, input: Json) {
    if (input.channel !== 'enterprise') throw Failure.invalid()
    const { db, access } = this
    const { tenant } = actor
    const receiver = this.receiver(tenant)
    if (op === 'notices.settings')
      return db.transaction(() => {
        shape(input, 'channel')
        access.require(actor, op)
        return this.settings(actor, receiver)
      })
    if (!receiver) throw Failure.unavailable()
    if (op === 'notices.send' || op === 'notices.receipt')
      return this.deliver(actor, input, receiver, op === 'notices.send', false)
    if (op !== 'notices.route' && op !== 'notices.consent') throw Failure.invalid()
    return access.command(actor, op, input, () => {
      shape(input, 'requestId', 'channel', 'enabled', 'expectedRevision')
      const enabled = bool(input, 'enabled'),
        revision = expected(input)
      const route = this.#governanceStore.reminderRoute({ tenantId: tenant })
      if (op === 'notices.route') {
        if (revision !== (route?.revision ?? 0)) throw conflict()
        changed(
          this.#governanceStore.reminderSetRoute({
            tenantId: tenant,
            receiverRef: receiver.reference,
            enabled: Number(enabled),
            revision,
          }),
        )
      } else {
        const consent = this.#governanceStore.reminderConsent({ tenantId: tenant, actor: actor.actor })
        if (revision !== (consent?.revision ?? 0)) throw conflict()
        if (!route || (enabled && !this.enabled(route, receiver))) throw conflict()
        changed(
          this.#governanceStore.reminderSetConsent({
            tenantId: tenant,
            actor: actor.actor,
            routeRevision: route.revision,
            enabled: Number(enabled),
            expiresMs: Date.now() + (enabled ? 30 * 86400000 : 0),
            revision,
          }),
        )
      }
      return { channel: 'enterprise', enabled, revision: revision + 1 }
    })
  }

  private authorize(actor: Actor, receiver: Receiver, notice: string, sending: boolean) {
    this.access.require(actor, 'governance.inspect')
    this.access.require(actor, 'notices.receipt')
    if (sending) this.access.require(actor, 'notices.send')
    found(
      this.#governanceStore.noticesCurrent({
        tenantId: actor.tenant,
        noticeId: notice,
        recipient: actor.actor,
        expiresMs: Date.now(),
      }),
    )
    const state = this.settings(actor, receiver)
    if (!state.consent) throw Failure.forbidden()
    return state
  }
  private current(actor: Actor, receiver: Receiver, notice: string, sending: boolean) {
    const state = this.authorize(actor, receiver, notice, sending)
    const row = found(
      this.#governanceStore.reminderItem({
        tenantId: actor.tenant,
        noticeId: notice,
        recipient: actor.actor,
      }),
    )
    if (
      row.receiver_ref !== receiver.reference ||
      row.route_revision !== state.revision ||
      row.consent_revision !== state.consentRevision
    )
      throw Failure.forbidden()
    return row
  }
  private async deliver(actor: Actor, input: Json, receiver: Receiver, send: boolean, automatic: boolean) {
    if (send) shape(input, 'requestId', 'noticeId', 'channel')
    else shape(input, 'noticeId', 'channel')
    const { db, access } = this,
      { tenant } = actor,
      notice = id(input, 'noticeId')
    if (send)
      access.command(
        actor,
        automatic ? 'notices.enterprise.auto' : 'notices.send',
        input,
        () => {
          const grant = this.authorize(actor, receiver, notice, true)
          this.#governanceStore.reminderPrepare({
            tenantId: tenant,
            noticeId: notice,
            deliveryId: Database.id(),
            recipient: actor.actor,
            receiverRef: receiver.reference,
            routeRevision: grant.revision,
            consentRevision: grant.consentRevision,
            createdMs: Date.now(),
          })
          return { deliveryId: this.current(actor, receiver, notice, true).delivery_id }
        },
        'notices.send',
        () => this.current(actor, receiver, notice, true),
      )
    await access.refreshIfExpiring(actor)
    const delivery = db.transaction(() => {
      const item = this.current(actor, receiver, notice, send)
      const state = item.state
      const claim = send && state === 'prepared'
      if (claim) {
        db.requireRecovery()
        changed(this.#governanceStore.reminderClaim({ tenantId: tenant, noticeId: notice }))
      }
      return { id: item.delivery_id, send: claim, state }
    })
    if (delivery.send || ['unknown', 'sending', 'missing'].includes(delivery.state)) {
      const state = await exchange(actor, receiver, delivery)
      db.transaction(() => {
        const now = Date.now()
        this.#governanceStore.reminderObserve({
          state,
          checkedMs: now,
          deliveredMs: state === 'delivered' ? now : null,
          tenantId: tenant,
          noticeId: notice,
          deliveryId: delivery.id,
        })
      })
    }
    return db.transaction(() => {
      const row = this.current(actor, receiver, notice, send)
      return {
        deliveryId: row.delivery_id,
        state: row.state,
        ...(row.delivered_ms != null ? { deliveredMs: row.delivered_ms } : {}),
      }
    })
  }

  async flush(actor: Actor) {
    const receiver = this.receiver(actor.tenant)
    if (!receiver) return
    try {
      const pending = this.db.transaction(() => {
        const rights = this.access.permissions(actor)
        if (
          !['governance.inspect', 'notices.send', 'notices.receipt'].every((key) => rights.has(key)) ||
          !this.settings(actor, receiver).consent
        )
          return []
        return this.#governanceStore.reminderPending({
          tenantId: actor.tenant,
          recipient: actor.actor,
          expiresMs: Date.now(),
        })
      })
      for (const row of pending) {
        const noticeId = row.notice_id
        await this.deliver(
          actor,
          { channel: 'enterprise', noticeId, requestId: 'reminder-' + noticeId },
          receiver,
          true,
          true,
        )
      }
    } catch (error) {
      // Lost rights or an unavailable receiver do not undo the committed incident.
      if (!(error instanceof Failure)) throw error
    }
  }
}
