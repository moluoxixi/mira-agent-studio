// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.
import type { BoundStatements } from '../core/public.ts'

const views = {
  BudgetBalanceView: { limit_e8: 'int', currency: 'text', held_e8: 'int', spent_e8: 'int', revision: 'int', rule_rev: 'int' },
  BudgetCallView: { tenant_id: 'text', origin_key: 'text', purpose: 'text', producer: 'text', payer: 'text', space_id: 'text?', price_rev: 'int', rule_rev: 'int', max_e8: 'int', state: 'text', reserved_ms: 'int', sent_ms: 'int?', request_digest: 'text?', send_deadline: 'int?', purpose_group: 'text?', scoped_agent: 'text?', scoped_root: 'text?', scoped_model: 'text?', scoped_job: 'text?', scoped_staff: 'text?', amount_e8: 'int?', revision: 'int?', source: 'text?' },
  BudgetPreviousView: { revision: 'int', amount_e8: 'int' },
  BudgetRateGetView: { tenant_id: 'text', purpose: 'text', revision: 'int', unit: 'text', currency: 'text', rate_e8: 'int', valid_from: 'int', valid_until: 'int', source_ref: 'text?' },
  BudgetRulesView: { revision: 'int', limit_e8: 'int', dimension: 'text', subject: 'text?', period: 'text' },
  BudgetScopeUsageView: { amount: 'int' },
  BudgetAlertsView: { alertId: 'text', rule: 'int', kind: 'text', createdAt: 'int' },
  BudgetThresholdGetView: { threshold: 'int' },
  BudgetBaselinesView: { baselineId: 'text', purpose: 'text', amountE8: 'int', startMs: 'int', endMs: 'int', samples: 'int', recordedMs: 'int' },
  BudgetRequestView: { tenant_id: 'text', exception_id: 'text', rule_rev: 'int', applicant: 'text', reviewer: 'text?', purpose: 'text', amount_e8: 'int', state: 'text', revision: 'int', expires_ms: 'int', requested_ms: 'int' },
  BudgetRequestsView: { exceptionId: 'text', applicant: 'text', purpose: 'text', amountE8: 'int', expiresMs: 'int', state: 'text', revision: 'int', requestedMs: 'int', ruleRevision: 'int', currentRule: 'int' },
  BudgetLedgerView: { origin_key: 'text', purpose: 'text', max_e8: 'int', state: 'text', price_rev: 'int', reserved_ms: 'int', amount_e8: 'int?', revision: 'int?', source: 'text?' },
  BudgetNextRuleView: { last: 'int?' },
  BudgetMineTotalsView: { calls: 'int', covered: 'int', heldE8: 'int', spentE8: 'int' },
  BudgetMineView: { origin_key: 'text', purpose: 'text', state: 'text', reserved_ms: 'int', covered: 'int', price_rev: 'int', rule_rev: 'int', max_e8: 'int?', amount_e8: 'int?', revision: 'int?' },
} as const

