import type { AgentConfig } from '@mira/contracts/agents'
import type { Service, Capability, McpServer, McpTool } from '@mira/contracts/mcp'
import { environmentIssue, environmentsOf } from './execution.ts'
import { isLibrary, toolBindings } from './knowledge.ts'
import { matchingTool, routeFor, routeServer } from './mcp-servers.ts'
import type { Space } from './types.ts'

type Catalog = Pick<Space, 'services' | 'mcpServers'>
export type McpChoice = {
  s: Service
  c: Capability
  server?: McpServer
}
export type McpEntry = {
  id: string
  name: string
  description: string
  enabled: boolean
  native?: Service
  server?: McpServer
  tools: McpChoice[]
  missing: McpTool[]
}
export function serverCatalog(team: Catalog): McpEntry[] {
  const published = (team.mcpServers || []).map((server) => {
    const missing: McpTool[] = []
    const tools: McpChoice[] = []
    for (const t of server.tools) {
      const hit = matchingTool(team.services, t)
      if (!hit) missing.push(t)
      else tools.push({ s: hit.service, c: hit.cap, server })
    }
    return {
      id: server.id,
      name: server.name,
      description: server.description,
      enabled: server.enabled,
      server,
      tools,
      missing,
    }
  })
  const native = team.services
    .filter(
      (s) =>
        !isLibrary(s) &&
        !s.managedApi &&
        !s.document &&
        (s.type === 'http' || s.capabilities.some((c) => c.kind === 'tool')),
    )
    .map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description,
      enabled: s.enabled,
      native: s,
      tools: s.capabilities.filter((c) => c.kind === 'tool').map((c) => ({ s, c })),
      missing: [],
    }))
  return [...published, ...native]
}
export function bindingState(config: AgentConfig, { s, c, server }: McpChoice) {
  const link = config.services.find((b) => b.id === s.id)
  if (!link?.caps.includes(c.id)) return 'free'
  const via = routeFor(link, c.id)
  if (via?.server !== server?.id) return 'elsewhere'
  return !via || via.definition === c.definition ? 'checked' : 'stale'
}
export function choiceIssue(team: Space, config: AgentConfig, option: McpChoice) {
  const { s, c, server } = option
  if (server && !server.enabled) return '服务已停用，请联系管理员启用'
  if (!s.enabled || !s.allowed.includes(c.id)) return '请管理员先在工具来源启用并授权'
  if (bindingState(config, option) === 'elsewhere') {
    const route = routeFor(
      config.services.find((b) => b.id === s.id),
      c.id,
    )
    const name = team.mcpServers?.find((g) => g.id === route?.server)?.name || s.name
    return '此工具已通过「' + name + '」绑定，请先移除原绑定再切换'
  }
  const engine = environmentsOf(team).find((e) => e.id === (config.environment || 'standard'))
  return engine?.enabled
    ? environmentIssue(engine, undefined, [{ service: s, caps: [c] }])
    : '请先选择已启用的运行环境'
}
export function removeChoice(config: AgentConfig, source: string, id: string) {
  const link = config.services.find((b) => b.id === source)
  if (!link) return
  link.caps = link.caps.filter((c) => c !== id)
  if (link.via) link.via = link.via.filter((r) => r.id !== id)
  if (!link.via?.length) delete link.via
  if (!link.caps.length) config.services = config.services.filter((s) => s.id !== source)
}
export function setChoice(config: AgentConfig, option: McpChoice, checked: boolean) {
  const { s, c, server } = option
  const state = bindingState(config, option)
  if (state === 'elsewhere') return
  if (!checked) return removeChoice(config, s.id, c.id)
  if (state === 'checked' || (server && !c.definition)) return
  if (state === 'stale') removeChoice(config, s.id, c.id)
  const link = config.services.find((b) => b.id === s.id)
  const route = server && { id: c.id, server: server.id, definition: c.definition! }
  if (!link) {
    config.services.push({ id: s.id, caps: [c.id], ...(route ? { via: [route] } : {}) })
    return
  }
  link.caps.push(c.id)
  if (route) (link.via ??= []).push(route)
}

export function selectedMcp(team: Catalog, config: AgentConfig) {
  const groups = new Map<
    string,
    { id: string; name: string; items: { source: string; cap: string; label: string; issue: string }[] }
  >()
  for (const link of toolBindings(config, team.services)) {
    const s = team.services.find((x) => x.id === link.id)
    for (const cap of link.caps) {
      const route = routeFor(link, cap)
      const server = route && team.mcpServers?.find((g) => g.id === route.server)
      const id = route?.server || link.id
      const name = route ? server?.name || '服务已移除' : s?.name || '来源已移除'
      const c = s?.capabilities.find((x) => x.id === cap)
      const label =
        s?.labels?.[cap]?.label || c?.name || s?.removedCaps?.find((x) => x.id === cap)?.name || '工具已移除'
      const issue =
        route && !routeServer(team, link, cap)
          ? '工具版本已失效，请移除后重新勾选'
          : server && !server.enabled
            ? '服务已停用'
            : !c || !s?.enabled || !s.allowed.includes(cap)
              ? '来源授权不可用'
              : ''
      if (!groups.has(id)) groups.set(id, { id, name, items: [] })
      groups.get(id)!.items.push({ source: link.id, cap, label, issue })
    }
  }
  return Array.from(groups.values())
}

export function selectedFor(config: AgentConfig, entry: McpEntry) {
  return config.services.flatMap((link) =>
    link.caps
      .filter((id) => {
        const route = routeFor(link, id)
        return entry.server
          ? route?.server === entry.id
          : !route && link.id === entry.id && entry.tools.some((t) => t.c.id === id)
      })
      .map((id) => ({ source: link.id, id })),
  )
}
