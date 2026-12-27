import { actionPolicy } from '@mira/contracts/tool-policy'
import { z } from 'zod'
import { Denied, ensure, id, seconds, sha } from '../../shared/src/authority.ts'
import {
  fieldName,
  toolName,
  operationPath,
  routeHash,
  type Source,
  type Operation,
} from './onboarding-source.ts'
import type { Journal } from './journal.ts'
import type { Authority } from './provider.ts'

export const proposal = z.strictObject({
  name: toolName,
  operation: id,
  method: z.enum(['GET', 'POST']),
  path: operationPath,
  routeRevision: z.int().positive(),
  parameters: z.array(fieldName).min(1).max(12),
  fields: z.array(fieldName).min(1).max(24),
  sample: z.record(fieldName, id),
  effect: z.enum(['read', 'write']),
})
export type Proposal = z.infer<typeof proposal>
export type CheckedTool = ReturnType<typeof definition>

const exact = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((name, i) => name === b[i])
// An action can be withdrawn and granted again under its old name. Reuse is tied to its approved generation.
export function approvalReader(journal: Journal) {
  const enabled = new Set<string>(
    journal
      .active()
      .rules.filter((rule) => rule.mode === 'user' && rule.enabled)
      .map((rule) => rule.action),
  )
  const revisions = new Map<string, number>()
  return (action: string) => {
    if (!enabled.has(action)) return 0
    const existing = revisions.get(action)
    if (existing !== undefined) return existing
    const value = journal.generation('user', action, false)
    revisions.set(action, value)
    return value
  }
}
export function definition(source: Source, input: Proposal, approval: (action: string) => number) {
  const operation = source.operations.find((op) => op.id === input.operation)
  ensure(
    operation &&
      operation.path === input.path &&
      operation.method === input.method &&
      operation.revision === input.routeRevision,
    409,
    'route_changed',
  )
  const policy = actionPolicy(operation.action, operation.policyRevision)
  const approvalRevision = approval(operation.action)
  ensure(approvalRevision > 0, 403, 'not_authorized')
  ensure(operation.effect === policy.effect && input.effect === operation.effect, 403, 'unverified_effect')
  if (operation.effect === 'read') {
    ensure(
      source.client &&
        operation.adapter === 'json_rows' &&
        operation.action === 'stock.read' &&
        !operation.write,
      403,
      'unverified_effect',
    )
  } else {
    const write = operation.write
    ensure(
      !source.client &&
        operation.adapter === 'stock_order' &&
        operation.action === 'stock.submit' &&
        operation.path === '/submit' &&
        operation.method === 'POST' &&
        operation.rowKey === 'sku' &&
        write &&
        write.intent &&
        write.enterprise &&
        write.idempotency === 'operationId' &&
        write.lookup === 'stock.receipt' &&
        write.reviews === 2 &&
        write.reviewers.length >= 2 &&
        exact(
          operation.parameters.map((p) => p.name),
          ['sku', 'quantity'],
        ) &&
        operation.parameters[0].choices.every((s) => /^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(s)) &&
        operation.parameters[1].choices.every(
          (q) => /^[1-9][0-9]?$/.test(q) && Number(q) <= write.quantityLimit,
        ) &&
        operation.clients.length === 0 &&
        ['operationId', 'status', 'revision'].every((key) => input.fields.includes(key)) &&
        operation.output.every(
          (f) =>
            ['operationId', 'status', 'revision', 'intentRevision', 'application'].includes(f.name) &&
            f.type === (['revision', 'intentRevision'].includes(f.name) ? 'integer' : 'string'),
        ),
      403,
      'unverified_write',
    )
    argumentsFor(operation, input.sample, true)
  }
  ensure(
    exact(
      input.parameters,
      operation.parameters.map((p) => p.name),
    ),
    400,
    'parameter_mismatch',
  )
  ensure(
    new Set(input.fields).size === input.fields.length &&
      input.fields.every((name) => operation.output.some((f) => f.name === name)),
    403,
    'unapproved_projection',
  )
  const fields = operation.output.filter((f) => input.fields.includes(f.name))
  const parameters = operation.parameters
  const { business } = operation
  const outputs = business?.outputs.filter((item) => input.fields.includes(item.name))
  const conversions = business?.conversions?.filter((item) => input.fields.includes(item.field))
  const binding = {
    name: input.name,
    title: operation.title,
    operation: operation.id,
    toolVersion: operation.revision,
    routeRevision: operation.revision,
    routeDigest: routeHash(source, operation),
    action: operation.action,
    effect: operation.effect,
    parameters,
    fields,
    evidence: operation.evidence,
    policy,
    installation: source.installation,
    grantRevision: source.grantRevision,
    approvalRevision,
    ...(business && outputs?.length
      ? { business: { ...business, outputs, conversions: conversions?.length ? conversions : undefined } }
      : {}),
    ...(operation.write ? { quantityLimit: operation.write.quantityLimit } : {}),
  }
  return { ...binding, definitionDigest: sha(JSON.stringify(binding)) }
}

