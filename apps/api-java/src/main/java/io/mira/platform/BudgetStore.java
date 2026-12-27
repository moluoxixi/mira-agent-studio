// Generated from platform/v1/migrations/db03/*/queries.json by db03-manifest.mjs. Do not edit.
package io.mira.platform;

final class BudgetStore {
    private final BoundStatements db;
    BudgetStore(BoundStatements db) { this.db = db; }
    record BudgetRule(String tenantId, long limitE8) {}
    int write(BudgetRule q) {
        return db.writeBound("budget.rule", "tenant int", q.tenantId(), q.limitE8());
    }
    record BudgetInit(String tenantId) {}
    int write(BudgetInit q) {
        return db.writeBound("budget.init", "tenant", q.tenantId());
    }
    record BudgetPrice(String tenantId, String purpose) {}
    int write(BudgetPrice q) {
        return db.writeBound("budget.price", "tenant text", q.tenantId(), q.purpose());
    }
    record BudgetBalanceView(long limit_e8, String currency, long held_e8, long spent_e8, long revision, long rule_rev) {}
    private static BudgetBalanceView decodeBudgetBalanceView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetBalanceView(r.integer(1), r.text(2), r.integer(3), r.integer(4), r.integer(5), r.integer(6));
    }
    record BudgetBalance(String tenantId) {}
    BudgetBalanceView read(BudgetBalance q) {
        return db.readBound("budget.balance", "tenant", BudgetStore::decodeBudgetBalanceView, q.tenantId());
    }
    record BudgetCallView(String tenant_id, String origin_key, String purpose, String producer, String payer, String space_id, long price_rev, long rule_rev, long max_e8, String state, long reserved_ms, Long sent_ms, String request_digest, Long send_deadline, String purpose_group, String scoped_agent, String scoped_root, String scoped_model, String scoped_job, String scoped_staff, Long amount_e8, Long revision, String source) {}
    private static BudgetCallView decodeBudgetCallView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetCallView(r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.optionalText(6), r.integer(7), r.integer(8), r.integer(9), r.text(10), r.integer(11), r.optionalInteger(12), r.optionalText(13), r.optionalInteger(14), r.optionalText(15), r.optionalText(16), r.optionalText(17), r.optionalText(18), r.optionalText(19), r.optionalText(20), r.optionalInteger(21), r.optionalInteger(22), r.optionalText(23));
    }
    record BudgetCall(String tenantId, String originKey) {}
    BudgetCallView read(BudgetCall q) {
        return db.readBound("budget.call", "tenant text", BudgetStore::decodeBudgetCallView, q.tenantId(), q.originKey());
    }
    record BudgetReserve(long heldE8, String tenantId, long revision, long spentE8, long maxE8) {}
    int write(BudgetReserve q) {
        return db.writeBound("budget.reserve", "int tenant int int int", q.heldE8(), q.tenantId(), q.revision(), q.spentE8(), q.maxE8());
    }
    record BudgetHold(String tenantId, String originKey, long amountE8) {}
    int write(BudgetHold q) {
        return db.writeBound("budget.hold", "tenant text int", q.tenantId(), q.originKey(), q.amountE8());
    }
    record BudgetSent(Long sentMs, String tenantId, String originKey) {}
    int write(BudgetSent q) {
        return db.writeBound("budget.sent", "int? tenant text", q.sentMs(), q.tenantId(), q.originKey());
    }
    record BudgetFinish(String state, String tenantId, String originKey, String previousState) {}
    int write(BudgetFinish q) {
        return db.writeBound("budget.finish", "text tenant text text", q.state(), q.tenantId(), q.originKey(), q.previousState());
    }
    record BudgetClear(String tenantId, String originKey, long amountE8) {}
    int write(BudgetClear q) {
        return db.writeBound("budget.clear", "tenant text int", q.tenantId(), q.originKey(), q.amountE8());
    }
    record BudgetPost(long heldE8, long spentE8, String tenantId, long previousHeldE8, long previousSpentE8) {}
    int write(BudgetPost q) {
        return db.writeBound("budget.post", "int int tenant int int", q.heldE8(), q.spentE8(), q.tenantId(), q.previousHeldE8(), q.previousSpentE8());
    }
    record BudgetReport(String tenantId, String originKey, long revision, String source, long amountE8, long receivedMs) {}
    int write(BudgetReport q) {
        return db.writeBound("budget.report", "tenant text int text int int", q.tenantId(), q.originKey(), q.revision(), q.source(), q.amountE8(), q.receivedMs());
    }
    record BudgetSettle(String tenantId, String originKey) {}
    int write(BudgetSettle q) {
        return db.writeBound("budget.settle", "tenant text", q.tenantId(), q.originKey());
    }
    record BudgetInvoice(String tenantId, String originKey, long reportRev, String operator, long deltaE8) {}
    int write(BudgetInvoice q) {
        return db.writeBound("budget.invoice", "tenant text int text int", q.tenantId(), q.originKey(), q.reportRev(), q.operator(), q.deltaE8());
    }
    record BudgetCorrect(long reportRev, String tenantId, String originKey, long previousReportRev) {}
    int write(BudgetCorrect q) {
        return db.writeBound("budget.correct", "int tenant text int", q.reportRev(), q.tenantId(), q.originKey(), q.previousReportRev());
    }
    record BudgetPreviousView(long revision, long amount_e8) {}
    private static BudgetPreviousView decodeBudgetPreviousView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetPreviousView(r.integer(1), r.integer(2));
    }
    record BudgetPrevious(String tenantId, String originKey, String source) {}
    BudgetPreviousView read(BudgetPrevious q) {
        return db.readBound("budget.previous", "tenant text text", BudgetStore::decodeBudgetPreviousView, q.tenantId(), q.originKey(), q.source());
    }
    record BudgetRate(String tenantId, String purpose, long revision, String unit, long rateE8, long validFrom, long validUntil, String sourceRef) {}
    int write(BudgetRate q) {
        return db.writeBound("budget.rate", "tenant text int text int int int text?", q.tenantId(), q.purpose(), q.revision(), q.unit(), q.rateE8(), q.validFrom(), q.validUntil(), q.sourceRef());
    }
    record BudgetRateGetView(String tenant_id, String purpose, long revision, String unit, String currency, long rate_e8, long valid_from, long valid_until, String source_ref) {}
    private static BudgetRateGetView decodeBudgetRateGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetRateGetView(r.text(1), r.text(2), r.integer(3), r.text(4), r.text(5), r.integer(6), r.integer(7), r.integer(8), r.optionalText(9));
    }
    record BudgetRateGet(String tenantId, String purpose, long revision) {}
    BudgetRateGetView read(BudgetRateGet q) {
        return db.readBound("budget.rateGet", "tenant text int", BudgetStore::decodeBudgetRateGetView, q.tenantId(), q.purpose(), q.revision());
    }
    record BudgetHoldCall(String tenantId, String originKey, String originRef, String purpose, String producer, String payer, String spaceId, long priceRev, long ruleRev, long maxE8, long reservedMs, String requestDigest, Long sendDeadline, String purposeGroup, String scopedAgent, String scopedRoot, String scopedModel, String scopedJob, String scopedStaff) {}
    int write(BudgetHoldCall q) {
        return db.writeBound("budget.holdCall", "tenant text text text text text text? int int int int text? int? text? text? text? text? text? text?", q.tenantId(), q.originKey(), q.originRef(), q.purpose(), q.producer(), q.payer(), q.spaceId(), q.priceRev(), q.ruleRev(), q.maxE8(), q.reservedMs(), q.requestDigest(), q.sendDeadline(), q.purposeGroup(), q.scopedAgent(), q.scopedRoot(), q.scopedModel(), q.scopedJob(), q.scopedStaff());
    }
    record BudgetMetric(String tenantId, String originKey, long reportRev, long quantity) {}
    int write(BudgetMetric q) {
        return db.writeBound("budget.metric", "tenant text int int", q.tenantId(), q.originKey(), q.reportRev(), q.quantity());
    }
    record BudgetQuantity(String tenantId, String originKey, long quantity, String unit) {}
    int write(BudgetQuantity q) {
        return db.writeBound("budget.quantity", "tenant text int text", q.tenantId(), q.originKey(), q.quantity(), q.unit());
    }
    record BudgetItem(String tenantId, String originKey, long reportRev, String payer, long priceRev, long ruleRev, long deltaE8) {}
    int write(BudgetItem q) {
        return db.writeBound("budget.item", "tenant text int text int int int", q.tenantId(), q.originKey(), q.reportRev(), q.payer(), q.priceRev(), q.ruleRev(), q.deltaE8());
    }
    record BudgetScope(String tenantId, long revision, long limitE8, String dimension, String subject, String period, String resourceKind) {}
    int write(BudgetScope q) {
        return db.writeBound("budget.scope", "tenant int int text text? text text?", q.tenantId(), q.revision(), q.limitE8(), q.dimension(), q.subject(), q.period(), q.resourceKind());
    }
    record BudgetRulesView(long revision, long limit_e8, String dimension, String subject, String period) {}
    private static BudgetRulesView decodeBudgetRulesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetRulesView(r.integer(1), r.integer(2), r.text(3), r.optionalText(4), r.text(5));
    }
    record BudgetRules(String tenantId) {}
    java.util.List<BudgetRulesView> list(BudgetRules q) {
        return db.listBound("budget.rules", "tenant", BudgetStore::decodeBudgetRulesView, q.tenantId());
    }
    record BudgetRuleGet(String tenantId, long revision) {}
    BudgetRulesView read(BudgetRuleGet q) {
        return db.readBound("budget.ruleGet", "tenant int", BudgetStore::decodeBudgetRulesView, q.tenantId(), q.revision());
    }
    record BudgetScopeUsageView(long amount) {}
    private static BudgetScopeUsageView decodeBudgetScopeUsageView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetScopeUsageView(r.integer(1));
    }
    record BudgetScopeUsage(String kind, String target, String tenantId, long fromMs, long untilMs, String originKey) {}
    BudgetScopeUsageView read(BudgetScopeUsage q) {
        return db.readBound("budget.scopeUsage", "text text tenant int int text", BudgetStore::decodeBudgetScopeUsageView, q.kind(), q.target(), q.tenantId(), q.fromMs(), q.untilMs(), q.originKey());
    }
    record BudgetThreshold(String tenantId, long ruleRev, long threshold) {}
    int write(BudgetThreshold q) {
        return db.writeBound("budget.threshold", "tenant int int", q.tenantId(), q.ruleRev(), q.threshold());
    }
    record BudgetAlarm(String tenantId, String alertId, long ruleRev, String originRef, String kind, long createdMs) {}
    int write(BudgetAlarm q) {
        return db.writeBound("budget.alarm", "tenant text int text text int", q.tenantId(), q.alertId(), q.ruleRev(), q.originRef(), q.kind(), q.createdMs());
    }
    record BudgetAlertsView(String alertId, long rule, String kind, long createdAt) {}
    private static BudgetAlertsView decodeBudgetAlertsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetAlertsView(r.text(1), r.integer(2), r.text(3), r.integer(4));
    }
    record BudgetAlerts(String tenantId, long createdMs) {}
    java.util.List<BudgetAlertsView> list(BudgetAlerts q) {
        return db.listBound("budget.alerts", "tenant int", BudgetStore::decodeBudgetAlertsView, q.tenantId(), q.createdMs());
    }
    record BudgetAlertsAt(String tenantId, long createdMs) {}
    java.util.List<BudgetAlertsView> list(BudgetAlertsAt q) {
        return db.listBound("budget.alertsAt", "tenant int", BudgetStore::decodeBudgetAlertsView, q.tenantId(), q.createdMs());
    }
    record BudgetThresholdGetView(long threshold) {}
    private static BudgetThresholdGetView decodeBudgetThresholdGetView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetThresholdGetView(r.integer(1));
    }
    record BudgetThresholdGet(String tenantId, long ruleRev) {}
    BudgetThresholdGetView read(BudgetThresholdGet q) {
        return db.readBound("budget.thresholdGet", "tenant int", BudgetStore::decodeBudgetThresholdGetView, q.tenantId(), q.ruleRev());
    }
    record BudgetBaseline(String tenantId, String baselineId, String purpose, long amountE8, long startMs, long endMs, long samples, String operator, long recordedMs) {}
    int write(BudgetBaseline q) {
        return db.writeBound("budget.baseline", "tenant text text int int int int text int", q.tenantId(), q.baselineId(), q.purpose(), q.amountE8(), q.startMs(), q.endMs(), q.samples(), q.operator(), q.recordedMs());
    }
    record BudgetBaselinesView(String baselineId, String purpose, long amountE8, long startMs, long endMs, long samples, long recordedMs) {}
    private static BudgetBaselinesView decodeBudgetBaselinesView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetBaselinesView(r.text(1), r.text(2), r.integer(3), r.integer(4), r.integer(5), r.integer(6), r.integer(7));
    }
    record BudgetBaselines(String tenantId, long recordedMs) {}
    java.util.List<BudgetBaselinesView> list(BudgetBaselines q) {
        return db.listBound("budget.baselines", "tenant int", BudgetStore::decodeBudgetBaselinesView, q.tenantId(), q.recordedMs());
    }
    record BudgetBaselinesAt(String tenantId, long recordedMs) {}
    java.util.List<BudgetBaselinesView> list(BudgetBaselinesAt q) {
        return db.listBound("budget.baselinesAt", "tenant int", BudgetStore::decodeBudgetBaselinesView, q.tenantId(), q.recordedMs());
    }
    record BudgetException(String tenantId, String exceptionId, long ruleRev, String applicant, String purpose, long amountE8, long expiresMs, long requestedMs) {}
    int write(BudgetException q) {
        return db.writeBound("budget.exception", "tenant text int text text int int int", q.tenantId(), q.exceptionId(), q.ruleRev(), q.applicant(), q.purpose(), q.amountE8(), q.expiresMs(), q.requestedMs());
    }
    record BudgetRequestView(String tenant_id, String exception_id, long rule_rev, String applicant, String reviewer, String purpose, long amount_e8, String state, long revision, long expires_ms, long requested_ms) {}
    private static BudgetRequestView decodeBudgetRequestView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetRequestView(r.text(1), r.text(2), r.integer(3), r.text(4), r.optionalText(5), r.text(6), r.integer(7), r.text(8), r.integer(9), r.integer(10), r.integer(11));
    }
    record BudgetRequest(String tenantId, String exceptionId) {}
    BudgetRequestView read(BudgetRequest q) {
        return db.readBound("budget.request", "tenant text", BudgetStore::decodeBudgetRequestView, q.tenantId(), q.exceptionId());
    }
    record BudgetDecide(String reviewer, String state, String tenantId, String exceptionId, long revision, long expiresMs) {}
    int write(BudgetDecide q) {
        return db.writeBound("budget.decide", "text? text tenant text int int", q.reviewer(), q.state(), q.tenantId(), q.exceptionId(), q.revision(), q.expiresMs());
    }
    record BudgetAdditional(String tenantId, long ruleRev, String applicant, String purpose, long expiresMs, long requestedMs) {}
    BudgetScopeUsageView read(BudgetAdditional q) {
        return db.readBound("budget.additional", "tenant int text text int int", BudgetStore::decodeBudgetScopeUsageView, q.tenantId(), q.ruleRev(), q.applicant(), q.purpose(), q.expiresMs(), q.requestedMs());
    }
    record BudgetRequestsView(String exceptionId, String applicant, String purpose, long amountE8, long expiresMs, String state, long revision, long requestedMs, long ruleRevision, long currentRule) {}
    private static BudgetRequestsView decodeBudgetRequestsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetRequestsView(r.text(1), r.text(2), r.text(3), r.integer(4), r.integer(5), r.text(6), r.integer(7), r.integer(8), r.integer(9), r.integer(10));
    }
    record BudgetRequests(String tenantId, long allApplicants, String applicant, String exceptionId, long pendingOnly, long expiresMs, long requestedMs) {}
    java.util.List<BudgetRequestsView> list(BudgetRequests q) {
        return db.listBound("budget.requests", "tenant int text text text int int text int", BudgetStore::decodeBudgetRequestsView, q.tenantId(), q.allApplicants(), q.applicant(), q.exceptionId(), q.exceptionId(), q.pendingOnly(), q.expiresMs(), q.applicant(), q.requestedMs());
    }
    record BudgetRequestsAt(String tenantId, long allApplicants, String applicant, String exceptionId, long pendingOnly, long expiresMs, long requestedMs) {}
    java.util.List<BudgetRequestsView> list(BudgetRequestsAt q) {
        return db.listBound("budget.requestsAt", "tenant int text text text int int text int", BudgetStore::decodeBudgetRequestsView, q.tenantId(), q.allApplicants(), q.applicant(), q.exceptionId(), q.exceptionId(), q.pendingOnly(), q.expiresMs(), q.applicant(), q.requestedMs());
    }
    record BudgetLedgerView(String origin_key, String purpose, long max_e8, String state, long price_rev, long reserved_ms, Long amount_e8, Long revision, String source) implements Projections.Reservation {}
    private static BudgetLedgerView decodeBudgetLedgerView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetLedgerView(r.text(1), r.text(2), r.integer(3), r.text(4), r.integer(5), r.integer(6), r.optionalInteger(7), r.optionalInteger(8), r.optionalText(9));
    }
    record BudgetLedger(String tenantId, long reservedMs) {}
    java.util.List<BudgetLedgerView> list(BudgetLedger q) {
        return db.listBound("budget.ledger", "tenant int", BudgetStore::decodeBudgetLedgerView, q.tenantId(), q.reservedMs());
    }
    record BudgetLedgerAt(String tenantId, long reservedMs) {}
    java.util.List<BudgetLedgerView> list(BudgetLedgerAt q) {
        return db.listBound("budget.ledgerAt", "tenant int", BudgetStore::decodeBudgetLedgerView, q.tenantId(), q.reservedMs());
    }
    record BudgetNextRuleView(Long last) {}
    private static BudgetNextRuleView decodeBudgetNextRuleView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetNextRuleView(r.optionalInteger(1));
    }
    record BudgetNextRule(String tenantId) {}
    BudgetNextRuleView read(BudgetNextRule q) {
        return db.readBound("budget.nextRule", "tenant", BudgetStore::decodeBudgetNextRuleView, q.tenantId());
    }
    record BudgetNewQuota(String tenantId, long revision, long limitE8) {}
    int write(BudgetNewQuota q) {
        return db.writeBound("budget.newQuota", "tenant int int", q.tenantId(), q.revision(), q.limitE8());
    }
    record BudgetSetQuota(long ruleRev, String tenantId, long revision, long spentE8) {}
    int write(BudgetSetQuota q) {
        return db.writeBound("budget.setQuota", "int tenant int int", q.ruleRev(), q.tenantId(), q.revision(), q.spentE8());
    }
    record BudgetMineTotalsView(long calls, long covered, long heldE8, long spentE8) {}
    private static BudgetMineTotalsView decodeBudgetMineTotalsView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetMineTotalsView(r.integer(1), r.integer(2), r.integer(3), r.integer(4));
    }
    record BudgetMineTotals(String tenantId, String producer) {}
    BudgetMineTotalsView read(BudgetMineTotals q) {
        return db.readBound("budget.mineTotals", "tenant text", BudgetStore::decodeBudgetMineTotalsView, q.tenantId(), q.producer());
    }
    record BudgetMineView(String origin_key, String purpose, String state, long reserved_ms, long covered, long price_rev, long rule_rev, Long max_e8, Long amount_e8, Long revision) implements Projections.Reservation {}
    private static BudgetMineView decodeBudgetMineView(BoundStatements.Projection r) throws java.sql.SQLException {
        return new BudgetMineView(r.text(1), r.text(2), r.text(3), r.integer(4), r.integer(5), r.integer(6), r.integer(7), r.optionalInteger(8), r.optionalInteger(9), r.optionalInteger(10));
    }
    record BudgetMine(String tenantId, String producer, long reservedMs) {}
    java.util.List<BudgetMineView> list(BudgetMine q) {
        return db.listBound("budget.mine", "tenant text int", BudgetStore::decodeBudgetMineView, q.tenantId(), q.producer(), q.reservedMs());
    }
    record BudgetMineAt(String tenantId, String producer, long reservedMs) {}
    java.util.List<BudgetMineView> list(BudgetMineAt q) {
        return db.listBound("budget.mineAt", "tenant text int", BudgetStore::decodeBudgetMineView, q.tenantId(), q.producer(), q.reservedMs());
    }
}
