import { identityQueries } from './repository.generated.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { errors, type Provider } from 'oidc-provider'
import { z } from 'zod'
import { custodyDefinition, type Directory, type Config, type User } from './store.ts'
import {
  body,
  cookie,
  ensure,
  equal,
  escape,
  id,
  json,
  open,
  page,
  reply,
  seal,
  seconds,
  secret,
  setCookie,
  sha,
  unique,
} from '../../shared/src/authority.ts'

export const exchangeType = 'urn:ietf:params:oauth:grant-type:token-exchange'
const tokenType = 'urn:ietf:params:oauth:token-type:access_token'
type Approval = Config['custody'][number]
type Grant = { grantId: string; token?: string }
const binding = z.strictObject({
  tenant: id,
  subject: id,
  application: id,
  mode: id,
  chain: id,
  audience: id,
  authority: id,
  scope: z.string(),
  resource: z.string(),
})

function record(dir: Directory, c: Approval, kind: string) {
  dir.write(() =>
    identityQueries(dir.db).addCustodyLog({ id: secret(), kind, approval: c.id, at: seconds() }),
  )
}
function allowed(dir: Directory, c: Approval) {
  const p = dir.admitted(c.subject, c.client)
  ensure(p && dir.admitted(c.subject, c.application) && p.actions.includes(c.scope), 403, 'not_authorized')
  return p
}
function current(dir: Directory, c: Approval) {
  allowed(dir, c)
  const row = dir.custodyRow(c)
  ensure(row, 403, 'consent_required')
  return {
    grant: open<Grant>(dir.cfg.key, 'custody:' + c.id, row.material),
    expires: Number(row.expires),
  }
}
async function issue(dir: Directory, provider: Provider, c: Approval, grantId: string, subject = false) {
  const client = await provider.Client.find(c.client)
  ensure(client && (await provider.Grant.find(grantId)), 403, 'grant_required')
  allowed(dir, c)
  const token = new provider.AccessToken({
    client,
    accountId: c.subject,
    grantId,
    scope: c.scope,
    gty: subject ? 'subject' : c.adapter === 'exchange' ? exchangeType : 'delegation',
    aud: subject ? dir.cfg.issuer + '/token' : c.resource,
  })
  token.extra = {
    origin_client: c.application,
    custody_id: c.id,
    transaction_reuse: c.allowWriteReuse,
    ...(c.duty
      ? {
          assigned_position: c.duty.position,
          assigned_sku: c.duty.sku,
          assigned_mode: c.mode,
          assigned_team: c.duty.team,
        }
      : {}),
  }
  const value = await token.save()
  record(dir, c, subject ? 'subject' : 'issue')
  return value
}

