import type { DistributionMode } from '@mira/contracts/skills'
import type { Contribution } from './web.ts'

export type SkillListing = Contribution & {
  delivery?: 'request' | 'direct'
  summary?: string
}

export type DistributionState =
  'pending' | 'approved' | 'rejected' | 'cancelled' | 'installed' | 'revoked' | 'expired'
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
  followUp?: 'needed' | 'reported' | 'closed'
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
