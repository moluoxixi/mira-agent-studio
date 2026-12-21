import type { SkillDocument } from './skills.ts'

export type SkillProposal = {
  name: string
  slug: string
  description: string
  content: string
  files: SkillDocument[]
}
export type ToolAdvice = {
  omitted?: string[]
  id: string
  label: string
  purpose: string
  sample: Record<string, unknown>
  cautions: string
}
export type ApiField = {
  name: string
  field: string
  type: 'string' | 'integer' | 'number' | 'boolean'
  required: boolean
  description: string
}
export type ToolSpec = {
  name: string
  description: string
  method: 'GET' | 'POST'
  path: string
  inputs: ApiField[]
  outputs: ApiField[]
  errors: string
  evidence: string
  questions: string[]
}
export type ToolDraft = {
  id: string
  at: number
  by: string
  spec: ToolSpec
  source?: string
  target?: { id: string; version: number }
}
export type ApiBinding = { spec: ToolSpec; sourceAt: number; version: number }
