export const dataFields = {
  question: '问题正文',
  orderId: '订单号',
  history: '历史对话',
  files: '附件文字',
  skills: '技能和参考资料',
  staff: '岗位及事项信息',
  personal: '个人委托',
  knowledge: '知识片段',
  tools: '工具结果',
  collaboration: '协作结果',
  reply: '回复全文',
  direct: '知识库页面直接查询',
} as const
export type DataField = keyof typeof dataFields
export const purposes = {
  model: '模型处理',
  search: '知识检索',
  peer: '协作分工',
  public: '公共只读工具',
} as const
export type Purpose = keyof typeof purposes
export const options: Record<Purpose, DataField[]> = {
  model: [
    'question',
    'history',
    'files',
    'skills',
    'staff',
    'personal',
    'knowledge',
    'tools',
    'collaboration',
  ],
  search: ['question', 'orderId', 'direct', 'staff', 'personal'],
  peer: ['question', 'orderId', 'reply', 'staff', 'personal'],
  public: [],
}
export type EgressRule = {
  target: string
  kind: Purpose
  fields: DataField[]
  agents: string[]
  all: boolean
  results: string[]
  params: string[]
  until: number
  enabled: boolean
  revision: number
  stamp: string
}
export type EgressSettings = { revision: number; rules: EgressRule[] }
export type Destination = {
  id: string
  name: string
  kind: Purpose
  local?: boolean
  enabled: boolean
  needsReview?: true
}
export type EgressView = { settings: EgressSettings; targets: Destination[] }
