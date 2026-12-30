import { materialWarning, type ProposedTool } from './mcp.ts'
import { isSkillRequirements, skillRequirementsFile, type SkillRequirements } from './skills.ts'

export type CreationKind = 'agent' | 'skill' | 'mcp'
export type CreationField = 'title' | 'prompt' | 'instructions'
export type CreationSupport = {
  questions?: string[]
  samples?: { question: string; contains: string }[]
  requirements?: SkillRequirements
  resources?: { kind: 'agent' | 'soul' | 'skill' | 'tool' | 'knowledge'; query: string; reason: string }[]
}
export type CreationDraft = { agentId: string; draftId: string; revision: number }
export type McpFormSuggestion = Pick<ProposedTool, 'name' | 'method' | 'path' | 'parameters' | 'fields'> & {
  serviceId: string
}
export type McpSuggestion = McpFormSuggestion | { requirement: string }
export type SkillDraftPin = { id: string; revision: number; digest: string }
export type SkillFileSuggestion =
  | { path: string; action: 'add'; text: string }
  | { path: string; action: 'replace'; beforeDigest: string; text: string }
  | {
      path: typeof skillRequirementsFile
      action: 'replace'
      beforeDigest: string
      requirements: SkillRequirements
    }
  | { path: string; action: 'delete'; beforeDigest: string }
  | { path: string; action: 'rename'; beforeDigest: string; from: string }
type Goal = { goal: string; forbidden: string }
type Request = { creationId: string; requestId: string }
type Change = Request & { expectedRevision: number }

export type CreationCommands = {
  start: Request &
    Goal &
    (
      | { kind: 'agent'; draft: CreationDraft }
      | { kind: 'skill'; skillDraft?: SkillDraftPin }
      | { kind: 'mcp' }
    )
  revise: Change & Goal & { draftRevision?: number; draftDigest?: string; keepSuggestions?: true }
  cancel: Change
  generate: Change &
    (
      | { step: 'prepare'; modelId: string; modelVersion: number; focus?: 'instructions' }
      | { step: 'send'; batch: number }
    )
  accept: Change & { batch: number } & (
      | { draftRevision: number; accepted: CreationField[]; rejected: CreationField[] }
      | { draftRevision: number; accepted: string[]; rejected: string[]; draftDigest: string }
      | { mcpDecision: 'apply' | 'reject' }
    )
}
export type CreationReceipt = {
  creationId: string
  revision: number
  draft?: CreationDraft
  skillDraft?: SkillDraftPin
  batch?: number
  origin?: string
}
type CreationCall = {
  modelId: string
  modelVersion: number
  processor: string
  fields: ['goal', 'forbidden']
  payer: string
  space: string
  maxE8: number
  expiresMs: number
  billing: 'held' | 'sent' | 'settled' | 'released'
  amountE8?: number
}
const states = [
  'editing',
  'reserved',
  'generating',
  'ready',
  'completed',
  'failed',
  'unknown',
  'cancelled',
  'expired',
  'changed',
] as const
export type CreationProgress = CreationReceipt &
  Goal & {
    kind: CreationKind
    state: (typeof states)[number]
    confirmed: CreationField[]
    support?: CreationSupport
    focus?: 'instructions'
    call?: CreationCall
    suggestions?: Partial<Record<CreationField, string>>
    fileSuggestions?: SkillFileSuggestion[]
    mcpSuggestion?: McpSuggestion
    preserved?: string[]
  }

