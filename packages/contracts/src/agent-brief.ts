import { actionPolicies, type ToolAction } from './tool-policy.ts'

/** An author's draft only. A recipient designates the intended reader, never a delivery grant. */
export type AgentBrief = {
  source: { creationId: string; batch: number }
  instructions: string
  forbidden: string
  restrictions: ToolAction[]
  questions: string[]
  schedule: 'pending' | 'manual'
  recipient?: { actor: string; epoch: number }
}

// An open-ended restriction cannot be safely interpreted as permission for another write.
export function restrictedActions(forbidden: string): ToolAction[] {
  if (!forbidden.trim()) return []
  const actions = (Object.keys(actionPolicies) as ToolAction[]).filter(
    (key) => actionPolicies[key].effect === 'write',
  )
  if (/(?:禁|不|勿|杜绝|拒绝)[^，。；,.!?;\n]{0,6}(?:查|读取|访问)/.test(forbidden))
    actions.push('stock.read', 'stock.receipt')
  return actions
}
export function retainedLimits(previous: string, forbidden: string, goal: string) {
  const phrases = goal.split(/[，。！？；,.!?;\n]/).flatMap((line) => {
    const start = line.search(
      /禁止|不许|不得|不准|不要|不允许|不能|不可|严禁|杜绝|拒绝|勿|不(?:自动|直接|擅自|代为|提交|创建|生成|下单|发货|出库|采购|撤销)/,
    )
    return start < 0 ? [] : [line.slice(start)]
  })
  return [
    ...new Set(
      [previous, forbidden, ...phrases]
        .flatMap((text) => text.split('\n'))
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ].join('\n')
}
export function isBrief(value: unknown): value is AgentBrief {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const current = value as AgentBrief
  const { source, instructions, forbidden, restrictions, schedule, recipient, questions } = current
  const id = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(value)
  const positive = (value: number) => Number.isSafeInteger(value) && value > 0
  return (
    Object.keys(current).every((key) =>
      ['source', 'instructions', 'forbidden', 'restrictions', 'schedule', 'recipient', 'questions'].includes(
        key,
      ),
    ) &&
    !!source &&
    Object.keys(source).length === 2 &&
    id(source.creationId) &&
    positive(source.batch) &&
    typeof instructions === 'string' &&
    instructions.length <= 2000 &&
    typeof forbidden === 'string' &&
    forbidden.length <= 1024 &&
    Array.isArray(restrictions) &&
    new Set(restrictions).size === restrictions.length &&
    restrictions.every((key) => typeof key === 'string' && Object.hasOwn(actionPolicies, key)) &&
    restrictedActions(forbidden).every((key) => restrictions.includes(key)) &&
    (schedule === 'manual' || schedule === 'pending') &&
    Array.isArray(questions) &&
    questions.length <= 12 &&
    new Set(questions).size === questions.length &&
    questions.every((q) => typeof q === 'string' && q.trim().length > 0 && q.length <= 300) &&
    (!('recipient' in current) ||
      (!!recipient &&
        Object.keys(recipient).length === 2 &&
        id(recipient.actor) &&
        positive(recipient.epoch)))
  )
}
