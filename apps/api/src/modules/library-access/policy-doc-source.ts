import { libraryAccessQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import type { Service } from '@mira/contracts/mcp'
import type { Space } from '@mira/domain/types'
import { effectiveEdition, type PolicyLinkView } from '@mira/domain/policy-doc'
import { allow, check, required, text, validateSkillText } from '../../domain/core.ts'

// Metadata is visible to reviewers. Apply the existing credential screen before
// it can be copied into a notice, a log or a long-lived memory.
export function policyText(input: unknown, limit: number) {
  const value = text(input, limit)
  try {
    validateSkillText({ content: value, description: '' }, '')
  } catch {
    check(false, '内容疑似包含访问凭据，请移除后再保存')
  }
  return value
}

export type SourceLink = Pick<
  PolicyLinkView,
  | 'id'
  | 'name'
  | 'rev'
  | 'record'
  | 'revokeSeconds'
  | 'concurrency'
  | 'availability'
  | 'charge'
  | 'until'
  | 'service'
> & {
  team: string
  recipient: string
  library: string
  docs: string[]
  owner: string
  acceptedBy?: string
  confirmed?: number
  revoked?: number
  probes: {
    user: string
    decision: 'read' | 'search' | 'denied'
    at: number
    ms: number
    v?: number
    part?: string
    stamp: string
  }[]
}

// Keep the database handle out of every serialized space and client projection.
// Fail closed when a detached object has no live access to the original library.
const handles = new WeakMap<Service, { db: Connection; team: string }>()
export function bindPolicySources(db: Connection, team: Space) {
  for (const s of team.services) if (s.policy?.link) handles.set(s, { db, team: team.id })
}
export const sourceDenied = '原库待接入、已暂停或授权无法核实，请联系知识负责人重新联验'
export function readLink(db: Connection, id: string) {
  const row = required(libraryAccessQueries(db).getPolicyLinksBodyById({ id }), sourceDenied)
  return JSON.parse(String(row.body)) as SourceLink
}
export function librarySpace(db: Connection, id: string, reason = '团队不存在') {
  const row = required(libraryAccessQueries(db).getSpacesBodyById({ id }), reason)
  return JSON.parse(String(row.body)) as Space
}

export function sourceOf(db: Connection, link: SourceLink) {
  const team = librarySpace(db, link.team, sourceDenied)
  const service = team.services.find((s) => s.id === link.library)
  allow(
    team.id === link.team &&
      team.members.some((m) => m.id === link.owner && !m.digital && m.role === 'owner') &&
      service?.type === 'knowledge' &&
      !service.policy?.retired &&
      service.policy?.scope === 'selected' &&
      !service.policy.link &&
      !service.index?.active &&
      service.enabled &&
      service.allowed.some((id) => service.capabilities.some((c) => c.kind === 'resource' && c.id === id)) &&
      !link.revoked &&
      link.until > Date.now() &&
      link.docs.length &&
      link.docs.every((id) => service.documents?.some((d) => d.id === id)),
    sourceDenied,
  )
  // A previous version on disk does not prove that today's designated
  // original can be opened. Unreleased drafts do not displace a live clause.
  const versions = Object.fromEntries(
    link.docs.map((id) => {
      const rule = service.policy?.policies?.find((p) => p.doc === id)
      const current = rule && effectiveEdition(rule)
      return [
        id,
        current?.v ??
          required(
            service.documents?.find((d) => d.id === id),
            sourceDenied,
          ).v,
      ]
    }),
  )
  const present = libraryAccessQueries(db).getWantedNByTeamServiceBody({
    versions: JSON.stringify(versions),
    team: team.id,
    service: service.id,
  })
  allow(present?.n === link.docs.length, sourceDenied)
  return { team, service, link }
}
export function hasOriginalVersion(s: Service, link: SourceLink, doc: string, v: number) {
  const h = handles.get(s)
  return (
    !!h &&
    !!libraryAccessQueries(h.db).hasDocumentsByTeamServiceDoc({
      team: link.team,
      service: link.library,
      doc,
      v,
    })
  )
}
export function original(s: Service) {
  const h = handles.get(s)
  allow(h && s.policy?.link, sourceDenied)
  const link = readLink(h.db, s.policy.link)
  allow(
    link.service === s.id && link.recipient === h.team && link.confirmed && link.acceptedBy && !link.revoked,
    sourceDenied,
  )
  return sourceOf(h.db, link)
}
export function sourceState(s: Service): PolicyLinkView['state'] {
  try {
    const h = handles.get(s)
    if (!h || !s.policy?.link) return 'paused'
    const link = readLink(h.db, s.policy.link)
    if (link.revoked) return 'revoked'
    if (!link.confirmed) return 'pending'
    original(s)
    return 'active'
  } catch {
    return 'paused'
  }
}
