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

export type ToolDisplay = { cap: string; label: string; purpose: string }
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
export type McpServerSave = {
  op: 'service.compose'
  id?: string
  at?: number
  name: string
  description: string
  tools: McpToolRef[]
}
export type ServiceMutation =
  | McpServerSave
  | { op: 'service.availability'; id: string; at: number; enabled: boolean }
  | { op: 'service.document'; name: string; description: string; content: string }
  | { op: 'service.add'; source: string }
  | { op: 'service.sync'; source: string; id: string }
  | {
      op: 'service.update'
      id: string
      at: number
      enabled: boolean
      allowed: string[]
      approval: boolean
      allowSkills: boolean
      displays?: ToolDisplay[]
      content?: string
    }
