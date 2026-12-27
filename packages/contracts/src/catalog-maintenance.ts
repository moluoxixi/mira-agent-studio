import type { ResourceCommand } from './operations.ts'
import { isCapabilityRef, type CapabilityRef } from './capabilities.ts'

export type TermScope = 'enterprise' | 'space'
type TermReceipt = {
  scope: TermScope
  term: string
  revision: number
  state: 'active' | 'retired'
}
export type CatalogTerm = TermReceipt & { definition: string; ambiguous: boolean }
export type TermPage = { items: CatalogTerm[]; nextPageToken?: string }
type Change = ResourceCommand & { expectedRevision: number; reason: string }
export type TermChange = Change &
  Pick<TermReceipt, 'term' | 'scope'> &
  ({ action: 'save'; definition: string } | { action: 'retire' })
export type TermInput = TermChange | { action: 'list'; pageSize?: number; pageToken?: string }

type ReviewState = 'pending' | 'approved' | 'rejected'
export type DescriptionReview = {
  sourceRevision: number
  revision: number
  sourceTitle: string
  approved?: { title: string; revision: number }
  review?: { state: ReviewState; title: string; reason: string; own: boolean; decisionReason?: string }
}
export type ReviewChange = Change & { ref: CapabilityRef; sourceRevision: number } & (
    { action: 'propose'; title: string } | { action: 'approve' | 'reject' }
  )
export type ReviewInput = ReviewChange | { action: 'read'; ref: CapabilityRef }
export type ReviewFilter = { mine: boolean; kind: 'all' | 'skill' | 'soul' | 'agent' | 'knowledge' }
export type ReviewQueue = ReviewFilter & { action: 'pending'; pageToken?: string }
export type PendingReview = {
  capabilityId: string
  ref: CapabilityRef
  sourceRevision: number
  sourceTitle: string
  revision: number
  title: string
  reason: string
}
export type ReviewPage = { items: PendingReview[]; nextPageToken?: string }

export type RepairInput = { action: 'status' } | (Change & { action: 'rebuild' })
const metrics = [
  'revision',
  'backlog',
  'invalid',
  'missing',
  'duplicates',
  'processed',
  'cleaned',
  'watermark',
  'head',
  'checkedMs',
  'costE8',
] as const
export type CatalogHealth = Record<(typeof metrics)[number], number>

export function isCatalogHealth(v: unknown): v is CatalogHealth {
  return object(v) && exact(v, ...metrics) && metrics.every((key) => revision(v[key]))
}

export function isRepairInput(v: unknown): v is RepairInput {
  return (
    object(v) && (v.action === 'status' ? exact(v, 'action') : v.action === 'rebuild' && change(v, 'action'))
  )
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function exact(value: Record<string, unknown>, ...keys: string[]) {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
}
function clean(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim() === value &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  )
}
const revision = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const valid = (v: unknown) => revision(v) && v !== 0
const change = (v: Record<string, unknown>, ...keys: string[]) =>
  (!('lookupOnly' in v) || v.lookupOnly === true) &&
  exact(v, 'requestId', 'expectedRevision', 'reason', ...keys, ...(v.lookupOnly ? ['lookupOnly'] : [])) &&
  typeof v.requestId === 'string' &&
  /^[\w-]{1,96}$/.test(v.requestId) &&
  revision(v.expectedRevision) &&
  clean(v.reason, 240)
const term = (v: Record<string, unknown>) =>
  (v.scope === 'enterprise' || v.scope === 'space') &&
  clean(v.term, 64) &&
  clean(v.term.normalize('NFKC'), 64)
const token = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}[\w-]{1,960}$/.test(v)

export function isReviewQueue(v: unknown): v is ReviewQueue {
  return (
    object(v) &&
    v.action === 'pending' &&
    typeof v.mine === 'boolean' &&
    ['all', 'skill', 'soul', 'agent', 'knowledge'].some((kind) => kind === v.kind) &&
    exact(v, 'action', 'mine', 'kind', ...('pageToken' in v ? ['pageToken'] : [])) &&
    (!('pageToken' in v) || token(v.pageToken))
  )
}

export function isReviewPage(v: unknown): v is ReviewPage {
  return (
    object(v) &&
    exact(v, 'items', ...('nextPageToken' in v ? ['nextPageToken'] : [])) &&
    Array.isArray(v.items) &&
    v.items.length <= 20 &&
    (!('nextPageToken' in v) || (token(v.nextPageToken) && v.items.length === 20)) &&
    v.items.every(
      (row) =>
        object(row) &&
        exact(row, 'capabilityId', 'ref', 'sourceRevision', 'sourceTitle', 'revision', 'title', 'reason') &&
        typeof row.capabilityId === 'string' &&
        /^[a-f0-9]{64}$/.test(row.capabilityId) &&
        isCapabilityRef(row.ref) &&
        !['tool', 'service'].includes(row.ref.kind) &&
        valid(row.revision) &&
        valid(row.sourceRevision) &&
        clean(row.title, 256) &&
        clean(row.sourceTitle, 256) &&
        clean(row.reason, 240),
    ) &&
    new Set(v.items.map((row) => row.capabilityId)).size === v.items.length
  )
}

export function isTermInput(v: unknown): v is TermInput {
  if (!object(v)) return false
  if (v.action === 'list')
    return (
      Object.keys(v).every((key) => ['action', 'pageToken', 'pageSize'].includes(key)) &&
      (!('pageSize' in v) || revision(v.pageSize)) &&
      (!('pageToken' in v) || token(v.pageToken))
    )
  if (!term(v)) return false
  return v.action === 'save'
    ? change(v, 'action', 'scope', 'term', 'definition') && clean(v.definition, 256)
    : v.action === 'retire' && change(v, 'action', 'scope', 'term')
}

