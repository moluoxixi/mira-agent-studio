package io.mira.platform.budget;

import com.fasterxml.jackson.databind.JsonNode;

import io.mira.platform.access.Access;
import io.mira.platform.core.Database;
import io.mira.platform.core.Secrets;
import io.mira.platform.projection.Projections;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.DomainInput;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.time.Instant;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/** Pricing and scoped limits are checked again on the original reservation at dispatch. */
final class Rates {
    private final BudgetStore budgetStore;
    private static final Set<String> RESOURCES = Set.of("agent", "model", "job", "staff");
    private final Database db;
    private final Access access;
    private final Map<String, JsonNode> tenants = new HashMap<>();

    Rates(Database db, Access access) {
        this.db = db;
        this.budgetStore = new BudgetStore(this.db);
        this.access = access;
    }

    void install(String tenant, JsonNode config) {
        for (String field : new String[]{"limits", "prices"}) {
            var values = config.path(field);
            if (!values.isMissingNode() && (!values.isArray() || values.size() > 100_000)) throw Failure.invalid();
        }
        tenants.put(tenant, config);
        long threshold = config.has("alertPercent") ? Fields.positive(config, "alertPercent") : 80;
        if (threshold > 100) throw Failure.invalid();
        installThreshold(tenant, 1, threshold);
        var rules = new HashSet<Long>();
        rules.add(1L);
        for (var limit : config.path("limits")) {
            Fields.shape(limit, "rule", "dimension", "subject", "period", "limitE8");
            long revision = Fields.positive(limit, "rule");
            if (!rules.add(revision)) throw Failure.invalid();
            String scope = Fields.choice(limit, "dimension", "tenant", "space", "member", "purpose",
                    "agent", "model", "job", "staff");
            String target = DomainInput.text(limit, "subject", 128);
            String period = Fields.choice(limit, "period", "day", "month", "lifetime");
            if ("tenant".equals(scope) && !tenant.equals(target)) throw Failure.invalid();
            long maximum = Fields.nonNegativeInteger(limit, "limitE8");
            boolean resource = RESOURCES.contains(scope);
            if (resource && !"*".equals(target)) Fields.id(limit, "subject");
            budgetStore.write(
                    new BudgetStore.BudgetScope(
                            tenant,
                            revision,
                            maximum,
                            resource ? "tenant" : scope,
                            target,
                            period,
                            resource ? scope : null));
            installThreshold(tenant, revision, threshold);
            var saved = budgetStore.read(new BudgetStore.BudgetRuleGet(tenant, revision));
            if (saved.limit_e8() != maximum
                    || !period.equals(saved.period())
                    || !scope.equals(saved.dimension())
                    || !target.equals(saved.subject())) throw Failure.invalid();
        }
        if (budgetStore.list(new BudgetStore.BudgetRules(tenant)).size() + 1 != rules.size())
            throw Failure.invalid();
    }

    private void installThreshold(String tenant, long revision, long threshold) {
        budgetStore.write(new BudgetStore.BudgetThreshold(tenant, revision, threshold));
        if (budgetStore.read(new BudgetStore.BudgetThresholdGet(tenant, revision)).threshold()
                != threshold) throw Failure.invalid();
    }

    record Subjects(String agent, String root, String model, String job, String staff) {
        static Subjects pinned(Projections.BudgetCallView row) {
            return new Subjects(
                    row.scoped_agent(),
                    row.scoped_root(),
                    row.scoped_model(),
                    row.scoped_job(),
                    row.scoped_staff());
        }

        String bind(String digest) {
            if (agent == null && root == null && model == null && job == null && staff == null) return digest;
            return Secrets.hash(Json.bytes(java.util.Arrays.asList(digest, agent, root, model, job, staff)));
        }

        List<String> matches(Actor actor, BudgetStore.BudgetRulesView rule, String purpose) {
            String target = rule.subject();
            String kind = rule.dimension();
            String subject = switch (kind) {
                case "tenant" -> actor.tenant();
                case "space" -> actor.space();
                case "member" -> actor.actor();
                case "purpose" -> purpose;
                case "agent" -> agent;
                case "job" -> job;
                case "staff" -> staff;
                case "model" -> model;
                default -> throw Failure.unavailable();
            };
            return java.util.stream.Stream.of(subject, "agent".equals(kind) ? root : null)
                    .filter(Objects::nonNull).distinct()
                    .filter(value -> value.equals(target) || RESOURCES.contains(kind) && "*".equals(target)).toList();
        }
    }

    private long[] window(String tenant, String period, long now) {
        var config = tenants.get(tenant);
        ZoneId zone = config.has("budgetZone") ? ZoneId.of(Fields.string(config, "budgetZone"))
                : ZoneId.systemDefault();
        var date = Instant.ofEpochMilli(now).atZone(zone).toLocalDate();
        if ("lifetime".equals(period)) return new long[] {0, Fields.MAX_SAFE_INTEGER};
        boolean month = "month".equals(period);
        if (month) date = date.withDayOfMonth(1);
        var end = month ? date.plusMonths(1) : date.plusDays(1);
        return new long[]{date.atStartOfDay(zone).toInstant().toEpochMilli(),
                end.atStartOfDay(zone).toInstant().toEpochMilli()};
    }

