export type CapabilityRef =
  | { kind: 'skill' | 'soul'; id: string; version: number }
  | { kind: 'skill' | 'soul'; itemId: string; version: number }
  | { kind: 'agent'; id: string; version: number; basisId?: string }
  | { kind: 'knowledge' | 'service'; id: string; version: number }
  | { kind: 'tool'; id: string; version: number; serviceId: string; serviceVersion: number }
export type CapabilityKind = CapabilityRef['kind']
export type CapabilityPath =
  'local' | 'reference' | 'shared' | 'copy' | 'deployment' | 'knowledge' | 'gateway'
export type CapabilityDescription = {
  capabilityId: string
  ref: CapabilityRef
  definition: { title: string; digest: string; action?: string; effect?: 'read' | 'write'; fields?: string[] }
  description: { title: string; revision: number }
  access: { path: CapabilityPath; bind: boolean; request: boolean; copy: boolean }
}
function exact(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}
const id = (value: unknown) => typeof value === 'string' && /^[\w-]{1,96}$/.test(value)
const version = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const title = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 256
export function isCapabilityRef(input: unknown): input is CapabilityRef {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const value = input as Record<string, unknown>
  if (!version(value.version)) return false
  const common = ['kind', 'version']
  if (value.kind === 'skill' || value.kind === 'soul') {
    return (
      (exact(value, ...common, 'id') && id(value.id)) ||
      (exact(value, ...common, 'itemId') && id(value.itemId))
    )
  }
  if (!('id' in value) || !id(value.id)) return false
  if (value.kind === 'tool')
    return (
      exact(value, ...common, 'id', 'serviceId', 'serviceVersion') &&
      id(value.serviceId) &&
      version(value.serviceVersion)
    )
  if (value.kind === 'agent' && 'basisId' in value)
    return exact(value, ...common, 'id', 'basisId') && id(value.basisId)
  return (
    ['agent', 'knowledge', 'service'].some((kind) => kind === value.kind) && exact(value, ...common, 'id')
  )
}

export function isCapabilityDescription(
  value: unknown,
  expected: CapabilityRef,
): value is CapabilityDescription {
  if (!exact(value, 'capabilityId', 'ref', 'definition', 'description', 'access')) return false
  const { capabilityId, ref, definition, description, access } = value
  if (
    typeof capabilityId !== 'string' ||
    !/^[a-f0-9]{64}$/.test(capabilityId) ||
    !isCapabilityRef(ref) ||
    Object.keys(ref).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([key, item]) => Reflect.get(ref, key) !== item) ||
    !exact(description, 'title', 'revision') ||
    !title(description.title) ||
    !version(description.revision) ||
    !exact(access, 'path', 'bind', 'request', 'copy') ||
    typeof access.bind !== 'boolean' ||
    typeof access.request !== 'boolean' ||
    typeof access.copy !== 'boolean' ||
    (access.bind && access.request)
  )
    return false
  if (
    !exact(definition, 'title', 'digest', ...(ref.kind === 'tool' ? ['action', 'effect', 'fields'] : [])) ||
    !title(definition.title) ||
    typeof definition.digest !== 'string' ||
    !/^[\w-]{43,64}$/.test(definition.digest)
  )
    return false
  if (access.copy && access.path !== 'copy') return false
  switch (ref.kind) {
    case 'skill':
    case 'soul':
      return (
        ['local', 'copy', 'reference', 'shared'].some((path) => path === access.path) &&
        (!('itemId' in ref) || access.path !== 'local')
      )
    case 'knowledge':
      return access.path === 'knowledge'
    case 'agent':
      return access.path === ('basisId' in ref ? 'deployment' : 'local')
    case 'service':
      return access.path === 'gateway' && !access.bind
    case 'tool':
      return (
        access.path === 'gateway' &&
        typeof definition.action === 'string' &&
        /^[\w.-]{1,96}$/.test(definition.action) &&
        ['read', 'write'].some((effect) => effect === definition.effect) &&
        Array.isArray(definition.fields) &&
        definition.fields.length > 0 &&
        definition.fields.length <= 24 &&
        definition.fields.every(id) &&
        new Set(definition.fields).size === definition.fields.length
      )
  }
}

export type SearchQuery = {
  requestId: string
  query: string
  purpose: 'browse' | 'author' | 'match'
  kind?: CapabilityKind
  pageSize?: number
  cursor?: string
}
export type CapabilityPage = {
  items: CapabilityDescription[]
  total: number
  coverage: 'complete' | 'partial'
  questions: string[]
  next?: string
}
const token = (value: unknown) => typeof value === 'string' && !!value.trim() && value.length <= 4096
export function isSearchQuery(value: unknown): value is SearchQuery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const options = ['kind', 'pageSize', 'cursor'].filter((key) => Object.hasOwn(value, key))
  if (!exact(value, 'requestId', 'query', 'purpose', ...options)) return false
  return (
    id(value.requestId) &&
    typeof value.query === 'string' &&
    value.query.length > 0 &&
    value.query.length <= 200 &&
    value.query.trim() === value.query &&
    ['browse', 'author', 'match'].some((p) => p === value.purpose) &&
    (!('kind' in value) ||
      ['agent', 'skill', 'soul', 'service', 'tool', 'knowledge'].some((kind) => kind === value.kind)) &&
    (!('pageSize' in value) ||
      (typeof value.pageSize === 'number' && version(value.pageSize) && value.pageSize <= 100)) &&
    (!('cursor' in value) || token(value.cursor))
  )
}
export function isCapabilityPage(value: unknown, expected: SearchQuery): value is CapabilityPage {
  if (
    !isSearchQuery(expected) ||
    !value ||
    typeof value !== 'object' ||
    !exact(value, 'items', 'total', 'coverage', 'questions', ...('next' in value ? ['next'] : []))
  )
    return false
  const { items, total, coverage, questions } = value
  if (
    !Array.isArray(items) ||
    items.length > (expected.pageSize ?? 20) ||
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total < items.length ||
    (coverage !== 'complete' && coverage !== 'partial') ||
    !Array.isArray(questions) ||
    questions.length > 20 ||
    !questions.every((s) => typeof s === 'string' && !!s.trim() && s.length <= 512)
  )
    return false
  if ('next' in value && (!items.length || !token(value.next) || value.next === expected.cursor)) return false
  const seen = new Set<string>()
  for (const item of items) {
    if (
      !isCapabilityRef(item?.ref) ||
      !isCapabilityDescription(item, item.ref) ||
      seen.has(item.capabilityId) ||
      (expected.kind && item.ref.kind !== expected.kind)
    )
      return false
    seen.add(item.capabilityId)
  }
  return true
}
