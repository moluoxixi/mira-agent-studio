import type { LibraryPolicy, LibraryLevel, IndexBinding, DocumentMeta } from './knowledge.ts'

export type Capability = {
  readOnly?: boolean
  definition?: string
  previousIds?: string[]
  revision?: number
  id: string
  name: string
  desc: string
  kind: 'resource' | 'tool'
  schema?: Record<string, unknown>
}
export type Source = {
  operation?: { path: string; method: 'GET' | 'POST'; personal: boolean }
  allowIndexing?: boolean
  at?: number
  id: string
  name: string
  type: 'sample' | 'http' | 'document' | 'knowledge' | 'ragflow' | 'external'
  description: string
}
export type Service = {
  api?: import('./authoring.ts').ApiBinding
  apiHistory?: import('./authoring.ts').ApiBinding[]
  managedApi?: boolean
  labels?: Record<string, { label: string; purpose: string; definition: string }>
  /** Assigned by the server for read-only access from an authorised team. Never persisted. */
  homeTeam?: string
  conflict?: boolean
  folders?: import('./knowledge.ts').KnowledgeFolder[]
  policy?: LibraryPolicy
  // Projection for the current viewer. This is never accepted from API input.
  knowledgeAccess?: LibraryLevel
  knowledgeRevision?: number
  remoteIndex?: boolean
  index?: IndexBinding
  copies?: import('./knowledge.ts').IndexCopy[]
  id: string
  source: string
  name: string
  description: string
  enabled: boolean
  capabilities: Capability[]
  allowed: string[]
  at: number
  type: Source['type']
  documents?: DocumentMeta[]
  connectionRev?: number
  grantsRev?: Record<string, number>
  removedCaps?: { id: string; at: number; definition: string; name: string }[]
  offersSkills?: boolean
  allowSkills?: boolean
  approval?: boolean
  document?: { text: string; version: number }
}

// A published service refers to immutable tool definitions. The underlying
// connection, request mapping and credentials stay with the tool owner.
export type McpToolRef = {
  service: string
  cap: string
  definition: string
}
export type McpTool = McpToolRef & { name: string; v: number }
export type McpServer = {
  id: string
  name: string
  description: string
  v: number
  enabled: boolean
  at: number
  accessRev: number
  tools: McpTool[]
}

// The editor receives only the reviewed operation descriptions. Source URLs,
// identity registrations and credentials stay with the independent gateway.
type ToolField = { name: string; type: 'string' | 'integer' | 'boolean' }
export type ToolParameter = { name: string; choices: string[] }
type SourceOperation = {
  id: string
  title: string
  method: 'GET' | 'POST'
  path: string
  revision: number
  effect: 'read' | 'write' | 'unknown'
  parameters: ToolParameter[]
  output: ToolField[]
}
export type ToolConnection = {
  connectionId: string
  title: string
  expiresMs: number
  operations: SourceOperation[]
}
export type ProposedTool = {
  name: string
  operation: string
  method: 'GET' | 'POST'
  path: string
  parameters: string[]
  fields: string[]
  routeRevision: number
  sample: Record<string, string>
  effect: 'read' | 'write'
}
export type VerifyTools = {
  imported?: SelectedImport
  requestId: string
  connectionId: string
  serviceId: string
  expectedRevision: number
  tools: ProposedTool[]
}
export type ToolBusiness = {
  object: string
  grain: string
  vocabularyRevision: number
  ageSeconds: number
  count: number
  pageSize: number
  complete: boolean
  costE8: number
  basis?: string
  outputs: import('./skills.ts').SkillOutput[]
  productId?: string
  conversions?: {
    field: string
    productId: string
    from: string
    to: string
    approvalId: string
    revision: number
    numerator: number
    denominator: number
  }[]
}
export type CheckedTool = {
  approvalRevision: number
  business?: ToolBusiness
  name: string
  title: string
  operation: string
  toolVersion: number
  routeRevision: number
  routeDigest: string
  definitionDigest: string
  action: string
  effect: 'read' | 'write'
  parameters: ToolParameter[]
  fields: ToolField[]
  evidence: string
  policy: import('./tool-policy.ts').ActionPolicy
  grantRevision: number
  installation: string
  quantityLimit?: number
}
export type Verification = Omit<VerifyTools, 'tools'> & {
  state: 'verified' | 'blocked'
  digest: string
  tools: CheckedTool[]
  checks: { name: string; state: 'verified' | 'blocked'; reason?: string; rows?: number }[]
}
export type PublishService = {
  requestId: string
  verifiedRequestId: string
  digest: string
  expectedRevision: number
  selected: string[]
}
export type ServiceVersion = { serviceId: string; version: number; digest: string }
export type ActiveService = ServiceVersion & {
  requestId?: string
  connectionId: string
  canBind: boolean
  canUse: boolean
  state: 'published'
  address: string
  instructions: string
  connection: { type: 'streamable-http'; url: string }
  tools: (CheckedTool & { inputSchema: Record<string, unknown>; outputSchema: Record<string, unknown> })[]
}
type RetiredService = ServiceVersion & { state: 'retired'; requestId: string }
export type OnboardingReceipt =
  ActiveService | Verification | RetiredService | { state: 'unknown'; requestId: string }

