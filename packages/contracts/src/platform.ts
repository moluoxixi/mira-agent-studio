import { isRegisteredKey, isToolSet, type ToolBinding } from './tool-binding.ts'
import type { SandboxMode } from './execution.ts'

export type SandboxInfo = {
  workers?: { total: number; online: number }
  warm?: { idle: number; preparing: number; hits: number; min: number; max: number; deferred: boolean }
  mode: SandboxMode
  active: number
  cleanup?: number
  limit: number
  online: boolean
  problem?: string
}

/** Browser projection. Session cookies and node credentials never belong here. */
export type PlatformPrincipal = {
  tenant: string
  actor: string
  space: string | null
  identityEpoch: number
  permissions: string[]
  node: boolean
}

export function isHumanSession(value: unknown): value is PlatformPrincipal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const user = value as Partial<PlatformPrincipal>
  const id = (part: unknown) => typeof part === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(part)
  return (
    id(user.tenant) &&
    id(user.actor) &&
    (user.space === null || id(user.space)) &&
    Number.isSafeInteger(user.identityEpoch) &&
    Number(user.identityEpoch) > 0 &&
    user.node === false &&
    Array.isArray(user.permissions) &&
    user.permissions.every((p) => typeof p === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{1,95}$/.test(p))
  )
}

export const agentFields = [
  'text',
  'files',
  'knowledge',
  'inventory',
  'tools',
  'delegate',
  'deliver',
] as const
export type AgentField = (typeof agentFields)[number]
export type AgentPayment =
  | { payer: 'source' | 'consumer'; sponsorSpace?: never; sponsorship?: never }
  | { payer: 'sponsor'; sponsorSpace: string; sponsorship: 'pending' | 'approved' | 'revoked' }
export type AgentPath = {
  basisId: string
  agentId: string
  title: string
  version: number
  revision: number
  targetKind: 'space' | 'member'
  target: string
  state: 'pending' | 'approved' | 'accepted' | 'active' | 'stopped' | 'withdrawn' | 'revoked'
  fields: AgentField[]
  tools?: ToolBinding[]
  purpose: 'chat' | 'staff' | 'delegate' | 'a2a'
  choice?:
    { kind: 'pilot'; revision: number; expiresMs: number } | { kind: 'default' | 'only'; revision: number }
  expiresMs: number
} & AgentPayment

// Management views retain revoked agreements. Only approved sponsorship can fund work.
export function paymentReady(row: AgentPayment) {
  return row.payer !== 'sponsor' || row.sponsorship === 'approved'
}

export type AgentGrant = AgentPath & { author: string; digest: string }
export type AgentDeployment = AgentPath & {
  defaultRevision: number
  pilotRevision: number
  automatic?: boolean
  activatedMs?: number
  stoppedMs?: number
  finishUntil?: number
  default?: true
  pilot?: true
  pilotPaused?: true
  pilotExpiresMs?: number
}

export type JobSummary = {
  jobId: string
  sessionId: string
  attemptId: string
  state: string
  agentId: string
  version: number
  basisId: string
  round: number
  revision: number
  updatedMs: number
  tool?: string
  cancelReadyRead?: true
  due?: number
}

const identifier = (part: unknown) => typeof part === 'string' && /^[\w-]{1,96}$/.test(part)
const positive = (part: unknown) => Number.isSafeInteger(part) && Number(part) > 0
export function isAgentPath(value: unknown): value is AgentPath {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entry = value as AgentPath
  const choice = entry.choice
  if (choice !== undefined) {
    if (!choice || typeof choice !== 'object') return false
    if (choice.kind === 'pilot') {
      if (!positive(choice.revision) || !positive(choice.expiresMs) || choice.expiresMs > entry.expiresMs)
        return false
    } else if (
      'expiresMs' in choice ||
      !(
        (choice.kind === 'default' && positive(choice.revision)) ||
        (choice.kind === 'only' && choice.revision === 0)
      )
    )
      return false
  }
  return (
    [entry.basisId, entry.agentId, entry.target].every(identifier) &&
    typeof entry.title === 'string' &&
    !!entry.title.trim() &&
    ['pending', 'approved', 'accepted', 'active', 'stopped', 'withdrawn', 'revoked'].includes(entry.state) &&
    ['space', 'member'].includes(entry.targetKind) &&
    (entry.payer === 'sponsor'
      ? identifier(entry.sponsorSpace) &&
        ['pending', 'approved', 'revoked'].includes(entry.sponsorship) &&
        (entry.targetKind !== 'space' || entry.sponsorSpace !== entry.target)
      : ['source', 'consumer'].includes(entry.payer) &&
        !('sponsorSpace' in entry) &&
        !('sponsorship' in entry)) &&
    ['chat', 'staff', 'delegate', 'a2a'].includes(entry.purpose) &&
    Array.isArray(entry.fields) &&
    entry.fields.includes('text') &&
    entry.fields.every((field) => agentFields.includes(field)) &&
    (!entry.fields.includes('deliver') || (entry.purpose === 'chat' && entry.targetKind === 'space')) &&
    new Set(entry.fields).size === entry.fields.length &&
    (entry.tools === undefined || isToolSet(entry.tools)) &&
    [entry.version, entry.revision, entry.expiresMs].every(positive)
  )
}

export function isGrant(value: unknown): value is AgentGrant {
  if (!isAgentPath(value)) return false
  const row = value as AgentGrant
  return identifier(row.author) && typeof row.digest === 'string' && /^[a-f0-9]{64}$/.test(row.digest)
}
export function isDeployment(value: unknown): value is AgentDeployment {
  if (!isAgentPath(value)) return false
  const row = value as AgentDeployment
  return (
    [row.defaultRevision, row.pilotRevision].every((part) => part === 0 || positive(part)) &&
    (row.automatic === undefined || typeof row.automatic === 'boolean') &&
    (row.activatedMs === undefined || (positive(row.activatedMs) && row.activatedMs < row.expiresMs)) &&
    (row.stoppedMs === undefined ||
      (positive(row.stoppedMs) &&
        row.activatedMs !== undefined &&
        row.activatedMs <= row.stoppedMs &&
        row.finishUntil !== undefined &&
        row.stoppedMs <= row.finishUntil)) &&
    (row.finishUntil === undefined || (positive(row.finishUntil) && row.finishUntil <= row.expiresMs)) &&
    (row.default === undefined || (row.default === true && positive(row.defaultRevision))) &&
    (row.pilot === undefined && row.pilotPaused === undefined
      ? row.pilotExpiresMs === undefined
      : ((row.pilot === true && row.pilotPaused === undefined) ||
          (row.pilotPaused === true && row.pilot === undefined)) &&
        positive(row.pilotRevision) &&
        positive(row.pilotExpiresMs) &&
        Number(row.pilotExpiresMs) <= row.expiresMs)
  )
}

export function isJob(entry: JobSummary) {
  return (
    !!entry &&
    [entry.jobId, entry.sessionId, entry.attemptId, entry.state, entry.agentId, entry.basisId].every(
      identifier,
    ) &&
    (entry.tool === undefined || identifier(entry.tool)) &&
    (entry.cancelReadyRead === undefined ||
      (entry.cancelReadyRead === true &&
        entry.state === 'ready' &&
        (entry.tool === 'stock_lookup' ||
          entry.tool === 'stock_availability' ||
          isRegisteredKey(entry.tool)))) &&
    (entry.due === undefined ? entry.state !== 'scheduled' : positive(entry.due)) &&
    [entry.version, entry.round, entry.revision, entry.updatedMs].every(
      (item) => Number.isSafeInteger(item) && item > 0,
    )
  )
}
