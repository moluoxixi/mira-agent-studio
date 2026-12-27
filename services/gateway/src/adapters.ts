import { z } from 'zod'
import { basic, ensure, seconds } from '../../shared/src/authority.ts'
import type { Policy, Principal } from './config.ts'
import { type Authority, request, tokenResponse } from './provider.ts'

const accessToken = 'urn:ietf:params:oauth:token-type:access_token'
const binding = z.strictObject({
  tenant: z.string(),
  subject: z.string(),
  application: z.string(),
  mode: z.string(),
  chain: z.string(),
  audience: z.string(),
  authority: z.string(),
  scope: z.string(),
  resource: z.string(),
})
const custody = z.object({ binding, expires: z.int() })

type Input = { authority: Authority; p: Principal; r: Policy; live?: () => boolean }
async function source({ authority, p, r }: Input, kind: 'existing' | 'exchange' | 'enterprise') {
  const cfg = authority.cfg,
    endpoint = cfg[kind]
  ensure(endpoint, 403, 'not_installed')
  const expected = {
    scope: r.action,
    resource: cfg.resource,
    tenant: cfg.tenant,
    subject: p.actor,
    application: p.application,
    mode: p.mode,
    chain: p.chain,
    audience: cfg.downstream.id,
    authority: p.authority,
  }
  authority.measure?.('custody_http')
  const data = await request(endpoint.url, {
    method: 'POST',
    headers: {
      authorization: basic(endpoint.client.id, endpoint.client.secret),
      'content-type': 'application/json',
    },
    body: JSON.stringify(expected),
  })
  const binding = custody.safeParse(data)
  ensure(binding.success, 502, 'invalid_custody_response')
  const allowed = binding.data
  ensure(
    Object.entries(expected).every(([k, v]) => allowed.binding[k as keyof typeof expected] === v) &&
      allowed.expires > seconds() + 5,
    403,
    'custody_mismatch',
  )
  return { data, deadline: allowed.expires - 5 }
}

// Fixed imports and declared capabilities only. No operator-supplied code paths.
export const adapters = {
  async machine({ authority, p, r }: Input) {
    const cfg = authority.cfg
    const service = p.mode === 'reconcile' ? cfg.reconciler : cfg.screen
    ensure(service, 403)
    const pair = await authority.token(service, {
      scope: r.action,
      resource: cfg.resource,
      grant_type: 'client_credentials',
    })
    return { token: pair.access_token, deadline: Infinity }
  },
  async existing(input: Input) {
    const { data, deadline } = await source(input, 'existing')
    return { token: tokenResponse.parse(data).access_token, deadline }
  },
  async enterprise(input: Input) {
    const { data, deadline } = await source(input, 'enterprise')
    return { token: tokenResponse.parse(data).access_token, deadline }
  },
  async exchange(input: Input) {
    const { authority, r } = input
    const { cfg } = authority
    const { data, deadline } = await source(input, 'exchange')
    ensure(!input.live || input.live(), 409, 'cancelled')
    const assertion = z
      .object({ subject_token: z.string().min(8), subject_token_type: z.literal(accessToken) })
      .safeParse(data)
    ensure(assertion.success, 502, 'invalid_custody_response')
    const pair = await authority.token(cfg.downstream, {
      resource: cfg.resource,
      scope: r.action,
      ...assertion.data,
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      requested_token_type: accessToken,
    })
    ensure(pair.issued_token_type === accessToken, 403, 'unexpected_token_type')
    return { token: pair.access_token, deadline }
  },
  async oauth(authority: Authority, code: string, verifier: string) {
    const { cfg } = authority
    return authority.token(cfg.downstream, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      resource: cfg.resource,
      redirect_uri: cfg.origin + '/oauth/callback',
    })
  },
}
