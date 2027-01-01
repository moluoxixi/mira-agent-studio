import type { CapabilityDescription } from '@mira/contracts/capabilities'
import type { MatchRequest, MatchSelection, MatchingPlan } from '@mira/contracts/matching'
import type { SkillRequirement } from '@mira/contracts/skills'
import { skillIssues, supplyMismatch, type SkillEvidence } from '@mira/skills/requirements'

export type MatchOffer = {
  item: CapabilityDescription
  proof?: SkillEvidence
  choices: Map<string, readonly string[]>
  pageSize: number
  price: number
  basis: string
  incomplete: boolean
}
type Option = { offer: MatchOffer; selection: MatchSelection }
type Options = Map<string, Option[]>
type Bounds = Map<string, readonly string[]>

// User and context fields with the same name must have a common permitted value across the entire plan.
function intersect(bounds: Bounds, row: SkillRequirement, offer: MatchOffer) {
  const next = new Map(bounds)
  for (const input of row.inputs) {
    if (input.source === 'requirement') continue
    const key = input.source + ':' + input.name
    const choices = offer.choices.get(input.name) ?? []
    const prior = next.get(key)
    const shared = prior ? prior.filter((value) => choices.includes(value)) : choices
    if (!shared.length) return
    next.set(key, shared)
  }
  return next
}

function combine(rows: SkillRequirement[], choices: Options, budget: number) {
  const selected = new Map<string, Option>()
  let best = new Map<string, Option>()
  let remaining = 4096,
    short = false,
    ambiguous = false
  const compare = rows.some((row) => new Set(choices.get(row.id)?.map((o) => o.offer.basis)).size > 1)
  function visit(pos: number, bounds: Bounds, left: number): boolean {
    if (--remaining < 0) return true
    if (pos === rows.length) {
      if (!best.size) best = new Map(selected)
      else if (rows.some((row) => best.get(row.id)?.offer.basis !== selected.get(row.id)?.offer.basis))
        ambiguous = true
      return !compare || ambiguous
    }
    const row = rows[pos]
    for (const option of choices.get(row.id) ?? []) {
      if (option.selection.costE8 > left) {
        short = true
        continue
      }
      const next = intersect(bounds, row, option.offer)
      if (!next) continue
      selected.set(row.id, option)
      if (visit(pos + 1, next, left - option.selection.costE8)) return true
      selected.delete(row.id)
    }
    return false
  }
  visit(0, new Map(), budget)
  return { best, short, ambiguous, limit: remaining < 0 }
}

export function planCapabilities(
  input: MatchRequest,
  space: string,
  offers: MatchOffer[],
  availableE8: number,
  blocked: ReadonlySet<string>,
  partial: boolean,
  prompts: readonly string[],
) {
  const { requirements } = input
  const budget = Math.min(availableE8, input.maxCostE8)
  const questions = new Set(prompts)
  const errors = skillIssues(requirements)
  if (!requirements.confirmed) questions.add('请先确认所需的业务字段、范围与用途。')
  const choices: Options = new Map()
  const excluded: MatchingPlan['excluded'] = []
  const gaps: MatchingPlan['gaps'] = []
  const selections: MatchSelection[] = []
  const reasons = new Map<string, string>()
  const exclude = (row: SkillRequirement, offer: MatchOffer, reason: string) => {
    if (excluded.length < 100) excluded.push({ requirementId: row.id, ref: offer.item.ref, reason })
  }
  for (const row of requirements.items) {
    const issue = errors.find((issue) => issue.id === row.id || !issue.id)?.code
    if (issue || blocked.has(row.action) || row.effect === 'write') {
      reasons.set(row.id, issue ?? (blocked.has(row.action) ? 'forbidden' : 'review'))
      continue
    }
    const valid: Option[] = []
    for (const offer of offers) {
      const { item, proof } = offer
      const reason = !item.access.bind
        ? 'access'
        : offer.incomplete
          ? 'pagination'
          : !proof
            ? 'evidence'
            : supplyMismatch(row, requirements.vocabularyRevision, space, proof)
      if (reason || !proof) {
        const cause = reason ?? 'evidence'
        // Keep missing evidence as a fallback when another source explains the gap.
        const prior = reasons.get(row.id)
        if (!prior || prior === 'evidence') reasons.set(row.id, cause)
        exclude(row, offer, cause)
        continue
      }
      const calls = Math.ceil(row.count / offer.pageSize)
      const costE8 = calls * offer.price
      if (costE8 > budget) {
        reasons.set(row.id, 'budget')
        exclude(row, offer, 'budget')
        continue
      }
      valid.push({
        offer,
        selection: {
          requirementId: row.id,
          ref: item.ref,
          digest: item.definition.digest,
          title: item.description.title,
          calls,
          costE8,
          inputs: row.inputs,
          outputs: proof.outputs.filter((o) => row.outputs.some((out) => out.name === o.name)),
        },
      })
    }
    if (valid.length) choices.set(row.id, valid)
  }
  // Propagate missing inputs before solving. Dropping an upstream dependency cannot make the rest executable.
  for (let pass = 0; pass < requirements.items.length; pass++) {
    let changed = false
    for (const row of requirements.items)
      if (
        choices.has(row.id) &&
        row.inputs.some((i) => i.source === 'requirement' && !choices.has(i.requirementId))
      ) {
        choices.delete(row.id)
        reasons.set(row.id, 'input')
        changed = true
      }
    if (!changed) break
  }
  const rows = requirements.items.filter((row) => row.required && choices.has(row.id))
  const { best, limit, ambiguous, short } = combine(rows, choices, budget)
  if (ambiguous) questions.add('多个来源均可满足字段要求，但业务口径不同。请指定采用的来源。')
  partial ||= limit
  if (partial) questions.add('候选尚未查全，请缩小范围或等待目录更新。')
  for (const row of requirements.items) {
    if (!row.required) continue
    const match = best.get(row.id)
    const valid = choices.get(row.id)
    const reason = valid ? (limit ? 'limit' : short ? 'budget' : 'input') : (reasons.get(row.id) ?? 'missing')
    if (match) selections.push(match.selection)
    else
      gaps.push({
        requirementId: row.id,
        expectedKind: 'tool',
        reason,
        requestable:
          !partial &&
          ![
            'budget',
            'forbidden',
            'unconfirmed',
            'definition',
            'cycle',
            'input',
            'review',
            'scope',
            'manual',
          ].includes(reason),
      })
    for (const option of valid ?? [])
      if (option !== match) exclude(row, option.offer, match ? 'alternative' : reason)
  }
  // Additional assets require their own confirmed hand-off and a live application of the same requirement.
  for (const need of input.needs ?? []) {
    const { requirementId, expectedKind } = need
    const row = requirements.items.find((row) => row.id === requirementId)
    const requestable =
      !!row &&
      requirements.confirmed &&
      !partial &&
      ['skill', 'service'].includes(expectedKind) &&
      !errors.some((e) => e.id === requirementId) &&
      !blocked.has(row.action) &&
      row.effect === 'read'
    gaps.push({ requirementId, expectedKind, reason: 'missing', requestable })
  }
  const state: MatchingPlan['state'] = questions.size
    ? 'clarify'
    : gaps.length
      ? selections.length
        ? 'partial'
        : 'missing'
      : 'ready'
  return {
    state,
    selections,
    gaps,
    excluded,
    questions: [...questions].slice(0, 32),
    costE8: selections.reduce((n, o) => n + o.costE8, 0),
    calls: selections.reduce((n, o) => n + o.calls, 0),
    coverage: partial ? ('partial' as const) : ('complete' as const),
  }
}
