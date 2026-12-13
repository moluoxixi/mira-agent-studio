import type { Environment } from '../shared/execution.ts'
import { isLibrary } from '../shared/knowledge.ts'
import type { ChatRequest, Space, Run } from '../shared/types.ts'
import type { ResourceFile } from '../shared/web.ts'
import { AppError, allow, check, fingerprint, text, required, type resolveConfig } from './core.ts'
import { searchLibrary, excerpt } from './knowledge.ts'
import { fetchContext, validateOperation } from './mcp.ts'
import type { Offer, Program } from './program.ts'
import type { Identity } from './registry.ts'
import { permitTool } from './staff-policy.ts'
import type { Store } from './store.ts'

type Inputs = {
  store: Store
  team: Space
  actor: Identity
  program: Program
  profile: Environment
  run: Run
  deps: ReturnType<typeof resolveConfig>
  operation: ChatRequest['operation']
  mode: 'answer' | 'auto' | 'flow'
  delegatedTools?: Set<string>
  trial: boolean
  signal: AbortSignal
  message: string
  step: (name: string, at: number) => void
}
export function registerCapabilities({
  store,
  team,
  actor,
  program,
  profile,
  run,
  deps,
  operation,
  mode,
  trial,
  delegatedTools,
  signal,
  message,
  step,
}: Inputs) {
  const fixed: { offer: Offer; args?: Record<string, unknown> }[] = []
  const employee = run.staffCase ? required(team.employees?.find((e) => e.id === run.user)) : undefined
  const counts = { K: 0, R: 0, T: 0 }
  const recheck = program.ctx.check
  for (const { service, caps } of deps.bindings) {
    const library = isLibrary(service)
    const outside = service.type === 'http' || (service.index?.active ?? service.type === 'ragflow')
    for (const cap of caps) {
      const action = cap.kind === 'tool'
      if (action && delegatedTools && !delegatedTools.has(JSON.stringify([service.id, cap.id]))) continue
      const prefix = library ? 'K' : action ? 'T' : 'R'
      const manual = action && operation?.service === service.id && operation.cap === cap.id
      const requested = action ? !manual : mode === 'auto'
      const op = (args: Record<string, unknown>) => ({ service: service.id, cap: cap.id, args })
      if (requested) {
        if (mode === 'answer' || (outside && !profile.allowExternal)) continue
        if (action && (trial || !profile.allowTools || operation)) continue
        if (
          action &&
          employee &&
          (employee.status !== 'active' ||
            !employee.tools.some((t) => t.service === service.id && t.cap === cap.id))
        )
          continue
      } else if (mode !== 'answer') {
        allow(!outside || profile.allowExternal, '运行环境未开放已登记的外部连接')
        if (action) allow(!trial && profile.allowTools, '此环境未授权执行操作或仍在试跑')
      }
      const offer: Offer = {
        id: prefix + ++counts[prefix],
        kind: action ? 'operation' : library ? 'library' : 'resource',
        binding: fingerprint([service.id, service.at, cap.id, service.policy, service.index]),
        label: service.name + (library ? '' : ' · ' + cap.name),
        help: action ? cap.schema : library ? { query: '检索关键词' } : {},
        approval: action && requested && (!!service.approval || service.type !== 'sample'),
        validate(args) {
          if (action) {
            validateOperation(cap, args)
            if (employee) permitTool(employee, op(args))
          } else {
            check(
              Object.keys(args).every((k) => library && k === 'query'),
              '检索只能提交关键词',
            )
            if (args.query !== undefined) text(args.query, 600)
          }
        },
        async execute(s) {
          const start = Date.now()
          try {
            const endpoint = store.registry.get(team.id, service.source)
            const hits = library
              ? await searchLibrary(
                  store,
                  team,
                  service,
                  actor,
                  [run.user, actor.user],
                  s.args.query ? text(s.args.query, 600) : message,
                  AbortSignal.any([signal, AbortSignal.timeout(20000)]),
                )
              : undefined
            recheck()
            const found = await fetchContext(
              team.id,
              service,
              [cap],
              action ? op(s.args) : undefined,
              signal,
              recheck,
              {
                endpoint,
                actor,
                hits,
                operationId: action ? s.id : undefined,
              },
            )
            step('MCP · ' + service.name, start)
            run.mcp.push(...(library ? [service.name] : found.map((item) => item.name)))
            return found
          } catch (e) {
            if (e instanceof AppError) throw e
            throw new AppError('MCP 服务未能返回有效资料，无法核实。请检查连接。', 502)
          }
        },
      }
      if (requested) program.offers.push(offer)
      else fixed.push({ offer, args: manual ? operation.args : undefined })
    }
  }
  if (mode === 'auto')
    for (const [i, s] of deps.skills.entries()) {
      program.offers.push({
        id: 'S' + (i + 1),
        kind: 'skill',
        binding: fingerprint([s.id, s.v]),
        label: '技能 · ' + s.name + ' v' + s.v,
        validate: (args) => check(Object.keys(args).length === 0, '技能不接收参数'),
        execute: async () => [
          { name: s.name + ' v' + s.v, text: s.content },
          ...(s.files || []).map((f) => excerpt(f, 1000, message)),
        ],
      })
    }
  if (mode !== 'answer' && !trial && program.ctx.task) {
    program.offers.push({
      id: 'Q1',
      kind: 'input',
      binding: 'question',
      label: '请用户补充信息',
      help: { question: '缺少的具体信息' },
      validate: (args) => {
        text(args.question, 240)
      },
      execute: async () => [{ name: '用户补充', text: text(program.progress.feedback?.at(-1), 1600) }],
    })
    if (!program.ctx.parent) {
      if (employee)
        program.offers.push({
          id: 'M1',
          kind: 'memory',
          binding: 'memory',
          label: '提出经验建议，等待人工确认',
          help: { text: '可复用的办事经验' },
          validate: (args) => {
            text(args.text, 500)
          },
          execute: async (s) => {
            program.progress.memory = text(s.args.text, 500)
            return [{ name: '待人工确认的建议', text: program.progress.memory }]
          },
        })
      program.offers.push({
        id: 'F1',
        kind: 'file',
        binding: 'document',
        label: '生成内部文稿',
        help: { name: '文件名.md 或 .txt', text: '正文' },
        validate(args) {
          check(/^[^/\\:\0\r\n]{1,96}\.(md|txt)$/i.test(text(args.name, 100)), '文稿仅支持 Markdown 和纯文本')
          text(args.text, 10000)
        },
        execute: async (s) => [{ name: text(s.args.name, 100), text: text(s.args.text, 10000) }],
      })
    }
  }
  return async (refs: ResourceFile[], evidence: ResourceFile[]) => {
    for (const { offer, args } of fixed) {
      const result = await program.fixed(offer, args)
      refs.push(...result)
      if (offer.kind === 'library') evidence.push(...result.filter((f) => f.origin))
    }
  }
}
