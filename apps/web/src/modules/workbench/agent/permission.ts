export const canCurate = (can: (permission: string) => boolean, space: string | null) =>
  !!space && can('agents.samples') && can('agents.setSamples') && can('agents.curate')

export function agentTabs(can: (permission: string) => boolean, space: string | null) {
  return [
    {
      key: 'available',
      label: '可用助手',
      group: '日常使用',
      show: can('agents.available'),
      intro: '选择本次对话使用的助手版本和授权。后续追问沿用同一版本。',
    },
    {
      key: 'drafts',
      label: '我的草稿',
      group: '日常使用',
      show: can('agents.list') && space,
      intro: '查看自己保存的助手草稿，核对修订和来源版本。',
    },
    {
      key: 'versions',
      label: '发布版本',
      group: '发布管理',
      show: can('agents.list') && space,
      intro: '查看当前空间的发布历史，核对版本和发布状态。',
    },
    {
      key: 'checks',
      label: '独立核题',
      group: '发布管理',
      show: canCurate(can, space),
      intro: '按助手编号独立维护测试题，核对试跑依据。',
    },
    {
      key: 'grants',
      label: '对外授权',
      group: '发布管理',
      show: can('grants.list') && space,
      intro: '提供方管理每条授权。申请人和个人直授的受益人都不能审批这条授权。',
    },
    {
      key: 'sponsors',
      label: '空间代付',
      group: '发布管理',
      show: can('grants.sponsors') && space,
      intro: '查看本空间的代付申请与历史，逐项核对使用方、助手版本、授权范围和到期时间。',
    },
    {
      key: 'bindings',
      label: '接收管理',
      group: '发布管理',
      show: can('bindings.list'),
      intro: '核对接收对象和费用归属。可在提供方允许的范围内收窄，接收后前往投放管理。',
    },
    {
      key: 'deployments',
      label: '投放管理',
      group: '发布管理',
      show: can('deployments.list'),
      intro: '投放后再指定默认版和试点。不同付款方或能力范围的授权需要在使用时明确选择。',
    },
  ].filter((item) => item.show)
}
