import { allow, check, fingerprint } from '../../domain/core.ts'
import { endpoint, bearer, post, matches, validUntil } from './gateway-trust.ts'

type Destination = { name: string; target: string; url: string }
export type Application = {
  id: string
  name: string
  client: string
  subject: string
  identity: string
  recipient: string
  purpose: string
  tools: Destination[]
}
export type Directory = {
  team: string
  tenant: string
  origin: string
  issuer: string
  introspect: string
  exchange: string
  secretEnv: string
  bindings: Application[]
}
const identifier = (x: unknown) => typeof x === 'string' && /^[A-Za-z0-9_.-]{1,96}$/.test(x)
const label = (x: unknown) => typeof x === 'string' && /^[\p{L}\p{N}·（）() _-]{1,64}$/u.test(x)
const distinct = <T>(rows: T[], key: (r: T) => string) =>
  Array.isArray(rows) && rows.length > 0 && rows.length <= 128 && new Set(rows.map(key)).size === rows.length

// This registry is a deployment ceiling, never supplied through an administration form.
// A caller cannot provide its own issuer, target, subject or destination.
export function directory(team: string): Directory | undefined {
  const value = process.env.MIRA_MCP_APPLICATIONS
  if (!value || !process.env.MIRA_ORIGIN) return
  try {
    const all = JSON.parse(value) as Directory[]
    const matches = all.filter((entry) => entry.team === team)
    if (matches.length !== 1) return
    const c = matches[0]
    if (
      !identifier(c.tenant) ||
      c.origin !== process.env.MIRA_ORIGIN ||
      !endpoint(c.origin, true) ||
      !endpoint(c.issuer, true) ||
      c.introspect === c.exchange ||
      ![c.introspect, c.exchange].every((v) => endpoint(v) && new URL(v).origin === c.issuer) ||
      !/^MIRA_MCP_ISSUER_KEY_[A-Z0-9_]+$/.test(c.secretEnv) ||
      !process.env[c.secretEnv] ||
      !distinct(c.bindings, (b) => b.id) ||
      !distinct(c.bindings, (b) => [b.client, b.subject, b.recipient, b.purpose].join('/'))
    )
      return
    for (const b of c.bindings) {
      if (
        ![b.id, b.client, b.subject].every(identifier) ||
        ![b.name, b.identity, b.recipient, b.purpose].every(label) ||
        !distinct(b.tools, (t) => t.name) ||
        b.tools.some(
          (t) =>
            !identifier(t.name) ||
            !identifier(t.target) ||
            !endpoint(t.url) ||
            [c.issuer, c.origin].includes(new URL(t.url).origin),
        )
      )
        return
    }
    return c
  } catch {
    return
  }
}
export function boundary(c: Directory, b: Application) {
  return fingerprint([c.team, c.tenant, c.origin, c.issuer, c.introspect, c.exchange, c.secretEnv, b])
}
function claims(c: Directory, b: Application) {
  return {
    issuer: c.issuer,
    tenant: c.tenant,
    team: c.team,
    binding: b.id,
    client: b.client,
    subject: b.subject,
    recipient: b.recipient,
    purpose: b.purpose,
  }
}
// The incoming token is only inspected by its issuer. It never travels to an API.
export async function verifyApplication(
  c: Directory,
  path: string,
  headers: Record<string, unknown>,
  signal: AbortSignal,
) {
  const token = bearer(headers.authorization)
  const audience = c.origin + path
  const result = await post(c.introspect, process.env[c.secretEnv]!, { token, audience }, signal)
  const app = c.bindings.find((b) => b.id === result.binding)
  check(
    app &&
      matches(result, { ...claims(c, app), audience }) &&
      identifier(result.grant) &&
      Array.isArray(result.scope) &&
      result.scope.length > 0 &&
      result.scope.every((t) => app.tools.some((cfg) => cfg.name === t)),
    '应用、用途或服务身份验证失败',
    401,
  )
  const until = validUntil(result.exp)
  return { app, token, audience, until, grant: String(result.grant), scope: result.scope as string[] }
}
export type ApplicationProof = Awaited<ReturnType<typeof verifyApplication>>
export async function businessAuthorization(
  c: Directory,
  proof: ApplicationProof,
  route: Destination,
  call: string,
  args: unknown,
  signal: AbortSignal,
) {
  const { token, app, grant } = proof
  allow(proof.scope.includes(route.name) && proof.until > Date.now())
  const action = {
    grant,
    call,
    action: route.name,
    requestHash: fingerprint([route.name, args]),
    audience: route.target,
    resource: route.url,
  }
  const key = process.env[c.secretEnv]!
  const result = await post(c.exchange, key, { token, from: proof.audience, ...action }, signal)
  const value = result.access_token
  allow(
    matches(result, { ...claims(c, app), ...action }) &&
      Array.isArray(result.scope) &&
      result.scope.length === 1 &&
      result.scope[0] === route.name &&
      typeof value === 'string' &&
      /^[\x21-\x7e]{12,8192}$/.test(value) &&
      value !== token &&
      value !== key,
    '业务身份未通过核验',
  )
  const expires = validUntil(result.exp)
  allow(expires <= proof.until, '业务令牌不能超过上游授权时限')
  return { headers: { Authorization: 'Bearer ' + value }, expires }
}
