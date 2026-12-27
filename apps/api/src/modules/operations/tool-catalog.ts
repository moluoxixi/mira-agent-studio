import type { StageKind } from '@mira/contracts/execution'
import type { ResourceFile } from '@mira/contracts/files'
import type { TaskStep } from '@mira/domain/execution'
import { check } from '@mira/runner/guards'

export type Offer = {
  description?: string
  repeatable?: boolean
  service?: string
  tool?: string
  id: string
  kind: StageKind
  label: string
  binding: string
  help?: unknown
  approval?: boolean
  validate?: (args: Record<string, unknown>) => void
  execute: (step: TaskStep, save: () => Promise<void>) => Promise<ResourceFile[]>
}

const label = (o: Offer) => (o.kind === 'library' ? '检索知识库 · ' + o.label : o.label)
export function availableOffers(offers: Offer[], outcomes: TaskStep[]) {
  return offers.filter((o) => o.kind === 'library' || o.repeatable || !outcomes.some((s) => s.name === o.id))
}
const description = (o: Offer) => (o.description ? { description: excerptEnds(o.description, 120) } : {})
// Descriptions are data. Never slice serialized JSON or give a model a
// partially formed schema. For a large catalogue, ask for one full definition.
export function toolCatalogue(offers: Offer[], remaining: number, focus?: string) {
  const definition = (o: Offer) => ({ id: o.id, name: label(o), ...description(o), args: o.help || {} })
  const full = JSON.stringify(offers.map(definition))
  if (full.length <= 5000) return { text: full, lookup: false }
  if (focus) {
    const chosen = offers.find((o) => o.id === focus)
    if (chosen) return { text: JSON.stringify([definition(chosen)]), lookup: false }
  }
  // Two rounds need room for both the actual call and its answer. The
  // capacity guard remains authoritative when full schemas are required.
  if (remaining < 3) return { text: full, lookup: false }
  const brief = offers.map((o) => ({
    id: o.id,
    name: label(o),
    ...description(o),
    ...(o.kind === 'operation' ? { describe: true } : { args: o.help || {} }),
  }))
  const text = JSON.stringify(brief)
  check(text.length <= 18000, '工具目录超过模型可用空间，请减少绑定的工具')
  return { text, lookup: offers.some((o) => o.kind === 'operation') }
}

export function excerptEnds(value: string, budget: number) {
  if (value.length <= budget) return value
  const width = Math.floor((budget - 12) / 2)
  if (width < 1) return '…'
  const head = value.slice(0, width).replace(/[\ud800-\udbff]$/, '')
  const tail = value.slice(-width).replace(/^[\udc00-\udfff]/, '')
  return head + '\n…（中间已省略）…\n' + tail
}
export function toolResults(s: TaskStep) {
  const files = s.result || []
  // Skill instructions must be complete. Use excerpts only for supporting
  // documents and ordinary tool results, marked visibly at the omission.
  const budget = Math.max(96, Math.floor(2000 / Math.max(1, files.length)))
  return JSON.stringify(
    files.map((f, i) => ({
      name: f.name,
      text: s.kind === 'skill' && i === 0 ? f.text : excerptEnds(f.text, budget),
    })),
  )
}
