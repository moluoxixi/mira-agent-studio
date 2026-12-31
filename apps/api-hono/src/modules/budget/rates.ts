import type { Access } from '../access/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  amount,
  asObject,
  changed,
  choice,
  digest,
  found,
  hash,
  id,
  list,
  positive,
  shape,
  string,
  text,
  type Actor,
  type Json,
} from '../core/public.ts'
import { BudgetStore } from './store.generated.ts'

type Pricing = { config: Json; formatter: Intl.DateTimeFormat }

function date(formatter: Intl.DateTimeFormat, instant: number) {
  const fields = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]))
  return Date.UTC(Number(fields.year), Number(fields.month) - 1, Number(fields.day))
}
// Find the first represented instant of a local date, including midnight DST changes.
function start(formatter: Intl.DateTimeFormat, target: number) {
  let lower = target - 2 * 86400000,
    upper = target + 2 * 86400000
  while (lower < upper) {
    const mid = Math.floor((lower + upper) / 2)
    if (date(formatter, mid) < target) lower = mid + 1
    else upper = mid
  }
  return lower
}
export function periodWindow(formatter: Intl.DateTimeFormat, period: string, now: number) {
  if (period === 'lifetime') return [0, Number.MAX_SAFE_INTEGER]
  const local = date(formatter, now)
  const month = new Date(local)
  const y = month.getUTCFullYear(),
    m = month.getUTCMonth()
  const first = period === 'month' ? Date.UTC(y, m, 1) : local
  const last = period === 'month' ? Date.UTC(y, m + 1, 1) : local + 86400000
  return [start(formatter, first), start(formatter, last)]
}
const resources = new Set(['agent', 'job', 'model', 'staff'])
export type Subjects = {
  agent: string | null
  root: string | null
  model: string | null
  job: string | null
  staff: string | null
}
function matches(actor: Actor, rule: Views['BudgetRulesView'], purpose: string, subjects: Subjects) {
  const target = rule.subject,
    kind = rule.dimension
  const scopes: Record<string, (string | null)[]> = {
    tenant: [actor.tenant],
    space: [actor.space],
    member: [actor.actor],
    purpose: [purpose],
    agent: [subjects.agent, subjects.root],
    model: [subjects.model],
    job: [subjects.job],
    staff: [subjects.staff],
  }
  if (!Object.hasOwn(scopes, kind)) throw Failure.unavailable()
  return [...new Set(scopes[kind])].filter(
    (key): key is string => key !== null && (key === target || (resources.has(kind) && target === '*')),
  )
}
export class Rates {
  readonly #budgetStore: BudgetStore
  private readonly db: Database
  private readonly access: Access
  private readonly tenants = new Map<string, Pricing>()
  constructor(db: Database, access: Access) {
    this.#budgetStore = new BudgetStore(db)
    this.db = db
    this.access = access
  }
  install(tenant: string, config: Json) {
    if (Object.hasOwn(config, 'prices')) list(config, 'prices', 100000)
    const timeZone = Object.hasOwn(config, 'budgetZone') ? string(config, 'budgetZone') : undefined
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
    })
    this.tenants.set(tenant, { config, formatter })
    const threshold = Object.hasOwn(config, 'alertPercent') ? positive(config, 'alertPercent') : 80
    if (threshold > 100) throw Failure.invalid()
    this.installThreshold(tenant, 1, threshold)
    const rules = new Set([1])
    for (const raw of config.limits === undefined ? [] : list(config, 'limits', 100000)) {
      const limit = asObject(raw)
      shape(limit, 'rule', 'dimension', 'subject', 'period', 'limitE8')
      const revision = positive(limit, 'rule')
      if (rules.has(revision)) throw Failure.invalid()
      rules.add(revision)
      const scope = choice(
        limit,
        'dimension',
        'tenant',
        'space',
        'member',
        'purpose',
        'agent',
        'model',
        'job',
        'staff',
      )
      const target = text(limit, 'subject', 128)
      const period = choice(limit, 'period', 'day', 'month', 'lifetime')
      if (scope === 'tenant' && tenant !== target) throw Failure.invalid()
      const maximum = amount(limit, 'limitE8')
      const resource = resources.has(scope)
      if (resource && target !== '*') id(limit, 'subject')
      this.#budgetStore.budgetScope({
        tenantId: tenant,
        revision,
        limitE8: maximum,
        dimension: resource ? 'tenant' : scope,
        subject: target,
        period,
        resourceKind: resource ? scope : null,
      })
      this.installThreshold(tenant, revision, threshold)
      const saved = found(this.#budgetStore.budgetRuleGet({ tenantId: tenant, revision }))
      if (
        saved.limit_e8 !== maximum ||
        saved.period !== period ||
        saved.dimension !== scope ||
        saved.subject !== target
      )
        throw Failure.invalid()
    }
    if (this.#budgetStore.budgetRules({ tenantId: tenant }).length + 1 !== rules.size) throw Failure.invalid()
  }
  private installThreshold(tenant: string, revision: number, threshold: number) {
    this.#budgetStore.budgetThreshold({ tenantId: tenant, ruleRev: revision, threshold })
    if (
      this.#budgetStore.budgetThresholdGet({ tenantId: tenant, ruleRev: revision })?.threshold !== threshold
    )
      throw Failure.invalid()
  }
  cap(
    actor: Actor,
    purpose: string,
    origin: string,
    max: number,
    ledger: Views['BudgetBalanceView'],
    now: number,
    alreadyHeld: boolean,
    subjects: Subjects,
  ) {
    const { tenant } = actor
    for (const rule of this.#budgetStore.budgetRules({ tenantId: tenant })) {
      for (const target of matches(actor, rule, purpose, subjects)) {
        const { formatter } = found(this.tenants.get(tenant))
        const [start, end] = periodWindow(formatter, rule.period, now)
        const used = found(
          this.#budgetStore.budgetScopeUsage({
            kind: rule.dimension,
            target,
            tenantId: tenant,
            fromMs: start,
            untilMs: end,
            originKey: origin,
          }),
        ).amount
        this.checkLimit(actor, origin, rule.revision, rule.limit_e8, used, max)
      }
    }
    const rule = ledger.rule_rev
    const extra = found(
      this.#budgetStore.budgetAdditional({
        tenantId: tenant,
        ruleRev: rule,
        applicant: actor.actor,
        purpose,
        expiresMs: now,
        requestedMs: 0,
      }),
    ).amount
    const limit = extra + ledger.limit_e8,
      used = ledger.spent_e8 + ledger.held_e8
    if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(used)) throw Failure.unavailable()
    // A pending reservation is already part of the tenant ledger. It must also fit the new calendar period.
    const increment = alreadyHeld ? 0 : max
    this.checkLimit(actor, origin, rule, limit, used, increment)
    return limit
  }
  private checkLimit(
    actor: Actor,
    origin: string,
    rule: number,
    limit: number,
    used: number,
    increment: number,
  ) {
    if (increment > limit - used) this.reject(actor, origin, rule, 'limit')
    const percent = found(
      this.#budgetStore.budgetThresholdGet({ tenantId: actor.tenant, ruleRev: rule }),
    ).threshold
    if (limit > 0 && BigInt(used + increment) * 100n >= BigInt(limit) * BigInt(percent))
      this.alert(actor, origin, rule, 'threshold')
  }
  alert(actor: Actor, origin: string, rule: number, kind: string) {
    this.#budgetStore.budgetAlarm({
      tenantId: actor.tenant,
      alertId: Database.id(),
      ruleRev: rule,
      originRef: hash(actor.tenant, origin),
      kind,
      createdMs: Date.now(),
    })
  }
  private reject(actor: Actor, origin: string, rule: number, kind: string): never {
    this.db.afterRejection(() => this.alert(actor, origin, rule, kind))
    if (kind === 'unpriced') throw new Failure(503, 'PRICE_UNAVAILABLE')
    throw new Failure(429, 'BUDGET_EXCEEDED')
  }
  quote(actor: Actor, origin: string, purpose: string, maximum: number, now: number, tokenRate?: number) {
    const { tenant } = actor
    const { config } = found(this.tenants.get(tenant))
    const { access } = this
    if (config.prices === undefined && access.rehearsal()) {
      this.#budgetStore.budgetPrice({ tenantId: tenant, purpose })
      if (
        found(this.#budgetStore.budgetRateGet({ tenantId: tenant, purpose, revision: 1 })).source_ref != null
      )
        this.reject(actor, origin, 1, 'unpriced')
      return 1
    }
    let selected: Json | undefined
    for (const raw of config.prices === undefined ? [] : list(config, 'prices', 100000)) {
      const price = asObject(raw)
      if (price.purpose !== purpose) continue
      const start = amount(price, 'validFrom'),
        end = positive(price, 'validUntil')
      if (start <= now && now < end) {
        if (selected) this.reject(actor, origin, 1, 'unpriced')
        selected = price
      }
    }
    if (!selected) this.reject(actor, origin, 1, 'unpriced')
    const revision = positive(selected, 'revision'),
      rate = amount(selected, 'rateE8'),
      unit = id(selected, 'unit')
    id(selected, 'source')
    if (
      selected.currency !== 'CNY' ||
      (rate === 0) !== (maximum === 0) ||
      (rate !== 0 && maximum % rate !== 0) ||
      (purpose.startsWith('model.') &&
        (unit !== 'token' || (tokenRate !== undefined && rate !== tokenRate))) ||
      ((purpose.startsWith('knowledge.') || purpose.startsWith('enterprise.') || purpose === 'a2a.send') &&
        (unit !== 'request' || rate !== maximum)) ||
      (purpose.startsWith('runtime.') && (unit !== 'E8' || rate !== 1))
    )
      this.reject(actor, origin, 1, 'unpriced')
    const row = this.#budgetStore.budgetRateGet({ tenantId: tenant, purpose, revision })
    if (!row) {
      const evidence = access.store(tenant, 'budget.price', selected)
      changed(
        this.#budgetStore.budgetRate({
          tenantId: tenant,
          purpose,
          revision,
          unit,
          rateE8: rate,
          validFrom: amount(selected, 'validFrom'),
          validUntil: positive(selected, 'validUntil'),
          sourceRef: evidence,
        }),
      )
    } else if (
      row.source_ref === null ||
      digest(selected) !== digest(access.load(tenant, 'budget.price', row.source_ref))
    )
      this.reject(actor, origin, 1, 'unpriced')
    return revision
  }
}