export class BudgetStore {
  readonly #db: BoundStatements
  constructor(db: BoundStatements) { this.#db = db }
  budgetRule(q: Readonly<{ tenantId: string, limitE8: number }>) {
    return this.#db.writeBound('budget.rule', 'tenant int', [q.tenantId, q.limitE8])
  }
  budgetInit(q: Readonly<{ tenantId: string }>) {
    return this.#db.writeBound('budget.init', 'tenant', [q.tenantId])
  }
  budgetPrice(q: Readonly<{ tenantId: string, purpose: string }>) {
    return this.#db.writeBound('budget.price', 'tenant text', [q.tenantId, q.purpose])
  }
  budgetBalance(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('budget.balance', 'tenant', [q.tenantId], views.BudgetBalanceView)
  }
  budgetCall(q: Readonly<{ tenantId: string, originKey: string }>) {
    return this.#db.readBound('budget.call', 'tenant text', [q.tenantId, q.originKey], views.BudgetCallView)
  }
  budgetReserve(q: Readonly<{ heldE8: number, tenantId: string, revision: number, spentE8: number, maxE8: number }>) {
    return this.#db.writeBound('budget.reserve', 'int tenant int int int', [q.heldE8, q.tenantId, q.revision, q.spentE8, q.maxE8])
  }
  budgetHold(q: Readonly<{ tenantId: string, originKey: string, amountE8: number }>) {
    return this.#db.writeBound('budget.hold', 'tenant text int', [q.tenantId, q.originKey, q.amountE8])
  }
  budgetSent(q: Readonly<{ sentMs: number | null, tenantId: string, originKey: string }>) {
    return this.#db.writeBound('budget.sent', 'int? tenant text', [q.sentMs, q.tenantId, q.originKey])
  }
  budgetFinish(q: Readonly<{ state: string, tenantId: string, originKey: string, previousState: string }>) {
    return this.#db.writeBound('budget.finish', 'text tenant text text', [q.state, q.tenantId, q.originKey, q.previousState])
  }
  budgetClear(q: Readonly<{ tenantId: string, originKey: string, amountE8: number }>) {
    return this.#db.writeBound('budget.clear', 'tenant text int', [q.tenantId, q.originKey, q.amountE8])
  }
  budgetPost(q: Readonly<{ heldE8: number, spentE8: number, tenantId: string, previousHeldE8: number, previousSpentE8: number }>) {
    return this.#db.writeBound('budget.post', 'int int tenant int int', [q.heldE8, q.spentE8, q.tenantId, q.previousHeldE8, q.previousSpentE8])
  }
  budgetReport(q: Readonly<{ tenantId: string, originKey: string, revision: number, source: string, amountE8: number, receivedMs: number }>) {
    return this.#db.writeBound('budget.report', 'tenant text int text int int', [q.tenantId, q.originKey, q.revision, q.source, q.amountE8, q.receivedMs])
  }
  budgetSettle(q: Readonly<{ tenantId: string, originKey: string }>) {
    return this.#db.writeBound('budget.settle', 'tenant text', [q.tenantId, q.originKey])
  }
  budgetInvoice(q: Readonly<{ tenantId: string, originKey: string, reportRev: number, operator: string, deltaE8: number }>) {
    return this.#db.writeBound('budget.invoice', 'tenant text int text int', [q.tenantId, q.originKey, q.reportRev, q.operator, q.deltaE8])
  }
  budgetCorrect(q: Readonly<{ reportRev: number, tenantId: string, originKey: string, previousReportRev: number }>) {
    return this.#db.writeBound('budget.correct', 'int tenant text int', [q.reportRev, q.tenantId, q.originKey, q.previousReportRev])
  }
  budgetPrevious(q: Readonly<{ tenantId: string, originKey: string, source: string }>) {
    return this.#db.readBound('budget.previous', 'tenant text text', [q.tenantId, q.originKey, q.source], views.BudgetPreviousView)
  }
  budgetRate(q: Readonly<{ tenantId: string, purpose: string, revision: number, unit: string, rateE8: number, validFrom: number, validUntil: number, sourceRef: string | null }>) {
    return this.#db.writeBound('budget.rate', 'tenant text int text int int int text?', [q.tenantId, q.purpose, q.revision, q.unit, q.rateE8, q.validFrom, q.validUntil, q.sourceRef])
  }
  budgetRateGet(q: Readonly<{ tenantId: string, purpose: string, revision: number }>) {
    return this.#db.readBound('budget.rateGet', 'tenant text int', [q.tenantId, q.purpose, q.revision], views.BudgetRateGetView)
  }
  budgetHoldCall(q: Readonly<{ tenantId: string, originKey: string, originRef: string, purpose: string, producer: string, payer: string, spaceId: string | null, priceRev: number, ruleRev: number, maxE8: number, reservedMs: number, requestDigest: string | null, sendDeadline: number | null, purposeGroup: string | null, scopedAgent: string | null, scopedRoot: string | null, scopedModel: string | null, scopedJob: string | null, scopedStaff: string | null }>) {
    return this.#db.writeBound('budget.holdCall', 'tenant text text text text text text? int int int int text? int? text? text? text? text? text? text?', [q.tenantId, q.originKey, q.originRef, q.purpose, q.producer, q.payer, q.spaceId, q.priceRev, q.ruleRev, q.maxE8, q.reservedMs, q.requestDigest, q.sendDeadline, q.purposeGroup, q.scopedAgent, q.scopedRoot, q.scopedModel, q.scopedJob, q.scopedStaff])
  }
  budgetMetric(q: Readonly<{ tenantId: string, originKey: string, reportRev: number, quantity: number }>) {
    return this.#db.writeBound('budget.metric', 'tenant text int int', [q.tenantId, q.originKey, q.reportRev, q.quantity])
  }
  budgetQuantity(q: Readonly<{ tenantId: string, originKey: string, quantity: number, unit: string }>) {
    return this.#db.writeBound('budget.quantity', 'tenant text int text', [q.tenantId, q.originKey, q.quantity, q.unit])
  }
  budgetItem(q: Readonly<{ tenantId: string, originKey: string, reportRev: number, payer: string, priceRev: number, ruleRev: number, deltaE8: number }>) {
    return this.#db.writeBound('budget.item', 'tenant text int text int int int', [q.tenantId, q.originKey, q.reportRev, q.payer, q.priceRev, q.ruleRev, q.deltaE8])
  }
  budgetScope(q: Readonly<{ tenantId: string, revision: number, limitE8: number, dimension: string, subject: string | null, period: string, resourceKind: string | null }>) {
    return this.#db.writeBound('budget.scope', 'tenant int int text text? text text?', [q.tenantId, q.revision, q.limitE8, q.dimension, q.subject, q.period, q.resourceKind])
  }
  budgetRules(q: Readonly<{ tenantId: string }>) {
    return this.#db.listBound('budget.rules', 'tenant', [q.tenantId], views.BudgetRulesView)
  }
  budgetRuleGet(q: Readonly<{ tenantId: string, revision: number }>) {
    return this.#db.readBound('budget.ruleGet', 'tenant int', [q.tenantId, q.revision], views.BudgetRulesView)
  }
  budgetScopeUsage(q: Readonly<{ kind: string, target: string, tenantId: string, fromMs: number, untilMs: number, originKey: string }>) {
    return this.#db.readBound('budget.scopeUsage', 'text text tenant int int text', [q.kind, q.target, q.tenantId, q.fromMs, q.untilMs, q.originKey], views.BudgetScopeUsageView)
  }
  budgetThreshold(q: Readonly<{ tenantId: string, ruleRev: number, threshold: number }>) {
    return this.#db.writeBound('budget.threshold', 'tenant int int', [q.tenantId, q.ruleRev, q.threshold])
  }
  budgetAlarm(q: Readonly<{ tenantId: string, alertId: string, ruleRev: number, originRef: string, kind: string, createdMs: number }>) {
    return this.#db.writeBound('budget.alarm', 'tenant text int text text int', [q.tenantId, q.alertId, q.ruleRev, q.originRef, q.kind, q.createdMs])
  }
  budgetAlerts(q: Readonly<{ tenantId: string, createdMs: number }>) {
    return this.#db.listBound('budget.alerts', 'tenant int', [q.tenantId, q.createdMs], views.BudgetAlertsView)
  }
  budgetAlertsAt(q: Readonly<{ tenantId: string, createdMs: number }>) {
    return this.#db.listBound('budget.alertsAt', 'tenant int', [q.tenantId, q.createdMs], views.BudgetAlertsView)
  }
  budgetThresholdGet(q: Readonly<{ tenantId: string, ruleRev: number }>) {
    return this.#db.readBound('budget.thresholdGet', 'tenant int', [q.tenantId, q.ruleRev], views.BudgetThresholdGetView)
  }
  budgetBaseline(q: Readonly<{ tenantId: string, baselineId: string, purpose: string, amountE8: number, startMs: number, endMs: number, samples: number, operator: string, recordedMs: number }>) {
    return this.#db.writeBound('budget.baseline', 'tenant text text int int int int text int', [q.tenantId, q.baselineId, q.purpose, q.amountE8, q.startMs, q.endMs, q.samples, q.operator, q.recordedMs])
  }
  budgetBaselines(q: Readonly<{ tenantId: string, recordedMs: number }>) {
    return this.#db.listBound('budget.baselines', 'tenant int', [q.tenantId, q.recordedMs], views.BudgetBaselinesView)
  }
  budgetBaselinesAt(q: Readonly<{ tenantId: string, recordedMs: number }>) {
    return this.#db.listBound('budget.baselinesAt', 'tenant int', [q.tenantId, q.recordedMs], views.BudgetBaselinesView)
  }
  budgetException(q: Readonly<{ tenantId: string, exceptionId: string, ruleRev: number, applicant: string, purpose: string, amountE8: number, expiresMs: number, requestedMs: number }>) {
    return this.#db.writeBound('budget.exception', 'tenant text int text text int int int', [q.tenantId, q.exceptionId, q.ruleRev, q.applicant, q.purpose, q.amountE8, q.expiresMs, q.requestedMs])
  }
  budgetRequest(q: Readonly<{ tenantId: string, exceptionId: string }>) {
    return this.#db.readBound('budget.request', 'tenant text', [q.tenantId, q.exceptionId], views.BudgetRequestView)
  }
  budgetDecide(q: Readonly<{ reviewer: string | null, state: string, tenantId: string, exceptionId: string, revision: number, expiresMs: number }>) {
    return this.#db.writeBound('budget.decide', 'text? text tenant text int int', [q.reviewer, q.state, q.tenantId, q.exceptionId, q.revision, q.expiresMs])
  }
  budgetAdditional(q: Readonly<{ tenantId: string, ruleRev: number, applicant: string, purpose: string, expiresMs: number, requestedMs: number }>) {
    return this.#db.readBound('budget.additional', 'tenant int text text int int', [q.tenantId, q.ruleRev, q.applicant, q.purpose, q.expiresMs, q.requestedMs], views.BudgetScopeUsageView)
  }
  budgetRequests(q: Readonly<{ tenantId: string, allApplicants: number, applicant: string, exceptionId: string, pendingOnly: number, expiresMs: number, requestedMs: number }>) {
    return this.#db.listBound('budget.requests', 'tenant int text text text int int text int', [q.tenantId, q.allApplicants, q.applicant, q.exceptionId, q.exceptionId, q.pendingOnly, q.expiresMs, q.applicant, q.requestedMs], views.BudgetRequestsView)
  }
  budgetRequestsAt(q: Readonly<{ tenantId: string, allApplicants: number, applicant: string, exceptionId: string, pendingOnly: number, expiresMs: number, requestedMs: number }>) {
    return this.#db.listBound('budget.requestsAt', 'tenant int text text text int int text int', [q.tenantId, q.allApplicants, q.applicant, q.exceptionId, q.exceptionId, q.pendingOnly, q.expiresMs, q.applicant, q.requestedMs], views.BudgetRequestsView)
  }
  budgetLedger(q: Readonly<{ tenantId: string, reservedMs: number }>) {
    return this.#db.listBound('budget.ledger', 'tenant int', [q.tenantId, q.reservedMs], views.BudgetLedgerView)
  }
  budgetLedgerAt(q: Readonly<{ tenantId: string, reservedMs: number }>) {
    return this.#db.listBound('budget.ledgerAt', 'tenant int', [q.tenantId, q.reservedMs], views.BudgetLedgerView)
  }
  budgetNextRule(q: Readonly<{ tenantId: string }>) {
    return this.#db.readBound('budget.nextRule', 'tenant', [q.tenantId], views.BudgetNextRuleView)
  }
  budgetNewQuota(q: Readonly<{ tenantId: string, revision: number, limitE8: number }>) {
    return this.#db.writeBound('budget.newQuota', 'tenant int int', [q.tenantId, q.revision, q.limitE8])
  }
  budgetSetQuota(q: Readonly<{ ruleRev: number, tenantId: string, revision: number, spentE8: number }>) {
    return this.#db.writeBound('budget.setQuota', 'int tenant int int', [q.ruleRev, q.tenantId, q.revision, q.spentE8])
  }
  budgetMineTotals(q: Readonly<{ tenantId: string, producer: string }>) {
    return this.#db.readBound('budget.mineTotals', 'tenant text', [q.tenantId, q.producer], views.BudgetMineTotalsView)
  }
  budgetMine(q: Readonly<{ tenantId: string, producer: string, reservedMs: number }>) {
    return this.#db.listBound('budget.mine', 'tenant text int', [q.tenantId, q.producer, q.reservedMs], views.BudgetMineView)
  }
  budgetMineAt(q: Readonly<{ tenantId: string, producer: string, reservedMs: number }>) {
    return this.#db.listBound('budget.mineAt', 'tenant text int', [q.tenantId, q.producer, q.reservedMs], views.BudgetMineView)
  }
}
