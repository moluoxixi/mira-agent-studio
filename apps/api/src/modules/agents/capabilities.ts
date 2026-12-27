import { routeFor, routeServer } from '@mira/domain/mcp-servers'
import { type Identity } from '../connections/public.ts'
import { beginEgress } from '../egress/public.ts'
import { beginExternal, endExternal } from '../billing/public.ts'
import { emitEvent } from '../logs/public.ts'
import { assertPolicyCurrent, searchLibrary, excerpt } from '../knowledge/public.ts'
import { operationHooks, type Offer, type Program } from '../operations/public.ts'
import { checkTool, businessRule, assertActive } from '../operation-policy/public.ts'
import type { Environment } from '@mira/contracts/execution'
import { isLibrary } from '@mira/domain/knowledge'
import type { ChatRequest } from '@mira/contracts/sessions'
import type { Space, Run } from '@mira/domain/types'
import type { ResourceFile } from '@mira/contracts/files'
import {
  AppError,
  allow,
  check,
  fingerprint,
  bindingStamp,
  text,
  required,
  type resolveConfig,
} from '../../domain/core.ts'
import { fetchContext, requiresPublicGrant, validateOperation } from '../mcp/public.ts'
import { permitTool } from '../../domain/staff-access.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

type Inputs = {
  store: Workspace
  team: Space
  actor: Identity
  program: Program
  profile: Environment
  run: Run
  deps: ReturnType<typeof resolveConfig>
  operation: ChatRequest['operation']
  mode: 'answer' | 'auto' | 'flow'
  delegatedTools?: Set<string>
  beforeWrite?: () => void
  trial: boolean
  signal: AbortSignal
  message: string
  phase?: (phase: 'knowledge' | 'tool' | 'resource') => void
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
  beforeWrite,
  signal,
  message,
  phase,
  step,
}: Inputs) {
  const fixed: { offer: Offer; args?: Record<string, unknown> }[] = []
  let write: (typeof fixed)[number] | undefined
  const employee = run.staffCase ? required(team.employees?.find((e) => e.id === run.user)) : undefined
  const counts = { K: 0, R: 0, T: 0 }
  const recheck = program.ctx.check
  for (const { service, caps, link } of deps.bindings) {
    const library = isLibrary(service)
    const outside =
      service.type === 'http' ||
      (service.index?.active ?? (service.type === 'ragflow' || service.type === 'external'))
    for (const cap of caps) {
      const action = cap.kind === 'tool'
      if (action && delegatedTools && !delegatedTools.has(JSON.stringify([service.id, cap.id]))) continue
      const route = routeFor(link, cap.id) && routeServer(team, link, cap.id)
      const name = route?.name || service.name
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
      } else if (mode !== 'answer' || profile.enforceAll) {
        allow(!outside || profile.allowExternal, '运行环境未开放已登记的外部连接')
        if (action)
          allow((mode === 'answer' || !trial) && profile.allowTools, '此环境未授权执行操作或仍在试跑')
      }
      const offer: Offer = {
        id: prefix + ++counts[prefix],
        description: cap.desc,
        repeatable: action && cap.readOnly === true,
        kind: action ? 'operation' : library ? 'library' : 'resource',
        service: service.id,
        tool: cap.id,
        binding: fingerprint([
          bindingStamp(team, service, cap.id, link),
          businessRule(team, op({}))?.revision,
        ]),
        label: name + (library ? '' : ' · ' + cap.name),
        help: action ? cap.schema : library ? { query: '检索关键词' } : {},
        approval:
          action &&
          requested &&
          (!!businessRule(team, op({})) || !!service.approval || service.type !== 'sample'),
        validate(args) {
          if (action) {
            validateOperation(cap, args)
            checkTool(program.ctx.team(), run.agentId, run.user, op(args), actor.user)
            if (employee) permitTool(employee, op(args))
            if (!cap.readOnly) beforeWrite?.()
          } else {
            check(
              Object.keys(args).every((k) => library && k === 'query'),
              '检索只能提交关键词',
            )
            if (args.query !== undefined) text(args.query, 600)
          }
        },
        async execute(s) {
          phase?.(library ? 'knowledge' : action ? 'tool' : 'resource')
          const start = Date.now()
          const endpoint = store.registry.get(team.id, service.source)
          const outbound =
            service.type === 'http' && requiresPublicGrant(service.source, endpoint)
              ? beginEgress(store, team, {
                  target: service.source,
                  owner: run.user,
                  actor,
                  agent: run.agentId,
                  kind: 'public',
                  run,
                  fields: [],
                  content: s.args,
                  service: service.id,
                  tool: cap.id,
                  step: s.id,
                  operation: action ? s.id : undefined,
                })
              : undefined
          const guard = () => {
            recheck()
            const fresh = program.ctx.team()
            assertActive(fresh, run.agentId, run.user, service, cap.id)
            if (route) {
              const active = routeServer(fresh, link, cap.id)
              allow(
                active?.enabled && active.accessRev === route.accessRev,
                'MCP 服务或工具授权已变更，请重新发起',
              )
            }
            outbound?.permit((grant) => {
              if (action)
                allow(
                  grant &&
                    grant.params.length > 0 &&
                    cap.readOnly &&
                    Object.entries(s.args).every(
                      ([k, v]) =>
                        grant.params.includes(k) &&
                        ((typeof v === 'number' && Number.isFinite(v)) ||
                          (typeof v === 'string' && /^[a-z0-9_.-]{1,80}$/i.test(v))),
                    ),
                  '统一密钥仅可查询管理员指定的公开编号',
                )
            })
            if (action) {
              checkTool(fresh, run.agentId, run.user, op(s.args), actor.user)
              assertPolicyCurrent(store, fresh, [run.user, actor.user], program.ctx.origins, {
                question: message,
                operation: true,
                libraries: deps.bindings.filter((b) => isLibrary(b.service)).map((b) => b.service.id),
              })
            }
          }
          const hooks = action
            ? operationHooks({ store, team, actor, service, cap, step: s, op: op(s.args), run }, guard)
            : undefined
          let call: string | undefined,
            ok = false,
            count = 0,
            sent = false
          try {
            guard()
            const hits = library
              ? await searchLibrary(
                  store,
                  team,
                  service,
                  actor,
                  [run.user, actor.user],
                  s.args.query ? text(s.args.query, 600) : message,
                  AbortSignal.any([signal, AbortSignal.timeout(20000)]),
                  false,
                  { run, check: guard, original: message, step: s.id },
                )
              : undefined
            guard()
            count = hits?.length || 0
            const found = await fetchContext(
              team.id,
              service,
              [cap],
              action ? op(s.args) : undefined,
              signal,
              guard,
              {
                ...hooks,
                routeName: route?.name,
                async beforeDispatch() {
                  guard()
                  if (outside && !library) {
                    call = beginExternal(store, team, run, { kind: 'mcp', service: service.id })
                    if (store.control) await store.control.flush()
                    guard()
                  }
                  await hooks?.beforeDispatch()
                  guard()
                },
                delivery: {
                  dispatch() {
                    sent = true
                    outbound?.delivery.dispatch()
                  },
                  confirmed() {
                    outbound?.delivery.confirmed()
                  },
                },
                endpoint,
                actor: {
                  ...actor,
                  approvedInput: manual ? hooks?.approvedInput : undefined,
                  invocation: {
                    run: run.id,
                    agent: run.agentId,
                    job: run.job,
                    service: service.id,
                    cap: cap.id,
                    operation: action ? s.id : undefined,
                  },
                },
                hits,
                operationId: action ? s.id : undefined,
              },
            )
            guard()
            ok = true
            step('MCP · ' + name, start)
            run.mcp.push(...(library ? [service.name] : found.map((item) => item.name)))
            return found
          } catch (e) {
            hooks?.failed()
            if (e instanceof AppError) throw e
            throw new AppError('MCP 服务未能返回有效资料，无法核实。请检查连接。', 502)
          } finally {
            outbound?.finish(call, sent && s.outcome === 'unavailable' ? 'unsent' : undefined)
            if (call)
              endExternal(store, team, run, call, {
                status: ok ? 'done' : signal.aborted ? 'cancelled' : 'error',
                units: sent ? 1 : 0,
              })
            if (!action || !s.outcome || s.outcome === 'unavailable')
              emitEvent(store, team.id, {
                kind: library ? 'knowledge' : 'mcp',
                source: 'capability',
                action: action ? 'operation' : library ? 'search' : 'resource',
                owner: run.user,
                actor: actor.user,
                caseId: run.staffCase,
                staff: run.staffCase ? run.user : undefined,
                agent: run.agentId,
                version: run.v || 0,
                service: service.id,
                tool: cap.id,
                library: library ? service.id : undefined,
                origin: outside ? 'external' : 'local',
                hits: library ? count : undefined,
                status: ok ? (library && !count ? 'miss' : 'done') : signal.aborted ? 'cancelled' : 'error',
                ms: Date.now() - start,
                job: run.job,
                run: run.id,
                trace: run.trace,
                step: s.id,
                call,
              })
          }
        },
      }
      if (requested) program.offers.push(offer)
      else if (beforeWrite && manual && !cap.readOnly) write = { offer, args: operation.args }
      else fixed.push({ offer, args: manual ? operation.args : undefined })
    }
  }
  // A manual write must wait for the required library hit. Preserve the
  // configured order for reads and never issue the write on an empty search.
  if (write) fixed.push(write)
  if (mode === 'auto')
    for (const [i, s] of deps.skills.entries()) {
      program.offers.push({
        id: 'S' + (i + 1),
        kind: 'skill',
        description: s.description,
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
