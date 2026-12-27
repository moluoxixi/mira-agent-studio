export const canCurate = (can: (permission: string) => boolean, space: string | null) =>
  !!space && can('agents.samples') && can('agents.setSamples') && can('agents.curate')

export function agentTabs(can: (permission: string) => boolean, space: string | null) {
  return [
    { key: 'available', label: '可用助手', show: can('agents.available') },
    { key: 'drafts', label: '我的草稿', show: can('agents.list') && space },
    { key: 'versions', label: '发布版本', show: can('agents.list') && space },
    { key: 'checks', label: '独立核题', show: canCurate(can, space) },
    { key: 'grants', label: '对外授权', show: can('grants.list') && space },
    { key: 'sponsors', label: '空间代付', show: can('grants.sponsors') && space },
    { key: 'bindings', label: '接收管理', show: can('bindings.list') },
    { key: 'deployments', label: '投放管理', show: can('deployments.list') },
  ].filter((item) => item.show)
}
