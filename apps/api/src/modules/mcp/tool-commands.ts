import type { Service } from '@mira/contracts/mcp'
import type { WorkspaceCommand } from '../../domain/change.ts'
import type { Action } from '@mira/domain/types'
import { uid, allow, check, definition, fingerprint, required, text, credential } from '../../domain/core.ts'
import { refreshCapabilities, updateGrants } from '../../domain/capability-grants.ts'
import { newService } from './mcp.ts'
import { cleanSpec } from './tool-spec.ts'
import { businessSchema } from './business-tool.ts'

export function updateDisplay(service: Service, x: Action) {
  const cap = required(
    service.capabilities.find((c) => c.id === x.cap && c.kind === 'tool'),
    '请重新选择已发现的工具',
  )
  const label = text(x.label, 50),
    purpose = text(x.purpose, 240)
  check(!credential.test(label + purpose), '请移除凭据')
  service.labels = { ...service.labels, [cap.id]: { label, purpose, definition: definition(cap) } }
  return { label, name: cap.name, id: cap.id }
}

export function changeTool({ team, me, owner, now, audit, apiBinding }: WorkspaceCommand, x: Action) {
  allow(owner)
  if (x.op === 'service.label') {
    const service = required(team.services.find((s) => s.id === x.id))
    check(service.at === x.at, '工具刚刚更新，请重新核对', 409)
    const { label, name } = updateDisplay(service, x)
    service.at = Math.max(service.at + 1, now)
    return audit('保存工具说明', label, name, service.id)
  }
  const drafts = (team.toolDrafts ??= [])
  const old = x.draft
    ? required(
        drafts.find((d) => d.id === x.draft),
        '草稿已经移除',
      )
    : undefined
  check(!old || old.at === x.draftAt, '草稿刚刚更新，请重新打开', 409)
  const remove = () => {
    if (old) team.toolDrafts = drafts.filter((d) => d !== old)
  }
  if (x.op === 'service.discard') {
    const item = required(old)
    remove()
    return audit('放弃工具草稿', item.spec.name || '未命名工具', undefined, item.id)
  }
  if (x.op === 'service.draft') {
    const spec = cleanSpec(x.spec)
    check(old || drafts.length < 64, '请先整理旧草稿')
    const current = x.id ? required(team.services.find((s) => s.id === x.id && s.api)) : undefined
    if (current)
      check(current.at === x.at && current.source === x.source, '工具已经更新，重新打开后再保存', 409)
    const target = current ? { id: current.id, version: current.api!.version } : undefined
    check(!old || old.target?.id === target?.id, '草稿原工具与所选工具不一致', 409)
    if (old?.target) check(old.target.version === target?.version, '草稿所用版本过旧，请核对最新定义', 409)
    const draft = {
      spec,
      target,
      source: x.source ? text(x.source) : undefined,
      id: old?.id || uid(),
      by: me.id,
      at: Math.max(now, (old?.at || 0) + 1),
    }
    remove()
    team.toolDrafts.unshift(draft)
    return audit('保存工具草稿', spec.name || '未命名工具', '未启用', draft.id)
  }
  check(x.op === 'service.define')
  const binding = required(apiBinding, '需要核对已登记的业务接口')
  const { spec } = binding
  const source = text(x.source)
  const registered = team.services.find((s) => s.source === source)
  check(registered || team.services.length < 64, '服务数量已达上限')
  if (old)
    check(
      old.target?.id === registered?.id && old.target?.version === registered?.api?.version,
      '草稿引用的版本已变化，请核对最新工具',
      409,
    )
  const found = newService({ id: source, name: spec.name, type: 'http', description: spec.description }, [
    {
      kind: 'tool',
      name: spec.name,
      id: 't-' + fingerprint(spec.name),
      desc: spec.description,
      schema: businessSchema(binding),
      ...(spec.method === 'GET' ? { readOnly: true } : {}),
    },
  ])
  const result = registered || found
  if (registered) {
    const before = required(registered.api)
    check(
      registered.at === x.at && registered.id === x.id && before.version + 1 === binding.version,
      '请刷新所选工具版本',
      409,
    )
    updateGrants(registered, [], false, true)
    refreshCapabilities(registered, found)
    registered.apiHistory = [...(registered.apiHistory || []), before].slice(-10)
    registered.name = found.name
    registered.description = found.description
    registered.labels = undefined
    registered.at = Math.max(now, registered.at + 1)
  } else team.services.unshift(found)
  result.api = binding
  result.managedApi = true
  result.enabled = false
  result.allowed = []
  result.approval = true
  remove()
  return audit('生成托管工具', spec.name, 'v' + binding.version + ' · 待单独授权', result.id)
}
