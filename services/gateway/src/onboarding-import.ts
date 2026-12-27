import { parseDocument } from 'yaml'
import { z } from 'zod'
import {
  materialWarning,
  type ImportMaterial,
  type ToolEvidence,
  type ImportedOperation,
  type ToolImport,
  type VerifyTools,
} from '@mira/contracts/mcp'
import { Denied, ensure, id, sha } from '../../shared/src/authority.ts'
import type { Journal } from './journal.ts'
import { definition, approvalReader, type Proposal } from './onboarding-tools.ts'
import { fieldName, operationPath, routeHash, serviceName, type Source } from './onboarding-source.ts'
import { publishedResource, sourceFor } from './onboarding-resources.ts'

type Owner = { tenant: string; installation: string; space: string; actor: string }
const material = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('mcp'),
    sourceId: id,
    serviceId: serviceName,
    version: z.int().positive(),
  }),
  z.strictObject({
    kind: z.enum(['openapi', 'swagger', 'word', 'markdown', 'curl', 'response', 'requirement']),
    sourceId: id,
    text: z.string().trim().min(1).max(64000),
  }),
])
const request = z.strictObject({
  requestId: id,
  connectionId: id.optional(),
  serviceId: serviceName,
  expectedRevision: z.int().nonnegative(),
  materials: z.array(material).min(1).max(12),
})
type Operation = {
  path?: string
  method?: string
  at: string
  inputs?: string[]
  outputs?: string[]
  name?: string
  blocked?: boolean
}
type Data = Record<string, unknown>
const obj = (value: unknown): Data =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {}
const names = (keys: string[]) =>
  z
    .array(fieldName)
    .max(36)
    .parse([...new Set(keys)])
    .sort()
const properties = (value: unknown) => Object.keys(obj(obj(value).properties))
const fields = (schema: Data) => {
  const rows = obj(obj(schema.properties).rows)
  return properties(rows.items ?? schema.items ?? schema)
}

// These are inert descriptions. No URL, command, example value, YAML tag or
// reference supplied by the document can become an execution target.
function safe(text: string, source?: Source) {
  ensure(!materialWarning(text), 400, 'redaction_required')
  for (const [url] of text.matchAll(/https?:\/\/[^\s"'<>()\],}]+/gi)) {
    ensure(
      source &&
        (url === source.resource ||
          source.operations.some((o) => url.split('?')[0] === source.resource + o.path)),
      400,
      'unregistered_link',
    )
  }
  ensure(
    !/(?:file|data|javascript|ftp):\/\/|\$ref\s*["']?\s*:\s*["']?(?!#)[./]/i.test(text),
    400,
    'unregistered_link',
  )
}
function specification(text: string, kind: string, source?: Source) {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, strict: true })
  ensure(!doc.errors.length && !doc.warnings.length, 400, 'invalid_document')
  const spec = obj(doc.toJS({ maxAliasCount: 0 }))
  safe(JSON.stringify(spec), source)
  ensure(kind === 'swagger' ? String(spec.swagger) === '2.0' : /^3\./.test(String(spec.openapi)))
  if (spec.host) ensure(source && new URL(source.resource).host === spec.host, 400, 'unregistered_link')
  if (spec.basePath)
    ensure(source && new URL(source.resource).pathname === spec.basePath, 400, 'unregistered_link')
  if (spec.servers)
    ensure(
      Array.isArray(spec.servers) && spec.servers.every((s) => source && obj(s).url === source.resource),
      400,
      'unregistered_link',
    )
  const operations: Operation[] = []
  for (const [path, entry] of Object.entries(obj(spec.paths))) {
    const row = obj(entry)
    for (const verb of ['get', 'post', 'put', 'patch', 'delete', 'options', 'head']) {
      if (!Object.hasOwn(row, verb)) continue
      const op = obj(row[verb])
      const parameters = [
        ...(Array.isArray(row.parameters) ? row.parameters : []),
        ...(Array.isArray(op.parameters) ? op.parameters : []),
      ].map(obj)
      const inputs = parameters.flatMap((p) =>
        p.in === 'body' ? properties(p.schema) : typeof p.name === 'string' ? [p.name] : [],
      )
      const schema = (body: Data) => obj(body.schema ?? obj(obj(body.content)['application/json']).schema)
      const answer = obj(op.responses)
      const response = schema(obj(answer['200'] ?? answer['201']))
      const hasRef = JSON.stringify([op, row.parameters]).includes('"$ref"')
      operations.push({
        path,
        method: verb.toUpperCase(),
        at: 'paths.' + path + '.' + verb,
        inputs: names([...inputs, ...properties(schema(obj(op.requestBody)))]),
        outputs: names(fields(response)),
        blocked: hasRef || parameters.some((p) => !['body', 'query'].includes(String(p.in))),
      })
    }
  }
  return operations
}
function describeText(item: Exclude<ImportMaterial, { kind: 'mcp' }>, source?: Source): Operation[] {
  const { kind, text } = item
  safe(text, source)
  if (kind === 'openapi' || kind === 'swagger') return specification(text, kind, source)
  if (kind === 'requirement') return []
  if (kind === 'response') {
    const reply = obj(JSON.parse(text))
    safe(JSON.stringify(reply), source)
    const sample = obj((Array.isArray(reply.rows) ? reply.rows[0] : reply.data) ?? reply.body)
    ensure(Object.keys(sample).length > 0)
    return [
      {
        at: '$.rows[0]',
        method: String(reply.method).toUpperCase(),
        path: String(reply.path),
        outputs: names(Object.keys(sample)),
      },
    ]
  }
  if (kind === 'curl') {
    const command = /^curl(?:\s+(?:-X|--request)\s+(GET|POST))?\s+["']?([^"'\s;|<>\\]+)["']?$/i.exec(text)
    ensure(command, 400, 'invalid_request_sample')
    const target = command[2]
    const local =
      source && target.startsWith(source.resource + '/') ? target.slice(source.resource.length) : target
    const [path, query] = local.split('?')
    ensure(operationPath.safeParse(path).success)
    return [
      {
        path,
        method: (command[1] ?? 'GET').toUpperCase(),
        at: 'curl.request',
        inputs: names([...new URLSearchParams(query).keys()]),
      },
    ]
  }
  const result: Operation[] = []
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const match = /\b(GET|POST|PATCH|PUT|DELETE)\s+(\/[a-z0-9_/-]+)(?:\?([a-z0-9_=&%-]+))?/i.exec(line)
    if (!match) continue
    const list = (key: string) =>
      new RegExp(key + '\\s*[:：]\\s*([a-zA-Z0-9_,，]+)', 'i').exec(line)?.[1]?.split(/[,，]/) ?? []
    const inputs = names([...new URLSearchParams(match[3]).keys(), ...list('(?:inputs?|参数)')])
    result.push({
      method: match[1].toUpperCase(),
      path: match[2],
      at: (kind === 'word' ? 'paragraph ' : 'line ') + (index + 1),
      inputs,
      outputs: names(list('(?:outputs?|返回)')),
    })
  }
  return result
}

