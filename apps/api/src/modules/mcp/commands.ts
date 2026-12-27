import { changeServer } from './servers.ts'
import { changeTool, updateDisplay } from './tool-commands.ts'
import { refreshCapabilities, updateGrants } from '../../domain/capability-grants.ts'
import { isLibrary } from '@mira/domain/knowledge'
import type { Action } from '@mira/domain/types'
import { allow, check, grantList, list, required, text } from '../../domain/core.ts'
import { documentService } from './mcp.ts'
import type { WorkspaceCommand } from '../../domain/change.ts'
export function changeService(ctx: WorkspaceCommand, input: Action) {
  const { team, now, discovered, audit } = ctx
  if (input.op === 'service.compose' || input.op === 'service.availability') return changeServer(ctx, input)
  if (['service.define', 'service.discard', 'service.draft', 'service.label'].includes(input.op))
    return changeTool(ctx, input)
  const { op, id } = input
  if (op === 'service.document') {
    const name = text(input.name, 40),
      description = text(input.description, 140, 0),
      content = text(input.content, 5000)
    check(!team.services.some((s) => s.name === name), '已有同名资料，请更换名称')
    check(team.services.length < 64, '每个团队最多接入 64 项服务')
    const service = documentService(name, description || '团队只读资料', content)
    team.services.unshift(service)
    return audit('创建只读资料', name, 'v1', service.id)
  }
  if (op === 'service.add' || op === 'service.sync') {
    const found = required(discovered)
    const old = team.services.find((s) => s.source === found.source)
    if (old) {
      check(op === 'service.sync' && old.id === id, '此服务已接入')
      check(!isLibrary(old), '知识库授权请在知识库页面维护')
      check(!old.api, '托管工具请从接口文档更新')
      refreshCapabilities(old, found)
      if (old.labels)
        for (const [id, label] of Object.entries(old.labels)) {
          if (!old.capabilities.some((c) => c.id === id && c.definition === label.definition))
            delete old.labels[id]
        }
      old.offersSkills = found.offersSkills
      old.allowSkills = !!old.allowSkills && !!old.offersSkills
      old.at = Math.max(now, old.at + 1)
      return audit('刷新 MCP 能力', found.name, '新增能力默认未授权', old.id)
    }
    check(op === 'service.add')
    check(team.services.length < 64, '每个团队最多接入 64 项服务')
    if (isLibrary(found)) found.policy = { scope: 'selected', grants: [], revision: 0 }
    team.services.unshift(found)
    return audit('登记 MCP 服务', found.name, '等待授权', found.id)
  }
  if (op === 'service.update') {
    const s = required(team.services.find((s) => s.id === id))
    check(s.capabilities.length || s.offersSkills, '该服务不在当前授权名单，请联系平台管理员检查登记信息')
    check(input.at === s.at, '服务已更新，请刷新重试', 409)
    const displays =
      input.displays === undefined
        ? []
        : list(input.displays, (entry) => updateDisplay(s, entry).id, s.capabilities.length)
    check(new Set(displays).size === displays.length, '同一工具只能提交一份说明')
    if (s.document && input.content !== undefined) {
      const content = text(input.content, 5000)
      if (content !== s.document.text) s.document = { text: content, version: s.document.version + 1 }
    }
    if (s.api)
      check(!input.allowSkills && input.approval !== false, '托管工具必须保留审批，不提供 Skill 扩展')
    if (input.allowSkills) allow(s.type === 'http' && s.offersSkills, '该服务未声明 Skills 扩展')
    if (typeof input.allowSkills === 'boolean') s.allowSkills = input.allowSkills
    updateGrants(
      s,
      grantList(s, input.allowed),
      input.enabled === true,
      typeof input.approval === 'boolean' ? input.approval : s.approval,
    )
    s.at = Math.max(now, s.at + 1)
    return audit(
      s.enabled ? '配置 MCP 授权' : '停用 MCP',
      s.name,
      s.allowed.length +
        ' 项授权' +
        (displays.length ? ' · 更新 ' + displays.length + ' 份工具说明' : '') +
        (s.allowSkills ? ' · 允许导入 Skill' : '') +
        (s.document ? ' · 资料 v' + s.document.version : ''),
    )
  }
  check(false, '未知的服务操作')
}
