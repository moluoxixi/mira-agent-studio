import { adapters } from './adapters.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  body,
  cookie,
  ensure,
  equal,
  escape,
  page,
  seconds,
  secret,
  setCookie,
  sha,
  unique,
} from '../../shared/src/authority.ts'
import { type Interaction } from './journal.ts'
import { Credentials } from './credentials.ts'
import { tools, stockReadGroup } from './config.ts'

type Transaction = {
  kind: 'identity' | 'oauth'
  id: string
  browser: string
  verifier: string
  nonce: string
  expires: number
}
const start = (id: string) => '/gateway/v1/interactions/' + id + '/start'
const redirect = (res: ServerResponse, location: string) => {
  res.writeHead(303, { location })
  res.end()
}
export class Interactions {
  readonly credentials: Credentials
  private readonly transactions = new Map<string, Transaction>()
  private readonly signed = new Map<string, { actor: string; expires: number }>()
  constructor(credentials: Credentials) {
    this.credentials = credentials
  }
  private authorize(res: ServerResponse, i: Interaction, kind: Transaction['kind']) {
    const { cfg, md } = this.credentials.authority
    const login = kind === 'identity'
    const client = login ? cfg.login : cfg.downstream
    const state = secret(),
      verifier = secret(),
      browser = secret(),
      nonce = secret()
    ensure(this.transactions.size < 4096, 429)
    this.transactions.set(sha(state), {
      kind,
      id: i.id,
      browser: sha(browser),
      nonce,
      verifier,
      expires: i.expires,
    })
    setCookie(res, cfg.origin, 'gw_flow_' + i.id, browser, 300)
    const params = new URLSearchParams({
      client_id: client.id,
      redirect_uri: cfg.origin + '/' + kind + '/callback',
      response_type: 'code',
      code_challenge_method: 'S256',
      code_challenge: sha(verifier),
      state,
      ...(!login && cfg.dpop ? { dpop_jkt: cfg.dpop.jkt } : {}),
      ...(login ? { scope: 'openid', nonce } : { scope: i.action, resource: cfg.resource }),
    })
    redirect(res, md.authorization_endpoint + '?' + params)
  }
  private refreshSeconds(i: Interaction) {
    const { journal } = this.credentials
    if (i.action !== 'stock.read' || !journal.cfg.sharedVault?.rotateReads) return
    const call = journal.db.prepare('SELECT origin FROM calls WHERE id=?').get(i.call)
    if (call?.origin !== 'external') return
    return journal.active().rules.find((r) => r.mode === 'portal' && r.action === i.action)?.refreshSeconds
  }
  private live(i: Interaction) {
    const { journal } = this.credentials
    ensure(i.state === 'waiting' && i.expires > seconds(), 409, 'closed_interaction')
    ensure(
      !journal.db
        .prepare('SELECT 1 FROM blocked WHERE id IN(?,?)')
        .get(i.authorization, 'subject:' + i.actor),
      403,
      'revoked',
    )
    ensure(
      journal.db
        .prepare("SELECT 1 FROM calls WHERE id=? AND policy=? AND state='waiting'")
        .get(i.call, journal.active().version),
      409,
      'changed_policy',
    )
  }
  async handle(req: IncomingMessage, res: ServerResponse, u: URL) {
    const { authority, journal } = this.credentials
    const { cfg } = authority
    for (const [k, t] of this.transactions) if (t.expires <= seconds()) this.transactions.delete(k)
    for (const [k, s] of this.signed) if (s.expires <= seconds()) this.signed.delete(k)
    if (req.method === 'GET' && ['/identity/callback', '/oauth/callback'].includes(u.pathname)) {
      const params = unique(u.searchParams)
      const state = sha(params.state ?? '')
      const t = this.transactions.get(state)
      ensure(
        t &&
          t.kind + '/callback' === u.pathname.slice(1) &&
          t.browser === sha(cookie(req, 'gw_flow_' + t.id)),
        400,
        'invalid_state',
      )
      this.transactions.delete(state)
      const i = journal.interaction(t.id)
      this.live(i)
      ensure(!params.iss || params.iss === cfg.issuer, 400, 'untrusted_issuer')
      if (params.error || !params.code) {
        if (t.kind === 'oauth') journal.write(() => journal.transition(i, 'denied'))
        return page(res, '未授权', '<p>没有发送业务请求。请返回原应用。</p>')
      }
      if (t.kind === 'identity') {
        const actor = await authority.identity(params.code, t.verifier, t.nonce)
        ensure(actor === i.actor, 403, 'different_user')
        const session = secret()
        this.signed.set(sha(session), { actor, expires: seconds() + 300 })
        setCookie(res, cfg.origin, 'gw_person', session, 300)
        return redirect(res, start(i.id))
      }
      const grant = await adapters.oauth(authority, params.code, t.verifier)
      const expires = await this.credentials.verify(grant.access_token, i.actor, 'user', i.action)
      this.live(journal.interaction(i.id))
      const duration = this.refreshSeconds(i)
      const until = duration ? Math.min(i.expires, seconds() + duration) : i.expires
      if (duration)
        ensure(
          grant.refresh_token && (!('scope' in grant) || grant.scope === i.action),
          403,
          'rotation_unavailable',
        )
      // Serialize the final live check and first deposit with cancellation.
      // A losing callback must never delete or replace the winner's material.
      journal.write(() => {
        this.live(journal.interaction(i.id))
        journal.transition(i, 'ready')
        journal.audit('issued', i.call, 'oauth')
        this.credentials.first.put(i.id, {
          ...(duration ? { renewal: { token: grant.refresh_token!, expires: until } } : {}),
          token: grant.access_token,
          domain: i.domain,
          expires: Math.min(expires, until),
          until: 0,
        })
      })
      return page(res, '授权已完成', '<p>还没有发送业务请求。请返回原应用，核对内容并点击继续。</p>')
    }
    const id = u.pathname.match(/^\/gateway\/v1\/interactions\/([A-Za-z0-9_-]+)\/start$/)?.[1]
    ensure(id, 404)
    const i = journal.interaction(id)
    this.live(i)
    const who = this.signed.get(sha(cookie(req, 'gw_person')))
    if (req.method === 'GET' && !who) return this.authorize(res, i, 'identity')
    ensure(who && who.actor === i.actor, 403, 'different_user')
    if (req.method === 'GET') {
      const csrf = secret()
      setCookie(res, cfg.origin, 'gw_consent_' + i.id, csrf, 300)
      const duration = this.refreshSeconds(i)
      return page(
        res,
        '确认应用授权',
        `<p><b>${escape(i.display)}</b> 希望代表你访问仓储系统。</p>
     <p>操作范围为「${escape(i.kind === stockReadGroup ? '库存查询、商品可用量查询，共用库存读授权' : tools.find((t) => t.action === i.action)?.label)}」。${i.action === 'stock.submit' ? '出库申请仍需企业审批。' : ''}</p>
     ${duration ? '<p>允许在本次同意范围内按需续签库存读授权，最长 ' + duration + ' 秒。过期须重新同意。</p>' : ''}
     <small>原应用地址<br>${escape(i.redirect)}<br>业务资源<br>${escape(cfg.resource)}</small>
     <form method="post"><input type="hidden" name="csrf" value="${csrf}">
      <button name="decision" value="allow">同意并前往授权</button><button name="decision" value="deny">拒绝</button></form>`,
        200,
        cfg.issuer,
      )
    }
    ensure(req.method === 'POST' && req.headers.origin === cfg.origin, 403)
    const form = unique(new URLSearchParams(await body(req)))
    ensure(form.csrf && equal(cookie(req, 'gw_consent_' + i.id), form.csrf), 403)
    setCookie(res, cfg.origin, 'gw_consent_' + i.id, '', 0)
    if (form.decision !== 'allow') {
      journal.write(() => journal.transition(i, 'denied'))
      return page(res, '已拒绝', '<p>没有发送业务请求。</p>')
    }
    journal.write(() => {
      ensure(
        journal.db
          .prepare("INSERT OR IGNORE INTO events VALUES(?,'consent',?)")
          .run(sha(form.csrf), seconds()).changes,
        409,
      )
      journal.audit('consent', i.call)
    })
    this.authorize(res, i, 'oauth')
  }
}
