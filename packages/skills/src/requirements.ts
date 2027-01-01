import type { SkillRequirement, SkillRequirements, SkillOutput } from '@mira/contracts/skills'
import type { ToolAction } from '@mira/contracts/tool-policy'

export type SkillIssueCode =
  | 'unconfirmed'
  | 'missing'
  | 'definition'
  | 'input'
  | 'cycle'
  | 'forbidden'
  | 'manual'
  | 'source'
  | 'scope'
  | 'action'
  | 'grain'
  | 'vocabulary'
  | 'freshness'
  | 'count'
  | 'output'
  | 'meaning'
  | 'unit'
export type SkillIssue = { id: string; required: boolean; code: SkillIssueCode; field?: string }
type Conversion = {
  field: string
  productId: string
  from: string
  to: string
  approvalId: string
  revision: number
  numerator: number
  denominator: number
}
// Only the server builds evidence from previously authorized sources. These values are never part of a Skill or a browser request.
export type SkillEvidence = {
  scope: string
  vocabularyRevision: number
  object: string
  grain: string
  ageSeconds: number
  count: number
  inputs: readonly string[]
  outputs: readonly SkillOutput[]
  productId?: string
  conversions?: readonly Conversion[]
} & (
  | { kind: 'tool'; installation: string; serviceId: string; action: ToolAction; effect: 'read' | 'write' }
  | { kind: 'manual'; confirmed: boolean }
)

export function skillIssues(requirements: SkillRequirements): SkillIssue[] {
  const { items, confirmed } = requirements
  const issues: SkillIssue[] = confirmed ? [] : [{ id: '', required: true, code: 'unconfirmed' }]
  const byId = new Map(items.map((row) => [row.id, row]))
  const forbidden = new Set(items.flatMap((row) => row.forbidden))
  const done = new Set<string>(),
    walking = new Set<string>()
  function check(row: SkillRequirement) {
    const { id, required } = row
    if (done.has(id)) return
    if (walking.has(id)) {
      issues.push({ id, required, code: 'cycle' })
      return
    }
    walking.add(id)
    if (!row.object || !row.grain || !row.outputs.length || row.outputs.some((o) => !o.unit || !o.meaning))
      issues.push({ id, required, code: 'definition' })
    if (forbidden.has(row.action)) issues.push({ id, required, code: 'forbidden' })
    if (row.allowManual && (row.freshnessSeconds === 0 || row.effect === 'write' || row.requiredSource))
      issues.push({ id, required, code: 'manual' })
    if (!row.inputs.length) issues.push({ id, required, code: 'input' })
    for (const input of row.inputs) {
      if (input.source !== 'requirement') continue
      const upstream = byId.get(input.requirementId)
      if (
        !upstream ||
        (required && !upstream.required) ||
        !upstream.outputs.some((o) => o.name === input.output)
      )
        issues.push({ id, required, code: 'input', field: input.name })
      else check(upstream)
    }
    walking.delete(id)
    done.add(id)
  }
  for (const row of items) check(row)
  return issues
}

function converted(evidence: SkillEvidence, name: string, from: string, to: string) {
  if (!evidence.productId) return false
  const matches = evidence.conversions?.filter(
    (c) => c.field === name && c.productId === evidence.productId && c.from === from && c.to === to,
  )
  if (matches?.length !== 1) return false
  const proof = matches[0]
  return (
    !!proof.approvalId &&
    [proof.revision, proof.numerator, proof.denominator].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    )
  )
}

export function supplyMismatch(
  row: SkillRequirement,
  vocabulary: number,
  space: string,
  evidence: SkillEvidence,
): SkillIssueCode | undefined {
  if (evidence.scope !== space || (row.scope !== 'current' && row.scope !== space)) return 'scope'
  if (evidence.vocabularyRevision !== vocabulary) return 'vocabulary'
  if (evidence.kind === 'manual') {
    if (
      !row.allowManual ||
      !evidence.confirmed ||
      row.freshnessSeconds === 0 ||
      row.effect !== 'read' ||
      row.requiredSource
    )
      return 'manual'
  } else {
    if (
      row.requiredSource &&
      (row.requiredSource.installation !== evidence.installation ||
        row.requiredSource.serviceId !== evidence.serviceId)
    )
      return 'source'
    if (evidence.action !== row.action || evidence.effect !== row.effect) return 'action'
  }
  if (evidence.object !== row.object || evidence.grain !== row.grain) return 'grain'
  if (
    !Number.isSafeInteger(evidence.ageSeconds) ||
    evidence.ageSeconds < 0 ||
    evidence.ageSeconds > row.freshnessSeconds
  )
    return 'freshness'
  if (!Number.isSafeInteger(evidence.count) || evidence.count < row.count) return 'count'
  const names = new Set(row.inputs.map((input) => input.name))
  if (
    evidence.inputs.length !== names.size ||
    new Set(evidence.inputs).size !== names.size ||
    evidence.inputs.some((input) => !names.has(input))
  )
    return 'input'
  for (const output of row.outputs) {
    const candidates = evidence.outputs.filter((value) => value.name === output.name)
    if (candidates.length !== 1) return 'output'
    const actual = candidates[0]
    if (actual.meaning !== output.meaning) return 'meaning'
    if (actual.unit !== output.unit && !converted(evidence, output.name, actual.unit, output.unit))
      return 'unit'
  }
  return undefined
}

// A proof is per requirement. Never combine fields from two candidates to fill a shortfall.
export function matchRequirements(
  declaration: SkillRequirements,
  space: string,
  evidence: Readonly<Record<string, SkillEvidence>>,
): SkillIssue[] {
  const issues = skillIssues(declaration)
  for (const row of declaration.items) {
    const code = Object.hasOwn(evidence, row.id)
      ? supplyMismatch(row, declaration.vocabularyRevision, space, evidence[row.id])
      : 'missing'
    if (code) issues.push({ id: row.id, required: row.required, code })
  }
  return issues
}
