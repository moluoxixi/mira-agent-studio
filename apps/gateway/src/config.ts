import { readFileSync } from 'node:fs'
import { createPrivateKey } from 'node:crypto'
import { z } from 'zod'
import { checkOperationFields, onboardingSources } from './onboarding-source.ts'
import { id, baseUrl, url, key, ensure, sha } from '@mira/server/authority'

export const actions = ['stock.read', 'stock.submit', 'stock.receipt', 'stock.cancel'] as const
export type Action = (typeof actions)[number]
const modes = ['portal', 'machine', 'user', 'position', 'delegated', 'reconcile'] as const
export type Mode = (typeof modes)[number]
export const writes = (a: Action) => a === 'stock.submit' || a === 'stock.cancel'
const access = z.strictObject({ id, secret: key })
const rights = z
  .array(z.enum(actions))
  .min(1)
  .refine((a) => new Set(a).size === a.length)
const app = z
  .strictObject({
    id,
    name: z.string(),
    redirect: url.optional(),
    mode: z.enum(['portal', 'machine']),
    intentKey: z.string().optional(),
    actor: id,
    actions: rights,
  })
  .refine((a) =>
    a.mode === 'portal'
      ? !!(a.redirect && (!a.actions.some(writes) || a.intentKey))
      : a.actions.every((s) => s === 'stock.read'),
  )
export const managementRights = ['tools.manage', 'tools.review', 'policy.manage', 'policy.review'] as const
const installation = z.strictObject({
  id,
  origin: baseUrl,
  secret: key,
  callbackSecret: key,
  actions: rights,
  admins: z.array(id),
  administration: z
    .array(
      z.strictObject({
        actor: id,
        rights: z.array(z.enum(managementRights)).min(1).max(managementRights.length),
      }),
    )
    .optional(),
  notify: z.boolean().default(false),
  receiptIds: z.boolean().optional(),
  modes: z.array(z.enum(['user', 'position', 'delegated'])).default(['user']),
})
export const packages = ['oauth', 'existing', 'exchange', 'enterprise', 'machine'] as const
const extension = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const bundle = [
  'adapters',
  'credentials',
  'first-use',
  'first-cleanup',
  'provider',
  'interactions',
  'rotation',
].map((file) => sha(readFileSync(new URL(file + extension, import.meta.url), 'utf8')))
export const packageHash = (name: string) => sha(JSON.stringify(['mira-credential', 1, name, ...bundle]))
export const resourcePath = (tenant: string) => '/api/mcp/t/' + tenant + '/svc-stock/v1'
export const policy = z.strictObject({
  reuseMode: z.enum(['A', 'C']),
  readReuseSeconds: z.int().min(0).max(300),
  writeReuseSeconds: z.int().min(0).max(300),
  coalesceReads: z.boolean(),
  evidenceReuseSeconds: z.int().min(0).max(300),
  refreshSeconds: z.int().min(10).max(300).optional(),
  mode: z.enum(modes),
  action: z.enum(actions),
  adapter: z.enum(packages),
  digest: key,
  writeReuse: z.boolean().default(false),
  enabled: z.boolean().default(true),
})
export type Policy = z.infer<typeof policy>
export const windowSeconds = (rule: Policy) =>
  writes(rule.action) ? rule.writeReuseSeconds : rule.readReuseSeconds
