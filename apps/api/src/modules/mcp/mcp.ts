import { businessSchema, callBusiness } from './business-tool.ts'
import type { ApiBinding } from '@mira/contracts/authoring'
import { Ajv, type ValidateFunction } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ResultSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { Capability, Service, Source } from '@mira/contracts/mcp'
import type { ChatRequest } from '@mira/contracts/sessions'
import { authorization, type Identity } from '../connections/public.ts'
import type { Endpoint } from '@mira/domain/web'
import type { Excerpt } from '@mira/contracts/knowledge'
import type { ResourceFile } from '@mira/contracts/files'
import { library } from '../knowledge/public.ts'
import {
  AppError,
  allow,
  check,
  fingerprint,
  required,
  text,
  uid,
  digest,
  definition,
} from '../../domain/core.ts'

const handbook = {
  uri: 'mira://manual/handover',
  name: '门店交接规范 v1.2',
  description: '示例规范，包含交接记录四项必填信息',
  mimeType: 'text/plain',
}
const sampleTool = {
  name: 'lookup_product',
  description: '查询示例商品的名称与陈列分区，可用编码 A01、A02',
  inputSchema: {
    type: 'object' as const,
    properties: { code: { type: 'string', description: '示例商品编码，如 A01' } },
    required: ['code'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true },
}
const catalog: Record<string, { name: string; zone: string }> = {
  A01: { name: '纯牛奶', zone: '乳品区' },
  A02: { name: '抽纸', zone: '个人护理区' },
}
export const sources: Source[] = [
  {
    id: 'handbook',
    name: '门店交接规范',
    type: 'sample',
    description: '提供一份只读的交接清单，可用于检查交接信息是否完整。',
  },
  {
    id: 'product',
    name: '商品资料查询',
    type: 'sample',
    description: '按编码查询示例商品的名称与陈列分区。',
  },
]
type Remote = {
  target?: string
  name: string
  description: string
  url: string
  tokenEnv?: string
  teams: string[]
}
const remotes = new Map<string, Remote>()
for (const r of JSON.parse(process.env.MIRA_MCP || '[]') as Remote[]) {
  const u = new URL(r.url)
  check(
    u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && Array.isArray(r.teams),
    '远程 MCP 需要指定团队和不含凭据的 HTTPS 地址',
  )
  check(!(r.target && r.tokenEnv), '个人授权与固定凭据不可混用')
  const id = 'http-' + fingerprint({ name: r.name, url: r.url }).slice(0, 20)
  remotes.set(id, r)
  sources.push({ id, name: text(r.name, 48), description: text(r.description || '', 160, 0), type: 'http' })
}
export const teamSources = (team: string, other: Source[] = []) => [
  ...sources.filter((s) => s.type === 'sample' || remotes.get(s.id)?.teams.includes(team)),
  ...other,
]
export function publicPresets(team: string) {
  return teamSources(team).filter((s) => s.type === 'http' && requiresPublicGrant(s.id))
}
export function requiresPublicGrant(id: string, endpoint?: Endpoint) {
  return !(endpoint || remotes.get(id))?.target
}
function resourceCap(r: { uri: string; name: string; description?: string }): Capability {
  return {
    id: 'r-' + fingerprint([r.uri, r.name]),
    kind: 'resource',
    name: r.name,
    desc: r.description || '',
  }
}
function toolCap(
  t:
    | typeof sampleTool
    | {
        name: string
        description?: string
        inputSchema: Record<string, unknown>
        annotations?: { readOnlyHint?: boolean }
      },
): Capability {
  return {
    id: 't-' + fingerprint(t.name),
    kind: 'tool',
    ...(t.annotations?.readOnlyHint === true ? { readOnly: true } : {}),
    name: t.name,
    desc: t.description || '',
    schema: t.inputSchema,
  }
}
// Only compile schemas returned by the registered service for the granted capability.
const validators = new Map<string, ValidateFunction>()
export function validateOperation(cap: Capability, input: unknown) {
  check(cap.kind === 'tool' && cap.schema, '该操作缺少参数定义，请重新发现后授权')
  check(
    input && typeof input === 'object' && !Array.isArray(input) && JSON.stringify(input).length <= 12000,
    '请确认操作参数，最长 12000 字',
  )
  const key = fingerprint(cap.schema)
  let validate = validators.get(key)
  try {
    if (!validate) {
      const Engine = String(cap.schema.$schema || '').includes('draft-07') ? Ajv : Ajv2020
      const engine = new Engine({
        strict: false,
        validateFormats: false,
        ownProperties: true,
        addUsedSchema: false,
      })
      validate = engine.compile(cap.schema)
      check(!('$async' in validate), '不支持异步参数定义')
      if (validators.size >= 100) validators.delete(validators.keys().next().value!)
      validators.set(key, validate)
    }
  } catch {
    check(false, '无法校验操作定义，请管理员检查 MCP 参数格式')
  }
  check(validate(input), 'MCP 操作参数与授权定义不匹配，请检查必填项和格式')
}
export function newService(source: Source, capabilities: Capability[]): Service {
  return {
    id: uid(),
    source: source.id,
    name: source.name,
    description: source.description,
    enabled: true,
    type: source.type,
    capabilities: capabilities.map((c) => ({ ...c, definition: definition(c) })),
    allowed: [],
    at: Date.now(),
  }
}
export function sampleServices() {
  return sources.slice(0, 2).map((src, i) => {
    const s = newService(src, i === 0 ? [resourceCap(handbook)] : [toolCap(sampleTool)])
    s.allowed = s.capabilities.map((c) => c.id)
    return s
  })
}

function documentResource(s: Source) {
  return { uri: 'mira://team/' + s.id, name: s.name, description: s.description, mimeType: 'text/plain' }
}
export function documentService(name: string, description: string, content: string) {
  const source: Source = { id: uid(), name, description, type: 'document' }
  const service = newService(source, [resourceCap(documentResource(source))])
  service.document = { text: content, version: 1 }
  service.allowed = [service.capabilities[0].id]
  return service
}

type BusinessCall = {
  binding: ApiBinding
  endpoint: Endpoint
  headers: Record<string, string>
  signal: AbortSignal
  recheck: () => void
  operationId?: string
}
async function localTransport(source: Source, document?: Service['document'], business?: BusinessCall) {
  const kind = source.id
  const docs = kind === 'handbook' || source.type === 'document'
  const server = new Server(
    { name: kind, version: '1.0.0' },
    { capabilities: docs ? { resources: {} } : { tools: {} } },
  )
  if (docs) {
    const resource = document ? documentResource(source) : handbook
    const content = document
      ? '《' + source.name + ' v' + document.version + '》\n' + document.text
      : '《门店交接规范 v1.2》（示例制度）：交接任务必须写明负责人、时间、任务、复核人。缺失项目列为待确认，禁止自行推断。'
    server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [resource] }))
    server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => {
      check(params.uri === resource.uri)
      return { contents: [{ uri: resource.uri, mimeType: 'text/plain', text: content }] }
    })
  } else if (business) {
    const { binding, headers, endpoint, signal, recheck, operationId } = business
    const { spec } = binding
    const tool = {
      name: spec.name,
      description: spec.description,
      inputSchema: businessSchema(binding),
      annotations: { readOnlyHint: spec.method === 'GET' },
    }
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [tool] }))
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      check(params.name === spec.name && params.arguments, '缺少已验证的调用参数')
      validateOperation(toolCap(tool), params.arguments)
      return callBusiness(binding, endpoint, headers, params.arguments, operationId, signal, recheck)
    })
  } else {
    server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [sampleTool] }))
    server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
      check(params.name === sampleTool.name)
      const code = text(params.arguments?.code, 20).toUpperCase()
      const item = Object.hasOwn(catalog, code) ? catalog[code] : undefined
      const product = item ? item.name + ' · ' + item.zone : '无此商品'
      const result = item ? '商品名称=' + item.name + '，陈列分区=' + item.zone : product
      return {
        structuredContent: { code, product },
        content: [{ type: 'text' as const, text: '数据来源=示例商品库，商品编号=' + code + '，' + result }],
      }
    })
  }
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  return a
}