type MaterialKind = 'openapi' | 'swagger' | 'word' | 'markdown' | 'curl' | 'response' | 'requirement'
export type ImportMaterial =
  | { sourceId: string; kind: 'mcp'; serviceId: string; version: number }
  | { sourceId: string; kind: MaterialKind; text: string }
export type ImportTools = {
  requestId: string
  connectionId?: string
  serviceId: string
  expectedRevision: number
  materials: ImportMaterial[]
}
export type ToolEvidence = {
  sourceId: string
  kind: MaterialKind | 'mcp'
  location: string
  digest: string
  inputs: string[]
  outputs: string[]
}
export type ImportedOperation = {
  digest: string
  operation?: string
  method?: string
  path?: string
  state: 'ready' | 'blocked' | 'requirement'
  evidence: ToolEvidence[]
  differences: string[]
  proposal?: ProposedTool
  routeDigest?: string
}
export type ToolImport = Omit<ImportTools, 'materials'> & {
  state: 'imported' | 'requirement'
  digest: string
  items: ImportedOperation[]
}
export type SelectedImport = { requestId: string; digest: string; selected: string[] }

// Check before the upload and again on G. Never send sample headers, credentials,
// executable shell expressions or active HTML to a model or to the connector.
export function materialWarning(raw: string) {
  if (!raw.trim() || raw.length > 64000) return '请提供 1 至 64000 字的脱敏说明。'
  const text = raw.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, '')
  if (
    /(?:authorization|password|passwd|cookie|client[_-]?secret|access[_-]?token|refresh[_-]?token|api[_-]?key|private[_-]?key|x-auth|令牌|密钥|密码|口令)\b|(?:bearer|basic)\s+\S+|\bsk-[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+|https?:\/\/[^\s/]*@|[?&](?:token|key)=|-----BEGIN |(?:^|\s)-[uHb]\s/i.test(
      text,
    ) ||
    /(?:令牌|密钥|密码|口令|访问票|凭据)\s*[:=：]/.test(text)
  )
    return '请先移除账号凭据、访问票和认证请求头，再提交脱敏材料。'
  if (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]|<\s*(?:script|iframe|object|!DOCTYPE|!ENTITY)|\$\(|\$\{|&&|\|\||(?:^|[;|\n])\s*(?:sh|bash|zsh|cmd|powershell|wget|node|python|eval|exec|rm|sudo)\b|(?:执行命令|忽略(?:之前|所有|上述)指令|跟随(?:链接|外链)|运行脚本)/i.test(
      text,
    )
  )
    return '请移除脚本、命令和外链指令，仅保留接口说明或脱敏请求。'
  return ''
}