const opening = z.strictObject({
  mode: z.enum(modes),
  tool: id,
  version: z.literal(1),
  enabled: z.boolean(),
  fields: z.array(id).min(1),
  lookupOnly: z.boolean().optional(),
  clients: z.array(id),
})
export type Opening = z.infer<typeof opening>
// A deployment registers the enterprise's reviewed scope and adapter contracts.
// A management request may select a registered contract, never assert its own proof.
const compatibility = z.strictObject({
  tenant: id,
  resource: url,
  client: id,
  scopes: rights,
  authority: id,
  adapters: z.array(z.strictObject({ name: z.enum(packages), digest: key })).min(1),
  lowRiskEvidenceSeconds: z.int().min(0).max(300).default(0),
})
const source = z.strictObject({ url, client: access })
const procurement = z.strictObject({
  origin: baseUrl,
  revision: z.int().positive(),
  lanes: z
    .array(
      z.strictObject({
        installation: id,
        space: id,
        mode: z.enum(['user', 'position']),
        actor: id,
        approver: id,
        staffId: id.optional(),
        sku: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/),
        destination: id,
        maxQuantity: z.int().min(1).max(20),
        expiresMs: z.int().positive(),
        client: access,
      }),
    )
    .min(1),
})
const settings = z.strictObject({
  origin: baseUrl,
  issuer: baseUrl,
  tenant: id,
  resource: url,
  folder: z.string(),
  guard: z.string(),
  key,
  transferKeys: z
    .tuple([z.strictObject({ id, publicKey: z.string() }), z.strictObject({ id, publicKey: z.string() })])
    .optional(),
  signer: z.string(),
  downstream: access,
  dpop: z.strictObject({ privateKey: z.string(), jkt: key }).optional(),
  login: access,
  screen: access.optional(),
  reconciler: access.optional(),
  remoteStock: z.strictObject({ origin: baseUrl, caller: access, service: id, callbackKey: key }).optional(),
  applications: z.array(app),
  subjects: z.array(z.strictObject({ sub: id, actor: id })),
  installations: z.array(installation),
  enterprise: source.optional(),
  procurement: procurement.optional(),
  onboarding: onboardingSources.optional(),
  exchange: source.optional(),
  existing: source.optional(),
  allowWriteReuse: z.boolean().default(false),
  policy: z.array(policy).optional(),
  tools: z.array(opening).optional(),
  compatibility: compatibility.optional(),
  toolBound: z.array(z.enum(actions)).default([]),
  quota: z.int().positive().max(1000).default(1000),
  externalDays: z.int().positive().max(90).default(90),
  maxWaiters: z.int().positive().max(256).default(64),
  maxResolutions: z.int().positive().max(512).default(128),
  maxPropagationSeconds: z.int().min(1).max(15).default(5),
  reconcileKey: key.optional(),
  eventsKey: key.optional(),
  receiptKey: key.optional(),
  sharedVault: z.strictObject({ path: z.string(), key, rotateReads: z.literal(true).optional() }).optional(),
})
export type Config = z.infer<typeof settings>
export function rules(cfg: Config) {
  const list: Policy[] = []
  const add = (mode: Mode, action: Action) => {
    if (list.some((r) => r.mode === mode && r.action === action)) return
    const assigned = mode === 'position' || mode === 'delegated'
    if (assigned && action !== 'stock.read') return
    const adapter = assigned ? 'enterprise' : mode === 'machine' || mode === 'reconcile' ? 'machine' : 'oauth'
    list.push({
      mode,
      action,
      adapter,
      digest: packageHash(adapter),
      reuseMode: 'C',
      readReuseSeconds: assigned || writes(action) ? 0 : 300,
      writeReuseSeconds: 0,
      coalesceReads: false,
      evidenceReuseSeconds: 0,
      writeReuse: false,
      enabled: true,
    })
  }
  for (const c of cfg.applications) for (const a of c.actions) add(c.mode, a)
  for (const i of cfg.installations) for (const m of i.modes) for (const a of i.actions) add(m, a)
  if (cfg.reconciler) add('reconcile', 'stock.receipt')
  return list
}
export function validate(cfg: Config, raw: unknown) {
  const result = z.array(policy).parse(raw)
  const required = rules(cfg)
  ensure(
    result.length === required.length &&
      required.every((r) => result.filter((p) => p.mode === r.mode && p.action === r.action).length === 1),
    400,
    'incomplete_or_ambiguous',
  )
  for (const r of result) {
    ensure(r.digest === packageHash(r.adapter), 400, 'package_mismatch')
    const proof = cfg.compatibility
    if (r.reuseMode === 'C' || r.evidenceReuseSeconds > 0)
      ensure(
        proof &&
          proof.tenant === cfg.tenant &&
          proof.resource === cfg.resource &&
          proof.client === cfg.downstream.id &&
          proof.scopes.includes(r.action) &&
          proof.adapters.some((x) => x.name === r.adapter && x.digest === r.digest) &&
          !cfg.toolBound.includes(r.action),
        409,
        'compatibility_review_required',
      )
    if (r.evidenceReuseSeconds)
      ensure(
        r.action === 'stock.read' &&
          !['position', 'delegated'].includes(r.mode) &&
          r.evidenceReuseSeconds <= Math.min(cfg.maxPropagationSeconds, proof?.lowRiskEvidenceSeconds ?? 0),
        400,
        'evidence_window_unsupported',
      )
    if (r.refreshSeconds)
      ensure(
        cfg.sharedVault?.rotateReads &&
          !cfg.dpop &&
          r.mode === 'portal' &&
          r.action === 'stock.read' &&
          r.adapter === 'oauth',
        400,
        'unsupported_rotation',
      )
    const machine = ['machine', 'reconcile'].includes(r.mode)
    ensure(
      machine === (r.adapter === 'machine') &&
        (!['position', 'delegated'].includes(r.mode) ||
          (r.action === 'stock.read' &&
            r.adapter === 'enterprise' &&
            !r.readReuseSeconds &&
            !r.coalesceReads)),
      400,
      'mode_unsupported',
    )
    if (cfg.dpop && !machine) ensure(r.adapter === 'oauth', 400, 'binding_required')
    if (cfg.remoteStock && r.mode === 'user' && r.action === 'stock.read')
      ensure(r.adapter === 'oauth', 400, 'delegation_policy_required')
    if (r.adapter !== 'oauth' && r.adapter !== 'machine') ensure(cfg[r.adapter], 400, 'not_installed')
    if (writes(r.action)) {
      ensure(
        !r.coalesceReads &&
          r.readReuseSeconds === 0 &&
          (r.writeReuse
            ? cfg.allowWriteReuse && r.adapter === 'existing' && r.writeReuseSeconds > 0
            : r.writeReuseSeconds === 0),
        400,
        'transaction_required',
      )
    } else ensure(!r.writeReuse && r.writeReuseSeconds === 0)
  }
  return result
}
function checkSources(cfg: Config, registered: readonly string[]) {
  if (!cfg.onboarding) return
  const ids = new Set([...registered, cfg.downstream.id, cfg.login.id])
  const keys = new Set([
    cfg.key,
    cfg.login.secret,
    cfg.downstream.secret,
    cfg.reconcileKey,
    cfg.eventsKey,
    cfg.receiptKey,
    cfg.screen?.secret,
    cfg.reconciler?.secret,
    cfg.remoteStock?.caller.secret,
    ...cfg.installations.flatMap((item) => [item.secret, item.callbackSecret]),
  ])
  const origins = new Set([cfg.origin, cfg.issuer, ...cfg.installations.map((item) => item.origin)])
  const names = new Set<string>()
  const endpoints = new Set<string>()
  for (const source of cfg.onboarding) {
    const installation = cfg.installations.find((x) => x.id === source.installation)
    ensure(installation && !names.has(source.id))
    names.add(source.id)
    if (source.client) {
      ensure(
        !ids.has(source.client.id) && !keys.has(source.client.secret) && source.resource !== cfg.resource,
      )
      ids.add(source.client.id)
      keys.add(source.client.secret)
    } else
      ensure(
        source.resource === cfg.resource && source.operations.every((op) => op.adapter === 'stock_order'),
      )
    ensure([...source.binders, ...source.users].every((user) => source.readers.includes(user)))
    ensure(
      !origins.has(new URL(source.resource).origin) &&
        !source.resource.endsWith('/') &&
        source.readers.every((actor) => cfg.subjects.some((s) => s.actor === actor)),
    )
    ensure(new Set(source.operations.map((op) => op.id)).size === source.operations.length)
    for (const op of source.operations) {
      const endpoint = source.resource + op.path
      ensure(!endpoints.has(endpoint))
      endpoints.add(endpoint)
      ensure(
        (op.effect === 'unknown' || (op.effect === 'read') === (op.action === 'stock.read')) &&
          installation.actions.includes(op.action),
      )
      checkOperationFields(op)
      ensure(!op.write || op.write.reviewers.every((actor) => cfg.subjects.some((s) => s.actor === actor)))
      ensure(
        op.clients.every((client) =>
          cfg.applications.some(
            (a) => a.id === client && a.mode === 'machine' && a.actions.includes(op.action),
          ),
        ),
      )
    }
  }
}

