import { operations } from './api'
import type { Agent } from '@mira/domain/types'
import { act } from '../../../composables/useWorkspace'
export function withdrawAgent(a: Agent) {
  return act({
    op: a.live ? operations.offline : operations.remove,
    id: a.id,
    rev: a.rev,
    releaseRev: a.releaseRev ?? 0,
  })
}

import { agentEndpoints } from './api'
import { post } from '../../../utils/request/platform'
import { isAgentPath, paymentReady, type AgentPath } from '@mira/contracts/platform'

export async function availableAgents(delegation = false) {
  const endpoint = delegation ? agentEndpoints.collaborators : agentEndpoints.available
  const result = await post<{ items: AgentPath[] }>(endpoint)
  if (
    !Array.isArray(result.items) ||
    !result.items.every((row) => isAgentPath(row) && row.state === 'active' && paymentReady(row))
  )
    throw Error('助手目录或付款条件已变化，请刷新后重试')
  return result.items
}

import { requestId } from '../../../utils/request/platform'
import {
  isDraft,
  isAgentVersion,
  isAgentSamples,
  isDraftContent,
  isEditorOptions,
  isAgentReview,
  type AgentDraft,
  type AgentVersion,
  type AgentReview,
  type AgentSamples,
  type DraftContent,
  type EditorOptions,
} from '@mira/contracts/agent-studio'

export type DraftKey = Pick<AgentDraft, 'agentId' | 'draftId'>
export type DraftChange = DraftKey & { expectedRevision: number; requestId: string }

function confirmResult(ok: boolean): asserts ok {
  if (!ok) throw Error('助手回执与请求不一致，请先刷新核对')
}
export async function listStudio() {
  const data = await post<{ drafts: AgentDraft[]; versions: AgentVersion[] }>(agentEndpoints.agents + 'list')
  confirmResult(
    Array.isArray(data.drafts) &&
      Array.isArray(data.versions) &&
      data.drafts.every(isDraft) &&
      data.versions.every(isAgentVersion),
  )
  return data
}
export async function editorOptions(agentId: string) {
  const data = await post<EditorOptions>(agentEndpoints.agents + 'options', { agentId })
  confirmResult(isEditorOptions(data))
  return data
}
export async function readDraft(key: DraftKey) {
  const data = await post<DraftContent>(agentEndpoints.agents + 'draft', {
    agentId: key.agentId,
    draftId: key.draftId,
  })
  confirmResult(isDraftContent(data))
  return data
}
export async function compareDrafts(agentId: string, before: string, after: string) {
  const data = await post<{ changed: string[] }>(agentEndpoints.agents + 'diff', { agentId, before, after })
  confirmResult(Array.isArray(data.changed) && data.changed.every((item) => typeof item === 'string'))
  return data.changed
}
export async function saveDraft(key: DraftChange, { title, config }: DraftContent) {
  const saved = await post<AgentDraft>(agentEndpoints.save, {
    action: operations.save,
    ...key,
    title,
    config,
  })
  confirmResult(
    saved.draftId === key.draftId &&
      saved.agentId === key.agentId &&
      saved.revision === key.expectedRevision + 1,
  )
  return saved.revision
}
export async function archiveDraft({ agentId, draftId, revision }: AgentDraft) {
  const result = await post(agentEndpoints.save, {
    action: operations.remove,
    agentId,
    draftId,
    expectedRevision: revision,
    requestId: requestId(),
  })
  confirmResult(result.archived === true)
}
export async function fromVersion({ agentId, version }: AgentVersion, op: 'start' | 'rollback') {
  const draftId = requestId()
  const result = await post(agentEndpoints.agents + op, {
    agentId,
    draftId,
    version,
    requestId: requestId(),
    expectedRevision: 0,
  })
  confirmResult(result.draftId === draftId && result.agentId === agentId && result.revision === 1)
  return draftId
}
export async function withdrawVersion({ agentId, version }: AgentVersion) {
  const result = await post(agentEndpoints.agents + 'withdraw', {
    agentId,
    requestId: requestId(),
    expectedRevision: version,
  })
  confirmResult(result.agentId === agentId && result.version === version && result.state === 'withdrawn')
}
export async function readSamples(agentId: string) {
  const result = await post<AgentSamples>(agentEndpoints.agents + 'samples', { agentId })
  confirmResult(isAgentSamples(result))
  return result
}
export async function saveSamples(agentId: string, set: AgentSamples, key: string) {
  const result = await post(agentEndpoints.agents + 'setSamples', {
    agentId,
    samples: set.items,
    expectedRevision: set.revision,
    requestId: key,
  })
  confirmResult(result.revision === set.revision + 1 && result.count === set.items.length)
  return set.revision + 1
}
export async function submitDraft(key: DraftChange, reserve: boolean) {
  const row = await post<AgentReview>(agentEndpoints.agents + 'submit', { ...key, reserve })
  confirmResult(
    isAgentReview(row) &&
      row.agentId === key.agentId &&
      row.draftId === key.draftId &&
      row.draftRevision === key.expectedRevision,
  )
  return row
}
export async function resolveRoute(agentId: string) {
  const item = await post<AgentPath>(agentEndpoints.resolve, { agentId })
  confirmResult(
    isAgentPath(item) && item.agentId === agentId && item.state === 'active' && paymentReady(item),
  )
  return item
}

