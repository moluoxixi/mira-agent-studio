import { identityQueries } from './repository.generated.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Federation, upstreamLive } from './federation.ts'
import { exchangeType, registerExchange } from './custody.ts'
import { Provider, errors, type Configuration } from 'oidc-provider'
import { Directory, passwordMatches, type App } from './store.ts'
import {
  basic,
  body,
  ensure,
  equal,
  escape,
  page,
  seconds,
  secret,
  unique,
  cookie,
  setCookie,
} from '../../shared/src/authority.ts'

export function protocol(directory: Directory) {
  const { cfg } = directory
  const clients = new Map(cfg.clients.map((c) => [c.id, c]))
  const configuration: Configuration = {
    adapter: (name) => directory.adapter(name, upstreamLive),
    clients: cfg.clients.map((c) => ({
      client_id: c.id,
      client_name: c.name,
      client_secret: c.secret,
      ...(c.dpopJkt ? { dpop_bound_access_tokens: true } : {}),
      redirect_uris: c.redirect ? [c.redirect] : [],
      token_endpoint_auth_method: c.secret ? 'client_secret_basic' : 'none',
      response_types: c.redirect ? ['code'] : [],
      grant_types: c.redirect
        ? [
            'authorization_code',
            ...(cfg.custody.some((x) => x.adapter === 'exchange' && x.client === c.id) ? [exchangeType] : []),
            ...(c.refresh ? ['refresh_token'] : []),
          ]
        : ['client_credentials'],
      ...(c.logout ? { backchannel_logout_uri: c.logout, backchannel_logout_session_required: true } : {}),
    })),
    jwks: { keys: directory.keys() },
    cookies: {
      keys: [cfg.cookie],
      ...(cfg.federation
        ? {
            names: {
              session: 'iam_fed_session',
              interaction: 'iam_fed_interaction',
              resume: 'iam_fed_resume',
            },
          }
        : {}),
      short: { secure: cfg.issuer.startsWith('https:') },
      long: { secure: cfg.issuer.startsWith('https:') },
    },
    clientBasedCORS: (_ctx, origin, client) =>
      origin === cfg.issuer ||
      (!client.clientSecret && !!client.redirectUris?.some((s) => new URL(s).origin === origin)),
    responseTypes: ['code'],
    scopes: ['openid'],
    pkce: { required: () => true },
    clientAuthMethods: ['client_secret_basic', 'none'],
    interactions: { url: (_ctx, i) => '/interaction/' + i.uid },
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: true },
      backchannelLogout: { enabled: true },
      clientCredentials: { enabled: true },
      revocation: { enabled: true },
      introspection: {
        enabled: true,
        allowedPolicy(_ctx, client, token) {
          return (
            directory.enabled(client.clientId) &&
            !!token &&
            token.kind !== 'RefreshToken' &&
            typeof token.aud === 'string' &&
            !!clients.get(client.clientId)?.inspect?.includes(token.aud)
          )
        },
      },
      resourceIndicators: {
        enabled: true,
        getResourceServerInfo(_ctx, resource, client) {
          const c = clients.get(client.clientId)
          if (!c || c.resource !== resource) throw new errors.InvalidTarget()
          return {
            scope: c.scopes.join(' '),
            audience: resource,
            accessTokenFormat: 'opaque',
            accessTokenTTL: 300,
          }
        },
      },
    },
    findAccount: async (_ctx, subject) => {
      const p = directory.get(subject)
      if (!p?.active || (cfg.federation && !(await upstreamLive(cfg, subject)))) return
      return { accountId: subject, claims: async () => ({ sub: subject }) }
    },
    extraTokenClaims: (_ctx, token) => ({
      ...token.extra,
      tenant: cfg.tenant,
      ...('accountId' in token && token.accountId
        ? {
            actor_id: cfg.subjects?.find((s) => s.sub === token.accountId)?.actor ?? token.accountId,
            authority_revision: directory.get(token.accountId)?.revision,
          }
        : {}),
    }),
    rotateRefreshToken: true,
    issueRefreshToken: (_ctx, client, source) => {
      const app = clients.get(client.clientId)
      if (!app?.refresh) return false
      // Warehouse access and write intent remain separate. A read renewal
      // capability must never also mint refresh material for a submission.
      return !app.scopes.some((s) => s.startsWith('stock.')) || source.scope === 'stock.read'
    },
    ttl: {
      AccessToken: 300,
      ClientCredentials: 300,
      AuthorizationCode: 60,
      IdToken: 180,
      RefreshToken: 3600,
      Grant: 28800,
      Session: 28800,
      Interaction: 300,
    },
  }
  const provider = new Provider(cfg.issuer, configuration)
  registerExchange(directory, provider)
  provider.proxy = cfg.issuer.startsWith('https:')
  return provider
}
export function authenticated(req: IncomingMessage, dir: Directory) {
  const value = req.headers.authorization
  return dir.cfg.clients.find(
    (c) => c.secret && value && equal(value, basic(c.id, c.secret)) && dir.enabled(c.id),
  )
}
// Enforce the client's one registered resource on both OAuth requests. The
// library independently checks the grant, verifier and client authentication.
export async function restrict(req: IncomingMessage, u: URL, dir: Directory) {
  let params: Record<string, string>
  const login = u.pathname === '/auth'
  if (login) {
    ensure(req.method === 'GET', 405)
    params = unique(u.searchParams)
  } else {
    ensure(
      req.method === 'POST' &&
        req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded',
    )
    const text = await body(req)
    params = unique(new URLSearchParams(text))
    Object.assign(req, { body: text })
  }
  const c =
    !login && req.headers.authorization
      ? authenticated(req, dir)
      : dir.cfg.clients.find((c) => c.id === params.client_id)
  ensure(c && dir.enabled(c.id) && (c.redirect || c.machine), 400, 'invalid_client')
  ensure(c.resource === params.resource, 400, 'invalid_target')
  if (login) ensure(params.dpop_jkt === c.dpopJkt, 400, 'invalid_request')
  else ensure((req.headersDistinct.dpop?.length ?? 0) === (c.dpopJkt ? 1 : 0), 400, 'invalid_dpop_proof')
  if (login) {
    ensure(
      c.redirect &&
        params.redirect_uri === c.redirect &&
        params.response_type === 'code' &&
        params.code_challenge_method === 'S256' &&
        params.code_challenge &&
        params.state &&
        (c.resource || params.nonce),
    )
  } else if (params.grant_type === 'authorization_code') {
    ensure(
      params.redirect_uri && params.redirect_uri === c.redirect && params.code_verifier,
      400,
      'invalid_grant',
    )
  }
  if (login || c.machine || params.scope !== undefined) {
    ensure(
      params.scope && params.scope.split(' ').every((scope) => c.scopes.includes(scope)),
      400,
      'invalid_scope',
    )
  }
}
const forms = (csrf: string) => '<input type="hidden" name="csrf" value="' + escape(csrf) + '">'
export class SignIn {
  readonly federation = new Federation()
  private failures: number[] = []
  private pending = 0
  async authenticate(dir: Directory, account: string, password: string, app?: App) {
    this.failures = this.failures.filter((at) => at > seconds() - 60)
    ensure(this.pending < 4 && this.failures.length < 30, 429, 'too_many_attempts')
    ensure(password && password.length <= 256 && account)
    const user = dir.get(account)
    const candidate = user?.hash ?? String(identityQueries(dir.db).getPeopleHash({})?.hash)
    this.pending++
    try {
      const match = await passwordMatches(password, candidate)
      const current = dir.get(account)
      if (
        !match ||
        !current?.active ||
        dir.isPosition(account) ||
        dir.cfg.federation?.mappings.some((x) => x.account === account) ||
        current.hash !== candidate ||
        (app && !current.clients.includes(app.id))
      ) {
        this.failures.push(seconds())
        return
      }
      return current
    } finally {
      this.pending--
    }
  }
  async interact(req: IncomingMessage, res: ServerResponse, provider: Provider, dir: Directory, u: URL) {
    const i = await provider.interactionDetails(req, res)
    ensure(u.pathname === '/interaction/' + i.uid && ['login', 'consent'].includes(i.prompt.name))
    const client = dir.cfg.clients.find((x) => x.id === i.params.client_id)
    ensure(client && dir.enabled(client.id), 403)
    const login = i.prompt.name === 'login'
    if (login && dir.cfg.federation) {
      ensure(req.method === 'GET', 403)
      const accountId = await this.federation.begin(dir, req, res, i.uid, client.id)
      if (!accountId) return
      return provider.interactionFinished(
        req,
        res,
        { login: { accountId } },
        { mergeWithLastSubmission: false },
      )
    }
    const name = 'iam_form_' + i.uid
    if (req.method === 'GET') {
      const csrf = secret()
      setCookie(res, dir.cfg.issuer, name, csrf, 300)
      return page(
        res,
        login ? '企业统一登录' : '确认访问权限',
        `<p>${escape(client.name)} · ${escape(dir.cfg.tenant)}</p><form method="post">${forms(csrf)}
       ${
         login
           ? '<label>企业账号<input required name="account" autocomplete="username" autofocus></label><label>密码<input type="password" required name="password" autocomplete="current-password"></label>'
           : !client.resource && i.params.scope === 'openid'
             ? `<p>允许 ${escape(dir.get(i.session?.accountId ?? '')?.name)} 使用企业身份登录 ${escape(client.name)} 吗？</p>
                <details><summary>查看登录范围和回调地址</summary><p>登录范围为 openid</p><small>${escape(client.redirect)}</small></details>`
             : '<p>当前用户为 ' +
               escape(dir.get(i.session?.accountId ?? '')?.name) +
               '。允许此应用访问以下范围？</p><p>' +
               escape(i.params.scope) +
               '</p><small>' +
               escape(client.resource ?? client.redirect) +
               '</small><br>'
       }
       <button name="decision" value="allow">${login ? '登录' : '同意'}</button>
       <button name="decision" value="deny" formnovalidate>拒绝</button></form>`,
        200,
        new URL(client.redirect!).origin,
      )
    }
    ensure(req.method === 'POST' && req.headers.origin === dir.cfg.issuer, 403)
    const params = unique(new URLSearchParams(await body(req)))
    ensure(params.csrf && equal(params.csrf, cookie(req, name)) && dir.use(params.csrf, seconds() + 300), 403)
    if (params.decision !== 'allow')
      return provider.interactionFinished(
        req,
        res,
        { error: 'access_denied' },
        { mergeWithLastSubmission: false },
      )
    if (login) {
      const p = await this.authenticate(dir, params.account, params.password, client)
      if (!p)
        return page(
          res,
          '无法登录',
          '<p>请检查账号、密码和应用权限。</p><a href="' + escape(u.pathname) + '">重新登录</a>',
          401,
        )
      return provider.interactionFinished(
        req,
        res,
        { login: { accountId: p.id } },
        { mergeWithLastSubmission: false },
      )
    }
    const sub = i.session?.accountId
    ensure(sub && !dir.isPosition(sub) && dir.admitted(sub, client.id), 403, 'access_denied')
    ensure(dir.use('interaction:' + i.uid, seconds() + 300), 409)
    const grant = i.grantId
      ? await provider.Grant.find(i.grantId)
      : new provider.Grant({ accountId: sub, clientId: client.id })
    ensure(grant && grant.accountId === sub && grant.clientId === client.id, 403)
    const scope = String(i.params.scope)
    if (client.resource) {
      ensure(dir.scopeAllowed(sub, client.id, scope), 403, 'access_denied')
      grant.addResourceScope(client.resource, scope)
    } else grant.addOIDCScope(scope)
    return provider.interactionFinished(
      req,
      res,
      { consent: { grantId: await grant.save() } },
      { mergeWithLastSubmission: true },
    )
  }
}
