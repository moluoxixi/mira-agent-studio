import type { ResourceCommand } from '@mira/contracts/operations'
import {
  isMatchingPlan,
  isMatchRequest,
  type MatchingPlan,
  type MatchRequest,
} from '@mira/contracts/matching'
import {
  isFeedbackInput,
  isFeedbackPage,
  isFeedbackReceipt,
  type FeedbackRecord,
} from '@mira/contracts/catalog-maintenance'
import { agentEndpoints, operations } from './api.ts'
import { can, PlatformError, post, principal, requestId } from '../../../utils/request/platform.ts'
import { isAgentPath, paymentReady, type AgentPath } from '@mira/contracts/platform'
import { isCreationProgress, isCreationReceipt, type CreationCommands } from '@mira/contracts/creation'

export async function availableAgents(delegation = false, signal?: AbortSignal) {
  const endpoint = delegation ? agentEndpoints.collaborators : agentEndpoints.available
  const result = await post<{ items: AgentPath[] }>(endpoint, undefined, signal)
  if (
    !Array.isArray(result.items) ||
    !result.items.every((row) => isAgentPath(row) && row.state === 'active' && paymentReady(row))
  )
    throw Error('助手目录或付款条件已变化，请刷新后重试')
  return result.items
}

export async function availableAgentTitles(
  jobs: readonly { basisId: string }[],
): Promise<Map<string, string>> {
  const owner = principal.value
  if (!jobs.length || !can('agents.available')) return new Map()
  const keys = new Set(jobs.map((job) => job.basisId))
  try {
    const { items } = await post<{ items: { basisId: string; title: string }[] }>(agentEndpoints.available, {
      basisIds: [...keys],
    })
    if (principal.value !== owner || !can('agents.available') || !Array.isArray(items)) return new Map()
    const titles = new Map<string, string>()
    for (const { basisId, title } of items) {
      if (!keys.delete(basisId) || typeof title !== 'string' || !title.trim()) return new Map()
      titles.set(basisId, title)
    }
    return titles
  } catch {
    // 目录暂不可用时，仍可按原编号查看已获授权的记录。
    return new Map()
  }
}