function argumentsFor(operation: Operation, value: unknown, trial = false) {
  const input = z.record(fieldName, id).parse(value)
  ensure(Object.keys(input).length === operation.parameters.length)
  return Object.fromEntries(
    operation.parameters.map((p) => {
      const value = input[p.name]
      ensure(value && p.choices.includes(value) && (!trial || value === p.choices[0]), 400, 'outside_scope')
      return [p.name, value]
    }),
  )
}

// Only named, reviewed scalar fields can leave G. Row scope is checked even when hidden by the projection.
function project(operation: Operation, tool: CheckedTool, input: Record<string, string>, data: unknown) {
  const result = z.strictObject({ rows: z.array(z.record(z.string(), z.unknown())).max(100) }).parse(data)
  const rows = result.rows.map((row) => {
    ensure(row[operation.rowKey] === input[operation.rowKey], 403, 'outside_scope')
    return Object.fromEntries(
      tool.fields.map((field) => {
        const value = row[field.name]
        ensure(
          field.type === 'integer'
            ? Number.isSafeInteger(value)
            : field.type === 'boolean'
              ? typeof value === 'boolean'
              : typeof value === 'string' && value.length <= 512 && !/[\u0000-\u001f]/.test(value),
          503,
          'malformed_result',
        )
        return [field.name, value]
      }),
    )
  })
  return { rows }
}

export function route(source: Source, tool: CheckedTool) {
  const op = source.operations.find((op) => op.id === tool.operation)
  ensure(
    source.expiresMs > Date.now() && op && routeHash(source, op) === tool.routeDigest,
    403,
    'route_changed',
  )
  return op
}

export function metadata(tool: CheckedTool) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.title,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: tool.parameters.map((p) => p.name),
      properties: Object.fromEntries(
        tool.parameters.map((p) => [p.name, { type: 'string', enum: p.choices }]),
      ),
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['rows'],
      properties: {
        rows: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: tool.fields.map((p) => p.name),
            properties: Object.fromEntries(tool.fields.map((p) => [p.name, { type: p.type }])),
          },
        },
      },
    },
    annotations: {
      readOnlyHint: tool.effect === 'read',
      destructiveHint: tool.effect === 'write',
      idempotentHint: true,
      openWorldHint: true,
    },
  }
}

export async function querySource(
  authority: Authority,
  source: Source,
  tool: CheckedTool,
  raw: unknown,
  trial: boolean,
  send: (input: Record<string, string>) => Promise<void>,
) {
  const op = route(source, tool)
  const input = argumentsFor(op, raw, trial)
  ensure(
    source.client && op.effect === 'read' && op.adapter === 'json_rows' && op.action === 'stock.read',
    403,
  )
  const token = await authority.token(source.client, {
    grant_type: 'client_credentials',
    resource: source.resource,
    scope: op.action,
  })
  const grant = await authority.inspect(token.access_token, source.resource)
  ensure(
    grant.client_id === source.client.id &&
      (!grant.sub || grant.sub === source.client.id) &&
      !grant.actor_id &&
      grant.scope === op.action &&
      grant.exp - grant.iat <= 300,
    403,
    'invalid_source_grant',
  )
  const target = new URL(source.resource + op.path)
  if (op.method === 'GET') target.search = new URLSearchParams(input).toString()
  await send(input)
  ensure(grant.exp > seconds() + 1 && source.expiresMs > Date.now(), 403)
  try {
    const response = await fetch(target.href, {
      method: op.method,
      redirect: 'error',
      signal: AbortSignal.timeout(3500),
      headers: {
        authorization: 'Bearer ' + token.access_token,
        accept: 'application/json',
        ...(op.method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      ...(op.method === 'POST' ? { body: JSON.stringify(input) } : {}),
    })
    ensure(response.ok && response.headers.get('content-type')?.split(';')[0] === 'application/json', 503)
    const reader = response.body?.getReader()
    ensure(reader, 503)
    const chunks: Uint8Array[] = []
    let count = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        count += chunk.value.length
        ensure(count <= 262144, 503)
        chunks.push(chunk.value)
      }
    } finally {
      await reader.cancel()
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const result = project(op, tool, input, data)
    if (trial) ensure(result.rows.length > 0, 409, 'sample_missing')
    return result
  } catch (e) {
    if (e instanceof Denied) throw e
    throw new Denied(503, 'source_unavailable')
  }
}
