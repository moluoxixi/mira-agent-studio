import type { ExecutionMode } from './execution.ts'
import type { CheckRule } from './quality.ts'

// Keep the original endpoint and capability IDs for approval, evidence and
// employee grants. Each selected tool can additionally be pinned to one MCP.
export type McpRoute = {
  id: string
  server: string
  definition: string
  /** Populated only on the read projection for members who cannot see the catalog. */
  view?: { name: string; enabled: boolean }
}
export type Binding = { id: string; caps: string[]; via?: McpRoute[] }
export type AgentConfig = {
  /** Optional for releases created before delivery became configurable. */
  delivery?: 'stream' | 'complete'
  /** Require this Agent's own current lookup before releasing model text. */
  requireLookup?: boolean
  /** Legacy versions may carry one library in services. */
  library?: Binding
  execution?: ExecutionMode
  environment?: string
  approve?: boolean
  name: string
  icon: number
  description: string
  /** Optional team Soul provenance. The versioned prompt is the execution snapshot. */
  soul?: { id: string; v: number }
  prompt: string
  model: string
  skills: { id: string; v: number }[]
  services: Binding[]
  links?: Link[]
  starter: string
}
export type Audience = 'team' | 'private' | 'selected'
export type Sample = {
  id: string
  question: string
  include: string[]
  exclude: string[]
  rule?: CheckRule
  required?: boolean
}
export type Score = { passed: number; failed: number; untested: number }
export type Link = { id: string; v: number; brief: string; review?: boolean; requireLookup?: boolean }
export type AgentDirectory = {
  id: string
  name: string
  description: string
  v: number
  external: boolean
  icon: number
  skills: string[]
}
