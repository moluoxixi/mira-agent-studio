import { isTrialCheck, isTrialReport, type TrialCheck, type TrialReport } from './trial-check.ts'
import { isBrief, type AgentBrief } from './agent-brief.ts'
import { isToolSet, bindingKey, type ToolBinding } from './tool-binding.ts'
export type AgentTool = ToolBinding
export type ResourceVersion = { id: string; version: number }
type CollaborationTarget = {
  agentId: string
  version: number
  basisId: string
  required: boolean
  inventory?: boolean
}
export type AgentConfiguration = {
  execution?: 'answer' | 'auto' | 'flow'
  delivery?: 'whole' | 'stream'
  environmentId?: string
  brief?: AgentBrief
  prompt?: string
  model?: ResourceVersion
  soul?: ResourceVersion
  skills?: ResourceVersion[]
  tools: AgentTool[]
  knowledgeRevision?: number
  collaborators?: CollaborationTarget[]
}
export type AgentDraft = {
  agentId: string
  draftId: string
  revision: number
  sourceVersion: number | null
  title: string
  changedMs: number
}
export type AgentVersion = {
  agentId: string
  version: number
  title: string
  state: 'active' | 'withdrawn'
  publishedMs: number
  reviewId: string
}
export type AgentListQuery = Readonly<
  ({ kind: 'drafts'; state?: never } | { kind: 'versions'; state?: 'active' }) & {
    pageSize?: number
    pageToken?: string
  }
>
export type AgentPage = (
  { kind: 'drafts'; items: AgentDraft[] } | { kind: 'versions'; items: AgentVersion[] }
) & { nextPageToken?: string }
export type AgentSample = {
  id: string
  question: string
  contains: string
  required?: boolean
  origin?: { creationId: string; batch: number; index: number }
  holdout?: true
  check?: TrialCheck
}
export type AgentSamples = { revision: number; items: AgentSample[] }
export const requiresTwoReviews = (tools: readonly ToolBinding[]) =>
  tools.some((tool) => tool.policy.reviews === 2)

export type EditorOptions = {
  received?: (ResourceVersion & { title: string; kind: 'soul' | 'skill'; mode: 'reference' | 'shared' })[]
  models: (ResourceVersion & { preferred: boolean })[]
  environments: { environmentId: string; suiteId: string; revision: number; preferred: boolean }[]
}
export type DraftContent = { title: string; revision: number; config: AgentConfiguration }
export type TrialResult = {
  runId: string
  state: string
  delivery: string
  answer?: string
  report?: TrialReport
}
export type TrialFrame =
  | { type: 'started'; runId: string; delivery: 'whole' | 'stream' }
  | { type: 'snapshot'; runId: string; answer: string }
  | { type: 'receipt'; runId: string; receiptId: string; answer: string }
  | { type: 'result'; result: TrialResult }
  | { type: 'error'; code: string }
export type AgentReview = {
  reviewId: string
  digest: string
  agentId: string
  draftId: string
  draftRevision: number
  title: string
  author: string
  revision: number
  state: string
  verified: boolean
  votesRequired: number
  reservedVersion?: number
  version?: number
}

const id = (key: unknown) => typeof key === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(key)
const version = (key: unknown) => typeof key === 'number' && Number.isSafeInteger(key) && key > 0
const resource = (value: ResourceVersion) => !!value && id(value.id) && version(value.version)
const title = (key: unknown) => typeof key === 'string' && key.trim().length > 0 && key.length <= 100

export function isTrialFrame(value: unknown): value is TrialFrame {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  const mode = (v: unknown) => v === 'whole' || v === 'stream'
  const answer = (v: unknown) => typeof v === 'string' && v.length <= 131072
  switch (item.type) {
    case 'started':
      return id(item.runId) && mode(item.delivery)
    case 'snapshot':
      return id(item.runId) && answer(item.answer)
    case 'receipt':
      return id(item.runId) && id(item.receiptId) && answer(item.answer)
    case 'error':
      return typeof item.code === 'string' && /^[A-Z_]{1,96}$/.test(item.code)
    case 'result': {
      const row = item.result as TrialResult
      return (
        !!row &&
        id(row.runId) &&
        mode(row.delivery) &&
        (row.report === undefined ||
          (isTrialReport(row.report) &&
            row.report.traceId === row.runId &&
            (row.state !== 'verified' || (!row.report.issues.length && row.report.deliveries === 1)))) &&
        ['pending', 'verified', 'failed', 'rejected', 'unknown'].includes(row.state) &&
        (row.answer === undefined
          ? row.state !== 'verified'
          : answer(row.answer) && ['verified', 'failed'].includes(row.state))
      )
    }
    default:
      return false
  }
}

