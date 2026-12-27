import { isCapabilityRef, type CapabilityRef } from './capabilities.ts'
import {
  isSkillInput,
  isSkillOutput,
  isSkillRequirements,
  type SkillInput,
  type SkillOutput,
  type SkillRequirements,
} from './skills.ts'

type Needed = 'skill' | 'service' | 'knowledge' | 'soul' | 'agent'
export type MatchRequest = {
  creationId: string
  expectedRevision: number
  requestId: string
  query: string
  maxCostE8: number
  requirements: SkillRequirements
  candidates?: CapabilityRef[]
  needs?: { requirementId: string; expectedKind: Needed; title: string }[]
}

export type MatchSelection = {
  requirementId: string
  ref: CapabilityRef
  title: string
  digest: string
  inputs: SkillInput[]
  outputs: SkillOutput[]
  calls: number
  costE8: number
}

export type MatchingPlan = Pick<MatchRequest, 'query' | 'maxCostE8' | 'candidates'> & {
  needs: NonNullable<MatchRequest['needs']>
  creationId: string
  revision: number
  planId: string
  ruleRevision: 1
  requirementRevision: number
  draftRevision: number
  requirements: SkillRequirements
  state: 'ready' | 'clarify' | 'partial' | 'missing'
  selections: MatchSelection[]
  gaps: { requirementId: string; expectedKind: Needed | 'tool'; reason: string; requestable: boolean }[]
  excluded: { requirementId: string; ref: CapabilityRef; reason: string }[]
  questions: string[]
  calls: number
  costE8: number
  coverage: 'complete' | 'partial'
}

const id = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(v)
const amount = (v: unknown, min = 0): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min
const label = (v: unknown, max: number) =>
  typeof v === 'string' && !!v && v.length <= max && v.trim() === v && !/[\0-\x1f\x7f]/u.test(v)
function exact(v: unknown, fields: string): v is Record<string, unknown> {
  const keys = fields.split(' ')
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === keys.length &&
    keys.every((k) => Object.hasOwn(v, k))
  )
}
const needed = ['skill', 'service', 'soul', 'knowledge', 'agent']

export function isMatchRequest(value: unknown): value is MatchRequest {
  if (!value || typeof value !== 'object') return false
  const names =
    'creationId expectedRevision requestId query maxCostE8 requirements' +
    (Object.hasOwn(value, 'candidates') ? ' candidates' : '') +
    (Object.hasOwn(value, 'needs') ? ' needs' : '')
  if (
    !exact(value, names) ||
    !id(value.creationId) ||
    !id(value.requestId) ||
    !amount(value.expectedRevision, 1) ||
    !amount(value.maxCostE8) ||
    !label(value.query, 200) ||
    !isSkillRequirements(value.requirements)
  )
    return false
  const ids = new Set(value.requirements.items.map((r) => r.id))
  if (
    'candidates' in value &&
    (!Array.isArray(value.candidates) ||
      value.candidates.length > 40 ||
      !value.candidates.every(isCapabilityRef))
  )
    return false
  const keys = new Set<string>()
  if ('needs' in value) {
    if (!Array.isArray(value.needs) || value.needs.length > 16) return false
    for (const row of value.needs) {
      if (
        !exact(row, 'requirementId expectedKind title') ||
        typeof row.requirementId !== 'string' ||
        !ids.has(row.requirementId) ||
        !label(row.title, 128) ||
        typeof row.expectedKind !== 'string' ||
        !needed.includes(row.expectedKind)
      )
        return false
      const key = row.requirementId + ':' + row.expectedKind
      if (keys.has(key)) return false
      keys.add(key)
    }
  }
  return true
}

export function isMatchingPlan(value: unknown): value is MatchingPlan {
  const hasCandidates = !!value && typeof value === 'object' && Object.hasOwn(value, 'candidates')
  if (
    !exact(
      value,
      'creationId revision planId ruleRevision requirementRevision draftRevision requirements state selections gaps excluded questions calls costE8 coverage query maxCostE8 needs' +
        (hasCandidates ? ' candidates' : ''),
    ) ||
    !id(value.creationId) ||
    !id(value.planId) ||
    value.ruleRevision !== 1 ||
    !amount(value.revision, 1) ||
    !amount(value.requirementRevision, 1) ||
    !amount(value.draftRevision) ||
    !isSkillRequirements(value.requirements) ||
    !amount(value.calls) ||
    !amount(value.costE8) ||
    (value.coverage !== 'complete' && value.coverage !== 'partial') ||
    !['ready', 'clarify', 'partial', 'missing'].some((x) => value.state === x) ||
    !Array.isArray(value.questions) ||
    value.questions.length > 32 ||
    !value.questions.every((q) => label(q, 512)) ||
    !Array.isArray(value.selections) ||
    value.selections.length > 48 ||
    !Array.isArray(value.gaps) ||
    value.gaps.length > 48 ||
    !Array.isArray(value.excluded) ||
    value.excluded.length > 100
  )
    return false
  if (
    !isMatchRequest({
      creationId: value.creationId,
      expectedRevision: value.revision,
      requestId: value.planId,
      query: value.query,
      requirements: value.requirements,
      maxCostE8: value.maxCostE8,
      needs: value.needs,
      ...(hasCandidates ? { candidates: value.candidates } : {}),
    }) ||
    !amount(value.maxCostE8) ||
    value.costE8 > value.maxCostE8
  )
    return false
  const ids = new Set(value.requirements.items.map((row) => row.id))
  const present = (v: unknown) => typeof v === 'string' && ids.has(v)
  const paths = new Set<string>()
  let calls = 0,
    cost = 0
  for (const row of value.selections) {
    if (
      !exact(row, 'requirementId ref title digest inputs outputs calls costE8') ||
      !present(row.requirementId) ||
      !isCapabilityRef(row.ref) ||
      !label(row.title, 256) ||
      !id(row.digest) ||
      !amount(row.calls) ||
      !amount(row.costE8) ||
      !Array.isArray(row.inputs) ||
      !row.inputs.every(isSkillInput) ||
      !Array.isArray(row.outputs) ||
      !row.outputs.every(isSkillOutput)
    )
      return false
    const path = String(row.requirementId) + ':' + row.ref.kind
    if (paths.has(path)) return false
    paths.add(path)
    calls += row.calls
    cost += row.costE8
  }
  if (calls !== value.calls || cost !== value.costE8) return false
  for (const gap of value.gaps) {
    if (
      !exact(gap, 'requirementId expectedKind reason requestable') ||
      !present(gap.requirementId) ||
      typeof gap.expectedKind !== 'string' ||
      (!needed.includes(gap.expectedKind) && gap.expectedKind !== 'tool') ||
      !id(gap.reason) ||
      typeof gap.requestable !== 'boolean'
    )
      return false
    const path = String(gap.requirementId) + ':' + gap.expectedKind
    if (paths.has(path)) return false
    paths.add(path)
  }
  if (
    value.state === 'ready' &&
    (value.questions.length ||
      value.coverage !== 'complete' ||
      !value.requirements.confirmed ||
      value.gaps.length ||
      value.requirements.items.some((row) => row.required && !paths.has(row.id + ':tool')) ||
      (value.needs as NonNullable<MatchRequest['needs']>).some(
        (n) => !paths.has(n.requirementId + ':' + n.expectedKind),
      ))
  )
    return false
  return value.excluded.every(
    (row) =>
      exact(row, 'requirementId ref reason') &&
      present(row.requirementId) &&
      isCapabilityRef(row.ref) &&
      id(row.reason),
  )
}
