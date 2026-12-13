import type { Member, Service } from './types.ts'

export const libraryLevels = {
  none: '不可见',
  discover: '仅目录',
  search: '检索片段',
  read: '查看原文',
} as const
export type LibraryLevel = keyof typeof libraryLevels
export type LibraryGrant = { id: string; level: Exclude<LibraryLevel, 'none'>; docs?: string[] }
export type LibraryPolicy = { revision: number; scope: 'team' | 'selected'; grants: LibraryGrant[] }
export type Origin = {
  library: string
  doc?: string
  version?: number
  part?: string
  // For externally managed documents, bind the result to the exact registered connection.
  external?: string
}
export type IndexBinding = {
  source: string
  at: number
  documents: { id: string; v: number; remote: string; dataset: string }[]
  active: boolean
}
export const isLibrary = (s: Service) => s.type === 'knowledge' || s.type === 'ragflow'
export function libraryGrant(
  s: Service,
  who: Member,
  direct = false,
): { level: LibraryLevel; docs?: string[] } {
  const specific = s.policy?.grants.find((g) => g.id === who.id)
  if (specific) return specific
  if (s.policy?.scope === 'selected') return { level: 'none' }
  // Earlier installations let members use bound retrieval through an Agent.
  // A legacy service never implicitly grants new direct access to a member.
  if (!s.policy && direct && who.role === 'member') return { level: 'none' }
  return { level: who.role === 'member' ? 'search' : 'read' }
}
export const searchable = (level?: LibraryLevel) => level === 'search' || level === 'read'
