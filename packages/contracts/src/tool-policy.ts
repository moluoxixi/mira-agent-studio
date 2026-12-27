// Only reviewed business effects determine the minimum proof. Labels, aliases,
// HTTP verbs and model annotations cannot supply an action or reduce this floor.
export const actionPolicies = {
  'stock.read': { effect: 'read', reviews: 1, intent: false, enterprise: false, lookup: false },
  'stock.receipt': { effect: 'read', reviews: 1, intent: false, enterprise: false, lookup: false },
  'stock.submit': { effect: 'write', reviews: 2, intent: true, enterprise: true, lookup: true },
  'stock.cancel': { effect: 'write', reviews: 2, intent: true, enterprise: true, lookup: true },
  'procurement.fulfill': { effect: 'write', reviews: 2, intent: true, enterprise: true, lookup: true },
} as const
export type ToolAction = keyof typeof actionPolicies
export type ActionPolicy = {
  action: ToolAction
  revision: number
  effect: 'read' | 'write'
  reviews: 1 | 2
  intent: boolean
  enterprise: boolean
  lookup: boolean
  idempotency: 'none' | 'operationId'
}
export function actionPolicy(action: string, revision = 1): ActionPolicy {
  if (!Object.hasOwn(actionPolicies, action) || !Number.isSafeInteger(revision) || revision <= 0)
    throw Error('未知业务动作或策略版本')
  const key = action as ToolAction
  const rule = actionPolicies[key]
  return { action: key, revision, ...rule, idempotency: rule.lookup ? 'operationId' : 'none' }
}
export function checkedPolicy(policy: ActionPolicy): boolean {
  if (
    !policy ||
    !Object.hasOwn(actionPolicies, policy.action) ||
    !Number.isSafeInteger(policy.revision) ||
    policy.revision < 1
  )
    return false
  const floor = actionPolicy(policy.action, policy.revision)
  return (
    policy.effect === floor.effect &&
    (policy.reviews === 2 || policy.reviews === floor.reviews) &&
    policy.intent === floor.intent &&
    policy.enterprise === floor.enterprise &&
    policy.lookup === floor.lookup &&
    policy.idempotency === floor.idempotency
  )
}
export const warehouseActions = {
  stock_lookup: 'stock.read',
  stock_availability: 'stock.read',
  submit_outbound: 'stock.submit',
  get_outbound: 'stock.receipt',
  cancel_outbound: 'stock.cancel',
  purchase_fulfillment: 'procurement.fulfill',
} as const satisfies Record<string, ToolAction>
export function warehouseAction(tool: string): ToolAction {
  if (!Object.hasOwn(warehouseActions, tool)) throw Error('未核准该仓储工具')
  return warehouseActions[tool as keyof typeof warehouseActions]
}
