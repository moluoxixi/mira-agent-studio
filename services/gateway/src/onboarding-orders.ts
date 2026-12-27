import { z } from 'zod'
import { checkedPolicy } from '@mira/contracts/tool-policy'
import { ensure, id, key, seconds, sha } from '../../shared/src/authority.ts'
import { submit, type Principal } from './config.ts'
import type { Journal } from './journal.ts'
import { onboardingQueries } from './onboarding-repository.generated.ts'
import { publishedResource } from './onboarding-resources.ts'
import { route } from './onboarding-tools.ts'
import { fieldName, serviceName, toolName } from './onboarding-source.ts'

const policy = z
  .strictObject({
    action: z.enum(['stock.read', 'stock.submit']),
    revision: z.int().positive(),
    effect: z.enum(['read', 'write']),
    reviews: z.union([z.literal(1), z.literal(2)]),
    intent: z.boolean(),
    enterprise: z.boolean(),
    lookup: z.boolean(),
    idempotency: z.enum(['none', 'operationId']),
  })
  .refine(checkedPolicy)
export const registration = z.strictObject({
  installation: id,
  serviceId: serviceName,
  version: z.int().positive(),
  serviceDigest: key,
  name: toolName,
  toolVersion: z.int().positive(),
  definitionDigest: key,
  routeRevision: z.int().positive(),
  routeDigest: key,
  grantRevision: z.int().positive(),
  policy,
  fields: z.array(fieldName).min(1).max(24),
  parameters: z
    .array(z.strictObject({ name: fieldName, choices: z.array(id).min(1).max(24) }))
    .min(1)
    .max(12),
  purpose: z.string().trim().min(1).max(200),
  scope: id,
  forbidden: z.array(z.enum(['stock.submit', 'stock.cancel', 'procurement.fulfill'])).max(3),
  required: z.array(id).max(16),
})
export type Registration = z.infer<typeof registration>
const order = z.strictObject({
  callId: id,
  execution: id,
  step: id,
  occurrence: z.int().positive(),
  actor: id,
  registration,
  args: submit,
  intentRef: id,
  intentRevision: z.int().nonnegative(),
  intentExpires: z.int().positive(),
})
export type OrderReview = z.infer<typeof order>
const vote = z.strictObject({
  requestId: id,
  digest: key,
  expectedRevision: z.int().nonnegative().max(1),
  decision: z.enum(['approved', 'rejected']),
  order,
})
type Owner = {
  tenant: string
  installation: string
  space: string
  actor: string
  identityEpoch: number
  membershipEpoch: number
}
type Scope = Pick<Owner, 'tenant' | 'installation' | 'space'>
export type ReviewReceipt = {
  state: 'reviewed'
  requestId: string
  callId: string
  digest: string
  votes: number
  decision: 'approved' | 'rejected'
  expiresMs: number
}