async function withSource<T>(
  source: Source,
  signal: AbortSignal,
  work: (client: Client, entries: Map<string, { cap: Capability; uri?: string }>) => Promise<T>,
  document?: Service['document'],
  options?: {
    endpoint?: Endpoint
    actor?: Identity
    binding?: ApiBinding
    operationId?: string
    skills?: boolean
    discovery?: boolean
    recheck?: () => void
  },
) {
  const client = new Client(
    { name: 'mira-studio', version: '1.0.0' },
    {
      capabilities:
        options?.skills || options?.discovery ? { extensions: { 'io.modelcontextprotocol/skills': {} } } : {},
    },
  )
  try {
    const preset = remotes.get(source.id)
    const remote = options?.endpoint || preset
    const token = options?.endpoint?.key || (preset?.tokenEnv ? process.env[preset.tokenEnv] : undefined)
    check(!preset?.tokenEnv || token, 'MCP 服务器令牌未配置')
    if (remote) allow(source.id === options?.endpoint?.id || !!preset)
    if (source.type === 'http') check(remote, '远程服务未登记')
    const headers = remote
      ? await authorization(
          {
            key: token,
            target: remote.target,
            url: remote.url,
            team: options?.endpoint?.team,
            kind: options?.endpoint?.kind,
            viaContextForge: options?.endpoint?.viaContextForge,
          },
          options?.actor,
          signal,
        )
      : {}
    options?.recheck?.()
    const endpoint = options?.endpoint
    check((endpoint?.kind === 'business') === !!options?.binding, '业务接口只能通过已核对的工具定义调用')
    const t =
      options?.binding && endpoint
        ? await localTransport(source, undefined, {
            binding: options.binding,
            endpoint,
            headers,
            signal,
            recheck: required(options.recheck),
            operationId: options.operationId,
          })
        : remote
          ? new StreamableHTTPClientTransport(new URL(remote.url), {
              requestInit: { headers },
              fetch: (input, init) =>
                fetch(input, {
                  ...init,
                  redirect: 'error',
                  signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]),
                }),
            })
          : await localTransport(source, document)
    signal.throwIfAborted()
    await client.connect(t, { signal, timeout: 10000 })
    const capabilities = client.getServerCapabilities()
    const entries = new Map<string, { cap: Capability; uri?: string }>()
    if (options?.skills) return await work(client, entries)
    for (const kind of ['resources', 'tools'] as const) {
      if (!capabilities?.[kind]) continue
      let cursor: string | undefined
      let pages = 0
      do {
        check(++pages <= 10, 'MCP 项目过多，请缩小授权范围')
        if (kind === 'resources') {
          const page = await client.listResources({ cursor }, { signal })
          for (const r of page.resources) {
            const cap = resourceCap(r)
            entries.set(cap.id, { cap, uri: r.uri })
          }
          cursor = page.nextCursor
        } else {
          const page = await client.listTools({ cursor }, { signal })
          for (const t of page.tools) {
            const cap = toolCap(t)
            check(!entries.has(cap.id), '发现多个同名工具，请服务提供方确认唯一标识')
            cap.definition = definition(cap)
            entries.set(cap.id, { cap })
          }
          cursor = page.nextCursor
        }
      } while (cursor)
    }
    check(entries.size <= 100, '当前仅支持 100 项以内的服务')
    return await work(client, entries)
  } finally {
    await client.close().catch(() => {})
  }
}

