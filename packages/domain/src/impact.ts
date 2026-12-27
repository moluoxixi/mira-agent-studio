import type { ImpactItem, GrantKind, ImpactChange } from '@mira/contracts/impact'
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
type ImpactRoster = {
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