// Always resolve the exact version. A label, directory answer, old permission or
// current default version is never consulted while executing a confirmed order.
export function registered(
  j: Journal,
  scope: Scope,
  actor: string,
  b: Registration,
  mode: 'bind' | 'use' = 'use',
) {
  const path = '/api/mcp/t/' + scope.tenant + '/svc-' + b.serviceId + '/v' + b.version
  const { version, source, digest } = publishedResource(j, path)
  ensure(
    source.installation === scope.installation &&
      source.space === scope.space &&
      b.scope === scope.space &&
      b.installation === scope.installation &&
      digest === b.serviceDigest &&
      (mode === 'bind' ? source.binders : source.users).includes(actor) &&
      source.grantRevision === b.grantRevision,
    403,
    'registration_revoked',
  )
  const tool = version.tools.find((t) => t.name === b.name && t.definitionDigest === b.definitionDigest)
  ensure(
    tool &&
      tool.toolVersion === b.toolVersion &&
      tool.routeRevision === b.routeRevision &&
      tool.routeDigest === b.routeDigest &&
      tool.action === b.policy.action &&
      tool.effect === b.policy.effect &&
      tool.policy.revision === b.policy.revision &&
      tool.approvalRevision === j.generation('user', tool.action, false) &&
      checkedPolicy(b.policy) &&
      b.policy.reviews >= tool.policy.reviews &&
      !b.forbidden.some((a) => a === tool.action) &&
      !b.required.some((e) => e !== tool.evidence) &&
      new Set(b.fields).size === b.fields.length &&
      b.fields.every((name) => tool.fields.some((f) => f.name === name)) &&
      b.parameters.length === tool.parameters.length &&
      b.parameters.every(
        (p, i) =>
          p.name === tool.parameters[i].name &&
          new Set(p.choices).size === p.choices.length &&
          p.choices.every((v) => tool.parameters[i].choices.includes(v)),
      ),
    403,
    'registration_conflict',
  )
  return { tool, source, operation: route(source, tool) }
}
export function scopedInput(b: Registration, args: Record<string, unknown>) {
  ensure(
    Object.keys(args).length === b.parameters.length &&
      b.parameters.every((p) => Object.hasOwn(args, p.name) && p.choices.includes(String(args[p.name]))),
    403,
    'outside_scope',
  )
}
function proof(j: Journal, scope: Scope, input: OrderReview) {
  const binding = input.registration
  const { tool, operation } = registered(j, scope, input.actor, binding)
  const rules = operation.write
  ensure(
    tool.action === 'stock.submit' &&
      rules &&
      rules.reviews === 2 &&
      tool.policy.enterprise &&
      tool.policy.intent &&
      ['operationId', 'status', 'revision'].every((k) => binding.fields.includes(k)) &&
      input.intentExpires > seconds() &&
      input.intentExpires <= seconds() + 300 &&
      input.args.quantity <= rules.quantityLimit,
    403,
    'unverified_write',
  )
  scopedInput(binding, input.args)
  // The first consent exchange increments G's intent counter. The confirmation
  // reference and expiry are stable on both sides of that exchange.
  const { intentRevision: counter, ...confirmed } = input
  const contentDigest = sha(JSON.stringify([scope.tenant, scope.installation, scope.space, confirmed]))
  const authorityDigest = sha(
    JSON.stringify([
      j.active().version,
      j.openings().toolVersion,
      binding.grantRevision,
      operation.policyRevision,
    ]),
  )
  const rows = onboardingQueries(j.db).reviews({
    tenant: scope.tenant,
    installation: scope.installation,
    space: scope.space,
    callId: input.callId,
  })
  for (const row of rows) {
    ensure(
      row.content_digest === contentDigest &&
        row.authority_digest === authorityDigest &&
        row.expires_ms > Date.now() &&
        row.reviewer !== input.actor &&
        rules.reviewers.includes(row.reviewer) &&
        row.verdict === 'approved',
      409,
      'order_changed',
    )
  }
  return { rules, rows, contentDigest, authorityDigest }
}
export function readReview(j: Journal, owner: Owner, raw: unknown) {
  const input = order.parse(raw)
  const { rules, rows, contentDigest } = proof(j, owner, input)
  ensure(owner.actor !== input.actor && rules.reviewers.includes(owner.actor), 403, 'ineligible_reviewer')
  const { serviceId, name, toolVersion, version, policy, scope, purpose } = input.registration
  return {
    state: 'pending',
    callId: input.callId,
    actor: input.actor,
    digest: contentDigest,
    votes: rows.length,
    reviewed: rows.some((r) => r.reviewer === owner.actor),
    expiresMs: input.intentExpires * 1000,
    serviceId,
    name,
    toolVersion,
    version,
    policy,
    scope,
    purpose,
    args: input.args,
  }
}
export function reviewOrder(j: Journal, owner: Owner, raw: unknown): ReviewReceipt {
  const { requestId, decision, digest, expectedRevision, order: input } = vote.parse(raw)
  const { tenant, installation, space, actor: reviewer, identityEpoch, membershipEpoch } = owner
  const { rules, rows, contentDigest, authorityDigest } = proof(j, owner, input)
  ensure(
    rules.reviewers.includes(reviewer) &&
      reviewer !== input.actor &&
      !rows.some((r) => r.reviewer === reviewer),
    403,
    'ineligible_reviewer',
  )
  ensure(rows.length === expectedRevision && digest === contentDigest, 409, 'review_changed')
  const expiresMs = input.intentExpires * 1000
  ensure(
    onboardingQueries(j.db).addReview({
      tenant,
      installation,
      space,
      callId: input.callId,
      contentDigest,
      authorityDigest,
      reviewer,
      identityEpoch,
      membershipEpoch,
      verdict: decision,
      expiresMs,
      createdMs: Date.now(),
    }).changes === 1,
    409,
  )
  return {
    state: 'reviewed',
    requestId,
    callId: input.callId,
    digest: contentDigest,
    votes: rows.length + 1,
    decision,
    expiresMs,
  }
}
export function requireOrderReviews(j: Journal, p: Principal, scope: Scope, raw: unknown) {
  const input = order.parse(raw)
  ensure(input.actor === p.actor && p.mode === 'user' && p.channel === 'internal', 403)
  const { rows, rules } = proof(j, scope, input)
  ensure(
    rows.length === rules.reviews && new Set(rows.map((r) => r.reviewer)).size === rules.reviews,
    403,
    'two_reviews_required',
  )
  for (const row of rows) {
    j.valid(
      {
        ...p,
        actor: row.reviewer,
        issuedAt: Math.floor(row.created_ms / 1000),
        checkRegistration: undefined,
      },
      j.active().version,
    )
  }
}