export async function discover(team: string, id: string, endpoint?: Endpoint, actor?: Identity) {
  if (endpoint)
    allow(endpoint.team === team && endpoint.id === id && ['mcp', 'ragflow'].includes(endpoint.kind))
  if (endpoint?.kind === 'ragflow') check(!endpoint.allowIndexing, '请通过知识库管理专用索引')
  if (endpoint?.kind === 'ragflow') return library(endpoint.name, endpoint.description, endpoint)
  const source = endpoint
    ? { id: endpoint.id, name: endpoint.name, description: endpoint.description, type: 'http' as const }
    : required(
        teamSources(team).find((s) => s.id === id),
        '找不到管理员登记的服务',
      )
  return withSource(
    source,
    AbortSignal.timeout(15000),
    async (client, entries) => {
      const caps = Array.from(entries.values(), (i) => i.cap)
      const skills =
        source.type === 'http' &&
        !!client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/skills']
      check(caps.length > 0 || skills, '该服务没有可选的资料、操作或 Skill')
      const service = newService(source, caps)
      if (skills) service.offersSkills = true
      return service
    },
    undefined,
    { endpoint, actor, discovery: true },
  )
}

export async function fetchContext(
  team: string,
  service: Service,
  caps: Capability[],
  operation: ChatRequest['operation'],
  signal: AbortSignal,
  recheck: () => void,
  options?: {
    endpoint?: Endpoint
    actor?: Identity
    routeName?: string
    hits?: Excerpt[]
    operationId?: string
    beforeDispatch?: () => Promise<void>
    onResponse?: (response: import('../operations/public.ts').ToolResponse) => string | undefined
    delivery?: import('../connections/public.ts').Delivery
  },
) {
  if (options?.endpoint) allow(options.endpoint.id === service.source && options.endpoint.team === team)
  if (service.type === 'knowledge' || service.type === 'ragflow' || service.type === 'external') {
    const hits = required(options?.hits, '知识检索未完成')
    allow(caps.length === 1 && service.allowed.includes(caps[0].id))
    const s: Source = {
      id: service.source,
      name: service.name,
      type: 'document',
      description: service.description,
    }
    const content = hits.length
      ? hits.map((h) => '《' + h.name + '》\n' + h.text).join('\n')
      : '未找到与问题匹配的资料。请说明未查到依据。'
    const doc = { text: content, version: service.documents?.reduce((n, d) => Math.max(n, d.v), 1) || 1 }
    return withSource(
      s,
      signal,
      async (client, entries) => {
        recheck()
        const uri = required([...entries.values()][0]?.uri)
        const response = await client.readResource({ uri }, { signal })
        const body = response.contents.map((c) => ('text' in c ? c.text : '')).join('\n')
        check(body.includes(content), '知识检索内容不完整')
        return hits.length
          ? hits.map((h) => ({ name: service.name + ' / ' + h.name, text: h.text, origin: h.origin }))
          : [{ name: service.name + ' / 未命中', text: content }]
      },
      doc,
    )
  }
  const source =
    service.document || options?.endpoint
      ? { ...service, id: service.source }
      : required(
          teamSources(team).find((s) => s.id === service.source),
          '无法访问该 MCP 服务，请管理员检查配置',
        )
  const guard = AbortSignal.any([signal, AbortSignal.timeout(20000)])
  return withSource(
    source,
    guard,
    async (client, entries) => {
      const result: { name: string; text: string }[] = []
      for (const cap of caps) {
        if (cap.kind === 'tool' && (operation?.service !== service.id || operation.cap !== cap.id)) continue
        const endpoint =
          entries.get(cap.id) || (cap.kind === 'tool' ? entries.get('t-' + fingerprint(cap.name)) : undefined)
        allow(
          endpoint && definition(endpoint.cap) === definition(cap) && service.allowed.includes(cap.id),
          'MCP 能力发生变化，请管理员重新授权',
        )
        recheck()
        let data: string
        if (endpoint.uri) {
          await options?.beforeDispatch?.()
          guard.throwIfAborted()
          recheck()
          options?.delivery?.dispatch()
          const response = await client.readResource({ uri: endpoint.uri }, { signal: guard })
          options?.delivery?.confirmed()
          data = response.contents.map((c) => ('text' in c ? c.text : '')).join('\n')
        } else {
          check(operation, '请确认操作参数')
          validateOperation(cap, operation.args)
          guard.throwIfAborted()
          await options?.beforeDispatch?.()
          guard.throwIfAborted()
          recheck()
          options?.delivery?.dispatch()
          const response = await client.callTool(
            {
              name: cap.name,
              arguments: operation.args,
              ...(options?.operationId ? { _meta: { 'mira.local/operationId': options.operationId } } : {}),
            },
            undefined,
            {
              signal: guard,
            },
          )
          options?.delivery?.confirmed()
          recheck()
          const projected = options?.onResponse?.(response)
          check(!response.isError, 'MCP 操作失败，请核对参数')
          data =
            projected ??
            (response.content as { type: string; text?: string }[])
              .filter((c) => c.type === 'text')
              .map((c) => c.text)
              .join('\n')
        }
        check(data.trim().length > 0 && data.length <= 12000, 'MCP 返回的文字为空或超长，请调整数据源')
        result.push({
          name: service.document
            ? service.name + ' v' + service.document.version
            : (options?.routeName || service.name) + ' / ' + cap.name,
          text: data,
        })
      }
      return result
    },
    service.document,
    { ...options, recheck, binding: service.api },
  )
}