function read(j: Journal, owner: Owner, source: Source | undefined, item: ImportMaterial): Operation[] {
  if (item.kind !== 'mcp') return describeText(item, source)
  const path = '/api/mcp/t/' + owner.tenant + '/svc-' + item.serviceId + '/v' + item.version
  const service = publishedResource(j, path)
  ensure(
    source && source.id === service.source.id && service.source.readers.includes(owner.actor),
    403,
    'source_unavailable',
  )
  return service.version.tools.map((tool) => {
    const route = source.operations.find((o) => o.id === tool.operation)
    ensure(route, 409, 'route_changed')
    return {
      path: route.path,
      method: route.method,
      at: item.serviceId + '/v' + item.version + '/tools/' + tool.name,
      inputs: tool.parameters.map((p) => p.name),
      outputs: tool.fields.map((f) => f.name),
      name: tool.name,
    }
  })
}

export function importTools(j: Journal, owner: Owner, raw: unknown): ToolImport {
  const { requestId, connectionId, serviceId, expectedRevision, materials } = request.parse(raw)
  const source = connectionId ? sourceFor(j, owner, connectionId) : undefined
  const byOperation = new Map<string, ImportedOperation>()
  const sources = new Map<string, string>()
  const approval = approvalReader(j)
  for (const item of materials) {
    const { sourceId, kind } = item
    const digest = sha(JSON.stringify(item))
    const known = sources.get(sourceId)
    ensure(!known || known === digest, 409, 'source_changed')
    if (known) continue
    sources.set(sourceId, digest)
    let parsed: Operation[]
    try {
      parsed = read(j, owner, source, item)
    } catch (error) {
      if (error instanceof Denied || item.kind === 'mcp') throw error
      throw new Denied(400, 'invalid_document')
    }
    if (!parsed.length) parsed.push({ at: 'document' })
    for (const op of parsed) {
      const evidence: ToolEvidence = {
        sourceId,
        kind,
        digest,
        location: op.at,
        inputs: op.inputs ?? [],
        outputs: op.outputs ?? [],
      }
      const route = source?.operations.find((o) => o.method === op.method && o.path === op.path)
      if (!source || !route) {
        const key = sha(JSON.stringify([digest, op.at]))
        byOperation.set(key, {
          state: 'requirement',
          digest: key,
          evidence: [evidence],
          differences: ['connection_required'],
          ...(op.path && operationPath.safeParse(op.path).success ? { path: op.path } : {}),
          ...(op.method && /^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/.test(op.method)
            ? { method: op.method }
            : {}),
        })
        continue
      }
      const key = routeHash(source, route)
      const existing = byOperation.get(key)
      const result: ImportedOperation = existing ?? {
        method: route.method,
        path: route.path,
        operation: route.id,
        routeDigest: key,
        evidence: [],
        state: 'ready',
        digest: key,
        differences: [],
      }
      const { parameters, output } = route
      const knownInputs = parameters.map((p) => p.name),
        knownOutputs = output.map((f) => f.name)
      if (op.blocked || evidence.inputs.some((k) => !knownInputs.includes(k)))
        result.differences.push('parameter_mismatch')
      if (evidence.outputs.some((k) => !knownOutputs.includes(k)))
        result.differences.push('unapproved_projection')
      const previous = result.evidence.find((e) => e.outputs.length)
      if (
        previous &&
        evidence.outputs.length &&
        previous.outputs.slice().sort().join() !== evidence.outputs.slice().sort().join()
      )
        result.differences.push('projection_changed')
      result.evidence.push(evidence)
      const allowed = previous?.outputs ?? evidence.outputs
      const proposal: Proposal = {
        name:
          op.name ?? result.proposal?.name ?? 'op_' + route.id.toLowerCase().replace(/-/g, '_').slice(0, 48),
        operation: route.id,
        routeRevision: route.revision,
        method: route.method,
        path: route.path,
        effect: route.effect === 'write' ? 'write' : 'read',
        parameters: knownInputs,
        fields: allowed.length ? knownOutputs.filter((k) => allowed.includes(k)) : knownOutputs,
        sample: Object.fromEntries(parameters.map((p) => [p.name, p.choices[0]])),
      }
      try {
        definition(source, proposal, approval)
      } catch {
        result.differences.push('unverified_operation')
      }
      if (result.differences.length) {
        result.state = 'blocked'
        delete result.proposal
        result.differences = [...new Set(result.differences)]
      } else result.proposal = proposal
      byOperation.set(key, result)
    }
    ensure(byOperation.size <= 32, 400, 'too_many_operations')
  }
  const items = [...byOperation.values()]
  for (const item of items)
    item.digest = sha(JSON.stringify([item.routeDigest, item.proposal, item.evidence, item.differences]))
  const digest = sha(JSON.stringify([connectionId, serviceId, expectedRevision, items]))
  return {
    state: items.every((i) => i.state === 'requirement') ? 'requirement' : 'imported',
    requestId,
    connectionId,
    serviceId,
    expectedRevision,
    items,
    digest,
  }
}

