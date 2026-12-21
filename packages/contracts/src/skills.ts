import type { ResourceFile } from './files.ts'

export type DistributionMode = 'reference' | 'copy'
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
// Text and raw bytes are never interpreted as instructions by the file browser.
export type SkillDocument =
  | { name: string; text: string; encoding?: never; data?: never }
  | { name: string; encoding: 'base64'; data: string; text?: never }
export type SkillFileInfo = { name: string; sha256: string; size: number; encoding: 'utf8' | 'base64' }
export type SkillFileQuery = {
  team: string
  id: string
  v: number
  op: 'read' | 'export' | 'version' | 'access'
}
export type SkillFileResponse = {
  packageFiles: SkillDocument[]
  version?: SkillVersion
  access?: { edit: boolean; grant: boolean; export: boolean }
}
export type SkillDraftSummary = {
  id: string
  name: string
  slug: string
  at: number
  source?: string
  base?: number
  description: string
}
export type SkillDraft = SkillDraftSummary & { manifest: string; files: SkillDocument[] }
export type SkillDraftChange =
  | { op: 'list' }
  | { op: 'open'; id: string }
  | { op: 'discard'; id: string; at: number }
  | ({ op: 'save'; id?: string; at?: number } & Omit<SkillDraft, 'id' | 'at' | 'description'>)
export type SkillVersion = {
  note?: string
  // Response-only. The studio fetches the selected revision separately.
  deferred?: { inputTokens: number }
  // Static resources are loaded for a single authorised revision, on demand.
  packageFiles?: SkillFileInfo[]
  manifest?: string
  v: number
  content: string
  files?: ResourceFile[]
  origin?: string
  checksum?: string
  description: string
  at: number
  by: string
}
export type SkillRight = 'read' | 'edit' | 'bind' | 'publish' | 'export' | 'grant'
export type Skill = {
  distribution?: SkillDistribution
  id: string
  name: string
  slug: string
  versions: SkillVersion[]
  owner: string
  scope: 'team' | 'personal' | 'restricted'
  agentIds?: string[]
  employeeIds?: string[]
  grants?: Partial<Record<SkillRight, string[]>>
  enabled: boolean
  sample?: boolean
}