// Text-only subset of the MCP Skills extension. Nothing from a skill is run.
export async function remoteSkills(source: Source, actor: Identity, endpoint?: Endpoint, uri?: string) {
  allow(
    source.type === 'http' &&
      (!endpoint || (endpoint.id === source.id && endpoint.team === actor.team && endpoint.kind === 'mcp')),
  )
  const signal = AbortSignal.timeout(20000)
  return withSource(
    source,
    signal,
    async (client) => {
      check(
        client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/skills'],
        '此 MCP 服务没有声明 Skills 扩展',
      )
      const found: any[] = []
      let cursor: string | undefined
      for (let i = 0; i < 10; i++) {
        const page: any = await client.request({ method: 'skills/list', params: { cursor } }, ResultSchema, {
          signal,
        })
        check(Array.isArray(page.skills) && page.resultType === 'complete', 'Skill 列表格式不正确')
        found.push(...page.skills)
        check(found.length <= 100, '远端 Skill 超过 100 项，请缩小范围')
        cursor = page.nextCursor
        if (!cursor) break
      }
      check(!cursor && new Set(found.map((s) => s.uri)).size === found.length, 'Skill 列表过长或有重复条目')
      if (!uri)
        return {
          list: found.map((s) => ({
            uri: text(s.uri, 512),
            slug: text(s.frontmatter?.name, 64),
            description: text(s.frontmatter?.description, 1024),
          })),
        }
      const entry = required(
        found.find((e) => e.uri === uri),
        'Skill 未在授权来源中找到',
      )
      check(
        Array.isArray(entry.resources) &&
          entry.resources.length <= 24 &&
          new Set(entry.resources.map((f: any) => f.uri)).size === entry.resources.length,
        '仅支持带文件摘要清单的静态 Skill',
      )
      const files: ResourceFile[] = []
      let markdown = ''
      let total = 0
      for (const f of entry.resources) {
        const path = text(f.uri, 512)
        let name = 'SKILL.md'
        if (path !== uri) {
          try {
            name = decodeURIComponent(path.slice(uri.lastIndexOf('/') + 1))
          } catch {
            throw new AppError('Skill 支持文件名格式不正确')
          }
        }
        check(name !== 'SKILL.md' || path === uri, '清单文件位置异常')
        if (
          name !== 'SKILL.md' &&
          (!path.startsWith(uri.slice(0, uri.lastIndexOf('/') + 1)) ||
            !/^(references|assets)\/[\p{L}\p{N}\p{M}_ .-]+\.(txt|csv|md)$/iu.test(name) ||
            name.includes('..'))
        )
          continue
        check(
          Number.isSafeInteger(f.size) && f.size <= 64000 && f.size >= 0 && total + f.size <= 80000,
          'Skill 支持文件过大',
        )
        total += f.size
        const res = await client.readResource({ uri: path }, { signal })
        const data = res.contents[0]
        check(
          res.contents.length === 1 &&
            data &&
            data.uri === path &&
            'text' in data &&
            typeof data.text === 'string',
          '仅支持文字版 Skill',
        )
        check(
          Buffer.byteLength(data.text) === f.size && 'sha256:' + digest(data.text) === f.digest,
          'Skill 文件与清单摘要不一致',
        )
        if (path === uri) markdown = data.text
        else files.push({ name, text: data.text })
      }
      check(markdown, '清单未包含 SKILL.md')
      return { markdown, files }
    },
    undefined,
    { endpoint, actor, skills: true },
  )
}
