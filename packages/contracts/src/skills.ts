import { actionPolicies, type ToolAction } from './tool-policy.ts'
import type { ResourceFile } from './files.ts'

export type DistributionMode = 'reference' | 'copy'
// Skill.distribution identifies a local installation. It never contains a source
// identity, path, credential, attachment, service or any executable instructions.
export type SkillDistribution = {
  id: string
  mode: DistributionMode
  teamName: string
  version: number
  revision: number
  // In skillRight, before checking ownership, deny rights other than the
  // viewer's existing read permission once a copy has been accounted for.
  retired?: boolean
}
// Text and raw bytes are never interpreted as instructions by the file browser.
export type SkillDocument =
  | { name: string; text: string; encoding?: never; data?: never }
  | { name: string; encoding: 'base64'; data: string; text?: never }
export type SkillFileInfo = { name: string; sha256: string; size: number; encoding: 'utf8' | 'base64' }
export type SkillFileResponse = {
  packageFiles: SkillDocument[]
  version?: SkillVersion
  access?: { edit: boolean; grant: boolean; export: boolean }
}
export type SkillDraftSummary = {
  id: string
  name: string
  slug: string
  at: number
  source?: string
  base?: number
  description: string
}
export type SkillDraft = SkillDraftSummary & { manifest: string; files: SkillDocument[] }
export type SkillVersion = {
  note?: string
  // Response-only. The studio fetches the selected revision separately.
  deferred?: { inputTokens: number }
  // Static resources are loaded for a single authorised revision, on demand.
  packageFiles?: SkillFileInfo[]
  manifest?: string
  v: number
  content: string
  files?: ResourceFile[]
  origin?: string
  checksum?: string
  description: string
  at: number
  by: string
}
export type SkillRight = 'read' | 'edit' | 'bind' | 'publish' | 'export' | 'grant'
export type Skill = {
  distribution?: SkillDistribution
  id: string
  name: string
  slug: string
  versions: SkillVersion[]
  owner: string
  scope: 'team' | 'personal' | 'restricted'
  agentIds?: string[]
  employeeIds?: string[]
  grants?: Partial<Record<SkillRight, string[]>>
  enabled: boolean
  sample?: boolean
}

// DB03 stores this explicit declaration with the immutable tree. A checked empty list
// is different from an import whose author has not verified the dependencies yet.
export type SkillInput =
  | { name: string; source: 'user' | 'context' }
  | { name: string; source: 'requirement'; requirementId: string; output: string }
export type SkillOutput = { name: string; unit: string; meaning: string }
export type SkillRequirement = {
  id: string
  version: number
  action: ToolAction
  effect: 'read' | 'write'
  object: string
  grain: string
  // "current" resolves to the consumer's authorized space, never the authoring space.
  scope: string
  // Zero requires an online result. Manual reports cannot satisfy it.
  freshnessSeconds: number
  count: number
  required: boolean
  allowManual: boolean
  inputs: SkillInput[]
  outputs: SkillOutput[]
  forbidden: ToolAction[]
  requiredSource?: { installation: string; serviceId: string }
}
export type SkillRequirements = {
  schemaVersion: 1
  vocabularyRevision: number
  confirmed: boolean
  items: SkillRequirement[]
}
export const skillRequirementsFile = 'MIRA-REQUIREMENTS.json'

function exact(value: unknown, ...keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}
const identifier = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value)
const field = (value: unknown) => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(value)
const label = (value: unknown) =>
  typeof value === 'string' &&
  value.length <= 96 &&
  value === value.trim() &&
  !/[\u0000-\u001f\u007f\ud800-\udfff]/u.test(value)
const positive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const action = (value: unknown): value is ToolAction =>
  typeof value === 'string' && Object.hasOwn(actionPolicies, value)
function rows<T>(
  values: unknown,
  limit: number,
  accept: (row: unknown) => row is T,
  key: (row: T) => string,
): values is T[] {
  return (
    Array.isArray(values) &&
    values.length <= limit &&
    values.every(accept) &&
    new Set(values.map(key)).size === values.length
  )
}
export function isSkillInput(value: unknown): value is SkillInput {
  return (
    (exact(value, 'name', 'source') &&
      field(value.name) &&
      (value.source === 'user' || value.source === 'context')) ||
    (exact(value, 'name', 'source', 'requirementId', 'output') &&
      value.source === 'requirement' &&
      field(value.name) &&
      identifier(value.requirementId) &&
      field(value.output))
  )
}
export function isSkillOutput(value: unknown): value is SkillOutput {
  return (
    exact(value, 'name', 'unit', 'meaning') && field(value.name) && label(value.unit) && label(value.meaning)
  )
}
function requirement(value: unknown): value is SkillRequirement {
  const pinned = !!value && typeof value === 'object' && Object.hasOwn(value, 'requiredSource')
  if (
    !exact(
      value,
      'id',
      'version',
      'action',
      'effect',
      'object',
      'grain',
      'scope',
      'freshnessSeconds',
      'count',
      'required',
      'allowManual',
      'inputs',
      'outputs',
      'forbidden',
      ...(pinned ? ['requiredSource'] : []),
    )
  )
    return false
  const source = value.requiredSource
  return (
    identifier(value.id) &&
    positive(value.version) &&
    action(value.action) &&
    actionPolicies[value.action].effect === value.effect &&
    label(value.object) &&
    label(value.grain) &&
    identifier(value.scope) &&
    (value.freshnessSeconds === 0 ||
      (positive(value.freshnessSeconds) && value.freshnessSeconds <= 31536000)) &&
    positive(value.count) &&
    value.count <= 1000000 &&
    typeof value.required === 'boolean' &&
    typeof value.allowManual === 'boolean' &&
    rows(value.inputs, 12, isSkillInput, (v) => v.name) &&
    rows(value.outputs, 24, isSkillOutput, (v) => v.name) &&
    rows(value.forbidden, 3, action, (v) => v) &&
    value.forbidden.every((v) => actionPolicies[v].effect === 'write') &&
    (!pinned ||
      (exact(source, 'installation', 'serviceId') &&
        identifier(source.installation) &&
        typeof source.serviceId === 'string' &&
        /^[a-z][a-z0-9_-]{1,47}$/.test(source.serviceId)))
  )
}
export function isSkillRequirements(value: unknown): value is SkillRequirements {
  return (
    exact(value, 'schemaVersion', 'vocabularyRevision', 'confirmed', 'items') &&
    value.schemaVersion === 1 &&
    positive(value.vocabularyRevision) &&
    typeof value.confirmed === 'boolean' &&
    rows(value.items, 16, requirement, (v) => v.id) &&
    new TextEncoder().encode(JSON.stringify(value)).length <= 32768
  )
}