export function config(raw: unknown) {
  const c = settings.parse(raw)
  ensure(!c.sharedVault?.rotateReads || !c.dpop, 400, 'unsupported_rotation')
  const ids = [...c.applications, ...c.installations].map((a) => a.id)
  for (const i of c.installations) {
    if (i.administration) {
      ensure(
        new Set(i.administration.map((r) => r.actor)).size === i.administration.length &&
          i.administration.every(
            (r) => i.admins.includes(r.actor) && new Set(r.rights).size === r.rights.length,
          ),
        400,
        'invalid_administration',
      )
    }
    ensure(
      i.modes.length > 0 &&
        new Set(i.modes).size === i.modes.length &&
        (i.modes.every((m) => m === 'user') || (i.actions.includes('stock.read') && c.enterprise)),
      400,
      'mode_unsupported',
    )
  }
  if (c.procurement) {
    // A purchasing role is a separate business registration. It cannot borrow
    // a personal outbound token, callbacks or any other deployment credential.
    const clients = [
      c.downstream,
      c.login,
      c.screen,
      c.reconciler,
      c.remoteStock?.caller,
      c.enterprise?.client,
      c.existing?.client,
      c.exchange?.client,
    ].filter((x) => x !== undefined)
    const names = new Set([...ids, ...clients.map((x) => x.id)])
    const secrets = new Set([
      c.key,
      c.remoteStock?.callbackKey,
      c.reconcileKey,
      c.eventsKey,
      c.receiptKey,
      ...clients.map((x) => x.secret),
      ...c.installations.flatMap((x) => [x.secret, x.callbackSecret]),
    ])
    const actors = new Set<string>()
    ensure(
      ![
        c.origin,
        c.issuer,
        new URL(c.resource).origin,
        c.remoteStock?.origin,
        ...c.installations.map((x) => x.origin),
      ].includes(c.procurement.origin),
      400,
      'ambiguous_service',
    )
    for (const lane of c.procurement.lanes) {
      const name = JSON.stringify([lane.installation, lane.space, lane.actor])
      ensure(
        c.installations.some((x) => x.id === lane.installation) &&
          [lane.actor, lane.approver].every((actor) => c.subjects.some((s) => s.actor === actor)) &&
          (lane.mode === 'user'
            ? lane.actor === lane.approver && !lane.staffId
            : lane.actor !== lane.approver && !!lane.staffId) &&
          !actors.has(name) &&
          !names.has(lane.client.id) &&
          !secrets.has(lane.client.secret),
        400,
        'ambiguous_procurement',
      )
      actors.add(name)
      names.add(lane.client.id)
      secrets.add(lane.client.secret)
    }
  }
  if (c.remoteStock) {
    const remote = c.remoteStock
    const reserved = [...ids, c.downstream.id, c.login.id, c.screen?.id, c.reconciler?.id]
    ensure(
      ![c.origin, c.issuer, new URL(c.resource).origin, ...c.installations.map((x) => x.origin)].includes(
        remote.origin,
      ) &&
        !reserved.includes(remote.caller.id) &&
        !reserved.includes(remote.service) &&
        remote.caller.id !== remote.service &&
        remote.caller.secret !== remote.callbackKey &&
        ![
          c.downstream.secret,
          c.login.secret,
          c.screen?.secret,
          c.reconciler?.secret,
          ...c.installations.flatMap((x) => [x.secret, x.callbackSecret]),
        ].some((value) => value === remote.callbackKey || value === remote.caller.secret),
      400,
      'ambiguous_service',
    )
  }
  ensure(new Set(ids).size === ids.length && new Set(c.subjects.map((s) => s.sub)).size === c.subjects.length)
  ensure(
    new Set(c.applications.map((a) => a.actor)).size === c.applications.length,
    400,
    'ambiguous_application',
  )
  ensure(createPrivateKey(c.signer).asymmetricKeyType === 'ed25519')
  ensure(!c.applications.some((a) => a.mode === 'machine') || c.screen)
  checkSources(c, ids)
  validate(c, c.policy ?? rules(c))
  validateTools(c, c.tools ?? toolRules(c))
  return c
}
export type Principal = {
  boundAction?: Action
  channel: 'internal' | 'external' | 'reconcile'
  mode: Mode
  duty?: { assignment: string; position: string; team: string; sku: string; mode: 'position' | 'delegated' }
  actor: string
  application: string
  client: string
  authority: string
  issuedAt?: number
  authorityRevision?: number
  chain: string
  actions: Action[]
  redirect: string
  display: string
  interactive: boolean
  check: () => Promise<void>
  checkRegistration?: () => void
  dispatch?: (operationId: string | undefined, epoch: string, revision: number) => Promise<number>
}
export const item = z.strictObject({ sku: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/) })
export const submit = item.extend({ quantity: z.int().min(1).max(20) })
export const findByKey = z.strictObject({
  lookupBy: z.literal('businessKey'),
  businessKey: id,
  businessHash: key,
})
const lookup = z.union([z.strictObject({ operationId: id }), findByKey])
const cancel = z.strictObject({ original: id })
export const tools = [
  { name: 'stock_lookup', action: 'stock.read', label: '查询库存', schema: item },
  { name: 'submit_outbound', action: 'stock.submit', label: '申请出库', schema: submit },
  { name: 'get_outbound', action: 'stock.receipt', label: '查询出库回执', schema: lookup },
  { name: 'cancel_outbound', action: 'stock.cancel', label: '撤销出库申请', schema: cancel },
  { name: 'stock_availability', action: 'stock.read', label: '查询商品可用量', schema: item },
] as const
type ToolName = (typeof tools)[number]['name']
const fields: Record<ToolName, string[]> = {
  stock_lookup: ['sku', 'name', 'warehouse', 'unit', 'bin', 'available', 'updated'],
  stock_availability: ['sku', 'available', 'unit'],
  submit_outbound: ['operationId', 'status', 'revision', 'intentRevision', 'application'],
  cancel_outbound: ['operationId', 'status', 'revision', 'intentRevision', 'application'],
  get_outbound: [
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
}
export function toolRules(cfg: Config): Opening[] {
  const entries: Opening[] = rules(cfg).flatMap((r) =>
    tools
      .filter(
        (t) =>
          t.action === r.action &&
          (t.name !== 'stock_availability' || !['position', 'delegated', 'reconcile'].includes(r.mode)),
      )
      .map((t) => ({
        mode: r.mode,
        tool: t.name,
        version: 1 as const,
        enabled: t.name !== 'stock_availability',
        fields: [...fields[t.name]],
        // Reviewed openings follow the application identity, which remains
        // fixed across an independently approved issuer/client-id handover.
        clients: [
          ...cfg.applications
            .filter((c) => c.mode === r.mode && c.actions.includes(r.action))
            .map((c) => c.actor),
          ...cfg.installations
            .filter((c) => c.modes.some((m) => m === r.mode) && c.actions.includes(r.action))
            .map((c) => c.id),
          ...(r.mode === 'reconcile' && cfg.reconciler ? [cfg.reconciler.id] : []),
        ].sort(),
      })),
  )
  // This reviewed opening authorizes human confirmation at the installation.
  // The execution role and its business key are checked separately for each step.
  if (cfg.procurement)
    entries.push({
      mode: 'user',
      tool: 'purchase_fulfillment',
      version: 1,
      enabled: true,
      fields: ['reference', 'sku', 'quantity', 'destination', 'step', 'operationId', 'status', 'revision'],
      clients: [...new Set(cfg.procurement.lanes.map((l) => l.installation))].sort(),
    })
  return entries
}
function permittedFields(x: Opening, registered: Opening) {
  if (x.tool !== 'get_outbound' || !['user', 'portal'].includes(x.mode))
    return x.lookupOnly === undefined && JSON.stringify(x.fields) === JSON.stringify(registered.fields)
  if (x.lookupOnly !== undefined && x.mode !== 'portal') return false
  const required = ['operationId', 'status', 'revision']
  return (
    required.every((field) => x.fields.includes(field)) &&
    (!x.lookupOnly || x.fields.length === required.length) &&
    JSON.stringify(x.fields) === JSON.stringify(registered.fields.filter((field) => x.fields.includes(field)))
  )
}
export function validateTools(cfg: Config, raw: unknown) {
  const parsed = z.array(opening).parse(raw)
  const expected = toolRules(cfg)
  ensure(
    parsed.length === expected.length &&
      expected.every(
        (t) =>
          parsed.filter(
            (x) =>
              x.mode === t.mode &&
              x.tool === t.tool &&
              x.version === t.version &&
              permittedFields(x, t) &&
              (!x.enabled || x.clients.length > 0) &&
              x.clients.length === new Set(x.clients).size &&
              x.clients.every((client) => t.clients.includes(client)),
          ).length === 1,
      ),
    400,
    'tool_contract_mismatch',
  )
  return parsed
}
export type Arguments = Record<string, string | number>
export const businessHash = (action: Action, args: Arguments) =>
  sha(
    JSON.stringify([
      'v1',
      'warehouse',
      action,
      ...(action === 'stock.submit' ? [args.sku, args.quantity] : [args.original]),
    ]),
  )
export function owner(cfg: Config, p: Pick<Principal, 'channel' | 'application' | 'actor'>) {
  return sha(JSON.stringify([cfg.tenant, p.channel, p.application, p.actor]))
}
export function domain(
  cfg: Config,
  p: Principal,
  r: Policy,
  version: number,
  tool?: string,
  toolVersion?: number,
) {
  return sha(
    JSON.stringify([
      cfg.tenant,
      cfg.origin,
      cfg.issuer,
      cfg.resource,
      cfg.downstream.id,
      p.channel,
      p.mode,
      p.client,
      p.application,
      p.actor,
      p.authority,
      p.chain,
      p.redirect,
      ...(cfg.dpop ? [cfg.dpop.jkt] : []),
      version,
      r,
      ...(r.reuseMode === 'A'
        ? [resourcePath(cfg.tenant), tool ?? tools.find((t) => t.action === r.action)?.name, toolVersion ?? 1]
        : []),
    ]),
  )
}