function record(row: unknown, fields: readonly string[]): row is Record<string, unknown> {
  return (
    !!row &&
    typeof row === 'object' &&
    !Array.isArray(row) &&
    Object.keys(row).every((key) => fields.includes(key))
  )
}
const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value)
const integer = (value: unknown, min = 1): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min
const text = (value: unknown, length: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= length
const stamp = ['creationId', 'revision', 'draft', 'skillDraft', 'batch', 'origin']
const sha = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
export function isSkillDraftPin(draft: unknown): draft is SkillDraftPin {
  return (
    record(draft, ['id', 'revision', 'digest']) &&
    id(draft.id) &&
    integer(draft.revision) &&
    sha(draft.digest)
  )
}
export function isGeneratedPath(path: unknown): path is string {
  if (
    typeof path !== 'string' ||
    path.length > 200 ||
    /[\\:\x00-\x1f\x7f]/.test(path) ||
    !/^(?:references|assets|examples|tests)\/.+\.(?:md|txt|csv)$/.test(path)
  )
    return false
  const parts = path.split('/')
  return (
    parts.length <= 12 &&
    parts.every(
      (p) =>
        !!p &&
        p.trim() === p &&
        !p.startsWith('.') &&
        !p.endsWith('.') &&
        ![
          '__macosx',
          '__pycache__',
          'node_modules',
          'skill.md',
          skillRequirementsFile.toLowerCase(),
        ].includes(p.toLowerCase()),
    )
  )
}
export function isFileSuggestion(value: unknown): value is SkillFileSuggestion {
  if (!record(value, ['path', 'action', 'from', 'text', 'requirements', 'beforeDigest'])) return false
  const { path, action, beforeDigest } = value
  if (path === skillRequirementsFile)
    return (
      action === 'replace' &&
      sha(beforeDigest) &&
      record(value, ['path', 'action', 'requirements', 'beforeDigest']) &&
      isSkillRequirements(value.requirements) &&
      !value.requirements.confirmed
    )
  if (path !== 'SKILL.md' && !isGeneratedPath(path)) return false
  if (action === 'replace')
    return (
      sha(beforeDigest) &&
      text(value.text, path === 'SKILL.md' ? 65536 : 12000) &&
      record(value, ['path', 'action', 'text', 'beforeDigest'])
    )
  if (path === 'SKILL.md') return false
  if (action === 'add') return text(value.text, 12000) && record(value, ['path', 'action', 'text'])
  if (action === 'delete') return sha(beforeDigest) && record(value, ['path', 'action', 'beforeDigest'])
  return (
    action === 'rename' &&
    sha(beforeDigest) &&
    isGeneratedPath(value.from) &&
    value.from !== path &&
    record(value, ['path', 'action', 'from', 'beforeDigest'])
  )
}
function validStamp(row: Record<string, unknown>) {
  const draft = row.draft
  return (
    id(row.creationId) &&
    integer(row.revision) &&
    (!('skillDraft' in row) || (!('draft' in row) && isSkillDraftPin(row.skillDraft))) &&
    (!('draft' in row) ||
      (record(draft, ['agentId', 'draftId', 'revision']) &&
        id(draft.agentId) &&
        id(draft.draftId) &&
        integer(draft.revision, 0))) &&
    ((!('batch' in row) && !('origin' in row)) ||
      (integer(row.batch) && row.batch <= row.revision && id(row.origin)))
  )
}
export function isCreationReceipt(row: unknown): row is CreationReceipt {
  return record(row, stamp) && validStamp(row)
}
function validCall(call: unknown): call is CreationCall {
  return (
    record(call, [
      'modelId',
      'modelVersion',
      'processor',
      'fields',
      'payer',
      'space',
      'maxE8',
      'expiresMs',
      'billing',
      'amountE8',
    ]) &&
    id(call.modelId) &&
    integer(call.modelVersion) &&
    id(call.processor) &&
    id(call.payer) &&
    id(call.space) &&
    integer(call.maxE8, 0) &&
    integer(call.expiresMs) &&
    Array.isArray(call.fields) &&
    call.fields.length === 2 &&
    call.fields[0] === 'goal' &&
    call.fields[1] === 'forbidden' &&
    ['held', 'sent', 'settled', 'released'].some((state) => state === call.billing) &&
    (call.billing === 'settled' ? integer(call.amountE8, 0) : !('amountE8' in call))
  )
}
export function isCreationSupport(row: unknown): row is CreationSupport {
  if (!record(row, ['questions', 'requirements', 'resources', 'samples'])) return false
  const { questions, resources, requirements, samples } = row
  return (
    (!('questions' in row) ||
      (Array.isArray(questions) &&
        questions.length <= 12 &&
        new Set(questions).size === questions.length &&
        questions.every((q) => text(q, 300)))) &&
    (!('samples' in row) ||
      (Array.isArray(samples) &&
        samples.length <= 10 &&
        samples.every(
          (sample) =>
            record(sample, ['question', 'contains']) &&
            text(sample.question, 5000) &&
            text(sample.contains, 500),
        ))) &&
    (!('requirements' in row) ||
      (isSkillRequirements(requirements) &&
        !requirements.confirmed &&
        requirements.items.every((item) => !item.requiredSource && item.scope === 'current'))) &&
    (!('resources' in row) ||
      (Array.isArray(resources) &&
        resources.length <= 10 &&
        resources.every(
          (item) =>
            record(item, ['kind', 'query', 'reason']) &&
            typeof item.kind === 'string' &&
            ['agent', 'soul', 'skill', 'tool', 'knowledge'].includes(item.kind) &&
            text(item.query, 200) &&
            text(item.reason, 300),
        )))
  )
}
export function mcpMaterialWarning(value: string) {
  const normalized = value.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '')
  return (
    materialWarning(normalized) ||
    (/:\/\/|\b(?:token|secret|key)["']?\s*[:=]/i.test(normalized)
      ? '请删除主机地址和凭据，只保留方法、相对路径与字段名。'
      : '')
  )
}
export function isMcpSuggestion(value: unknown, goal: string): value is McpSuggestion {
  if (record(value, ['requirement']))
    return (
      typeof value.requirement === 'string' &&
      value.requirement.length <= 500 &&
      !mcpMaterialWarning(value.requirement)
    )
  if (!record(value, ['serviceId', 'name', 'method', 'path', 'parameters', 'fields'])) return false
  const { serviceId, name, method, path } = value
  const names = new Set(goal.match(/[A-Za-z0-9_]+/g))
  const listed = (items: unknown, max: number): items is string[] =>
    Array.isArray(items) &&
    items.length > 0 &&
    items.length <= max &&
    new Set(items).size === items.length &&
    items.every(
      (item) =>
        typeof item === 'string' &&
        /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(item) &&
        !/^(constructor|prototype|secret)$/i.test(item) &&
        names.has(item),
    )
  return (
    typeof serviceId === 'string' &&
    /^[a-z][a-z0-9_-]{1,47}$/.test(serviceId) &&
    serviceId !== 'stock' &&
    serviceId !== 'procurement' &&
    typeof name === 'string' &&
    /^[a-z][a-z0-9_]{1,55}$/.test(name) &&
    (method === 'GET' || method === 'POST') &&
    typeof path === 'string' &&
    /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){0,7}$/.test(path) &&
    Array.from(goal.matchAll(/(?:^|[\s，。；：])(GET|POST)\s+(\/[\w/-]+)(?=$|[\s,;，。；])/g)).some(
      ([, verb, route]) => verb === method && route === path,
    ) &&
    listed(value.parameters, 12) &&
    listed(value.fields, 24) &&
    !mcpMaterialWarning([serviceId, name, path, ...value.parameters, ...value.fields].join('\n'))
  )
}
export function isCreationProgress(row: unknown): row is CreationProgress {
  if (
    !record(row, [
      ...stamp,
      'kind',
      'state',
      'goal',
      'forbidden',
      'confirmed',
      'call',
      'suggestions',
      'support',
      'focus',
      'fileSuggestions',
      'mcpSuggestion',
      'preserved',
    ]) ||
    !validStamp(row) ||
    !text(row.goal, 4096) ||
    typeof row.forbidden !== 'string' ||
    row.forbidden.length > 1024 ||
    !['agent', 'skill', 'mcp'].some((kind) => row.kind === kind) ||
    (row.kind === 'agent') !== 'draft' in row ||
    ('skillDraft' in row && row.kind !== 'skill') ||
    ('batch' in row && row.kind !== 'mcp' && !('draft' in row || 'skillDraft' in row)) ||
    ('mcpSuggestion' in row &&
      (row.kind !== 'mcp' ||
        (row.state !== 'ready' && row.state !== 'completed') ||
        !validCall(row.call) ||
        row.call.billing !== 'settled' ||
        typeof row.goal !== 'string' ||
        !isMcpSuggestion(row.mcpSuggestion, row.goal) ||
        (row.state === 'completed' && 'requirement' in row.mcpSuggestion))) ||
    ('preserved' in row &&
      (!('skillDraft' in row) ||
        !Array.isArray(row.preserved) ||
        !row.preserved.every((path) => typeof path === 'string' && !!path && path.length <= 200) ||
        new Set(row.preserved).size !== row.preserved.length)) ||
    !states.some((state) => row.state === state) ||
    !Array.isArray(row.confirmed) ||
    (row.kind !== 'agent' && row.confirmed.length > 0) ||
    ('support' in row &&
      (row.kind !== 'agent' ||
        !['ready', 'completed'].includes(String(row.state)) ||
        !isCreationSupport(row.support))) ||
    ('focus' in row && (row.kind !== 'agent' || !('batch' in row) || row.focus !== 'instructions')) ||
    row.confirmed.some((key) => key !== 'title' && key !== 'prompt' && key !== 'instructions') ||
    new Set(row.confirmed).size !== row.confirmed.length ||
    ('batch' in row
      ? !validCall(row.call) ||
        row.state === 'editing' ||
        (row.state === 'reserved' && row.call.billing !== 'held') ||
        (row.state === 'ready' && row.call.billing !== 'settled')
      : 'call' in row || (row.state !== 'editing' && row.state !== 'cancelled' && row.state !== 'changed'))
  )
    return false
  if (row.state !== 'ready') return !('suggestions' in row || 'fileSuggestions' in row)
  if (row.kind === 'mcp') return 'mcpSuggestion' in row && !('suggestions' in row || 'fileSuggestions' in row)
  if (row.kind === 'skill') {
    if (
      'suggestions' in row ||
      !Array.isArray(row.fileSuggestions) ||
      !row.fileSuggestions.length ||
      row.fileSuggestions.length > 66
    )
      return false
    const paths = new Set<string>(Array.isArray(row.preserved) ? row.preserved : [])
    for (const item of row.fileSuggestions) {
      if (!isFileSuggestion(item)) return false
      for (const path of item.action === 'rename' ? [item.from, item.path] : [item.path]) {
        if (paths.has(path)) return false
        paths.add(path)
      }
    }
    return true
  }
  if ('fileSuggestions' in row) return false
  const values = row.suggestions
  return (
    row.kind === 'agent' &&
    record(values, row.focus ? ['instructions'] : ['title', 'prompt', 'instructions']) &&
    Object.keys(values).length > 0 &&
    row.confirmed.every((field) => !Object.hasOwn(values, field)) &&
    (!('instructions' in values) || text(values.instructions, 2000)) &&
    (!('title' in values) || text(values.title, 100)) &&
    (!('prompt' in values) || text(values.prompt, 6000))
  )
}