// Separate user-facing, explicitly registered prior consent. Signing into an
// application never populates the custody store or grants access to a target.
export async function consent(
  dir: Directory,
  provider: Provider,
  authenticate: (
    account: string,
    password: string,
  ) => Promise<Pick<User, 'id' | 'actions' | 'revision'> | undefined>,
  req: IncomingMessage,
  res: ServerResponse,
  u: URL,
) {
  const { cfg } = dir
  const c = cfg.custody.find((x) => u.pathname === '/delegations/' + x.id)
  ensure(c && !u.search, 404)
  const name = 'custody_' + c.id
  if (req.method === 'GET') {
    const csrf = secret()
    setCookie(res, cfg.issuer, name, csrf, 300)
    const app = cfg.clients.find((a) => a.id === c.application)!
    return page(
      res,
      '管理业务委托',
      `<p>授权 ${escape(app.name)} 通过 ${escape(c.client)} ${c.mode === 'position' ? '以企业岗位身份盘点' : '代表本人访问指定资源'}。</p>
    ${c.duty ? `<p>空间 ${escape(c.duty.team)} · 岗位 ${escape(c.duty.position)} · 仅查 ${escape(c.duty.sku)}，截至 ${escape(new Date(c.duty.until * 1000).toISOString())}。${c.mode === 'position' ? '仅企业管理员可派工。' : '仅本人可同意，撤销派工同时结束本次委托。'}</p>` : ''}
    <p>${escape(app.redirect)}<br>${escape(c.resource)}<br>${escape(c.scope)}</p>
    <p>${c.mode === 'position' ? '单次派工最长 24 小时。' : '本次委托最长 5 分钟。'}${c.allowWriteReuse ? '允许在批准的时间内复用业务凭据。' : ''}写操作仍需逐笔确认和企业审批。</p>
    <form method="post"><input type="hidden" name="csrf" value="${csrf}">
    <label>企业账号<input name="account" autocomplete="username" required></label><label>密码<input name="password" type="password" autocomplete="current-password" required></label>
    <button name="decision" value="allow">同意委托</button><button name="decision" value="deny">撤销委托</button></form>`,
    )
  }
  ensure(req.method === 'POST' && req.headers.origin === cfg.issuer, 403)
  const p = unique(new URLSearchParams(await body(req)))
  ensure(p.csrf && equal(cookie(req, name), p.csrf) && dir.use(p.csrf, seconds() + 300), 403)
  const who = await authenticate(p.account, p.password)
  ensure(
    who && (c.mode === 'position' ? who.actions.includes('iam.admin') : who.id === c.subject),
    403,
    'forbidden',
  )
  ensure(p.decision === 'allow' || p.decision === 'deny')
  const allow = p.decision === 'allow'
  if (allow) {
    const actor = allowed(dir, c)
    const parent = c.duty?.parent ? cfg.custody.find((x) => x.id === c.duty?.parent) : undefined
    const root = parent ? dir.custodyRow(parent) : undefined
    const expires = Math.min(
      seconds() + (c.mode === 'position' ? 86400 : 300),
      c.duty?.until ?? Infinity,
      root?.expires ?? Infinity,
    )
    ensure(expires > seconds() + 5 && (!parent || root), 403, 'assignment_required')
    const family = new provider.Grant({ accountId: c.subject, clientId: c.client })
    family.addResourceScope(c.resource, c.scope)
    const grantId = await family.save()
    const token = c.adapter === 'existing' ? await issue(dir, provider, c, grantId) : undefined
    dir.write(() => {
      ensure(
        allowed(dir, c).revision === actor.revision &&
          dir.get(who.id)?.revision === who.revision &&
          (!parent || dir.custodyRow(parent)?.family === root?.family) &&
          expires > seconds() + 5,
        409,
      )
      dir.clearConsent(c.id)
      identityQueries(dir.db).addCustody({
        id: c.id,
        definition: custodyDefinition(c, root?.family),
        family: sha(grantId),
        expires,
        material: seal(cfg.key, 'custody:' + c.id, { grantId, token }),
      })
    })
  } else dir.write(() => dir.clearConsent(c.id))
  record(dir, c, allow ? 'consent' : 'revoke')
  return page(res, allow ? '已同意委托' : '已撤销委托', '<p>可以关闭本页。未执行任何业务操作。</p>')
}
export async function resolve(
  dir: Directory,
  provider: Provider,
  client: string,
  req: IncomingMessage,
  res: ServerResponse,
  u: URL,
) {
  ensure(req.method === 'POST' && !u.search && !req.headers.origin, 403)
  const request = binding.parse(await json(req))
  const adapter = u.pathname === '/iam/v1/delegations' ? 'enterprise' : u.pathname.split('/').at(-1)
  const list = dir.cfg.custody.filter(
    (c) =>
      c.adapter === adapter &&
      c.client === client &&
      c.subject === request.subject &&
      c.application === request.application &&
      c.mode === request.mode &&
      c.chain === request.chain &&
      c.resource === request.resource &&
      c.scope === request.scope,
  )
  ensure(
    list.length === 1 && request.tenant === dir.cfg.tenant && request.audience === client,
    403,
    'not_authorized',
  )
  const c = list[0],
    { grant, expires } = current(dir, c)
  if (c.duty) {
    const row = dir.custodyRow(c)
    ensure(
      row &&
        request.authority ===
          sha(JSON.stringify([dir.cfg.tenant, c.application, c.subject, basis(dir, c, row.family)])),
      403,
      'assignment_changed',
    )
  }
  const value = grant.token ?? (await issue(dir, provider, c, grant.grantId, adapter === 'exchange'))
  ensure(current(dir, c).grant.grantId === grant.grantId, 403)
  record(dir, c, 'resolve')
  return reply(res, 200, {
    binding: request,
    expires,
    ...(adapter === 'exchange'
      ? { subject_token: value, subject_token_type: tokenType }
      : { access_token: value, token_type: 'Bearer' }),
  })
}
export function registerExchange(dir: Directory, provider: Provider) {
  if (!dir.cfg.custody.some((c) => c.adapter === 'exchange')) return
  provider.registerGrantType<Record<string, string>>(
    exchangeType,
    async (ctx) => {
      try {
        const { client, params: p } = ctx.oidc
        ensure(p.subject_token && p.subject_token_type === tokenType && p.requested_token_type === tokenType)
        const t = await provider.AccessToken.find(p.subject_token)
        const c = dir.cfg.custody.find((c) => c.id === t?.extra?.custody_id && c.adapter === 'exchange')
        ensure(
          c &&
            t &&
            t.aud === dir.cfg.issuer + '/token' &&
            t.gty === 'subject' &&
            t.clientId === client.clientId &&
            c.client === client.clientId &&
            t.accountId === c.subject &&
            p.resource === c.resource &&
            p.scope === c.scope &&
            current(dir, c).grant.grantId === t.grantId &&
            dir.use('exchange:' + p.subject_token, seconds() + 300),
        )
        const value = await issue(dir, provider, c, t.grantId)
        ctx.body = {
          access_token: value,
          token_type: 'Bearer',
          issued_token_type: tokenType,
          expires_in: 300,
          scope: c.scope,
        }
      } catch {
        throw new errors.InvalidGrant()
      }
    },
    ['subject_token', 'subject_token_type', 'requested_token_type', 'resource', 'scope'],
  )
}