export function isReviewInput(v: unknown): v is ReviewInput {
  if (!object(v) || !isCapabilityRef(v.ref)) return false
  if (v.action === 'read') return exact(v, 'action', 'ref')
  if (!valid(v.sourceRevision)) return false
  return v.action === 'propose'
    ? change(v, 'action', 'ref', 'sourceRevision', 'title') && clean(v.title, 256)
    : (v.action === 'approve' || v.action === 'reject') && change(v, 'action', 'ref', 'sourceRevision')
}

export function isTermPage(v: unknown): v is TermPage {
  return (
    object(v) &&
    exact(v, 'items', ...('nextPageToken' in v ? ['nextPageToken'] : [])) &&
    (!('nextPageToken' in v) || token(v.nextPageToken)) &&
    Array.isArray(v.items) &&
    v.items.length <= 100 &&
    v.items.every(
      (row) =>
        object(row) &&
        exact(row, 'scope', 'term', 'definition', 'state', 'revision', 'ambiguous') &&
        term(row) &&
        valid(row.revision) &&
        clean(row.definition, 256) &&
        typeof row.ambiguous === 'boolean' &&
        (row.state === 'active' || (row.state === 'retired' && !row.ambiguous)),
    )
  )
}

export function isDescriptionReview(v: unknown): v is DescriptionReview {
  if (!object(v) || !revision(v.revision) || !valid(v.sourceRevision) || !clean(v.sourceTitle, 256))
    return false
  if (
    Object.keys(v).some(
      (key) => !['revision', 'sourceRevision', 'sourceTitle', 'approved', 'review'].includes(key),
    )
  )
    return false
  if ('approved' in v) {
    const p = v.approved
    if (!object(p) || !exact(p, 'title', 'revision') || !valid(p.revision) || !clean(p.title, 256))
      return false
    if (Number(p.revision) > Number(v.revision)) return false
  }
  if (!('review' in v)) return !('approved' in v)
  const r = v.review
  if (
    !object(r) ||
    !valid(v.revision) ||
    !clean(r.reason, 240) ||
    !clean(r.title, 256) ||
    typeof r.own !== 'boolean'
  )
    return false
  const keys = ['state', 'title', 'reason', 'own']
  return r.state === 'pending'
    ? exact(r, ...keys)
    : (r.state === 'approved' || r.state === 'rejected') &&
        exact(r, ...keys, 'decisionReason') &&
        clean(r.decisionReason, 240)
}

export type FeedbackReason = 'scope' | 'fields' | 'missed'
export type FeedbackTarget = { ref: CapabilityRef; digest: string } | { expectedKind: CapabilityRef['kind'] }
type Batch = { creationId: string; planId: string }
export type FeedbackRecord = Batch &
  ResourceCommand &
  FeedbackTarget & {
    action: 'record'
    expectedRevision: number
    requirementId: string
    reason: FeedbackReason
  }
export type FeedbackInput = (Batch & { action: 'list' }) | FeedbackRecord
type FeedbackItem = { requirementId: string; kind: CapabilityRef['kind']; reason: FeedbackReason }
export type FeedbackReceipt = FeedbackItem & { planId: string; revision: number }
export type FeedbackPage = {
  planId: string
  revision: number
  unmet: number
  estimatedE8: number
  items: FeedbackItem[]
}

const identifier = (value: unknown) => typeof value === 'string' && /^[\w-]{1,96}$/.test(value)
const kind = (value: unknown) =>
  ['tool', 'service', 'skill', 'agent', 'soul', 'knowledge'].some((k) => k === value)
const reason = (value: unknown) => value === 'scope' || value === 'fields' || value === 'missed'

export function isFeedbackInput(v: unknown): v is FeedbackInput {
  if (!object(v) || !identifier(v.creationId) || !identifier(v.planId)) return false
  const common = ['action', 'creationId', 'planId']
  if (v.action === 'list') return exact(v, ...common)
  if (
    v.action !== 'record' ||
    ('lookupOnly' in v && v.lookupOnly !== true) ||
    !identifier(v.requestId) ||
    !valid(v.expectedRevision) ||
    !identifier(v.requirementId) ||
    !reason(v.reason)
  )
    return false
  const fields = [...common, 'requestId', 'expectedRevision', 'requirementId', 'reason']
  if (v.lookupOnly) fields.push('lookupOnly')
  return 'ref' in v
    ? exact(v, ...fields, 'ref', 'digest') && isCapabilityRef(v.ref) && identifier(v.digest)
    : exact(v, ...fields, 'expectedKind') && kind(v.expectedKind)
}

function item(v: Record<string, unknown>) {
  return identifier(v.requirementId) && kind(v.kind) && reason(v.reason)
}
export function isFeedbackReceipt(v: unknown): v is FeedbackReceipt {
  return (
    object(v) &&
    exact(v, 'planId', 'revision', 'requirementId', 'kind', 'reason') &&
    identifier(v.planId) &&
    valid(v.revision) &&
    item(v)
  )
}
export function isFeedbackPage(v: unknown): v is FeedbackPage {
  return (
    object(v) &&
    exact(v, 'planId', 'revision', 'unmet', 'estimatedE8', 'items') &&
    identifier(v.planId) &&
    valid(v.revision) &&
    revision(v.unmet) &&
    revision(v.estimatedE8) &&
    Array.isArray(v.items) &&
    v.items.length <= 96 &&
    v.items.every((row) => object(row) && exact(row, 'requirementId', 'kind', 'reason') && item(row)) &&
    new Set(v.items.map((row) => row.requirementId + ':' + row.kind)).size === v.items.length
  )
}
