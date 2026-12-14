import type { Contribution } from './web.ts'

export const distributionModes = { reference: '受控引用', copy: '独立副本' } as const
export type DistributionMode = keyof typeof distributionModes

// Skill.distribution identifies a local installation. It never contains a source
// identity, path, credential, attachment, service or any executable instructions.
export type SkillDistribution = {
  id: string
  mode: DistributionMode
  teamName: string
  version: number
  revision: number
  // In skillRight, before checking ownership, deny rights other than the
  // viewer's existing read permission once a copy has been accounted for.
  retired?: boolean
}

export type SkillListing = Contribution & {
  delivery?: 'request' | 'direct'
  summary?: string
}

export const distributionStates = {
  pending: '待来源团队审批',
  approved: '已批准，待接收',
  rejected: '已驳回',
  cancelled: '已撤销申请',
  installed: '已接收',
  revoked: '已撤回',
  expired: '版本已替换',
} as const
export type DistributionState = keyof typeof distributionStates
export const copyFollowUp = {
  needed: '待接收方处置',
  reported: '待来源方复核',
  closed: '已完成复核',
} as const
export const copyOutcomes = {
  disabled: '已停用并通知持有人',
  deleted: '已停用，已清理导出件',
  retained: '有留存要求，已停用并隔离',
} as const
export const distributionPurposes = ['团队作业', '试点验证', '培训与质检', '升级现有引用'] as const

export type DistributionEvent = {
  at: number
  action: string
  side: 'source' | 'recipient'
  actor?: string
  note?: string
  outcome?: keyof typeof copyOutcomes
  receipt?: string
}

export type DistributionView = {
  id: string
  listing: string
  name: string
  family: string
  version: number
  revision: number
  mode: DistributionMode
  side: 'source' | 'recipient'
  teamName: string
  teamId: string
  state: DistributionState
  purpose: string
  owner?: string
  ownerName?: string
  needsOwner?: boolean
  unavailable?: boolean
  local?: string
  upgrade?: number
  current: boolean
  blocked: boolean
  reviewIssue?: string
  followUp?: keyof typeof copyFollowUp
  outcome?: keyof typeof copyOutcomes
  receipt?: string
  events: DistributionEvent[]
  rev: number
}

export type DistributionResult = {
  entries: DistributionView[]
  id?: string
  local?: string
}
