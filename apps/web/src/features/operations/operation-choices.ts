import type { AgentConfig } from '@mira/contracts/agents'
import { routeFor, routeServer } from '@mira/domain/mcp-servers'
import type { Service, Capability, McpServer } from '@mira/contracts/mcp'
import { libraryBindings, toolBindings } from '@mira/domain/knowledge'

type Source = Pick<Service, 'id' | 'name' | 'labels'>
export function toolLabel(service: Source, cap: Capability) {
  const label = service.labels?.[cap.id]?.label
  return label && label !== cap.name ? label + '（' + cap.name + '）' : cap.name
}

// Preserve the server's identifier and name even when the team gives a tool
// a friendlier name. Staff views can omit labels altogether.
export function operationLabel(choice?: { service: Source; cap: Capability }) {
  return choice ? toolLabel(choice.service, choice.cap) : ''
}

export function operationConfirmation(
  choice: { service: Source; cap: Capability },
  args: Record<string, unknown>,
) {
  const target = '「' + choice.service.name + ' / ' + operationLabel(choice) + '」'
  const readOnly = choice.cap.readOnly === true
  return (
    (readOnly ? '确认本次只读查询' : '确认本次执行') +
    target +
    '？\n' +
    JSON.stringify(args) +
    (readOnly ? '\n本次将提交上述查询参数。' : '\n可能修改外部系统。取消或超时不保证撤回已执行的操作。')
  )
}

// The picker, draft preview and live composer must agree on the same allowed tools.
// The server rechecks the selection and its current grant when the task runs.
function selection(config: AgentConfig | undefined, services: Service[], mcpServers?: McpServer[]) {
  const items: { service: Service; cap: Capability }[] = []
  let missing = 0
  for (const link of config?.services ? toolBindings(config, services) : []) {
    const service = services.find((s) => s.id === link.id && s.enabled)
    const selected =
      service?.capabilities.filter((c) => service.allowed.includes(c.id) && link.caps.includes(c.id)) || []
    missing += link.caps.length - selected.length
    if (!service) continue
    for (const cap of selected) {
      const via = routeFor(link, cap.id)
      if (!via) {
        items.push({ service, cap })
        continue
      }
      const server = mcpServers ? routeServer({ services, mcpServers }, link, cap.id) : via.view
      if (!server?.enabled || via.definition !== cap.definition) {
        missing++
        continue
      }
      items.push({ service: { ...service, name: server.name }, cap })
    }
  }
  return { items, missing }
}
const needsTool = (config: AgentConfig | undefined, services: Service[]) =>
  !!config?.requireLookup && !libraryBindings(config, services).length

export function operationChoices(
  config: AgentConfig | undefined,
  services: Service[],
  servers?: McpServer[],
) {
  // A manual operation consumes the one operation slot for the turn. Without
  // a library, a write could never satisfy this query-only configuration.
  const readOnly = needsTool(config, services)
  return selection(config, services, servers).items.filter(
    ({ cap }) => cap.kind === 'tool' && (!readOnly || cap.readOnly),
  )
}
export function lookupPrompt(
  config: AgentConfig | undefined,
  services: Service[],
  selected: boolean,
  draft = false,
  servers?: McpServer[],
) {
  if (!config || !needsTool(config, services)) return ''
  const choices = operationChoices(config, services, servers)
  if (!choices.length)
    return draft
      ? '请在配置中绑定知识库或可用的只读 MCP 工具。'
      : '缺少可用的查询工具，请联系 Agent 负责人恢复授权。'
  if (config.execution && config.execution !== 'answer')
    return draft ? '分步试跑不调用业务工具。可绑定知识库试跑，或在发布后从对话工作台查询。' : ''
  if (selected) return ''
  return '此 Agent 每轮须查询。请先选择只读 MCP 工具并确认参数。'
}
export function mcpSummary(config: AgentConfig, services: Service[], servers?: McpServer[]) {
  const { items, missing } = selection(config, services, servers)
  const tools = items.filter(({ cap }) => cap.kind === 'tool').length
  const resources = items.length - tools
  return [
    tools && tools + ' 个工具',
    resources && resources + ' 项只读资源',
    missing && missing + ' 项不可用',
  ]
    .filter(Boolean)
    .join(' · ')
}
