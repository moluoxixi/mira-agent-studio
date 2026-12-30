import { isBrief, retainedLimits, restrictedActions, type AgentBrief } from '@mira/contracts/agent-brief'
import {
  isCreationSupport,
  isMcpSuggestion,
  mcpMaterialWarning,
  type CreationSupport,
} from '@mira/contracts/creation'
import type { CreationDraft, CreationField, CreationKind } from '@mira/contracts/creation'
import {
  Failure,
  amount,
  asObject,
  choice,
  digest,
  hash,
  id,
  ids,
  parseObject,
  shape,
  string,
  text,
  type Json,
} from '../core/public.ts'
import { plain } from '../content/public.ts'
import type { Db03Agents } from '../release/public.ts'
import { pinSkill, skillInstruction, type SkillState } from './skill.ts'

export type Base = ReturnType<Db03Agents['creationDraft']>
export type State = SkillState & {
  kind: CreationKind
  goal: string
  forbidden: string
  focus?: 'instructions'
  draft?: CreationDraft
  base?: Record<CreationField, string>
  confirmed: CreationField[]
  rejected: CreationField[]
  mcpAccepted?: boolean
  model?: { modelId: string; modelVersion: number; grant: number; processor: string; expiresMs: number }
}
export function goal(input: Json, kind?: CreationKind) {
  const value = {
    goal: plain(text(input, 'goal', 4096), 4096),
    forbidden: plain(string(input, 'forbidden'), 1024),
  }
  if (kind === 'mcp' && mcpMaterialWarning(value.goal + '\n' + value.forbidden)) throw Failure.invalid()
  return value
}
export function initial(input: Json): State {
  const kind = choice(input, 'kind', 'agent', 'skill', 'mcp')
  const state: State = { kind, ...goal(input, kind), confirmed: [], rejected: [] }
  const common = ['requestId', 'creationId', 'kind', 'goal', 'forbidden']
  if (kind === 'agent') {
    state.forbidden = plain(retainedLimits('', state.forbidden, state.goal), 1024)
    shape(input, ...common, 'draft')
    const draft = asObject(input.draft)
    shape(draft, 'agentId', 'draftId', 'revision')
    state.draft = {
      agentId: id(draft, 'agentId'),
      draftId: id(draft, 'draftId'),
      revision: amount(draft, 'revision'),
    }
  } else if (kind === 'skill' && 'skillDraft' in input) {
    shape(input, ...common, 'skillDraft')
    state.skillDraft = pinSkill(input)
  } else shape(input, ...common)
  return state
}
export function stamp(base: Base) {
  return {
    title: hash(base.title),
    instructions: hash(isBrief(base.config.brief) ? base.config.brief.instructions : ''),
    prompt: base.config.soul ? digest(base.config.soul) : hash(String(base.config.prompt ?? '')),
  }
}
export function prompt(state: State) {
  // This is the entire outbound payload. Never add a draft, prior answer or other session fields.
  if (state.kind === 'mcp')
    return (
      '只返回 JSON。按目标为一个 MCP 工具建议 serviceId（2-48 位小写字母、数字、下划线或连字符，避开 stock 和 procurement）和 name（2-56 位小写字母、数字或下划线），均以字母开头。逐字沿用目标中的 method（GET 或 POST）、path（相对路径）、parameters（全部输入名，按原顺序）、fields（所需返回字段名），后两项为非空字符串数组。缺少依据或违反禁止操作时只返回含 requirement 字符串的 JSON 对象，说明待补信息。禁止编造接口、调用工具或返回其他字段。\n' +
      JSON.stringify(goal(state, state.kind))
    )
  return (
    (state.skillDraft
      ? skillInstruction
      : state.focus
        ? '只返回含 instructions（交付说明）字符串的 JSON 对象。遵守禁止操作，不执行任务、不发送。\n'
        : '仅返回 JSON，title 助手名称、prompt 职责和 instructions 交付说明均为字符串。未明确范围、时间、时区和口径放入 questions 字符串数组。可选 samples [{question,contains}]、resources [{kind:skill|tool|soul|agent|knowledge,query,reason}] 与未确认的 requirements。纯文本不推荐工具。禁止执行、发送、调度或提供资源编号。\n') +
    JSON.stringify({ goal: state.goal, forbidden: state.forbidden })
  )
}
export function mcpSuggestion(answer: string, state: State) {
  const value = parseObject(answer)
  if (!isMcpSuggestion(value, state.goal)) throw Failure.invalid()
  if ('requirement' in value) plain(value.requirement, 500)
  return value
}
export const fields = ['title', 'prompt', 'instructions'] as const
export function suggestions(answer: string, state: State, base: Base) {
  const data = parseObject(answer)
  const { title, prompt, instructions, ...support } = data
  if (
    !isCreationSupport(support) ||
    !fields.some((field) => field in data) ||
    (state.focus && !(state.focus in data))
  )
    throw Failure.invalid()
  plain(JSON.stringify(support), 65536)
  for (const value of support.questions ?? []) plain(value, 300)
  for (const sample of support.samples ?? []) {
    plain(sample.question, 5000)
    plain(sample.contains, 500)
  }
  for (const resource of support.resources ?? []) {
    plain(resource.query, 200)
    plain(resource.reason, 300)
  }
  const result: Partial<Record<CreationField, string>> = {}
  const existing = {
    title: base.title,
    prompt: base.config.prompt,
    instructions: isBrief(base.config.brief) ? base.config.brief.instructions : '',
  }
  for (const field of fields) {
    if (!(field in data)) continue
    const limit = field === 'title' ? 100 : field === 'instructions' ? 2000 : 6000
    const value = plain(text({ title, prompt, instructions }, field, limit), limit)
    if (
      state.rejected.includes(field) ||
      (state.focus ? field !== state.focus : state.confirmed.includes(field))
    )
      continue
    if (field === 'prompt' && 'soul' in base.config) continue
    if (existing[field] !== value) result[field] = value
  }
  return { values: result, support: state.focus ? {} : support }
}
export function updateBrief(
  base: Base,
  state: State,
  support: CreationSupport,
  source: AgentBrief['source'],
  instructions?: string,
) {
  const before = isBrief(base.config.brief) ? base.config.brief : undefined
  const forbidden = plain(retainedLimits(before?.forbidden ?? '', state.forbidden, state.goal), 1024)
  const same = before?.source.creationId === source.creationId && before.source.batch === source.batch
  const questions = [...new Set([...(before?.questions ?? []), ...(same ? [] : (support.questions ?? []))])]
  const brief: AgentBrief = {
    source,
    forbidden,
    restrictions: [...new Set([...(before?.restrictions ?? []), ...restrictedActions(forbidden)])],
    instructions: instructions ?? before?.instructions ?? '',
    schedule:
      before?.schedule ?? (/每天|每日|每周|每月|定时|按时|周期/.test(state.goal) ? 'pending' : 'manual'),
    questions,
    ...(before?.recipient && { recipient: before.recipient }),
  }
  base.config.brief = brief
}
export function decision(input: Json, values: Partial<Record<CreationField, string>>) {
  const choose = (key: string) => ids(input, key, 3).map((field) => choice({ field }, 'field', ...fields))
  const accepted = choose('accepted'),
    rejected = choose('rejected')
  if (accepted.length + rejected.length === 0 || accepted.some((field) => rejected.includes(field)))
    throw Failure.invalid()
  if ([...accepted, ...rejected].some((field) => !values[field])) throw Failure.invalid()
  return { accepted, rejected }
}
