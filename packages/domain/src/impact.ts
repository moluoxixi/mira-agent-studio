import type { ImpactItem, GrantKind, ImpactChange } from '@mira/contracts/impact'
export type { ImpactItem, ImpactPreview, GrantKind, ImpactChange } from '@mira/contracts/impact'
export const impactKinds = {
  version: '助手版本',
  employee: '数字员工',
  plan: '计划',
  trial: '试跑',
  review: '待审申请',
  job: '在途任务',
} as const
export const impactGrantKinds = {
  agent: '助手',
  tool: '工具',
  business: '业务操作',
  knowledge: '知识库',
  resource: '资料',
  skill: 'Skill',
  model: '模型',
  environment: '运行环境',
  peer: '协作助手',
} as const
export const impactCycleDays = 90
export type ImpactGrant = {
  id: string
  code: string
  kind: GrantKind
  name: string
  direct: boolean
  source: string
  owner: string
  purpose: string
  until?: number
  used?: number
  reviewed?: number
  reviewer?: string
  next?: number
  due: boolean
  flags: string[]
  state: string
  revoke?: string
  sourceIds: string[]
}
export type ImpactRecord = {
  id: string
  title: string
  at: number
  by: string
  codes: string[]
  items: ImpactItem[]
  changes: ImpactChange[]
}
export type ImpactRoster = {
  code: string
  name: string
  owner: string
  status: string
}
export type ImpactView = {
  employees: ImpactRoster[]
  grants: ImpactGrant[]
  stamp: string
  records: ImpactRecord[]
}
export type ImpactNotice = {
  id: string
  at: number
  title: string
  seen: boolean
  items: ImpactItem[]
}
export type ImpactInbox = { notices: ImpactNotice[]; unread: number; due: number }
