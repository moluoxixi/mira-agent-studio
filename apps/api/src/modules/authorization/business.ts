import { receiveEvent } from './events.ts'
import { z } from 'zod'
import { requireThat, Failure } from '../tenant-knowledge/public.ts'
import { code, now, random, hash, basic, type Request, type Output, type Person } from './session.ts'

import { action, inputs } from './contracts.ts'
import { assignedInventory } from './assignments.ts'
import { AgentWork } from './agents.ts'
const prepare = z.strictObject({ op: z.literal('prepare'), id: code, action, args: z.unknown() })
const command = z.strictObject({
  op: z.enum(['confirm', 'continue', 'cancel', 'recover', 'renew', 'complete']),
  id: code,
  revision: z.int().positive(),
})
const check = z.strictObject({
  tenant: code,
  client: code,
  actor: code,
  callId: code,
  permitId: code,
  action,
  requestHash: code,
  dispatchEpoch: code,
  operationId: z.string(),
  intentRevision: z.int(),
  interactionId: z.string(),
})
type Task = {
  id: string
  tenant: string
  team: string
  actor: string
  session: string
  action: z.infer<typeof action>
  args: string
  origin_hash: string
  chain: string
  state: string
  revision: number
  intent: string
  intent_expires: number
  intent_revision: number
  interaction: string
  interaction_revision: number
  interaction_round: number
  interaction_expires: number
  operation: string
  result: string
  created: number
  execution: string
  attempt: number
  step: string
  occurrence: number
  receipt_result: string
  progress: string
  was_cancelled: number
}
const writing = (a: string) => a === 'stock.submit' || a === 'stock.cancel'

