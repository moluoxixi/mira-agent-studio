import { isToolBinding, type ToolBinding } from '@mira/contracts/tool-binding'
import { warehouseActions } from '@mira/contracts/tool-policy'
import { post } from '../../../utils/request/platform.ts'
import { catalogPath } from './api.ts'
type Catalog = {
  state: string
  toolVersion?: number
  policyVersion?: number
  tools?: {
    binding: ToolBinding
    mode: string
    tool: string
    enabled: boolean
    version: number
    fields: string[]
  }[]
}
export async function visibleTools() {
  const result = await post<Catalog>(catalogPath)
  if (
    typeof result.state !== 'string' ||
    (result.state === 'ready' &&
      (!Array.isArray(result.tools) ||
        !result.tools.every(
          (row) =>
            row?.mode === 'user' &&
            row.enabled === true &&
            typeof row.tool === 'string' &&
            Object.hasOwn(warehouseActions, row.tool) &&
            isToolBinding(row.binding) &&
            row.binding.name === row.tool &&
            row.version === 1 &&
            Array.isArray(row.fields) &&
            row.fields.every((value) => typeof value === 'string'),
        )))
  )
    throw Error('工具清单不完整，请刷新后核对。')
  return result
}

import type {
  ActiveService,
  CheckedTool,
  OnboardingReceipt,
  PublishService,
  ServiceVersion,
  ToolConnection,
  Verification,
  VerifyTools,
} from '@mira/contracts/mcp'
import { serviceOnboarding } from './api.ts'

const digest = (input: string) => typeof input === 'string' && /^[A-Za-z0-9_-]{43}$/.test(input)
const positive = (input: number) => Number.isSafeInteger(input) && input > 0
function valid(value: unknown): asserts value {
  if (!value) throw Error('接入回执不完整，请按原操作号重新核对。')
}
function description(tool: CheckedTool) {
  return (
    tool &&
    typeof tool.name === 'string' &&
    digest(tool.definitionDigest) &&
    digest(tool.routeDigest) &&
    positive(tool.approvalRevision) &&
    positive(tool.routeRevision) &&
    positive(tool.toolVersion) &&
    ['read', 'write'].includes(tool.effect) &&
    Array.isArray(tool.parameters) &&
    tool.parameters.every((p) => p?.name && Array.isArray(p.choices) && p.choices.length) &&
    Array.isArray(tool.fields) &&
    tool.fields.length &&
    tool.fields.every((f) => f?.name && f.type)
  )
}
function active(value: ActiveService) {
  valid(
    value?.state === 'published' &&
      positive(value.version) &&
      digest(value.digest) &&
      value.instructions &&
      Array.isArray(value.tools) &&
      value.tools.length &&
      value.tools.every((t) => description(t) && t.inputSchema && t.outputSchema) &&
      value.connection?.type === 'streamable-http' &&
      value.connection.url === value.address &&
      Object.keys(value.connection).length === 2,
  )
  const url = new URL(value.address)
  valid(
    (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      /^\/api\/mcp\/t\/[a-zA-Z0-9_-]+\/svc-[a-z][a-z0-9_-]{1,47}\/v[1-9][0-9]*$/.test(url.pathname) &&
      url.pathname.endsWith('/svc-' + value.serviceId + '/v' + value.version),
  )
  return value
}
function checked(value: Verification) {
  valid(
    digest(value.digest) &&
      Array.isArray(value.checks) &&
      value.checks.length &&
      Array.isArray(value.tools) &&
      value.tools.every(description) &&
      (value.state === 'blocked' ||
        (value.state === 'verified' &&
          value.tools.length === value.checks.length &&
          value.checks.every((c, i) => c.state === 'verified' && c.name === value.tools[i].name))),
  )
  return value
}
export async function toolConnections() {
  const result = await post<{ connections: ToolConnection[] }>(serviceOnboarding.read, { sources: true })
  valid(
    Array.isArray(result.connections) &&
      result.connections.every(
        (c) =>
          c?.connectionId &&
          c.title &&
          positive(c.expiresMs) &&
          Array.isArray(c.operations) &&
          c.operations.every(
            (o) =>
              o?.id &&
              o.title &&
              positive(o.revision) &&
              ['GET', 'POST'].includes(o.method) &&
              typeof o.path === 'string' &&
              Array.isArray(o.parameters) &&
              o.parameters.every((p) => p?.name && p.choices?.length) &&
              Array.isArray(o.output) &&
              o.output.every((f) => f?.name && f.type),
          ),
      ),
  )
  return result.connections
}
export async function visibleServices() {
  const result = await post<{ items: ActiveService[] }>(serviceOnboarding.read)
  valid(Array.isArray(result.items))
  return result.items.map(active)
}
export async function activeService(serviceId: string, version: number) {
  const result = active(await post<ActiveService>(serviceOnboarding.read, { serviceId, version }))
  valid(
    result.serviceId === serviceId &&
      result.version === version &&
      typeof result.canBind === 'boolean' &&
      typeof result.canUse === 'boolean',
  )
  return result
}
export async function verifyTools(input: VerifyTools) {
  const result = checked(await post<Verification>(serviceOnboarding.verify, input))
  valid(
    result.requestId === input.requestId &&
      result.serviceId === input.serviceId &&
      result.connectionId === input.connectionId &&
      result.expectedRevision === input.expectedRevision,
  )
  return result
}
export function publishRequest(requestId: string, verification: Verification): PublishService {
  const value = checked(verification)
  valid(value.state === 'verified')
  return {
    requestId,
    verifiedRequestId: value.requestId,
    digest: value.digest,
    expectedRevision: value.expectedRevision,
    selected: value.tools.map((t) => t.name),
  }
}
export async function publishService(input: PublishService) {
  const result = active(await post<ActiveService>(serviceOnboarding.publish, input))
  valid(
    result.requestId === input.requestId &&
      result.version === input.expectedRevision + 1 &&
      result.tools.length === input.selected.length &&
      result.tools.every((t, i) => t.name === input.selected[i]),
  )
  return result
}
export function receipt(result: OnboardingReceipt, requestId: string) {
  valid(result?.requestId === requestId)
  if (result.state === 'published') return active(result)
  if (result.state === 'blocked' || result.state === 'verified') return checked(result)
  valid(
    result.state === 'unknown' ||
      (result.state === 'retired' && positive(result.version) && digest(result.digest)),
  )
  return result
}
export async function readOnboarding(requestId: string) {
  return receipt(await post<OnboardingReceipt>(serviceOnboarding.read, { requestId }), requestId)
}
export async function retireService(requestId: string, { serviceId, version, digest }: ServiceVersion) {
  const result = receipt(
    await post<OnboardingReceipt>(serviceOnboarding.retire, { requestId, serviceId, version, digest }),
    requestId,
  )
  valid(
    result.state === 'retired' &&
      result.serviceId === serviceId &&
      result.version === version &&
      result.digest === digest,
  )
  return result
}