import {
  isAgentListQuery,
  isAgentPage,
  isAgentSamples,
  isDraftContent,
  isEditorOptions,
  isAgentReview,
  type AgentDraft,
  type AgentListQuery,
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
export async function matchCreation(input: MatchRequest) {
  confirmResult(isMatchRequest(input))
  const result = await post<unknown>(agentEndpoints.creation + 'match', input)
  confirmResult(
    isMatchingPlan(result) &&
      result.creationId === input.creationId &&
      result.revision === input.expectedRevision &&
      result.costE8 <= input.maxCostE8,
  )
  return result
}

export async function readMatchingPlan(creationId: string, planId?: string) {
  const request = planId === undefined ? { creationId } : { creationId, planId }
  const result = await post<unknown>(agentEndpoints.creation + 'plan', request)
  confirmResult(
    isMatchingPlan(result) && result.creationId === creationId && (!planId || result.planId === planId),
  )
  return result
}

export async function readCreation(creationId: string) {
  const data = await post<unknown>(agentEndpoints.creation + 'read', { creationId })
  confirmResult(isCreationProgress(data) && data.creationId === creationId)
  if (data.call)
    confirmResult(data.call.space === principal.value?.space && data.call.payer === principal.value?.actor)
  return data
}
export async function creationCommand<K extends keyof CreationCommands>(op: K, input: CreationCommands[K]) {
  const data = await post<unknown>(agentEndpoints.creation + op, input)
  confirmResult(
    isCreationReceipt(data) &&
      data.creationId === input.creationId &&
      data.revision === ('expectedRevision' in input ? input.expectedRevision + 1 : 1) &&
      (!('batch' in input) || data.batch === input.batch),
  )
  if ('draft' in input)
    confirmResult(
      data.draft?.agentId === input.draft.agentId &&
        data.draft.draftId === input.draft.draftId &&
        data.draft.revision === input.draft.revision,
    )
  if ('skillDraft' in input && input.skillDraft)
    confirmResult(
      data.skillDraft?.id === input.skillDraft.id &&
        data.skillDraft.revision === input.skillDraft.revision &&
        data.skillDraft.digest === input.skillDraft.digest,
    )
  if ('step' in input && input.step === 'prepare') confirmResult(data.batch === data.revision)
  if ('accepted' in input)
    confirmResult(
      ('draftDigest' in input ? data.skillDraft : data.draft)?.revision ===
        input.draftRevision + (input.accepted.length ? 1 : 0),
    )
  return data
}
export async function listStudio(query: AgentListQuery) {
  if (!isAgentListQuery(query)) throw Error('请选择草稿或发布版本，并从首页重新查看')
  const data = await post<unknown>(agentEndpoints.agents + 'list', query)
  confirmResult(isAgentPage(data, query))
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
export async function saveDraft(key: DraftChange, { title, config, revision }: DraftContent) {
  if (key.expectedRevision !== revision || !Number.isSafeInteger(revision) || revision < 0)
    throw Error('草稿修订不一致，请重新读取后再保存')
  const saved = await post(agentEndpoints.save, {
    action: operations.save,
    ...key,
    title,
    config,
  })
  confirmResult(
    saved.draftId === key.draftId &&
      saved.agentId === key.agentId &&
      saved.revision === revision + 1 &&
      typeof saved.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(saved.digest),
  )
  return revision + 1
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
export async function saveSamples(agentId: string, set: AgentSamples, command: ResourceCommand) {
  if (!isAgentSamples(set)) throw new PlatformError(400, 'INVALID_REQUEST')
  const result = await post(agentEndpoints.agents + 'setSamples', {
    agentId,
    samples: set.items,
    expectedRevision: set.revision,
    ...command,
  })
  if (result.revision !== set.revision + 1 || result.count !== set.items.length)
    throw new PlatformError(502, 'BAD_RESPONSE')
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
export async function resolveRoute(agentId: string, signal?: AbortSignal) {
  const item = await post<AgentPath>(agentEndpoints.resolve, { agentId }, signal)
  confirmResult(
    isAgentPath(item) && item.agentId === agentId && item.state === 'active' && paymentReady(item),
  )
  return item
}

import { isDeployment, isGrant, type AgentField, type AgentGrant } from '@mira/contracts/platform'
import { actionRevision, sponsorshipAction, type SharingAction, type SharingTab } from './sharing.ts'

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

export async function readMatchFeedback(plan: MatchingPlan) {
  const { creationId, planId } = plan
  const result = await post<unknown>(agentEndpoints.creation + 'feedback', {
    action: 'list',
    creationId,
    planId,
  })
  confirmResult(
    isFeedbackPage(result) &&
      result.planId === planId &&
      result.revision === plan.revision &&
      result.unmet === plan.gaps.length &&
      result.estimatedE8 === plan.costE8 &&
      result.items.every(
        (item) =>
          plan.selections.some(
            (row) => row.requirementId === item.requirementId && row.ref.kind === item.kind,
          ) ||
          plan.gaps.some((row) => row.requirementId === item.requirementId && row.expectedKind === item.kind),
      ),
  )
  return result
}

export async function recordMatchFeedback(input: FeedbackRecord) {
  confirmResult(isFeedbackInput(input))
  const result = await post<unknown>(agentEndpoints.creation + 'feedback', input)
  if (
    !isFeedbackReceipt(result) ||
    result.planId !== input.planId ||
    result.requirementId !== input.requirementId ||
    result.reason !== input.reason ||
    result.revision !== input.expectedRevision ||
    result.kind !== ('ref' in input ? input.ref.kind : input.expectedKind)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
