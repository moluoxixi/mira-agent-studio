import type { AgentConfig } from '@mira/contracts/agents'
import type { Model } from '@mira/contracts/models'
import type { SkillVersion } from '@mira/contracts/skills'
import type { Capability } from '@mira/contracts/mcp'

// A planning estimate, not a tokenizer. Keep the exact local model check at
// dispatch. Reserve room for the user's question, framing and the model reply.
export function estimatedTokens(text: string) {
  let units = 0
  for (const c of text) units += c.charCodeAt(0) < 128 ? 1 : 3
  return Math.ceil(units / 3)
}
type Material = Pick<SkillVersion, 'content' | 'files' | 'description' | 'deferred'>
export function skillTokens(s: Material) {
  if (s.deferred) return s.deferred.inputTokens
  const files = s.files || []
  return (
    estimatedTokens(s.content) +
    20 +
    files.reduce((n, f) => n + estimatedTokens(f.text.slice(0, Math.floor(2000 / files.length))) + 18, 0)
  )
}
export function inputCapacity(config: AgentConfig, model: Model, skills: Material[], tools: Capability[]) {
  const planned = config.execution === 'auto' || config.execution === 'flow'
  const maximum = Math.min(model.context, model.provider === 'local' ? 8192 : Number.MAX_SAFE_INTEGER)
  const reserve = Math.min(1536, Math.floor(maximum / 4)) + Math.min(750, Math.floor(maximum / 5))
  const available = Math.max(0, maximum - reserve)
  const costs = skills.map(skillTokens)
  const definitions = planned ? tools.map((t) => estimatedTokens(JSON.stringify(t.schema || {}))) : []
  const schemaTotal = definitions.reduce((n, x) => n + x, 0)
  const catalogue = planned
    ? tools.reduce((n, t) => n + estimatedTokens(t.name) + 26, 0) +
      Math.min(schemaTotal, Math.max(1450, ...definitions))
    : 0
  const method =
    config.execution === 'auto'
      ? Math.max(0, ...costs) +
        skills.reduce((n, s) => n + estimatedTokens(s.description.slice(0, 120)) + 18, 0)
      : costs.reduce((n, x) => n + x, 0)
  const estimated = estimatedTokens(config.prompt) + method + catalogue + (planned ? 350 : 145)
  const issue =
    estimated > available
      ? 'Soul、Skill 和工具定义预计需要 ' +
        estimated +
        ' 个词元，可用约 ' +
        available +
        ' 个。请精简固定材料、减少绑定，或改用更大上下文的模型。'
      : ''
  return { estimated, available, reserve, issue }
}
