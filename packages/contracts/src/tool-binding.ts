import {
  actionPolicy,
  checkedPolicy,
  warehouseActions,
  type ActionPolicy,
  type ToolAction,
} from './tool-policy.ts'
import type { ActiveService, CheckedTool, ToolParameter } from './mcp.ts'

export type ToolBinding = {
  installation: string
  serviceId: string
  version: number
  serviceDigest: string
  name: string
  toolVersion: number
  definitionDigest: string
  routeRevision: number
  routeDigest: string
  grantRevision: number
  policy: ActionPolicy
  fields: string[]
  parameters: ToolParameter[]
  purpose: string
  scope: string
  forbidden: ToolAction[]
  required: string[]
}
export type WarehouseTool = keyof typeof warehouseActions
const identifier = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(s)
const field = (s: unknown) => typeof s === 'string' && /^[A-Za-z][a-zA-Z0-9_]{0,47}$/.test(s)
const digest = (s: unknown) => typeof s === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(s)
const positive = (n: unknown) => Number.isSafeInteger(n) && Number(n) > 0
const unique = (items: unknown, limit: number, check: (item: unknown) => boolean, min = 1) =>
  Array.isArray(items) &&
  items.length >= min &&
  items.length <= limit &&
  new Set(items).size === items.length &&
  items.every(check)
const listed = (input: unknown, keys: string) =>
  !!input &&
  typeof input === 'object' &&
  !Array.isArray(input) &&
  Object.keys(input).length === keys.split(' ').length &&
  keys.split(' ').every((k) => Object.hasOwn(input, k))
const writes = ['stock.submit', 'stock.cancel', 'procurement.fulfill']
export function builtin(b: ToolBinding) {
  return b.serviceId === 'stock' || b.serviceId === 'procurement'
}
export function bindingKey(b: ToolBinding) {
  return builtin(b) ? b.name : b.serviceDigest + '-' + b.definitionDigest
}
export function isRegisteredKey(value: unknown): value is string {
  return (
    typeof value === 'string' && value[43] === '-' && digest(value.slice(0, 43)) && digest(value.slice(44))
  )
}
export function isToolBinding(value: unknown): value is ToolBinding {
  const b = value as ToolBinding
  return (
    listed(
      b,
      'installation serviceId version serviceDigest name toolVersion definitionDigest routeRevision routeDigest grantRevision policy fields parameters purpose scope forbidden required',
    ) &&
    [b.installation, b.scope, b.name, b.serviceId].every(identifier) &&
    /^[a-z][a-z0-9_-]{1,47}$/.test(b.serviceId) &&
    /^[a-z][a-z0-9_]{1,55}$/.test(b.name) &&
    [b.serviceDigest, b.definitionDigest, b.routeDigest].every(digest) &&
    [b.version, b.toolVersion, b.routeRevision, b.grantRevision].every(positive) &&
    typeof b.purpose === 'string' &&
    !!b.purpose.trim() &&
    b.purpose === b.purpose.trim() &&
    b.purpose.length <= 200 &&
    !/[\u0000-\u001f]/.test(b.purpose) &&
    listed(b.policy, 'action revision effect reviews intent enterprise lookup idempotency') &&
    checkedPolicy(b.policy) &&
    unique(b.forbidden, 3, (v) => typeof v === 'string' && writes.includes(v), 0) &&
    !b.forbidden.includes(b.policy.action) &&
    unique(b.required, 16, identifier) &&
    unique(b.fields, 24, field) &&
    Array.isArray(b.parameters) &&
    b.parameters.length > 0 &&
    b.parameters.length <= 12 &&
    b.parameters.every(
      (p) =>
        listed(p, 'name choices') && field(p.name) && unique(p.choices, 24, identifier, builtin(b) ? 0 : 1),
    ) &&
    new Set(b.parameters.map((p) => p.name)).size === b.parameters.length &&
    (builtin(b)
      ? Object.hasOwn(warehouseActions, b.name) &&
        warehouseActions[b.name as WarehouseTool] === b.policy.action &&
        (b.serviceId === 'procurement') === (b.policy.action === 'procurement.fulfill')
      : !Object.hasOwn(warehouseActions, b.name) && ['stock.read', 'stock.submit'].includes(b.policy.action))
  )
}
export function isToolSet(value: unknown): value is ToolBinding[] {
  if (!Array.isArray(value) || value.length > 32 || !value.every(isToolBinding)) return false
  const banned = new Set(value.flatMap((b) => b.forbidden))
  return (
    new Set(value.map(bindingKey)).size === value.length && value.every((b) => !banned.has(b.policy.action))
  )
}
export function fromService(service: ActiveService, tool: CheckedTool, scope: string): ToolBinding {
  if (
    !service.canBind ||
    service.state !== 'published' ||
    !service.tools.some((t) => t.definitionDigest === tool.definitionDigest)
  )
    throw Error('当前没有绑定该版本的资格')
  const {
    name,
    toolVersion,
    definitionDigest,
    routeRevision,
    routeDigest,
    grantRevision,
    policy,
    installation,
  } = tool
  const binding = {
    installation,
    serviceId: service.serviceId,
    version: service.version,
    serviceDigest: service.digest,
    name,
    toolVersion,
    definitionDigest,
    routeRevision,
    routeDigest,
    grantRevision,
    policy,
    fields: tool.fields.map((f) => f.name),
    parameters: tool.parameters,
    purpose: tool.title,
    scope,
    forbidden: [],
    required: [tool.evidence],
  }
  if (!isToolBinding(binding)) throw Error('工具版本或依据不完整')
  return binding
}

