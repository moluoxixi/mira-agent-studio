import { createLocalJWKSet, jwtVerify } from 'jose'
import { createHash } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import type { Config, Directory } from './store.ts'
import {
  basic,
  cookie,
  ensure,
  id,
  seconds,
  secret,
  setCookie,
  sha,
  unique,
} from '../../shared/src/authority.ts'

type Issuer = NonNullable<Config['federation']>
type Login = { uid: string; client: string; until: number; browser: string; nonce: string; verifier: string }
type Completed = Pick<Login, 'uid' | 'client' | 'until'> & { account: string }
const metadata = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  jwks_uri: z.string(),
  userinfo_endpoint: z.string(),
  code_challenge_methods_supported: z.array(z.string()),
})
const decision = z.object({
  issuer: z.string(),
  appId: id,
  subject: id,
  tenant: id,
  profile: z.literal('C'),
  active: z.boolean(),
  admitted: z.boolean(),
  revision: z.int(),
  issuedAt: z.int(),
  expiresAt: z.int(),
})
async function request(endpoint: string, init: RequestInit = {}) {
  const response = await fetch(endpoint, { ...init, redirect: 'error', signal: AbortSignal.timeout(3000) })
  ensure(response.ok, 403, 'upstream_not_verified')
  return await response.json()
}
async function discover(f: Issuer) {
  const md = metadata.parse(await request(f.issuer + '/.well-known/openid-configuration'))
  ensure(md.issuer === f.issuer && md.code_challenge_methods_supported.includes('S256'), 403)
  for (const url of [md.authorization_endpoint, md.token_endpoint, md.jwks_uri, md.userinfo_endpoint]) {
    const u = new URL(url)
    ensure(u.origin === f.issuer && !u.username && !u.password && !u.search && !u.hash, 403)
  }
  return md
}
export async function upstreamLive(cfg: Config, account: string) {
  const f = cfg.federation
  if (!f) return true
  const mapping = f.mappings.find((m) => m.account === account)
  if (!mapping) return false
  try {
    const d = decision.parse(
      await request(f.issuer + '/iam/v1/access/resolve', {
        method: 'POST',
        headers: { authorization: basic(f.client, f.secret), 'content-type': 'application/json' },
        body: JSON.stringify({ appId: f.client, subject: mapping.sub, tenant: cfg.tenant, profile: 'C' }),
      }),
    )
    return (
      d.issuer === f.issuer &&
      d.appId === f.client &&
      d.subject === mapping.sub &&
      d.tenant === cfg.tenant &&
      d.revision === mapping.revision &&
      d.active &&
      d.admitted &&
      d.issuedAt <= seconds() + 1 &&
      d.expiresAt > seconds() &&
      d.expiresAt > d.issuedAt &&
      d.expiresAt - d.issuedAt <= 5
    )
  } catch {
    return false
  }
}
function redirect(res: ServerResponse, location: string) {
  res.writeHead(303, { location })
  res.end()
}

// Keep the two authorization transactions separate. Only a one-use, local
// account binding crosses the callback into the original provider interaction.
export class Federation {
  private pending = new Map<string, Login>()
  private completed = new Map<string, Completed>()
  private prune() {
    for (const [k, t] of this.pending) if (t.until <= seconds()) this.pending.delete(k)
    for (const [k, t] of this.completed) if (t.until <= seconds()) this.completed.delete(k)
  }
  async begin(dir: Directory, req: IncomingMessage, res: ServerResponse, uid: string, client: string) {
    const f = dir.cfg.federation!
    this.prune()
    const doneKey = sha(cookie(req, 'iam_bind_' + uid))
    const done = this.completed.get(doneKey)
    if (done) {
      this.completed.delete(doneKey)
      ensure(
        done.uid === uid &&
          done.client === client &&
          done.until > seconds() &&
          (await upstreamLive(dir.cfg, done.account)) &&
          dir.admitted(done.account, client) &&
          dir.use('federation:' + uid, seconds() + 300),
        403,
      )
      return done.account
    }
    const md = await discover(f)
    ensure(this.pending.size + this.completed.size < 1024, 429)
    const state = secret(),
      browser = secret(),
      verifier = secret(),
      nonce = secret()
    this.pending.set(sha(state), {
      uid,
      client,
      browser: sha(browser),
      verifier,
      nonce,
      until: seconds() + 300,
    })
    setCookie(res, dir.cfg.issuer, 'iam_up_' + sha(state), browser, 300)
    redirect(
      res,
      md.authorization_endpoint +
        '?' +
        new URLSearchParams({
          response_type: 'code',
          scope: 'openid',
          client_id: f.client,
          redirect_uri: dir.cfg.issuer + '/federation/callback',
          state,
          nonce,
          code_challenge_method: 'S256',
          code_challenge: sha(verifier),
        }),
    )
    return undefined
  }
  async callback(dir: Directory, req: IncomingMessage, res: ServerResponse, u: URL) {
    const f = dir.cfg.federation
    ensure(f && req.method === 'GET', 403)
    this.prune()
    const p = unique(u.searchParams)
    ensure(p.state, 403)
    const k = sha(p.state)
    const t = this.pending.get(k)
    ensure(t && sha(cookie(req, 'iam_up_' + k)) === t.browser, 403)
    this.pending.delete(k)
    ensure(p.iss === f.issuer && !p.error && p.code && t.until > seconds(), 403)
    const md = await discover(f)
    const grant = z
      .object({ token_type: z.string(), access_token: z.string().min(8), id_token: z.string() })
      .parse(
        await request(md.token_endpoint, {
          method: 'POST',
          headers: { authorization: basic(f.client, f.secret) },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            redirect_uri: dir.cfg.issuer + '/federation/callback',
            code: p.code,
            code_verifier: t.verifier,
          }),
        }),
      )
    ensure(grant.token_type.toLowerCase() === 'bearer', 403)
    const keys = createLocalJWKSet((await request(md.jwks_uri)) as { keys: [] })
    const { payload } = await jwtVerify(grant.id_token, keys, {
      issuer: f.issuer,
      audience: f.client,
      algorithms: ['RS256', 'ES256'],
      maxTokenAge: '5m',
      requiredClaims: ['iat', 'exp', 'nonce', 'sub'],
    })
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    ensure(
      aud.length === 1 &&
        aud[0] === f.client &&
        (!('azp' in payload) || payload.azp === f.client) &&
        payload.nonce === t.nonce &&
        (!('at_hash' in payload) ||
          payload.at_hash ===
            createHash('sha256').update(grant.access_token).digest().subarray(0, 16).toString('base64url')),
      403,
    )
    const mapping = f.mappings.find((m) => m.sub === payload.sub)
    ensure(mapping && dir.admitted(mapping.account, t.client), 403, 'unmapped_subject')
    const info = z
      .object({ sub: id })
      .parse(
        await request(md.userinfo_endpoint, { headers: { authorization: 'Bearer ' + grant.access_token } }),
      )
    ensure(
      info.sub === mapping.sub && t.until > seconds() && (await upstreamLive(dir.cfg, mapping.account)),
      403,
    )
    const ref = secret()
    this.completed.set(sha(ref), {
      uid: t.uid,
      client: t.client,
      account: mapping.account,
      until: Math.min(t.until, seconds() + 30),
    })
    setCookie(res, dir.cfg.issuer, 'iam_bind_' + t.uid, ref, 30)
    redirect(res, '/interaction/' + t.uid)
  }
}
