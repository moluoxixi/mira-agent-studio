import { AppError } from '@mira/runner/guards'
import { isLibrary } from '@mira/domain/knowledge'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { RunContext } from './context.ts'

export class MissingLookup extends AppError {
  constructor(internal: boolean, guidance: string) {
    super(
      internal
        ? '协作者未取得独立查询结果。请为协作者提供可检索的知识库，或允许其独立申请双方获准的只读工具。'
        : '本轮没有取得查询依据，未交付回答。' + guidance,
    )
  }
}

// MCP can return an empty JSON value as non-empty text. Zero and false are valid facts.
export function hasReadResult(text: string) {
  const value = text.trim()
  return !!value && !/^(?:null|\[\s*\]|\{\s*\}|"\s*")$/.test(value)
}

// Only count results attached to this execution route. A child, earlier turn,
// static attachment, missed retrieval or completed write is not a lookup.
export function lookupGate(ctx: RunContext) {
  const {
    program,
    resolved: { config, deps },
  } = ctx
  const tools = new Set(
    deps.bindings.flatMap(({ service, caps }) =>
      caps.filter((c) => c.kind === 'tool' && c.readOnly).map((c) => JSON.stringify([service.id, c.id])),
    ),
  )
  const library = deps.bindings.some((b) => isLibrary(b.service))
  const required = !!(config.requireLookup || ctx.exec.requireLookup)
  let satisfied = !required
  function ready() {
    if (!satisfied)
      satisfied = program.completed.some((step) => {
        if (step.kind === 'library') return step.result?.some((f) => f.origin && f.text.trim())
        return (
          step.kind === 'operation' &&
          tools.has(JSON.stringify([step.service, step.tool])) &&
          step.result?.some((f) => hasReadResult(f.text))
        )
      })
    return satisfied
  }
  function verify() {
    if (ready()) return
    const guidance = library
      ? tools.size
        ? '请调整知识库检索词，或使用已授权的只读 MCP 工具查询。'
        : '知识库没有命中可用原文，请调整问题中的关键词后重试。'
      : ctx.planning
        ? '请确认已授权的只读工具可用，并在问题中明确要查询的内容。'
        : '请选择只读 MCP 工具，填写本轮参数后重新发送。'
    throw new MissingLookup(!!ctx.exec.parent, guidance)
  }

  function beforeDelegation(operation: ChatRequest['operation']) {
    // Do not send a question to other Agents when an answer is already impossible.
    if (ready() || ctx.planning || library) return
    if (!operation || !tools.has(JSON.stringify([operation.service, operation.cap]))) verify()
  }
  function beforeGeneration() {
    if (ready()) return
    if (
      !ctx.planning ||
      !program.offers.some(
        (o) =>
          o.kind === 'library' || (o.kind === 'operation' && tools.has(JSON.stringify([o.service, o.tool]))),
      )
    )
      verify()
  }
  return { required, ready, verify, beforeDelegation, beforeGeneration }
}
