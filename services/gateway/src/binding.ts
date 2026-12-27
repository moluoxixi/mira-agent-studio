import {
  builtin,
  isToolBinding,
  isToolSet,
  warehouseBinding,
  type WarehouseTool,
} from '@mira/contracts/tool-binding'
import { checkedPolicy } from '@mira/contracts/tool-policy'
import { ensure, sha } from '../../shared/src/authority.ts'
import type { Principal } from './config.ts'
import type { Journal } from './journal.ts'
import { checkTarget } from './capabilities.ts'
import { purchasingTools } from './procurement.ts'
import { registration, registered } from './onboarding-orders.ts'

export function catalogBinding(j: Journal, p: Principal, space: string, name: string, fields: string[]) {
  const opening = j
    .openings()
    .tools.find((t) => t.mode === 'user' && t.tool === name && t.enabled && t.clients.includes(p.application))
  ensure(opening && p.mode === 'user', 403, 'not_authorized')
  const action = warehouseBinding(name as WarehouseTool, p.application, space).policy.action
  const grant = j.generation('user', name, true, p.application)
  const policy = action === 'procurement.fulfill' ? grant : j.generation('user', action, false)
  return { ...warehouseBinding(name as WarehouseTool, p.application, space, grant, policy), fields }
}

export function checkWarehouseBinding(j: Journal, p: Principal, space: string, input: unknown) {
  ensure(isToolBinding(input) && builtin(input), 403, 'unknown_tool')
  const current = j.openings().tools
  const opening = current.find(
    (t) => t.mode === 'user' && t.tool === input.name && t.enabled && t.clients.includes(p.application),
  )
  ensure(opening && input.installation === p.application && input.scope === space, 403, 'not_authorized')
  const expected = catalogBinding(j, p, space, input.name, opening.fields)
  const policy = input.policy
  if (policy.action === 'procurement.fulfill') {
    ensure(purchasingTools(j.cfg, current, p.application, space).length, 403, 'purchasing_disabled')
  } else {
    j.rule(p, policy.action)
    j.requireTool(p, policy.action, input.name)
  }
  ensure(
    input.version === expected.version &&
      input.serviceDigest === expected.serviceDigest &&
      input.toolVersion === expected.toolVersion &&
      input.definitionDigest === expected.definitionDigest &&
      input.routeRevision === expected.routeRevision &&
      input.routeDigest === expected.routeDigest &&
      input.grantRevision === expected.grantRevision &&
      policy.revision === expected.policy.revision &&
      checkedPolicy(policy) &&
      policy.reviews >= expected.policy.reviews &&
      input.fields.length === expected.fields.length &&
      input.fields.every((f, i) => f === expected.fields[i]) &&
      input.parameters.length === expected.parameters.length &&
      input.parameters.every((p, i) => p.name === expected.parameters[i].name && p.choices.length === 0) &&
      input.required.length === 1 &&
      input.required[0] === expected.required[0],
    403,
    'binding_changed',
  )
  return input
}
export function checkUse(j: Journal, p: Principal, space: string, binding: unknown) {
  ensure(isToolBinding(binding), 403, 'unknown_tool')
  // Stock grants are installation-wide. DB03 revalidates the active source-to-consumer
  // deployment, while the immutable source space is the one attested at publication.
  if (builtin(binding)) checkWarehouseBinding(j, p, binding.scope, binding)
  else {
    const { tool } = registered(
      j,
      { tenant: j.cfg.tenant, installation: p.application, space },
      p.actor,
      registration.parse(binding),
    )
    j.rule(p, tool.action)
  }
  return { state: 'verified', definitionDigest: binding.definitionDigest }
}
export async function attestBindings(
  j: Journal,
  p: Principal,
  space: string,
  author: string,
  bindings: unknown,
) {
  ensure(
    isToolSet(bindings) && bindings.length && j.cfg.subjects.some((s) => s.actor === author),
    403,
    'invalid_bindings',
  )
  const version = j.active().version
  if (bindings.some((b) => builtin(b) || b.policy.effect === 'write')) {
    const target = await checkTarget(j.cfg, p).catch(() => undefined)
    ensure(target?.warehouse, 503, 'target_unverified')
    for (const b of bindings)
      if (b.policy.action !== 'procurement.fulfill' && j.rule(p, b.policy.action).rule.writeReuse)
        ensure(target.writeReuse, 403, 'transaction_unverified')
  }
  j.valid(p, version)
  const scope = { tenant: j.cfg.tenant, installation: p.application, space }
  const proofs = bindings.map((item) => {
    if (builtin(item)) {
      checkWarehouseBinding(j, p, space, item)
      return null
    } else {
      const bound = registered(j, scope, author, registration.parse(item), 'bind')
      j.rule(p, bound.tool.action)
      const { business } = bound.tool
      if (!business) return null
      const outputs = business.outputs.filter((field) => item.fields.includes(field.name))
      if (!outputs.length) return null
      const conversions = business.conversions?.filter((c) => item.fields.includes(c.field))
      return { ...business, outputs, conversions: conversions?.length ? conversions : undefined }
    }
  })
  return { state: 'verified', digest: sha(JSON.stringify([scope, author, bindings])), proofs }
}