import { isDeployment, isGrant, type AgentField, type AgentGrant } from '@mira/contracts/platform'
import { actionRevision, sponsorshipAction, type SharingAction, type SharingTab } from './sharing'
import { principal } from '../../../utils/request/platform'

const sharingEndpoints = {
  grants: agentEndpoints.grants,
  bindings: agentEndpoints.bindings,
  deployments: agentEndpoints.releases,
}
export async function sharingList(tab: SharingTab) {
  if (tab === 'sponsors') {
    const { items } = await post<{ items: AgentGrant[] }>(agentEndpoints.grants + 'sponsors', {})
    confirmResult(
      Array.isArray(items) &&
        items.every(
          (row) =>
            isGrant(row) &&
            row.payer === 'sponsor' &&
            row.sponsorSpace === principal.value?.space &&
            row.state !== 'pending',
        ),
    )
    return items
  }
  const { items } = await post<{ items: AgentPath[] }>(sharingEndpoints[tab] + 'list')
  const valid = tab === 'deployments' ? isDeployment : tab === 'grants' ? isGrant : isAgentPath
  confirmResult(Array.isArray(items) && items.every(valid))
  return items
}
export async function grantImpact(row: AgentPath) {
  const data = await post<AgentGrant & { sessions: number; unfinishedJobs: number }>(
    agentEndpoints.grants + 'impact',
    { basisId: row.basisId },
  )
  confirmResult(
    isGrant(data) &&
      data.basisId === row.basisId &&
      data.revision === row.revision &&
      [data.sessions, data.unfinishedJobs].every((n) => Number.isSafeInteger(n) && n >= 0),
  )
  return { sessions: data.sessions, unfinishedJobs: data.unfinishedJobs }
}
type GrantInput = Pick<
  AgentPath,
  | 'agentId'
  | 'version'
  | 'targetKind'
  | 'target'
  | 'purpose'
  | 'payer'
  | 'sponsorSpace'
  | 'fields'
  | 'expiresMs'
>
export async function issueGrant(body: GrantInput, key: string) {
  const data = await post<AgentGrant>(agentEndpoints.grants + 'issue', {
    ...body,
    expectedRevision: 0,
    requestId: key,
  })
  confirmResult(
    isGrant(data) &&
      data.state === 'pending' &&
      data.revision === 1 &&
      data.agentId === body.agentId &&
      data.version === body.version &&
      data.target === body.target &&
      data.targetKind === body.targetKind &&
      data.purpose === body.purpose &&
      data.payer === body.payer &&
      data.sponsorSpace === body.sponsorSpace &&
      (data.payer !== 'sponsor' || data.sponsorship === 'pending') &&
      data.expiresMs === body.expiresMs &&
      sameFields(data.fields, body.fields),
  )
}
function sameFields(left: AgentField[], right: AgentField[]) {
  return left.length === right.length && right.every((key) => left.includes(key))
}
const newState = {
  approve: 'approved',
  restrict: null,
  revoke: 'revoked',
  accept: 'accepted',
  narrow: null,
  withdraw: 'withdrawn',
  activate: 'active',
  stop: 'stopped',
}
export async function updateSharing(
  row: AgentPath,
  action: SharingAction,
  key: string,
  extra: {
    fields?: AgentField[]
    automatic?: boolean
    finishUntil?: number
    members?: string[]
    expiresMs?: number
  },
) {
  if (action === 'sponsor' || action === 'unsponsor') {
    confirmResult(isGrant(row) && sponsorshipAction(row, principal.value?.space) === action)
    const data = await post<AgentGrant>(agentEndpoints.grants + action, {
      basisId: row.basisId,
      digest: row.digest,
      expectedRevision: row.revision,
      requestId: key,
    })
    confirmResult(
      isGrant(data) &&
        data.basisId === row.basisId &&
        data.revision === row.revision + 1 &&
        data.state === row.state &&
        data.agentId === row.agentId &&
        data.version === row.version &&
        data.payer === 'sponsor' &&
        data.sponsorSpace === row.sponsorSpace &&
        data.sponsorship === (action === 'sponsor' ? 'approved' : 'revoked'),
    )
    return
  }
  const tab =
    action === 'approve' || action === 'revoke' || action === 'restrict'
      ? 'grants'
      : action === 'accept' || action === 'narrow' || action === 'withdraw'
        ? 'bindings'
        : 'deployments'
  const expectedRevision = actionRevision(action, row)
  if (action === 'approve') confirmResult(isGrant(row))
  const data = await post(sharingEndpoints[tab] + action, {
    ...extra,
    ...(action === 'approve' && isGrant(row) ? { digest: row.digest } : {}),
    basisId: row.basisId,
    requestId: key,
    expectedRevision,
  })
  confirmResult(data.basisId === row.basisId && data.revision === expectedRevision + 1)
  if (action === 'setDefault' || action === 'pilot') {
    confirmResult(data.kind === (action === 'pilot' ? 'pilot' : 'default'))
    return
  }
  confirmResult(data.state === (newState[action] ?? row.state))
  if (action !== 'stop') {
    confirmResult(
      isAgentPath(data) &&
        data.agentId === row.agentId &&
        data.version === row.version &&
        data.payer === row.payer &&
        data.sponsorSpace === row.sponsorSpace &&
        sameFields(data.fields, extra.fields ?? row.fields),
    )
  }
}
