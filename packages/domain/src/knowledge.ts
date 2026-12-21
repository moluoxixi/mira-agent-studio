import type { LibraryLevel } from '@mira/contracts/knowledge'
export type {
  LibraryLevel,
  LibraryGrant,
  LibraryPolicy,
  Origin,
  IndexBinding,
} from '@mira/contracts/knowledge'
import type { AgentConfig } from '@mira/contracts/agents'
import type { Member } from '@mira/contracts/identity'
import type { Service } from '@mira/contracts/mcp'

export const libraryLevels = {
  none: '不可见',
  discover: '仅看库信息',
  search: '检索片段',
  read: '查看原文',
} as const
export type PolicyLibrary = Service & {
  sourceState?: 'pending' | 'active' | 'paused' | 'revoked'
  nextPolicyChange?: number
}
export function providerProfile(s: Service): import('@mira/contracts/knowledge').LibraryProviderProfile {
  const managed = s.type === 'knowledge' || !!s.index
  return {
    id: s.type === 'external' ? 'external' : (s.index?.active ?? s.type === 'ragflow') ? 'ragflow' : 'mira',
    authority: managed ? 'managed' : 'external',
    access: managed ? 'document' : 'whole',
    browse: s.type !== 'external',
    original: managed,
    versions: managed,
    writable: managed && !s.homeTeam && !s.policy?.link && !s.index?.active && !s.conflict,
  }
}
export const searchableDocument = (d: import('@mira/contracts/knowledge').DocumentMeta) =>
  !d.disabled && !d.archivedAt
export const libraryEpoch = (s?: PolicyLibrary) =>
  s
    ? [
        s.id,
        s.enabled,
        s.allowed.join(','),
        s.sourceState,
        s.knowledgeAccess,
        s.knowledgeRevision,
        s.nextPolicyChange,
        s.remoteIndex,
        s.at,
      ].join('/')
    : ''
export const isLibrary = (s: Service) =>
  s.type === 'knowledge' || s.type === 'ragflow' || s.type === 'external'
// Keep older releases immutable. Use this view in resolution, permissions,
// resource tracking and revocation so a library can never escape those checks.
export const boundResources = (config: Pick<AgentConfig, 'services' | 'library'>) =>
  config.library ? [...config.services, config.library] : config.services
export const libraryBindings = (config: AgentConfig, services: Service[]) =>
  boundResources(config).filter(
    (b) => b === config.library || services.some((s) => s.id === b.id && isLibrary(s)),
  )
export const toolBindings = (config: AgentConfig, services: Service[]) =>
  config.services.filter((b) => !services.some((s) => s.id === b.id && isLibrary(s)))

export function libraryGrant(
  s: Service,
  who: Member,
  direct = false,
): { level: LibraryLevel; docs?: string[] } {
  if (s.conflict || s.policy?.retired) return { level: 'none' }
  const specific = s.policy?.grants.find((g) => g.id === who.id)
  // Permission to configure a connection never grants access to its contents.
  // Older unscoped sources must be reviewed before any direct or delegated use.
  if (providerProfile(s).access === 'whole') {
    if (
      !specific ||
      specific.docs ||
      s.policy?.scope !== 'selected' ||
      (specific.level !== 'discover' && s.policy.wholeConfirmed?.source !== s.source)
    )
      return { level: 'none' }
    if (specific.level === 'read' && (s.homeTeam || who.role !== 'owner')) return { level: 'none' }
  }
  if (specific) return specific
  if (s.policy?.scope === 'selected') return { level: 'none' }
  // Earlier installations let members use bound retrieval through an Agent.
  // A legacy service never implicitly grants new direct access to a member.
  if (!s.policy && direct && who.role === 'member') return { level: 'none' }
  return { level: who.role === 'member' ? 'search' : 'read' }
}
export const searchable = (level?: LibraryLevel) => level === 'search' || level === 'read'