export class Workbench extends AgentWork {
  private task(p: Person, id: string) {
    const t = this.db
      .prepare('SELECT * FROM observed_task WHERE tenant=? AND team=? AND actor=? AND id=?')
      .get(this.cfg.tenant, this.cfg.team, p.actor, id) as unknown as Task | undefined
    requireThat(t && p.actions.includes(t.action), 'NOT_VISIBLE')
    return t
  }
  private visible(t: Task, p: Person) {
    const read = p.actions.includes('stock.receipt')
    const result = t.result ? JSON.parse(t.result) : undefined
    if (result && read) {
      if (t.receipt_result) Object.assign(result, JSON.parse(t.receipt_result))
      if (t.progress) {
        const progress = JSON.parse(t.progress)
        if (progress.revision > (result.revision ?? 0)) Object.assign(result, progress)
      }
      if (t.was_cancelled) result.status = 'cancelled'
    }
    return {
      id: t.id,
      action: t.action,
      args: JSON.parse(t.args),
      state: t.state,
      revision: t.revision,
      created: t.created,
      ...(t.chain !== 'workbench'
        ? {
            jobId: t.execution,
            answer: this.answer(t, p),
            agentId: t.step,
            handoverPending: t.state === 'waiting' && t.interaction_revision > 1,
          }
        : {}),
      ...(t.operation ? { operationId: t.operation } : {}),
      ...(result ? { result } : {}),
      ...(t.session !== p.session && ['draft', 'waiting', 'ready'].includes(t.state)
        ? { otherSession: true }
        : {}),
      ...(t.state === 'waiting' &&
      t.session === p.session &&
      !(t.chain !== 'workbench' && t.interaction_revision > 1)
        ? { url: this.cfg.gateway + '/gateway/v1/interactions/' + t.interaction + '/start' }
        : {}),
    }
  }
  private context(p: Person) {
    return { tenant: this.cfg.tenant, team: this.cfg.team, actor: p.actor, session: p.session }
  }
  private async gateway(path: string, text: string) {
    const c = this.cfg
    const response = await fetch(c.gateway + '/gateway/v1/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      headers: { authorization: basic(c.clientId, c.gatewayKey), 'content-type': 'application/json' },
      body: text,
    })
    if (!response.ok && path === 'invocations' && [403, 429, 502, 503].includes(response.status)) {
      const problem = await response.json().catch(() => null)
      if (problem?.error === 'target_authorization_unavailable')
        throw new Failure('TARGET_AUTHORIZATION_UNAVAILABLE')
    }
    if (!response.ok)
      throw new Failure(
        response.status === 409
          ? 'SUBMISSION_CONFLICT'
          : response.status === 403
            ? 'FORBIDDEN'
            : response.status === 400
              ? 'INVALID_REQUEST'
              : response.status === 404
                ? 'NOT_VISIBLE'
                : 'CAPABILITY_UNAVAILABLE',
      )
    return z.record(z.string(), z.unknown()).parse(await response.json())
  }
  private async permit(req: Request) {
    const c = this.cfg
    requireThat(
      !req.origin && hash(req.authorization ?? '') === hash(basic(c.clientId, c.callbackKey)),
      'UNAUTHENTICATED',
    )
    const r = check.parse(req.body)
    requireThat(r.client === c.clientId && r.tenant === c.tenant, 'FORBIDDEN')
    const record = () =>
      this.db
        .prepare(
          `SELECT p.session,p.consumed,p.epoch,t.operation,t.intent_revision,t.intent_expires FROM dispatch_permit p
     JOIN business_task t ON t.id=p.task AND t.revision=p.revision AND t.session=p.session
     WHERE t.tenant=? AND t.team=? AND t.actor=? AND t.action=? AND t.state='sending' AND t.id=? AND p.id=?
      AND p.request_hash=? AND COALESCE(p.interaction,'')=? AND p.expires>?`,
        )
        .get(c.tenant, c.team, r.actor, r.action, r.callId, r.permitId, r.requestHash, r.interactionId, now())
    const initial = record()
    requireThat(initial, 'FORBIDDEN')
    const p = await this.current(String(initial.session))
    requireThat(p.actor === r.actor && p.actions.includes(r.action), 'FORBIDDEN')
    const t = this.task(p, r.callId)
    if (t.chain !== 'workbench') this.validateAgent(p, t, !!r.interactionId)
    return this.transaction(() => {
      const row = record()
      requireThat(row && this.local(p.session), 'FORBIDDEN')
      if (req.path.endsWith('/consume')) {
        requireThat(
          !row.consumed &&
            (!row.operation || row.operation === r.operationId) &&
            (!writing(r.action) ||
              (r.operationId &&
                Number(row.intent_expires) > now() &&
                Number(row.intent_revision) + 1 === r.intentRevision)),
          'FORBIDDEN',
        )
        requireThat(
          this.db
            .prepare(
              'UPDATE dispatch_permit SET consumed=?,epoch=?,operation=?,intent_revision=? WHERE id=? AND consumed IS NULL',
            )
            .run(Date.now(), r.dispatchEpoch, r.operationId, r.intentRevision, r.permitId).changes,
          'SUBMISSION_CONFLICT',
        )
      }
      return {
        permitId: r.permitId,
        callId: r.callId,
        requestHash: r.requestHash,
        dispatchEpoch: r.dispatchEpoch,
        expiresAt: Date.now() + 3000,
      }
    })
  }
  private async refresh(p: Person, t: Task, cancel = false) {
    const result = await this.gateway(
      cancel ? 'interactions/cancel' : 'interactions/resolve',
      JSON.stringify({
        ...this.context(p),
        callId: t.id,
        interactionId: t.interaction,
        ...(cancel ? { stateRevision: t.interaction_revision, command: t.id } : {}),
      }),
    )
    const state =
      result.status === 'ready'
        ? t.chain === 'workbench' || this.validateAgent(p, t, false, true)
          ? 'ready'
          : 'waiting'
        : result.status === 'waiting'
          ? 'waiting'
          : result.status === 'expired'
            ? 'expired'
            : 'cancelled'
    this.db
      .prepare(
        `UPDATE business_task SET state=?,interaction_revision=?,revision=revision+1 WHERE id=? AND revision=? AND (state<>? OR interaction_revision<>?)`,
      )
      .run(state, z.int().parse(result.stateRevision), t.id, t.revision, state, Number(result.stateRevision))
    const updated = this.task(p, t.id)
    this.finishAgent(updated)
    return this.visible(updated, p)
  }
  private async invoke(p: Person, t: Task, op: string) {
    if (t.chain !== 'workbench' && op !== 'recover') this.validateAgent(p, t, op === 'continue')
    const next = t.revision + 1,
      permitId = random(),
      expiresAt = now() + 30,
      continuing = op === 'continue'
    const renew = op === 'renew',
      expected = t.intent_revision + (renew && t.interaction && writing(t.action) ? 1 : 0)
    const intentRef = renew ? random() : (t.intent ?? random()),
      intentExpires = renew ? now() + 300 : (t.intent_expires ?? now() + 300)
    requireThat(op === 'recover' || !writing(t.action) || intentExpires > now(), 'RECONFIRM_REQUIRED')
    const payload = JSON.stringify({
      ...this.context(p),
      mode: 'user',
      action: t.action,
      args: JSON.parse(t.args),
      chain: t.chain,
      execution: t.execution,
      attempt: t.attempt,
      step: t.step,
      occurrence: t.occurrence,
      callId: t.id,
      permitId,
      expiresAt,
      intentRef,
      intentExpires,
      intentRevision: expected,
      ...(renew ? { renew: true } : {}),
      ...(continuing
        ? {
            ref: {
              interactionId: t.interaction,
              interactionRevision: t.interaction_round,
              stateRevision: t.interaction_revision,
              command: random(),
            },
          }
        : {}),
    })
    this.transaction(() => {
      requireThat(
        this.db
          .prepare(
            `UPDATE business_task SET state='sending',revision=?,intent=?,intent_expires=?,intent_revision=?,session=? WHERE id=? AND revision=? AND session=?`,
          )
          .run(next, intentRef, intentExpires, expected, p.session, t.id, t.revision, t.session).changes,
        'SUBMISSION_CONFLICT',
      )
      this.db
        .prepare(
          'INSERT INTO dispatch_permit(id,task,request_hash,session,revision,interaction,expires) VALUES(?,?,?,?,?,?,?)',
        )
        .run(permitId, t.id, hash(payload), p.session, next, continuing ? t.interaction : null, expiresAt)
    })
    try {
      const r = await this.gateway(op === 'recover' ? 'operations/resolve' : 'invocations', payload)
      const waiting = r.status === 'interaction_required'
      const operation = r.operationId ? code.parse(r.operationId) : null
      const state = waiting
        ? 'waiting'
        : r.status === 'unknown'
          ? 'unknown'
          : r.status === 'unsent'
            ? 'expired'
            : 'finished'
      if (waiting) requireThat(r.callId === t.id && Number(r.interactionRevision) > 0)
      const intent = state === 'expired' ? z.int().nonnegative().parse(r.intentRevision) : expected
      requireThat(
        this.db
          .prepare(
            `UPDATE business_task SET state=?,revision=revision+1,interaction=?,interaction_revision=?,interaction_round=?,interaction_expires=?,intent_revision=?,operation=?,result=?
         WHERE id=? AND revision=? AND state='sending'`,
          )
          .run(
            state,
            waiting ? code.parse(r.interactionId) : null,
            waiting ? z.int().parse(r.stateRevision) : null,
            waiting ? z.int().parse(r.interactionRevision) : null,
            waiting ? z.int().parse(r.expiresAt) : null,
            intent,
            operation,
            waiting || state === 'expired' ? null : JSON.stringify(r),
            t.id,
            next,
          ).changes,
        'SUBMISSION_CONFLICT',
      )
      const user = await this.current(p.session)
      const updated = this.task(user, t.id)
      this.finishAgent(updated)
      return this.visible(updated, user)
    } catch (e) {
      this.db
        .prepare(
          `UPDATE business_task SET state=?,revision=revision+1 WHERE id=? AND revision=? AND state='sending'`,
        )
        .run(writing(t.action) ? 'unknown' : 'failed', t.id, next)
      throw e
    }
  }
  private async business(p: Person, body: unknown) {
    const { op } = z.object({ op: z.string() }).parse(body)
    if (op === 'availability') {
      z.strictObject({ op: z.literal('availability') }).parse(body)
      requireThat(
        p.actions.some((a) => action.safeParse(a).success),
        'FORBIDDEN',
      )
      const result = z
        .strictObject({
          state: z.enum(['ready', 'target_unverified', 'package_review_required']),
          actions: z.array(action),
        })
        .parse(await this.gateway('availability', JSON.stringify(this.context(p))))
      return { state: result.state, actions: result.actions.filter((a) => p.actions.includes(a)) }
    }
    const c = this.cfg
    this.db
      .prepare(
        `UPDATE business_task SET state=CASE WHEN state='sending' THEN
    CASE WHEN action IN ('stock.submit','stock.cancel') THEN 'unknown' ELSE 'failed' END ELSE 'expired' END,revision=revision+1
    WHERE tenant=? AND team=? AND actor=? AND ((state='sending' AND NOT EXISTS(SELECT 1 FROM dispatch_permit p
     WHERE p.task=business_task.id AND p.revision=business_task.revision AND p.expires>?))
      OR (state IN ('waiting','ready') AND interaction_expires<=?))`,
      )
      .run(c.tenant, c.team, p.actor, now(), now())
    if (op === 'list') {
      this.settleAgents()
      const items = this.db
        .prepare(
          'SELECT * FROM observed_task WHERE tenant=? AND team=? AND actor=? ORDER BY created DESC LIMIT 100',
        )
        .all(c.tenant, c.team, p.actor) as unknown as Task[]
      return { items: items.filter((t) => p.actions.includes(t.action)).map((t) => this.visible(t, p)) }
    }
    if (op === 'prepare') {
      const x = prepare.parse(body)
      requireThat(p.actions.includes(x.action), 'FORBIDDEN')
      const args = JSON.stringify(inputs[x.action].parse(x.args))
      if (x.action === 'stock.cancel') {
        const previous = this.db
          .prepare(
            "SELECT * FROM observed_task WHERE operation=? AND tenant=? AND team=? AND actor=? AND action='stock.submit'",
          )
          .get(JSON.parse(args).original, c.tenant, c.team, p.actor) as unknown as Task | undefined
        if (previous)
          requireThat(this.visible(previous, p).result?.status === 'pending', 'SUBMISSION_CONFLICT')
      }
      const digest = hash(JSON.stringify([x.action, args]))
      this.db
        .prepare(
          `INSERT OR IGNORE INTO business_task(id,tenant,team,actor,session,action,args,origin_hash,chain,state,created,execution,step)
        VALUES(?,?,?,?,?,?,?,?,?,'draft',?,?,?)`,
        )
        .run(
          x.id,
          c.tenant,
          c.team,
          p.actor,
          p.session,
          x.action,
          args,
          digest,
          'workbench',
          Date.now(),
          x.id,
          'inventory',
        )
      const t = this.task(p, x.id)
      requireThat(t.origin_hash === digest, 'SUBMISSION_CONFLICT')
      return this.visible(t, p)
    }
    if (op === 'status') {
      const t = this.task(p, z.strictObject({ op: z.string(), id: code }).parse(body).id)
      if (t.session === p.session && ['waiting', 'ready'].includes(t.state)) return this.refresh(p, t)
      return this.visible(t, p)
    }
    const x = command.parse(body)
    const t = this.task(p, x.id)
    if (x.op === 'complete') {
      requireThat(t.revision === x.revision, 'SUBMISSION_CONFLICT')
      this.complete(p, t, x.revision)
      return this.visible(this.task(p, x.id), p)
    }
    requireThat(
      t.revision === x.revision && (t.session === p.session || x.op === 'recover' || x.op === 'renew'),
      'SUBMISSION_CONFLICT',
    )
    if (x.op === 'cancel') {
      if (['waiting', 'ready'].includes(t.state)) return this.refresh(p, t, true)
      requireThat(t.state === 'draft', 'SUBMISSION_CONFLICT')
      this.db
        .prepare("UPDATE business_task SET state='cancelled',revision=revision+1 WHERE id=? AND revision=?")
        .run(t.id, t.revision)
      const updated = this.task(p, t.id)
      this.finishAgent(updated)
      return this.visible(updated, p)
    }
    requireThat(
      (x.op === 'confirm' && t.state === 'draft') ||
        (x.op === 'continue' && t.state === 'ready') ||
        (x.op === 'renew' && t.state === 'expired') ||
        (x.op === 'recover' && t.state === 'unknown' && writing(t.action)),
      'SUBMISSION_CONFLICT',
    )
    return this.invoke(p, t, x.op)
  }
  async route(req: Request): Promise<Output> {
    if (req.path === '/api/assigned-inventory' || req.path.startsWith('/api/gateway/assignments/'))
      return { payload: await assignedInventory(this, req, (text) => this.gateway('invocations', text)) }
    if (req.path === '/api/agent-tools') return { payload: await this.agentRequest(req) }
    if (req.path === '/api/enterprise/events' || req.path === '/api/gateway/events') {
      const payload = receiveEvent(this, req)
      this.settleAgents()
      return { payload }
    }
    if (req.path === '/api/oidc/callback') return this.callback(req)
    if (req.path === '/api/backchannel/logout') {
      const result = await this.backchannel(String(req.body))
      this.settleAgents()
      return result
    }
    if (req.path.startsWith('/api/gateway/dispatch-authorizations/'))
      return { payload: await this.permit(req) }
    const c = this.cfg
    requireThat(req.origin === c.origin && !req.authorization, 'FORBIDDEN')
    if (req.path === '/api/oidc') return this.begin(req.body)
    if (req.path === '/api/logout') {
      const out = await this.logout(req)
      this.settleAgents()
      return out
    }
    const session = this.session(req)
    if (req.path === '/api/start' && !this.local(session))
      return { payload: { gate: 'login', sso: true, enterpriseOnly: true } }
    const p = await this.current(session)
    requireThat(!req.actor || req.actor === p.actor, 'FORBIDDEN')
    if (req.path === '/api/start' || req.path === '/api/state') {
      const admin = p.admin && p.actions.includes('gateway.admin')
      const team = { id: c.team, name: c.teamName }
      return {
        payload: {
          me: { id: p.actor, name: p.name, login: p.subject, teams: [team] },
          team: { ...team, agents: [], services: [] },
          role: admin ? 'owner' : 'member',
          authorization: {
            tenant: c.tenant,
            actions: p.actions,
            admin,
            approve: p.admin && p.actions.includes('platform.approve'),
            configure: p.admin && p.actions.includes('platform.edit'),
          },
          stamp: String(p.access_revision),
        },
      }
    }
    if (req.path === '/api/sync')
      return { payload: { changed: String(p.access_revision) !== (req.body as { stamp: string }).stamp } }
    if (req.path === '/api/business') return { payload: await this.business(p, req.body) }
    if (req.path === '/api/gateway-admin') {
      requireThat(p.admin && p.actions.includes('gateway.admin'), 'FORBIDDEN')
      return {
        payload: await this.gateway(
          'admin/policies',
          JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(req.body), ...this.context(p) }),
        ),
      }
    }
    throw new Failure('NOT_VISIBLE')
  }
}
