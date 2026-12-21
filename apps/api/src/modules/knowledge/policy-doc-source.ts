import type { DatabaseSync } from 'node:sqlite'
import type { Service } from '@mira/contracts/mcp'
import type { Space } from '@mira/domain/types'
import { effectiveEdition, type PolicyLinkView } from '@mira/domain/policy-doc'
import type { Store } from '../../infrastructure/storage/store.ts'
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
const handles = new WeakMap<Service, { db: DatabaseSync; team: string }>()
export function bindPolicySources(store: Pick<Store, 'db'>, team: Space) {
  for (const s of team.services) if (s.policy?.link) handles.set(s, { db: store.db, team: team.id })
  return team
}
export const sourceDenied = '原库待接入、已暂停或授权无法核实，请联系知识负责人重新联验'
export function readLink(db: DatabaseSync, id: string) {
  const row = required(db.prepare('SELECT body FROM policyLinks WHERE id=?').get(id), sourceDenied)
  return JSON.parse(String(row.body)) as SourceLink
}
export function sourceOf(db: DatabaseSync, link: SourceLink) {
  const row = required(db.prepare('SELECT body FROM spaces WHERE id=?').get(link.team), sourceDenied)
  const team = JSON.parse(String(row.body)) as Space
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
  const present = db
    .prepare(
      "SELECT COUNT(*) AS n FROM json_each(?) AS wanted JOIN documents AS d ON d.doc=wanted.key AND d.v=wanted.value WHERE d.team=? AND d.service=? AND d.body IS NOT NULL AND d.body<>''",
    )
    .get(JSON.stringify(versions), team.id, service.id)
  allow(present?.n === link.docs.length, sourceDenied)
  return { team, service, link }
}
export function hasOriginalVersion(s: Service, link: SourceLink, doc: string, v: number) {
  const h = handles.get(s)
  return (
    !!h &&
    !!h.db
      .prepare(
        "SELECT 1 FROM documents WHERE team=? AND service=? AND doc=? AND v=? AND body IS NOT NULL AND body<>''",
      )
      .get(link.team, link.library, doc, v)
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

export function initPolicyDoc(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS policyIssues(
      id TEXT PRIMARY KEY,team TEXT NOT NULL,library TEXT NOT NULL,body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS policy_issues_team ON policyIssues(team,library);
    CREATE TABLE IF NOT EXISTS policyLinks(
      id TEXT PRIMARY KEY,team TEXT NOT NULL,recipient TEXT NOT NULL,body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS policy_links_source ON policyLinks(team);
    CREATE INDEX IF NOT EXISTS policy_links_target ON policyLinks(recipient);
  `)
}
