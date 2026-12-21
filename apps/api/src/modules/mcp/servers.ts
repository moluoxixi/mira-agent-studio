import type { McpServer, McpTool } from '@mira/contracts/mcp'
import { boundToServer, mayReuse, refReady } from '@mira/domain/mcp-servers'
import { liveOf, same, type Action, type Space } from '@mira/domain/types'
import { allow, check, credential, definition, list, required, text, uid } from '../../domain/core.ts'
import type { WorkspaceCommand } from '../../domain/change.ts'

function selectTools(team: Space, entries: unknown) {
  const tools = list<McpTool>(
    entries,
    (x) => {
      const service = required(
        team.services.find((s) => s.id === x.service),
        '请选择本团队已有工具',
      )
      const cap = required(
        service.capabilities.find((c) => c.id === x.cap),
        '工具已移除，请重新选择',
      )
      allow(mayReuse(service, cap), '仅可选用本团队维护的工具，第三方 MCP 不可直接转供')
      check(
        cap.definition && x.definition === cap.definition && definition(cap) === cap.definition,
        '工具定义已变化，请刷新并重新确认',
        409,
      )
      if (service.managedApi)
        check(!!service.api && service.capabilities.length === 1, '每个托管工具必须绑定一个业务接口')
      return {
        service: service.id,
        cap: cap.id,
        definition: cap.definition,
        name: cap.name,
        v: service.api?.version ?? (cap.revision || 0) + 1,
      }
    },
    64,
  )
  check(tools.length, '请至少选择一个工具')
  check(new Set(tools.map((t) => t.name)).size === tools.length, '同一 MCP 内的工具标识不可重复')
  return tools
}
function checkRemoval(team: Space, server: McpServer, tools: McpTool[]) {
  for (const prev of server.tools) {
    if (tools.some((t) => t.service === prev.service && t.cap === prev.cap)) continue
    const agent = team.agents.find((a) =>
      [a.draft, liveOf(a)?.config, a.releases.find((r) => r.v === a.pilot?.v)?.config].some(
        (c) => c && boundToServer(c, server.id, prev),
      ),
    )
    check(!agent, '请先解除「' + agent?.draft.name + '」对 ' + prev.name + ' 的绑定', 409)
  }
}
export function changeServer({ team, owner, now, audit }: WorkspaceCommand, x: Action) {
  allow(owner)
  const all = (team.mcpServers ??= [])
  const prior =
    x.id !== undefined
      ? required(
          all.find((s) => s.id === x.id),
          'MCP 服务已移除',
        )
      : undefined
  if (prior) check(x.at === prior.at, 'MCP 服务已经更新，请刷新后重试', 409)
  if (x.op === 'service.availability') {
    const s = required(prior)
    check(typeof x.enabled === 'boolean' && s.enabled !== x.enabled, '服务状态未变化')
    if (x.enabled)
      check(
        s.tools.every((t) => refReady(team.services, t)),
        '请先核对工具版本并完成来源授权',
      )
    s.enabled = x.enabled
    s.accessRev++
    s.at = Math.max(s.at + 1, now)
    return audit(s.enabled ? '启用 MCP 服务' : '停用 MCP 服务', s.name, 'v' + s.v, s.id)
  }
  check(x.op === 'service.compose')
  check(prior || all.length < 64, '本团队最多创建 64 个 MCP 服务')
  const name = text(x.name, 48),
    description = text(x.description, 180, 0)
  check(!credential.test(name + ' ' + description), '服务说明不能包含凭据')
  check(
    !all.some((s) => s.id !== prior?.id && s.name === name) && !team.services.some((s) => s.name === name),
    '已有同名 MCP，请换一个名称',
  )
  const tools = selectTools(team, x.tools)
  if (prior) {
    checkRemoval(team, prior, tools)
    check(
      !same(prior.tools, tools) || prior.name !== name || prior.description !== description,
      '服务内容未变化',
    )
    Object.assign(prior, { name, description, tools, v: prior.v + 1, at: Math.max(now, prior.at + 1) })
    return audit('更新 MCP 服务', name, 'v' + prior.v + ' · ' + tools.length + ' 个工具', prior.id)
  }
  const server: McpServer = {
    id: uid(),
    name,
    description,
    tools,
    enabled: true,
    v: 1,
    accessRev: 0,
    at: now,
  }
  all.unshift(server)
  return audit('创建 MCP 服务', name, 'v1 · ' + tools.length + ' 个工具，未绑定 Agent、未对外开放', server.id)
}
