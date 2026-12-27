package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;

import java.time.Instant;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.List;
import java.util.Objects;

/** Pricing and scoped limits are checked again on the original reservation at dispatch. */
final class Db03Rates {
    private static final Set<String> RESOURCES = Set.of("agent", "model", "job", "staff");
    private final Database db;
    private final Db03Access access;
    private final Map<String, JsonNode> tenants = new HashMap<>();

    Db03Rates(Database db, Db03Access access) {
        this.db = db;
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
            String scope = DomainInput.choice(limit, "dimension", "tenant", "space", "member", "purpose",
                    "agent", "model", "job", "staff");
            String target = DomainInput.text(limit, "subject", 128);
            String period = DomainInput.choice(limit, "period", "day", "month", "lifetime");
            if (scope.equals("tenant") && !tenant.equals(target)) throw Failure.invalid();
            long maximum = Db03Budget.amount(limit, "limitE8");
            boolean resource = RESOURCES.contains(scope);
            if (resource && !"*".equals(target)) Fields.id(limit, "subject");
            db.update("budget.scope", tenant, revision, maximum, resource ? "tenant" : scope,
                    target, period, resource ? scope : null);
            installThreshold(tenant, revision, threshold);
            var saved = db.one("budget.ruleGet", tenant, revision);
            if (saved.number("limit_e8") != maximum || !period.equals(saved.text("period"))
                    || !scope.equals(saved.text("dimension")) || !target.equals(saved.text("subject")))
                throw Failure.invalid();
        }
        if (db.all("budget.rules", tenant).size() + 1 != rules.size()) throw Failure.invalid();
    }

    private void installThreshold(String tenant, long revision, long threshold) {
        db.update("budget.threshold", tenant, revision, threshold);
        if (db.one("budget.thresholdGet", tenant, revision).number("threshold") != threshold) throw Failure.invalid();
    }

    record Subjects(String agent, String root, String model, String job, String staff) {
        static Subjects pinned(Database.Row row) {
            return new Subjects(row.text("scoped_agent"), row.text("scoped_root"), row.text("scoped_model"),
                    row.text("scoped_job"), row.text("scoped_staff"));
        }

        String bind(String digest) {
            if (agent == null && root == null && model == null && job == null && staff == null) return digest;
            return Secrets.hash(Json.bytes(java.util.Arrays.asList(digest, agent, root, model, job, staff)));
        }

        List<String> matches(Db03Actor actor, Database.Row rule, String purpose) {
            String target = rule.text("subject"), kind = rule.text("dimension");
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
        if (period.equals("lifetime")) return new long[]{0, Long.MAX_VALUE};
        boolean month = period.equals("month");
        if (month) date = date.withDayOfMonth(1);
        var end = month ? date.plusMonths(1) : date.plusDays(1);
        return new long[]{date.atStartOfDay(zone).toInstant().toEpochMilli(),
                end.atStartOfDay(zone).toInstant().toEpochMilli()};
    }

    long cap(Db03Actor actor, String purpose, String origin, long max, Database.Row ledger, long now,
            boolean alreadyHeld, Subjects subjects) {
        String tenant = actor.tenant();
        for (var rule : db.all("budget.rules", tenant)) {
            for (String subject : subjects.matches(actor, rule, purpose)) {
                long[] window = window(tenant, rule.text("period"), now);
                long used = db.one("budget.scopeUsage", rule.text("dimension"), subject, tenant,
                        window[0], window[1], origin).number("amount");
                checkLimit(actor, origin, rule.number("revision"), rule.number("limit_e8"), used, max);
            }
        }
        long extra = db.one("budget.additional", tenant, ledger.number("rule_rev"), actor.actor(),
                purpose, now, 0).number("amount");
        long limit = Math.addExact(extra, ledger.number("limit_e8"));
        long used = Math.addExact(ledger.number("spent_e8"), ledger.number("held_e8"));
        // The ledger includes this hold. Calendar scopes above reprice it in the actual sending period.
        long increment = alreadyHeld ? 0L : max;
        checkLimit(actor, origin, ledger.number("rule_rev"), limit, used, increment);
        return limit;
    }

    private void checkLimit(Db03Actor actor, String origin, long rule, long limit, long used, long increment) {
        if (increment > limit - used) reject(actor, origin, rule, "limit");
        long percent = db.one("budget.thresholdGet", actor.tenant(), rule).number("threshold");
        if (limit > 0 && used + increment >= (Math.multiplyExact(limit, percent) + 99) / 100)
            alert(actor, origin, rule, "threshold");
    }

    void alert(Db03Actor actor, String origin, long rule, String kind) {
        db.update("budget.alarm", actor.tenant(), Database.id(), rule,
                Secrets.hash(actor.tenant(), origin), kind, System.currentTimeMillis());
    }

    private void reject(Db03Actor actor, String origin, long rule, String kind) {
        db.afterRejection(() -> alert(actor, origin, rule, kind));
        if (kind.equals("unpriced")) throw new Failure(503, "PRICE_UNAVAILABLE");
        throw new Failure(429, "BUDGET_EXCEEDED");
    }

    private static boolean matches(String purpose, long maximum, String unit, long rate, Long tokenRate) {
        if (purpose.startsWith("model."))
            return unit.equals("token") && (tokenRate == null || rate == tokenRate);
        if (purpose.startsWith("knowledge.") || purpose.startsWith("enterprise.") || purpose.equals("a2a.send"))
            return unit.equals("request") && rate == maximum;
        // The rehearsal runtime reports direct E8 amounts, not provider clock measurements.
        if (purpose.startsWith("runtime.")) return unit.equals("E8") && rate == 1;
        return true;
    }

    long quote(Db03Actor actor, String origin, String purpose, long maximum, long now, Long tokenRate) {
        String tenant = actor.tenant();
        JsonNode selected = null;
        var config = tenants.get(tenant);
        if (!config.has("prices") && access.rehearsal()) {
            db.update("budget.price", tenant, purpose);
            if (db.one("budget.rateGet", tenant, purpose, 1).text("source_ref") != null)
                reject(actor, origin, 1, "unpriced");
            return 1;
        }
        for (var price : config.path("prices")) {
            if (!purpose.equals(price.path("purpose").textValue())) continue;
            long start = Db03Budget.amount(price, "validFrom");
            long end = Fields.positive(price, "validUntil");
            if (start <= now && now < end) {
                if (selected != null) reject(actor, origin, 1, "unpriced");
                selected = price;
            }
        }
        if (selected == null) reject(actor, origin, 1, "unpriced");
        long revision = Fields.positive(selected, "revision");
        long rate = Db03Budget.amount(selected, "rateE8");
        String unit = Fields.id(selected, "unit");
        String source = Fields.id(selected, "source");
        if (!"CNY".equals(Fields.string(selected, "currency")) || (rate == 0) != (maximum == 0)
                || rate != 0 && maximum % rate != 0 || source.isBlank()
                || !matches(purpose, maximum, unit, rate, tokenRate)) reject(actor, origin, 1, "unpriced");
        var row = db.one("budget.rateGet", tenant, purpose, revision);
        if (row == null) {
            String evidence = access.store(tenant, "budget.price", selected);
            DomainInput.changed(db.update("budget.rate", tenant, purpose, revision, unit,
                    rate, selected.get("validFrom").longValue(), selected.get("validUntil").longValue(), evidence));
        } else if (row.text("source_ref") == null || !Objects.equals(Db03Access.digest(selected),
                Db03Access.digest(access.load(tenant, "budget.price", row.text("source_ref"))))) {
            reject(actor, origin, 1, "unpriced");
        }
        return revision;
    }
}