export function confirmImport(j: Journal, owner: Owner, prior: ToolImport, input: VerifyTools) {
  const ref = input.imported
  ensure(
    ref &&
      prior.state === 'imported' &&
      prior.digest === ref.digest &&
      prior.connectionId === input.connectionId &&
      prior.serviceId === input.serviceId &&
      prior.expectedRevision === input.expectedRevision &&
      ref.selected.length === input.tools.length,
    409,
    'import_changed',
  )
  const source = sourceFor(j, owner, input.connectionId)
  for (const [i, key] of ref.selected.entries()) {
    const row = prior.items.find((t) => t.digest === key)
    const route = source.operations.find((r) => r.id === row?.operation)
    ensure(
      row?.state === 'ready' && row.proposal && route && routeHash(source, route) === row.routeDigest,
      409,
      'review_required',
    )
    const proposal = input.tools[i]
    ensure(
      proposal.operation === route.id &&
        proposal.path === route.path &&
        proposal.method === route.method &&
        proposal.routeRevision === route.revision &&
        proposal.effect === row.proposal.effect &&
        proposal.parameters.join() === row.proposal.parameters.join() &&
        proposal.fields.join() === row.proposal.fields.join(),
      409,
      'import_changed',
    )
    revalidateImport(j, owner, source, [row])
  }
}

export function revalidateImport(j: Journal, owner: Owner, source: Source, items: ImportedOperation[]) {
  for (const row of items) {
    if (row.routeDigest) {
      const route = source.operations.find((r) => r.id === row.operation)
      ensure(route && routeHash(source, route) === row.routeDigest, 409, 'route_changed')
    }
    for (const evidence of row.evidence.filter((e) => e.kind === 'mcp')) {
      const [serviceId, version] = evidence.location.split('/')
      const current = publishedResource(j, '/api/mcp/t/' + owner.tenant + '/svc-' + serviceId + '/' + version)
      ensure(
        current.source.id === source.id && current.source.readers.includes(owner.actor),
        403,
        'source_unavailable',
      )
    }
  }
}