    long cap(
            Actor actor,
            String purpose,
            String origin,
            long max,
            BudgetStore.BudgetBalanceView ledger,
            long now,
            boolean alreadyHeld,
            Subjects subjects) {
        String tenant = actor.tenant();
        for (var rule : budgetStore.list(new BudgetStore.BudgetRules(tenant))) {
            for (String subject : subjects.matches(actor, rule, purpose)) {
                long[] window = window(tenant, rule.period(), now);
                long used =
                        budgetStore
                                .read(
                                        new BudgetStore.BudgetScopeUsage(
                                                rule.dimension(),
                                                subject,
                                                tenant,
                                                window[0],
                                                window[1],
                                                origin))
                                .amount();
                checkLimit(actor, origin, rule.revision(), rule.limit_e8(), used, max);
            }
        }
        long extra =
                budgetStore
                        .read(
                                new BudgetStore.BudgetAdditional(
                                        tenant, ledger.rule_rev(), actor.actor(), purpose, now, 0))
                        .amount();
        long limit = Math.addExact(extra, ledger.limit_e8());
        long used = Math.addExact(ledger.spent_e8(), ledger.held_e8());
        // The ledger includes this hold. Calendar scopes above reprice it in the actual sending period.
        long increment = alreadyHeld ? 0L : max;
        checkLimit(actor, origin, ledger.rule_rev(), limit, used, increment);
        return limit;
    }

    private void checkLimit(Actor actor, String origin, long rule, long limit, long used, long increment) {
        if (increment > limit - used) reject(actor, origin, rule, "limit");
        long percent =
                budgetStore
                        .read(new BudgetStore.BudgetThresholdGet(actor.tenant(), rule))
                        .threshold();
        if (limit > 0 && used + increment >= (Math.multiplyExact(limit, percent) + 99) / 100)
            alert(actor, origin, rule, "threshold");
    }

    void alert(Actor actor, String origin, long rule, String kind) {
        budgetStore.write(
                new BudgetStore.BudgetAlarm(
                        actor.tenant(),
                        Database.id(),
                        rule,
                        Secrets.hash(actor.tenant(), origin),
                        kind,
                        System.currentTimeMillis()));
    }

    private void reject(Actor actor, String origin, long rule, String kind) {
        db.afterRejection(() -> alert(actor, origin, rule, kind));
        if ("unpriced".equals(kind)) throw new Failure(503, "PRICE_UNAVAILABLE");
        throw new Failure(429, "BUDGET_EXCEEDED");
    }

    private static boolean matches(String purpose, long maximum, String unit, long rate, Long tokenRate) {
        if (purpose.startsWith("model."))
            return "token".equals(unit) && (tokenRate == null || rate == tokenRate);
        if (purpose.startsWith("knowledge.") || purpose.startsWith("enterprise.") || "a2a.send".equals(purpose))
            return "request".equals(unit) && rate == maximum;
        // The rehearsal runtime reports direct E8 amounts, not provider clock measurements.
        if (purpose.startsWith("runtime.")) return "E8".equals(unit) && rate == 1;
        return true;
    }

    long quote(Actor actor, String origin, String purpose, long maximum, long now, Long tokenRate) {
        String tenant = actor.tenant();
        JsonNode selected = null;
        var config = tenants.get(tenant);
        if (!config.has("prices") && access.rehearsal()) {
            budgetStore.write(new BudgetStore.BudgetPrice(tenant, purpose));
            if (budgetStore.read(new BudgetStore.BudgetRateGet(tenant, purpose, 1)).source_ref()
                    != null) reject(actor, origin, 1, "unpriced");
            return 1;
        }
        for (var price : config.path("prices")) {
            if (!purpose.equals(price.path("purpose").textValue())) continue;
            long start = Fields.nonNegativeInteger(price, "validFrom");
            long end = Fields.positive(price, "validUntil");
            if (start <= now && now < end) {
                if (selected != null) reject(actor, origin, 1, "unpriced");
                selected = price;
            }
        }
        if (selected == null) reject(actor, origin, 1, "unpriced");
        long revision = Fields.positive(selected, "revision");
        long rate = Fields.nonNegativeInteger(selected, "rateE8");
        String unit = Fields.id(selected, "unit");
        String source = Fields.id(selected, "source");
        if (!"CNY".equals(Fields.string(selected, "currency")) || (rate == 0) != (maximum == 0)
                || rate != 0 && maximum % rate != 0 || source.isBlank()
                || !matches(purpose, maximum, unit, rate, tokenRate)) reject(actor, origin, 1, "unpriced");
        var row = budgetStore.read(new BudgetStore.BudgetRateGet(tenant, purpose, revision));
        if (row == null) {
            String evidence = access.store(tenant, "budget.price", selected);
            DomainInput.changed(
                    budgetStore.write(
                            new BudgetStore.BudgetRate(
                                    tenant,
                                    purpose,
                                    revision,
                                    unit,
                                    rate,
                                    selected.get("validFrom").longValue(),
                                    selected.get("validUntil").longValue(),
                                    evidence)));
        } else if (row.source_ref() == null
                || !Objects.equals(
                        Secrets.digest(selected),
                        Secrets.digest(access.load(tenant, "budget.price", row.source_ref())))) {
            reject(actor, origin, 1, "unpriced");
        }
        return revision;
    }
}