// A workbench learns a short-lived authorization decision, never a token.
// It is bound to the current grant and both directory revisions.
function basis(dir: Directory, c: Approval, family: string) {
  return sha(
    JSON.stringify([
      dir.cfg.tenant,
      c.application,
      c.id,
      c.subject,
      c.duty?.position,
      family,
      dir.get(c.subject)?.revision,
      dir.get(c.duty!.position)?.revision,
    ]),
  )
}
const selection = z.strictObject({ tenant: id, team: id, assignment: id })
export async function assignment(
  dir: Directory,
  client: string,
  req: IncomingMessage,
  res: ServerResponse,
  u: URL,
) {
  ensure(req.method === 'POST' && !u.search && !req.headers.origin, 403)
  const r = selection.parse(await json(req))
  const c = dir.cfg.custody.find((c) => c.id === r.assignment && c.application === client)
  ensure(
    c?.duty && c.duty.team === r.team && dir.cfg.tenant === r.tenant && c.duty.until > seconds() + 5,
    403,
    'assignment_required',
  )
  allowed(dir, c)
  const row = dir.custodyRow(c)
  if (!row) return reply(res, 200, { state: 'awaiting_authorization' })
  const issuedAt = seconds()
  return reply(res, 200, {
    ...r,
    issuer: dir.cfg.issuer,
    client,
    state: 'authorized',
    actor: c.subject,
    position: c.duty.position,
    sku: c.duty.sku,
    mode: c.mode,
    basis: basis(dir, c, row.family),
    issuedAt,
    expiresAt: Math.min(row.expires, issuedAt + 5),
  })
}
