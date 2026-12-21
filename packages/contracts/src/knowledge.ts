import type { PolicyDocument } from './policies.ts'
import type { ResourceFile } from './files.ts'

export type LibraryLevel = 'none' | 'discover' | 'search' | 'read'
export type LibraryGrant = { id: string; level: Exclude<LibraryLevel, 'none'>; docs?: string[] }
export type LibraryShare = {
  team: string
  members: { id: string; access?: string }[]
  level: 'search' | 'read'
  docs?: string[]
}
export type LibraryProviderProfile = {
  id: 'mira' | 'ragflow' | 'external'
  authority: 'managed' | 'external'
  access: 'document' | 'whole'
  browse: boolean
  original: boolean
  versions: boolean
  writable: boolean
}
export type LibraryPolicy = {
  shares?: LibraryShare[]
  wholeConfirmed?: { at: number; by: string; source: string }
  retired?: boolean
  revision: number
  scope: 'team' | 'selected'
  grants: LibraryGrant[]
  policies?: PolicyDocument[]
  formal?: boolean
  link?: string
  custody?: { reason: 'missing' | 'unavailable'; record: string; by: string; at: number }
}
export type Origin = {
  library: string
  doc?: string
  version?: number
  part?: string
  scope?: string
  topic?: string
  link?: string
  // For externally managed documents, bind the result to the exact registered connection.
  external?: string
}
export type RemoteDocument = {
  id: string
  name: string
  progress?: number
  chunks: number
  state: 'queued' | 'parsing' | 'ready' | 'failed'
}
export type IndexCopy = {
  id: string
  doc: string
  v: number
  source: string
  sourceAt: number
  remote?: string
  state: 'sending' | 'queued' | 'parsing' | 'ready' | 'failed' | 'uncertain' | 'removing'
  at: number
  by: string
  reason?: string
  chunks?: number
  progress?: number
}
export type IndexBinding = {
  source: string
  at: number
  documents: { id: string; v: number; remote: string; dataset: string }[]
  active: boolean
}
export type KnowledgeFolder = { id: string; name: string; parent?: string }
export type DocumentMeta = {
  folder?: string
  tags?: string[]
  disabled?: boolean
  archivedAt?: number
  format?: string
  bytes?: number
  digest?: string
  originalStored?: boolean
  id: string
  name: string
  v: number
  at: number
  by: string
  chars: number
  chunks: number
}
export type Excerpt = ResourceFile & { score: number }

export type DocumentVersion = {
  parts?: string[]
  content: string
  versions: (DocumentMeta & { status?: string })[]
  original?: boolean
  originalDenied?: string
}
export type DocumentRequest = { op: 'read'; team: string; id: string; doc: string; v: number }
export type SearchRequest = { op: 'search'; team: string; id: string; question: string }

export type SourceReview = {
  stamp: string
  reason: string
  grants: number
  documents?: number
  affected: { team: string; name: string; agents: string[]; employees: string[] }[]
  archives: { id: string; name: string; count: number; at: number }[]
}