export function isEditorOptions(data: EditorOptions) {
  return (
    Array.isArray(data?.models) &&
    Array.isArray(data.environments) &&
    (data.received === undefined ||
      (Array.isArray(data.received) &&
        data.received.every(
          (asset) =>
            resource(asset) &&
            title(asset.title) &&
            ['soul', 'skill'].includes(asset.kind) &&
            ['reference', 'shared'].includes(asset.mode),
        ))) &&
    data.models.every((model) => resource(model) && typeof model.preferred === 'boolean') &&
    data.environments.every(
      (item) =>
        item &&
        id(item.environmentId) &&
        id(item.suiteId) &&
        version(item.revision) &&
        typeof item.preferred === 'boolean',
    ) &&
    [data.models, data.environments].every((items) => items.filter((item) => item.preferred).length <= 1)
  )
}

export function isDraftContent(entry: DraftContent) {
  const config = entry?.config
  return (
    title(entry?.title) &&
    version(entry.revision) &&
    !!config &&
    typeof config === 'object' &&
    !Array.isArray(config) &&
    Object.keys(config).every((k) =>
      [
        'execution',
        'delivery',
        'environmentId',
        'model',
        'prompt',
        'skills',
        'soul',
        'tools',
        'brief',
        'knowledgeRevision',
        'collaborators',
      ].includes(k),
    ) &&
    (config.brief === undefined || isBrief(config.brief)) &&
    (config.prompt === undefined ||
      (!config.soul && typeof config.prompt === 'string' && config.prompt.length <= 6000)) &&
    (config.execution === undefined || ['answer', 'auto', 'flow'].includes(config.execution)) &&
    (config.delivery === undefined || ['stream', 'whole'].includes(config.delivery)) &&
    (config.environmentId === undefined || id(config.environmentId)) &&
    (config.model === undefined || resource(config.model)) &&
    (config.soul === undefined || resource(config.soul)) &&
    (config.skills === undefined ||
      (Array.isArray(config.skills) && config.skills.length <= 32 && config.skills.every(resource))) &&
    (config.knowledgeRevision === undefined || version(config.knowledgeRevision)) &&
    isToolSet(config.tools) &&
    (config.collaborators === undefined ||
      (Array.isArray(config.collaborators) &&
        config.collaborators.length <= 2 &&
        config.collaborators.every(
          (edge) =>
            !!edge &&
            id(edge.agentId) &&
            id(edge.basisId) &&
            version(edge.version) &&
            typeof edge.required === 'boolean' &&
            (edge.inventory === undefined || typeof edge.inventory === 'boolean'),
        )))
  )
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function isDraft(entry: unknown): entry is AgentDraft {
  return (
    record(entry) &&
    Object.keys(entry).length === 6 &&
    title(entry.title) &&
    id(entry.agentId) &&
    id(entry.draftId) &&
    version(entry.revision) &&
    version(entry.changedMs) &&
    (entry.sourceVersion === null || version(entry.sourceVersion))
  )
}
function isAgentVersion(entry: unknown): entry is AgentVersion {
  return (
    record(entry) &&
    Object.keys(entry).length === 6 &&
    title(entry.title) &&
    id(entry.agentId) &&
    id(entry.reviewId) &&
    version(entry.version) &&
    version(entry.publishedMs) &&
    (entry.state === 'active' || entry.state === 'withdrawn')
  )
}
const pageToken = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,512}$/.test(value)
export function isAgentListQuery(value: unknown): value is AgentListQuery {
  return (
    record(value) &&
    Object.keys(value).every((key) => ['kind', 'state', 'pageSize', 'pageToken'].includes(key)) &&
    (value.kind === 'drafts' || value.kind === 'versions') &&
    (!('state' in value) || (value.kind === 'versions' && value.state === 'active')) &&
    (!('pageSize' in value) || value.pageSize === 0 || version(value.pageSize)) &&
    (!('pageToken' in value) || pageToken(value.pageToken))
  )
}
export const agentPageSize = ({ pageSize }: AgentListQuery) => Math.min(pageSize || 20, 100)
export function isAgentPage(value: unknown, query: AgentListQuery): value is AgentPage {
  if (
    !record(value) ||
    !Object.keys(value).every((key) => ['kind', 'items', 'nextPageToken'].includes(key)) ||
    value.kind !== query.kind ||
    !Array.isArray(value.items) ||
    value.items.length > agentPageSize(query) ||
    ('nextPageToken' in value &&
      (!value.items.length || !pageToken(value.nextPageToken) || value.nextPageToken === query.pageToken))
  )
    return false
  return query.kind === 'drafts'
    ? value.items.every(isDraft)
    : value.items.every(
        (entry: unknown) => isAgentVersion(entry) && (!query.state || entry.state === query.state),
      )
}
export function isAgentReview(entry: AgentReview) {
  return (
    entry &&
    title(entry.title) &&
    id(entry.agentId) &&
    id(entry.draftId) &&
    id(entry.author) &&
    id(entry.reviewId) &&
    version(entry.draftRevision) &&
    version(entry.revision) &&
    typeof entry.verified === 'boolean' &&
    [1, 2].includes(entry.votesRequired) &&
    /^[a-f0-9]{64}$/.test(entry.digest) &&
    ['pending', 'approved', 'rejected', 'published', 'cancelled'].includes(entry.state) &&
    (entry.reservedVersion === undefined || version(entry.reservedVersion)) &&
    (entry.version === undefined || version(entry.version))
  )
}
export function isAgentSample(value: unknown): value is AgentSample {
  const item = value as AgentSample
  if (
    !item ||
    typeof item !== 'object' ||
    !id(item.id) ||
    typeof item.question !== 'string' ||
    !item.question.trim() ||
    item.question.length > 5000 ||
    typeof item.contains !== 'string' ||
    !item.contains.trim() ||
    item.contains.length > 500 ||
    Object.keys(item).some(
      (key) => !['id', 'question', 'contains', 'required', 'origin', 'holdout', 'check'].includes(key),
    ) ||
    ('required' in item && typeof item.required !== 'boolean')
  )
    return false
  if ('holdout' in item && (item.holdout !== true || item.required !== true || 'origin' in item)) return false
  if ('check' in item && (!item.holdout || !isTrialCheck(item.check))) return false
  if (!('origin' in item)) return true
  const origin = item.origin
  return (
    !!origin &&
    Object.keys(origin).length === 3 &&
    id(origin.creationId) &&
    version(origin.batch) &&
    Number.isSafeInteger(origin.index) &&
    origin.index >= 0 &&
    origin.index < 100
  )
}
export function isAgentSamples(entry: AgentSamples) {
  return (
    !!entry &&
    (entry.revision === 0 || version(entry.revision)) &&
    Array.isArray(entry.items) &&
    entry.items.length <= 100 &&
    entry.items.every(isAgentSample) &&
    new Set(entry.items.map((item) => item.id)).size === entry.items.length
  )
}

