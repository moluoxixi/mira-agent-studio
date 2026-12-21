import * as client from 'openid-client'
import type { Store } from '../../infrastructure/storage/store.ts'
import { AppError, allow, check, text, digest } from '@mira/runner/guards'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { keycloakRoutes, safeUrl } from '../connections/public.ts'

type Pending = {
  expires: number
  verifier: string
  nonce: string
  state: string
  callback: string
  code?: string
}
export class EnterpriseLogin {
  enabled = !!(process.env.MIRA_OIDC_CLIENT_ID && process.env.MIRA_OIDC_ISSUER)
  private pending = new Map<string, Pending>()
  private jwks?: ReturnType<typeof createRemoteJWKSet>
  private cached?: Promise<client.Configuration>
  private config() {
    allow(this.enabled, '尚未启用单点登录')
    return (this.cached ??= client
      .discovery(
        new URL(safeUrl(process.env.MIRA_OIDC_ISSUER!, false)),
        process.env.MIRA_OIDC_CLIENT_ID!,
        process.env.MIRA_OIDC_CLIENT_SECRET || undefined,
      )
      .then((config) => {
        client.enableNonRepudiationChecks(config)
        config.timeout = 10
        return config
      })
      .catch((e) => {
        this.cached = undefined
        throw e
      }))
  }
  // Only callers explicitly bound to a particular published agent may use a
  // short-lived bearer token. A service token can never create a Web session.
  async peer(store: Store, header: string, team: string, agent: string) {
    const audience = process.env.MIRA_A2A_AUDIENCE
    const token = header.match(/^Bearer ([A-Za-z0-9_.-]{20,8192})$/i)?.[1]
    allow(this.enabled && audience && process.env.MIRA_A2A_CALLERS && token, '未开放该协作入口')
    try {
      const clients = JSON.parse(process.env.MIRA_A2A_CALLERS)
      const config = await this.config()
      const { issuer, jwks_uri } = config.serverMetadata()
      const jwks = (this.jwks ??= createRemoteJWKSet(new URL(safeUrl(jwks_uri!, false)), {
        timeoutDuration: 6000,
      }))
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        audience,
        algorithms: ['RS256', 'ES256'],
        requiredClaims: ['iat', 'exp', 'azp', 'sub'],
        maxTokenAge: 300,
      })
      allow(payload.exp! - payload.iat! <= 300 && (!Array.isArray(payload.aud) || payload.aud.length === 1))
      const caller = payload.azp
      allow(
        typeof caller === 'string' &&
          Object.hasOwn(clients, caller) &&
          Array.isArray(clients[caller]) &&
          clients[caller].includes(team + '/' + agent),
      )
      const identity = store.db
        .prepare('SELECT user FROM federation WHERE issuer=? AND subject=?')
        .get(issuer, payload.sub!)
      allow(identity)
      const user = String(identity.user)
      const expires = payload.exp! * 1000
      return {
        user,
        caller: digest(issuer + '\0' + caller),
        valid: () => {
          const current = JSON.parse(process.env.MIRA_A2A_CALLERS || '{}')
          allow(
            process.env.MIRA_A2A_AUDIENCE === audience &&
              Array.isArray(current[caller]) &&
              current[caller].includes(team + '/' + agent) &&
              Date.now() < expires &&
              !!store.space(user, team).me,
            '协作授权已失效',
          )
        },
      }
    } catch {
      throw new AppError('协作凭据不可用或当前身份未获授权', 403)
    }
  }
  async start(base: string, code?: string) {
    const config = await this.config()
    const verifier = client.randomPKCECodeVerifier(),
      nonce = client.randomNonce(),
      state = client.randomState(),
      ticket = client.randomState()
    for (const [k, v] of this.pending) if (v.expires < Date.now()) this.pending.delete(k)
    check(this.pending.size < 100, '单点登录请求过多，请稍后重试', 429)
    const callback = base + '/api/oidc/callback'
    const url = client.buildAuthorizationUrl(config, {
      redirect_uri: callback,
      scope: 'openid profile',
      code_challenge: await client.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      nonce,
      state,
    })
    this.pending.set(digest(ticket), {
      expires: Date.now() + 300000,
      verifier,
      nonce,
      state,
      callback,
      code: code ? text(code, 72) : undefined,
    })
    return { url: url.href, ticket }
  }
  async finish(store: Store, ticket: string, url: URL) {
    const entry = this.pending.get(digest(ticket))
    this.pending.delete(digest(ticket))
    allow(
      entry &&
        entry.expires > Date.now() &&
        entry.callback === url.origin + url.pathname &&
        url.searchParams.get('state') === entry.state,
      '登录已过期，请重新发起',
    )
    const tokens = await client.authorizationCodeGrant(await this.config(), url, {
      pkceCodeVerifier: entry.verifier,
      expectedNonce: entry.nonce,
      expectedState: entry.state,
      idTokenExpected: true,
    })
    const claims = tokens.claims()
    allow(claims && claims.iss && claims.sub, '身份校验未通过')
    const session = store.federated(
      claims.iss,
      claims.sub,
      String(claims.name || claims.preferred_username || '团队成员')
        .slice(0, 24)
        .trim() || '团队成员',
      entry.code,
    )
    if (keycloakRoutes().size) {
      const config = await this.config(),
        issuer = claims.iss,
        subject = claims.sub
      const uri = config.serverMetadata().jwks_uri
      check(uri && tokens.expires_in && tokens.expires_in > 0, '缺少换票所需的登录信息')
      const jwks = (this.jwks ??= createRemoteJWKSet(new URL(safeUrl(uri, false)), { timeoutDuration: 6000 }))
      const expires = Date.now() + Math.min(tokens.expires_in, 3600) * 1000
      const original = tokens.access_token
      store.rememberGrant(session.token, session.user, expires, async (audience, signal) => {
        allow(keycloakRoutes().has(audience))
        signal.throwIfAborted()
        try {
          const access = 'urn:ietf:params:oauth:token-type:access_token'
          const grant = await client.genericGrantRequest(
            config,
            'urn:ietf:params:oauth:grant-type:token-exchange',
            {
              subject_token: original,
              subject_token_type: access,
              requested_token_type: access,
              audience,
            },
          )
          signal.throwIfAborted()
          allow(
            grant.token_type.toLowerCase() === 'bearer' &&
              grant.expires_in &&
              grant.expires_in <= 300 &&
              grant.expires_in > 0 &&
              grant.access_token.length <= 8192,
          )
          const { payload } = await jwtVerify(grant.access_token, jwks, {
            issuer,
            audience,
            subject,
            algorithms: ['RS256', 'ES256'],
            requiredClaims: ['exp', 'iat', 'azp'],
            maxTokenAge: 300,
          })
          allow(
            payload.azp === process.env.MIRA_OIDC_CLIENT_ID &&
              payload.exp! - payload.iat! <= 300 &&
              (!Array.isArray(payload.aud) || payload.aud.length === 1),
          )
          return grant.access_token
        } catch {
          signal.throwIfAborted()
          throw new AppError('企业换票未通过，请重新登录或检查该业务系统的授权', 403)
        }
      })
    }
    return session
  }
}