// Built-in schemas are part of the reviewed connector package. An empty choice
// list means that the connector's fixed schema validates a business input.
const definitions = {
  stock_lookup: [['sku'], ['sku', 'name', 'warehouse', 'unit', 'bin', 'available', 'updated']],
  stock_availability: [['sku'], ['sku', 'available', 'unit']],
  submit_outbound: [
    ['sku', 'quantity'],
    ['operationId', 'status', 'revision', 'intentRevision', 'application'],
  ],
  cancel_outbound: [['original'], ['operationId', 'status', 'revision', 'intentRevision', 'application']],
  get_outbound: [
    ['operationId'],
    [
      'operationId',
      'status',
      'revision',
      'intentRevision',
      'application',
      'sku',
      'quantity',
      'before',
      'after',
      'receipt',
      'original',
    ],
  ],
  purchase_fulfillment: [
    ['reference', 'sku', 'quantity', 'destination'],
    ['reference', 'sku', 'quantity', 'destination', 'step', 'operationId', 'status', 'revision'],
  ],
} as const
const signedSchemas = {
  stock_lookup: {
    serviceDigest: 'k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo',
    routeDigest: 'osSjR1mrB0e10ozsPSWxt1V3-7wZSwWVRyg6v0vexEE',
    definitionDigest: '6qFs4S27ORzxDT0T82q0LQopbe6v1lNZpU1yAss1Iic',
  },
  stock_availability: {
    serviceDigest: 'k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo',
    routeDigest: 'iB1FFD7en2clWxVr7ZfAzpweMOODyJT6oUlzrFxaJDE',
    definitionDigest: 'vXWNyLnWqg-dW6doteStGmLzij4MsF1im2aBjYwDVno',
  },
  submit_outbound: {
    serviceDigest: 'k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo',
    routeDigest: '0rI4aIBstNW3MFEIQ1VH5wulBKsWI4ZDds7ZzZIYzJ4',
    definitionDigest: 'rgh2McTZ5KxKxPxAjAOj4QGbi7M51FV2abEnPzJGfQk',
  },
  cancel_outbound: {
    serviceDigest: 'k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo',
    routeDigest: 'OVihlsabwIRtdxVfTEAo-iY3jHkSWsMR2cDcxApYsoA',
    definitionDigest: 'sP8_gyWTGdfFZ96VOp8-_n9DbiMHI5iHboDOXsV1YqY',
  },
  get_outbound: {
    serviceDigest: 'k0Xa3PZUqzYTUgvR0Oy45oTkPW5X81FI2p9dS1r1qfo',
    routeDigest: '2_2g94zh_3j7SDjwef3x6F43siMVq3WvZPl-ahGp8Ak',
    definitionDigest: 'pa1ukZLV-g3ChGcEaKRj0hUAuXApGkFy2lGFj_mVnCs',
  },
  purchase_fulfillment: {
    serviceDigest: 'IH5STYDxdu1YpwswRahyz5U2znV19FGSzA4naCtfO98',
    routeDigest: 'vPLxrU6uLNDbNiqwsFmbAatj_V_375qdkhFvV8xSfa8',
    definitionDigest: 'jntJ8yALDxzNOC8pzX2I4LR1LY9o3NN_rs0TAWpnPsY',
  },
} as const
export function warehouseBinding(
  name: WarehouseTool,
  installation: string,
  scope: string,
  grantRevision = 1,
  policyRevision = 1,
): ToolBinding {
  const [parameters, fields] = definitions[name]
  const serviceId = name === 'purchase_fulfillment' ? 'procurement' : 'stock'
  return {
    installation,
    scope,
    serviceId,
    version: 1,
    name,
    toolVersion: 1,
    routeRevision: 1,
    ...signedSchemas[name],
    grantRevision,
    fields: [...fields],
    parameters: parameters.map((name) => ({ name, choices: [] })),
    policy: actionPolicy(warehouseActions[name], policyRevision),
    purpose: serviceId === 'stock' ? '仓储业务' : '采购履约',
    forbidden: [],
    required: [serviceId],
  }
}