export type ReviewItem = AgentReview & {
  votesCast: number
  canDecide: boolean
  delivery: 'stream' | 'whole'
  execution: 'answer' | 'auto' | 'flow'
  knowledge: boolean
  collaborators: number
  inventoryReviewers: number
  tools: AgentTool[]
}
export function isReviewItem(row: ReviewItem) {
  return (
    isAgentReview(row) &&
    Number.isInteger(row.votesCast) &&
    row.votesCast >= 0 &&
    row.votesCast <= row.votesRequired &&
    typeof row.canDecide === 'boolean' &&
    typeof row.knowledge === 'boolean' &&
    ['stream', 'whole'].includes(row.delivery) &&
    ['answer', 'auto', 'flow'].includes(row.execution) &&
    Number.isInteger(row.collaborators) &&
    row.collaborators >= 0 &&
    row.collaborators <= 2 &&
    Number.isInteger(row.inventoryReviewers) &&
    row.inventoryReviewers >= 0 &&
    row.inventoryReviewers <= row.collaborators &&
    isToolSet(row.tools) &&
    (row.inventoryReviewers === 0 || row.tools.some((t) => bindingKey(t) === 'stock_lookup')) &&
    row.votesRequired === (requiresTwoReviews(row.tools) ? 2 : 1)
  )
}
