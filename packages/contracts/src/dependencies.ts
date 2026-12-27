import type { SkillOutput } from './skills.ts'
import type { ToolAction } from './tool-policy.ts'

export type DependencyKind = 'skill' | 'tool' | 'service'
export type DependencyRef =
  | { kind: 'skill'; id: string; version: number }
  | { kind: 'tool'; id: string; version: number; serviceId: string; serviceVersion: number }
export type DependencyScope = {
  action: ToolAction
  effect: 'read' | 'write'
  object: string
  grain: string
  scope: string
  count: number
  freshnessSeconds: number
  inputs: string[]
  outputs: SkillOutput[]
  forbidden: ToolAction[]
  requiredSource?: { installation: string; serviceId: string }
  example: Record<string, string>
}
type DependencyKey = { dependencyId: string; revision: number }
export type DependencyStep =
  | {
      step: 'assign'
      creationId: string
      planId: string
      requirementId: string
      kind: DependencyKind
      assignee: string
      requirementRevision: number
      expectedRevision: number
    }
  | ({ dependencyId: string; expectedRevision: number } & (
      | { step: 'submit'; ref: DependencyRef }
      | { step: 'return'; reason: 'no_interface' | 'needs_definition' | 'outside_scope' }
      | { step: 'accept'; previewDigest: string }
      | { step: 'cancel' | 'decline' }
    ))
type DependencyPhase =
  'assigned' | 'requirement' | 'submitted' | 'returned' | 'cancelled' | 'declined' | 'accepted'
export type DependencyReceipt = DependencyKey & {
  phase: DependencyPhase
  draftRevision?: number
  creationRevision?: number
}
export type DependencyDetail = DependencyReceipt & {
  kind: DependencyKind
  owner: boolean
  worker: boolean
  scope: DependencyScope
  check: 'pending' | 'changed' | 'unavailable' | 'confirmed' | 'closed'
  reason?: 'no_interface' | 'needs_definition' | 'outside_scope'
  assignee?: string
  creationId?: string
  planId?: string
  requirementId?: string
  result?: { ref: DependencyRef; title: string; digest: string; previewDigest: string; fields?: string[] }
}
export type DependencyPage = {
  items: (DependencyKey & { kind: DependencyKind; phase: DependencyPhase })[]
  next?: string
  creationId?: string
  revision?: number
  planId?: string
  requirementRevision?: number
  gaps?: { requirementId: string; expectedKind: DependencyKind; reason: string; scope: DependencyScope }[]
}
