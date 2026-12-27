-- name: budget.rule
INSERT INTO m_budget_rule(tenant_id, revision, limit_e8, currency) VALUES (?, 1, ?, 'CNY') ON CONFLICT DO NOTHING;
-- name: budget.init
INSERT INTO m_budget_ledger(tenant_id, rule_rev, held_e8, spent_e8) VALUES (?, 1, 0, 0) ON CONFLICT DO NOTHING;
-- name: budget.price
INSERT INTO m_price_version(tenant_id, purpose, revision, unit, currency) VALUES (?, ?, 1, 'E8', 'CNY') ON CONFLICT DO NOTHING;
-- name: budget.balance
SELECT r.limit_e8, r.currency, l.held_e8, l.spent_e8, l.revision, l.rule_rev FROM m_budget_ledger AS l JOIN m_budget_rule AS r ON ((r.tenant_id = l.tenant_id) AND (r.revision = l.rule_rev)) WHERE (l.tenant_id = ?);
-- name: budget.call
SELECT c.tenant_id, c.origin_key, c.purpose, c.producer, c.payer, c.space_id, c.price_rev, c.rule_rev, c.max_e8, c.state, c.reserved_ms, c.sent_ms, c.request_digest, c.send_deadline, c.purpose_group, c.scoped_agent, c.scoped_root, c.scoped_model, c.scoped_job, c.scoped_staff, r.amount_e8, r.revision, r.source FROM m_metered_call AS c LEFT JOIN m_settlement AS s USING (tenant_id, origin_key) LEFT JOIN m_usage_report AS r ON ((r.tenant_id = c.tenant_id) AND (r.origin_key = c.origin_key) AND (r.revision = s.report_rev)) WHERE ((c.tenant_id = ?) AND (c.origin_key = ?));
-- name: budget.reserve
UPDATE m_budget_ledger SET held_e8 = (held_e8 + ?), revision = (revision + 1) WHERE ((tenant_id = ?) AND (revision = ?) AND (((? - spent_e8) - held_e8) >= ?));
-- name: budget.hold
INSERT INTO m_budget_hold(tenant_id, origin_key, amount_e8) VALUES (?, ?, ?);
-- name: budget.sent
UPDATE m_metered_call SET state = 'sent', sent_ms = ? WHERE ((tenant_id = ?) AND (origin_key = ?) AND (state = 'held'));
-- name: budget.finish
UPDATE m_metered_call SET state = ? WHERE ((tenant_id = ?) AND (origin_key = ?) AND (state = ?));
-- name: budget.clear
DELETE FROM m_budget_hold WHERE ((tenant_id = ?) AND (origin_key = ?) AND (amount_e8 = ?));
-- name: budget.post
UPDATE m_budget_ledger SET held_e8 = (held_e8 - ?), spent_e8 = (spent_e8 + ?), revision = (revision + 1) WHERE ((tenant_id = ?) AND (held_e8 >= ?) AND (TYPEOF((spent_e8 + ?)) = 'integer'));
-- name: budget.report
INSERT INTO m_usage_report(tenant_id, origin_key, revision, source, amount_e8, received_ms) VALUES (?, ?, ?, ?, ?, ?);
-- name: budget.settle
INSERT INTO m_settlement(tenant_id, origin_key, report_rev) VALUES (?, ?, 1);
-- name: budget.invoice
INSERT INTO m_invoice_line(tenant_id, origin_key, report_rev, operator, delta_e8) VALUES (?, ?, ?, ?, ?);
-- name: budget.correct
UPDATE m_settlement SET report_rev = ? WHERE ((tenant_id = ?) AND (origin_key = ?) AND (report_rev = ?));
-- name: budget.previous
SELECT revision, amount_e8 FROM m_usage_report WHERE ((tenant_id = ?) AND (origin_key = ?) AND (source = ?));
-- name: budget.rate
INSERT INTO m_price_version(tenant_id, purpose, revision, unit, currency, rate_e8, valid_from, valid_until, source_ref) VALUES (?, ?, ?, ?, 'CNY', ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: budget.rateGet
SELECT tenant_id, purpose, revision, unit, currency, rate_e8, valid_from, valid_until, source_ref FROM m_price_version WHERE ((tenant_id = ?) AND (purpose = ?) AND (revision = ?));
-- name: budget.holdCall
INSERT INTO m_metered_call(tenant_id, origin_key, origin_ref, purpose, producer, payer, space_id, price_rev, rule_rev, max_e8, state, reserved_ms, request_digest, send_deadline, purpose_group, scoped_agent, scoped_root, scoped_model, scoped_job, scoped_staff) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'held', ?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: budget.metric
INSERT INTO m_usage_metric(tenant_id, origin_key, report_rev, metric, quantity, unit) VALUES (?, ?, ?, 'amount', ?, 'E8');
-- name: budget.quantity
INSERT INTO m_usage_metric(tenant_id, origin_key, report_rev, metric, quantity, unit) VALUES (?, ?, 1, 'usage', ?, ?);
-- name: budget.item
INSERT INTO m_settlement_item(tenant_id, origin_key, report_rev, payer, price_rev, rule_rev, delta_e8) VALUES (?, ?, ?, ?, ?, ?, ?);
-- name: budget.scope
INSERT INTO m_budget_rule(tenant_id, revision, limit_e8, currency, dimension, subject, period, resource_kind) VALUES (?, ?, ?, 'CNY', ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: budget.rules
SELECT revision, limit_e8, COALESCE(resource_kind, dimension) AS dimension, subject, period FROM m_budget_rule WHERE ((tenant_id = ?) AND (subject IS NOT NULL)) ORDER BY revision;
-- name: budget.ruleGet
SELECT revision, limit_e8, COALESCE(resource_kind, dimension) AS dimension, subject, period FROM m_budget_rule WHERE ((tenant_id = ?) AND (revision = ?));
-- name: budget.scopeUsage
WITH selector(kind, target) AS (VALUES (?, ?)) SELECT COALESCE(SUM(CASE WHEN (c.state = 'settled') THEN u.amount_e8 WHEN (c.state IN ('held', 'sent')) THEN c.max_e8 ELSE 0 END), 0) AS amount FROM m_metered_call AS c LEFT JOIN m_settlement AS s USING (tenant_id, origin_key) LEFT JOIN m_usage_report AS u ON ((u.tenant_id = c.tenant_id) AND (u.origin_key = c.origin_key) AND (u.revision = s.report_rev)) CROSS JOIN selector WHERE ((c.tenant_id = ?) AND (COALESCE(c.sent_ms, c.reserved_ms) >= ?) AND (COALESCE(c.sent_ms, c.reserved_ms) < ?) AND (c.origin_key <> ?) AND CASE selector.kind WHEN 'tenant' THEN 1 WHEN 'space' THEN (c.space_id = target) WHEN 'member' THEN (c.payer = target) WHEN 'purpose' THEN (c.purpose = target) WHEN 'job' THEN (c.scoped_job = target) WHEN 'agent' THEN ((c.scoped_agent = target) OR (c.scoped_root = target)) WHEN 'staff' THEN (c.scoped_staff = target) WHEN 'model' THEN (c.scoped_model = target) ELSE NULL END);
-- name: budget.threshold
INSERT INTO m_alert_rule(tenant_id, rule_rev, threshold) VALUES (?, ?, ?) ON CONFLICT DO NOTHING;
-- name: budget.alarm
INSERT INTO m_usage_alert(tenant_id, alert_id, rule_rev, origin_ref, kind, created_ms) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING;
-- name: budget.alerts
SELECT alert_id AS alertId, rule_rev AS rule, kind, created_ms AS createdAt FROM m_usage_alert WHERE ((tenant_id = ?) AND (created_ms < ?)) ORDER BY created_ms DESC, alert_id LIMIT 100;
-- name: budget.alertsAt
SELECT alert_id AS alertId, rule_rev AS rule, kind, created_ms AS createdAt FROM m_usage_alert WHERE ((tenant_id = ?) AND (created_ms = ?)) ORDER BY alert_id;
-- name: budget.thresholdGet
SELECT threshold FROM m_alert_rule WHERE ((tenant_id = ?) AND (rule_rev = ?));
-- name: budget.baseline
INSERT INTO m_cost_baseline(tenant_id, baseline_id, purpose, amount_e8, start_ms, end_ms, samples, operator, recorded_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
-- name: budget.baselines
SELECT baseline_id AS baselineId, purpose, amount_e8 AS amountE8, start_ms AS startMs, end_ms AS endMs, samples, recorded_ms AS recordedMs FROM m_cost_baseline WHERE ((tenant_id = ?) AND (recorded_ms < ?)) ORDER BY recorded_ms DESC, baseline_id LIMIT 100;
-- name: budget.baselinesAt
SELECT baseline_id AS baselineId, purpose, amount_e8 AS amountE8, start_ms AS startMs, end_ms AS endMs, samples, recorded_ms AS recordedMs FROM m_cost_baseline WHERE ((tenant_id = ?) AND (recorded_ms = ?)) ORDER BY baseline_id;
-- name: budget.exception
INSERT INTO m_budget_exception(tenant_id, exception_id, rule_rev, applicant, reviewer, purpose, amount_e8, state, revision, expires_ms, requested_ms) VALUES (?, ?, ?, ?, NULL, ?, ?, 'pending', 1, ?, ?);
-- name: budget.request
SELECT tenant_id, exception_id, rule_rev, applicant, reviewer, purpose, amount_e8, state, revision, expires_ms, requested_ms FROM m_budget_exception WHERE ((tenant_id = ?) AND (exception_id = ?));
-- name: budget.decide
UPDATE m_budget_exception SET reviewer = ?, state = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (exception_id = ?) AND (revision = ?) AND (state = 'pending') AND (expires_ms > ?));
-- name: budget.additional
SELECT COALESCE(SUM(amount_e8), 0) AS amount FROM m_budget_exception WHERE ((tenant_id = ?) AND (rule_rev = ?) AND (applicant = ?) AND (purpose = ?) AND (state = 'approved') AND (expires_ms > ?) AND (requested_ms >= ?));
-- name: budget.requests
SELECT exception_id AS exceptionId, applicant, purpose, amount_e8 AS amountE8, expires_ms AS expiresMs, state, b.revision, requested_ms AS requestedMs, b.rule_rev AS ruleRevision, (b.rule_rev = l.rule_rev) AS currentRule FROM m_budget_exception AS b JOIN m_budget_ledger AS l USING (tenant_id) WHERE ((b.tenant_id = ?) AND ((? = 1) OR (applicant = ?)) AND ((? = '') OR (exception_id = ?)) AND ((? = 0) OR ((state = 'pending') AND (b.rule_rev = l.rule_rev) AND (expires_ms > ?) AND (applicant <> ?))) AND (requested_ms < ?)) ORDER BY requested_ms DESC, exception_id LIMIT 100;
-- name: budget.requestsAt
SELECT exception_id AS exceptionId, applicant, purpose, amount_e8 AS amountE8, expires_ms AS expiresMs, state, b.revision, requested_ms AS requestedMs, b.rule_rev AS ruleRevision, (b.rule_rev = l.rule_rev) AS currentRule FROM m_budget_exception AS b JOIN m_budget_ledger AS l USING (tenant_id) WHERE ((b.tenant_id = ?) AND ((? = 1) OR (applicant = ?)) AND ((? = '') OR (exception_id = ?)) AND ((? = 0) OR ((state = 'pending') AND (b.rule_rev = l.rule_rev) AND (expires_ms > ?) AND (applicant <> ?))) AND (requested_ms = ?)) ORDER BY exception_id;
-- name: budget.ledger
SELECT c.origin_key, c.purpose, c.max_e8, c.state, c.price_rev, c.reserved_ms, r.amount_e8, r.revision, r.source FROM m_metered_call AS c LEFT JOIN m_settlement AS s USING (tenant_id, origin_key) LEFT JOIN m_usage_report AS r ON ((r.tenant_id = s.tenant_id) AND (r.origin_key = s.origin_key) AND (r.revision = s.report_rev)) WHERE ((c.tenant_id = ?) AND (c.reserved_ms < ?)) ORDER BY c.reserved_ms DESC, c.origin_key LIMIT 100;
-- name: budget.ledgerAt
SELECT c.origin_key, c.purpose, c.max_e8, c.state, c.price_rev, c.reserved_ms, r.amount_e8, r.revision, r.source FROM m_metered_call AS c LEFT JOIN m_settlement AS s USING (tenant_id, origin_key) LEFT JOIN m_usage_report AS r ON ((r.tenant_id = s.tenant_id) AND (r.origin_key = s.origin_key) AND (r.revision = s.report_rev)) WHERE ((c.tenant_id = ?) AND (c.reserved_ms = ?)) ORDER BY c.origin_key;
-- name: budget.nextRule
SELECT MAX(revision) AS last FROM m_budget_rule WHERE (tenant_id = ?);
-- name: budget.newQuota
INSERT INTO m_budget_rule(tenant_id, revision, limit_e8, currency) VALUES (?, ?, ?, 'CNY');
-- name: budget.setQuota
UPDATE m_budget_ledger SET rule_rev = ?, revision = (revision + 1) WHERE ((tenant_id = ?) AND (revision = ?) AND ((? - spent_e8) >= held_e8));
-- name: budget.mineTotals
SELECT COUNT(*) AS calls, COUNT(CASE WHEN (c.payer <> c.producer) THEN 1 ELSE NULL END) AS covered, COALESCE(SUM(CASE WHEN ((c.payer = c.producer) AND (c.state IN ('held', 'sent'))) THEN c.max_e8 ELSE NULL END), 0) AS heldE8, COALESCE(SUM(CASE WHEN ((c.payer = c.producer) AND (c.state = 'settled')) THEN r.amount_e8 ELSE NULL END), 0) AS spentE8 FROM m_metered_call AS c LEFT JOIN m_settlement AS s USING (tenant_id, origin_key) LEFT JOIN m_usage_report AS r ON ((r.tenant_id = c.tenant_id) AND (r.origin_key = c.origin_key) AND (r.revision = s.report_rev)) WHERE ((c.tenant_id = ?) AND (c.producer = ?));
-- name: budget.mine
SELECT c.origin_key, c.purpose, c.state, c.reserved_ms, (c.payer <> c.producer) AS covered, c.price_rev, c.rule_rev, CASE WHEN (c.payer = c.producer) THEN c.max_e8 ELSE NULL END AS max_e8, CASE WHEN (c.payer = c.producer) THEN r.amount_e8 ELSE NULL END AS amount_e8, r.revision FROM m_metered_call AS c LEFT JOIN m_settlement AS s USING (tenant_id, origin_key) LEFT JOIN m_usage_report AS r ON ((r.tenant_id = c.tenant_id) AND (r.origin_key = c.origin_key) AND (r.revision = s.report_rev)) WHERE ((c.tenant_id = ?) AND (c.producer = ?) AND (c.reserved_ms < ?)) ORDER BY c.reserved_ms DESC, c.origin_key LIMIT 100;
-- name: budget.mineAt
SELECT c.origin_key, c.purpose, c.state, c.reserved_ms, (c.payer <> c.producer) AS covered, c.price_rev, c.rule_rev, CASE WHEN (c.payer = c.producer) THEN c.max_e8 ELSE NULL END AS max_e8, CASE WHEN (c.payer = c.producer) THEN r.amount_e8 ELSE NULL END AS amount_e8, r.revision FROM m_metered_call AS c LEFT JOIN m_settlement AS s USING (tenant_id, origin_key) LEFT JOIN m_usage_report AS r ON ((r.tenant_id = c.tenant_id) AND (r.origin_key = c.origin_key) AND (r.revision = s.report_rev)) WHERE ((c.tenant_id = ?) AND (c.producer = ?) AND (c.reserved_ms = ?)) ORDER BY c.origin_key;
