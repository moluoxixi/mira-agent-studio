import { ensure, sha } from '../../shared/src/authority.ts'
import type { Journal } from './journal.ts'
import { onboardingQueries } from './onboarding-repository.generated.ts'
import { route, type CheckedTool } from './onboarding-tools.ts'

type Scope = { tenant: string; space: string; installation: string }
type Storage = ReturnType<typeof onboardingQueries>
export type Service = { serviceId: string; version: number; connectionId: string; tools: CheckedTool[] }
export type Row = NonNullable<ReturnType<Storage['opened']>>

export function sourceFor(j: Journal, scope: Scope, connectionId: string) {
  const source = j.cfg.onboarding?.find(
    (s) => s.id === connectionId && s.installation === scope.installation && s.space === scope.space,
  )
  ensure(source && source.expiresMs > Date.now(), 403, 'connection_unavailable')
  return source
}
export function resource(j: Journal, s: Pick<Service, 'serviceId' | 'version'>) {
  return j.cfg.origin + '/api/mcp/t/' + j.cfg.tenant + '/svc-' + s.serviceId + '/v' + s.version
}
export function opened(j: Journal, row: Row, scope?: Scope) {
  ensure(!scope || (row.installation === scope.installation && row.space === scope.space), 404)
  ensure(row.retired_ms === null && row.definition_digest === sha(row.definition), 404, 'unavailable')
  const source = sourceFor(
    j,
    { tenant: j.cfg.tenant, installation: row.installation, space: row.space },
    row.connection_id,
  )
  const version = JSON.parse(row.definition) as Service
  ensure(
    version.serviceId === row.service_id &&
      version.version === row.version &&
      version.connectionId === source.id &&
      version.tools.length > 0,
    503,
    'registration_mismatch',
  )
  for (const tool of version.tools) route(source, tool)
  return { source, version, digest: row.definition_digest }
}
// The audience is the precise version URL; a token or MCP session for the built-in warehouse never matches.
export function publishedResource(j: Journal, path: string) {
  const m = /^\/api\/mcp\/t\/([A-Za-z0-9_-]+)\/svc-([a-z][a-z0-9_-]{1,47})\/v([1-9][0-9]{0,8})$/.exec(path)
  ensure(m && m[1] === j.cfg.tenant && m[2] !== 'stock', 404)
  const row = onboardingQueries(j.db).opened({ tenant: j.cfg.tenant, serviceId: m[2], version: Number(m[3]) })
  ensure(row, 404)
  return opened(j, row)
}
