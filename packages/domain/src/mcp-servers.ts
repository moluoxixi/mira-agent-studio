import type { Capability, Service, McpServer, McpToolRef } from '@mira/contracts/mcp'
import type { AgentConfig, Binding } from '@mira/contracts/agents'
import type { Space } from './types.ts'

export function mayReuse(service: Service, cap: Capability) {
  // Imported MCPs keep their own publication boundary. A team can use the
  // original service, but cannot turn discovery into a redistribution grant.
  return cap.kind === 'tool' && (service.managedApi === true || service.type === 'sample')
}
export function matchingTool(services: Service[], ref: McpToolRef) {
  const service = services.find((s) => s.id === ref.service)
  const cap = service?.capabilities.find((c) => c.id === ref.cap)
  if (!service || !cap || !mayReuse(service, cap) || !ref.definition || ref.definition !== cap.definition)
    return
  return { service, cap }
}
export function refReady(services: Service[], ref: McpToolRef) {
  const resolved = matchingTool(services, ref)
  return !!(resolved?.service.enabled && resolved.service.allowed.includes(ref.cap))
}
export function routeFor(link: Binding | undefined, cap: string) {
  return link?.via?.find((r) => r.id === cap)
}
export function boundToServer(
  config: AgentConfig,
  server: string,
  ref?: Pick<McpToolRef, 'service' | 'cap'>,
) {
  return config.services.some(
    (link) =>
      (!ref || link.id === ref.service) &&
      link.via?.some((r) => r.server === server && (!ref || r.id === ref.cap)),
  )
}
export function routeServer(team: Pick<Space, 'mcpServers' | 'services'>, link: Binding, cap: string) {
  const route = routeFor(link, cap)
  if (!route) return
  const server = team.mcpServers?.find((s) => s.id === route.server)
  const tool = server?.tools.find(
    (t) => t.service === link.id && t.cap === cap && t.definition === route.definition,
  )
  if (server && tool && matchingTool(team.services, tool)) return server
}
export function serverPath(team: string, server: Pick<McpServer, 'id' | 'v'>) {
  return '/api/mcp/' + encodeURIComponent(team) + '/svc-' + encodeURIComponent(server.id) + '/v' + server.v
}
