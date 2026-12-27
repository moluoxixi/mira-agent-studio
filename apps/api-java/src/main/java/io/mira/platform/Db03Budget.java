package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.time.Clock;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

final class Db03Budget {
    static final Map<String, Set<String>> ROUTES = Map.of("budget",
            Set.of("balance", "mine", "quotaInfo", "quota", "quotaReceipt", "correct", "exception",
                    "exceptionRule", "decide", "baseline", "baselines", "alerts", "ledger", "requests"));
    private final Database db;
    private final Db03Access access;
    private final Db03Rates rates;
    private final boolean enabled;
    private final Clock clock;

    Db03Budget(Database db, Db03Access access) {
        this(db, access, Clock.systemUTC());
    }

    Db03Budget(Database db, Db03Access access, Clock clock) {
        this.clock = clock;
        this.db = db;
        this.access = access;
        rates = new Db03Rates(db, access);
        enabled = access.config().capabilities().contains("budget");
        if (!enabled) return;
        db.transaction(() -> {
            for (var tenant : access.config().tenants()) {
                if (!tenant.has("budgetE8")) continue;
                String id = Fields.id(tenant, "tenant");
                long limit = amount(tenant, "budgetE8");
                db.update("budget.rule", id, limit);
                db.update("budget.init", id);
                rates.install(id, tenant);
                // The deployment value pins only the installation rule.
                if (db.one("budget.ruleGet", id, 1).number("limit_e8") != limit)
                    throw Failure.invalid();
            }
            return null;
        });
    }

    static long amount(JsonNode input, String field) {
        var value = input.path(field);
        if (!value.isIntegralNumber() || !value.canConvertToLong() || value.longValue() < 0
                || value.longValue() > 9_007_199_254_740_991L) throw Failure.invalid();
        return value.longValue();
    }

    private static Failure conflict() {
        return new Failure(409, "BUDGET_CONFLICT");
    }

    private void check() {
        if (!enabled || !Thread.holdsLock(db)) throw Failure.unavailable();
    }

    private static void changed(int count) {
        if (count != 1) throw conflict();
    }

    private Database.Row ledger(String tenant) {
        var ledger = db.one("budget.balance", tenant);
        if (ledger == null) throw new Failure(503, "BUDGET_UNAVAILABLE");
        return ledger;
    }

    Object handle(Db03Actor actor, String action, JsonNode input) {
        return switch (action) {
            case "budget.correct" -> correct(actor, input);
            case "budget.quotaReceipt" -> access.command(actor, "budget.quota", input, () -> {
                throw Failure.invisible();
            });
            case "budget.quotaInfo", "budget.exceptionRule" -> db.transaction(() -> {
                boolean applicant = action.equals("budget.exceptionRule");
                access.require(actor, applicant ? "budget.exception" : "budget.quota");
                Fields.shape(input);
                var row = ledger(actor.tenant());
                if (applicant) return Map.of("ruleRevision", row.number("rule_rev"));
                return Map.of("limitE8", row.number("limit_e8"), "revision", row.number("revision"),
                        "ruleRevision", row.number("rule_rev"));
            });
            case "budget.balance", "budget.mine", "budget.alerts", "budget.ledger",
                    "budget.requests", "budget.baselines" -> db.transaction(() -> {
                if (action.equals("budget.baselines")) {
                    access.require(actor, "budget.baseline");
                    return Map.of("items", access.history(action, actor.tenant(), input, r -> r.text("baselineId"))
                            .stream().map(Database.Row::fields).toList());
                }
                access.require(actor, action);
                if (action.equals("budget.balance")) {
                    Fields.shape(input);
                    return balance(actor);
                }
                if (action.equals("budget.requests")) {
                    if (!(input instanceof ObjectNode body)) throw Failure.invalid();
                    String key = body.has("exceptionId") ? Fields.id(body,"exceptionId") : "";
                    int review = access.permissions(actor).contains("budget.decide") ? 1 : 0;
                    boolean pending = body.has("pendingOnly") && Fields.bool(body, "pendingOnly");
                    if (pending && review == 0) throw Failure.forbidden();
                    if (!key.isEmpty()) Fields.shape(body, "exceptionId");
                    var cursor = body.deepCopy().without(List.of("pendingOnly", "exceptionId"));
                    return Map.of("items", access.history(action, actor.tenant(), cursor, r -> r.text("exceptionId"),
                                    review, actor.actor(), key, key, pending ? 1 : 0, clock.millis(), actor.actor())
                            .stream().map(Database.Row::fields).toList());
                }
                if (action.equals("budget.ledger") || action.equals("budget.mine")) {
                    boolean mine = action.equals("budget.mine");
                    var result = DomainInput.object();
                    var items = result.putArray("items");
                    boolean correct = !mine && access.permissions(actor).contains("budget.correct");
                    Object[] filters = mine ? new Object[] {actor.actor()} : new Object[0];
                    for (var row : access.history(action, actor.tenant(), input,
                            value -> Secrets.hash(actor.tenant(), value.text("origin_key")), filters)) {
                        String origin = row.text("origin_key");
                        var item = items.addObject().put("reference", Secrets.hash(actor.tenant(), origin))
                                .put("purpose", row.text("purpose")).put("state", row.text("state"))
                                .put("reservedMs", row.number("reserved_ms"));
                        if (mine) {
                            boolean covered = row.number("covered") == 1;
                            item.put("covered", covered);
                            if (covered) continue;
                            item.put("ruleRevision", row.number("rule_rev"));
                        }
                        item.put("priceRevision", row.number("price_rev")).put("maximumE8", row.number("max_e8"));
                        if (row.fields().get("revision") != null)
                            item.put("revision", row.number("revision")).put("actualE8", row.number("amount_e8"));
                        if (correct) {
                            item.put("origin", origin);
                            if (row.text("source") != null && !"original".equals(row.text("source")))
                                item.put("receipt", row.text("source"));
                            if ("sent".equals(row.text("state"))) {
                                var missing = missingBill(call(actor, origin));
                                if (missing != null) item.put("revision", 0).put("unit", missing.unit)
                                        .put("unitE8", missing.unitE8);
                            }
                        }
                    }
                    if (mine) return Map.of("items", items, "totals",
                            db.one("budget.mineTotals", actor.tenant(), actor.actor()).fields());
                    return result;
                }
                return Map.of("items", access.history("budget.alerts", actor.tenant(), input,
                                value -> value.text("alertId")).stream()
                        .map(Database.Row::fields).toList());
            });
            case "budget.exception", "budget.decide", "budget.baseline", "budget.quota" ->
                    access.command(actor, action, input, () -> manage(actor, action, input));
            default -> throw Failure.invisible();
        };
    }

    private Object manage(Db03Actor actor, String action, JsonNode input) {
        long now = clock.millis();
        String tenant = actor.tenant();
        String id = Database.id();
        if (action.equals("budget.baseline")) {
            Fields.shape(input, "requestId", "purpose", "amountE8", "startMs", "endMs", "samples");
            long start = Fields.positive(input, "startMs");
            long end = Fields.positive(input, "endMs");
            if (end <= start || end > now) throw Failure.invalid();
            changed(db.update("budget.baseline", tenant, id, DomainInput.text(input, "purpose", 128),
                    amount(input, "amountE8"), start, end, Fields.positive(input, "samples"), actor.actor(), now));
            return Map.of("baselineId", id);
        }
        var ledger = ledger(tenant);
        if (action.equals("budget.quota")) {
            Fields.shape(input, "requestId", "expectedRevision", "limitE8");
            long revision = Fields.positive(input, "expectedRevision");
            long limit = amount(input, "limitE8");
            if (revision != ledger.number("revision") || limit == ledger.number("limit_e8")) throw conflict();
            long last = db.one("budget.nextRule", tenant).number("last");
            if (last >= 9_007_199_254_740_991L) throw conflict();
            long next = last + 1;
            long threshold = db.one("budget.thresholdGet", tenant, ledger.number("rule_rev")).number("threshold");
            changed(db.update("budget.newQuota", tenant, next, limit));
            changed(db.update("budget.threshold", tenant, next, threshold));
            changed(db.update("budget.setQuota", next, tenant, revision, limit));
            return Map.of("revision", revision + 1, "ruleRevision", next, "limitE8", limit);
        }
        if (action.equals("budget.exception")) {
            Fields.shape(input, "requestId", "purpose", "amountE8", "expiresMs", "ruleRevision");
            long expires = Fields.positive(input, "expiresMs");
            if (expires <= now || expires - now > 31L * 86_400_000) throw Failure.invalid();
            long rule = Fields.positive(input, "ruleRevision");
            if (rule != ledger.number("rule_rev")) throw conflict();
            changed(db.update("budget.exception", tenant, id, rule, actor.actor(),
                    DomainInput.text(input, "purpose", 128), Fields.positive(input, "amountE8"), expires, now));
            return Map.of("exceptionId", id, "revision", 1, "state", "pending");
        }
        Fields.shape(input, "requestId", "exceptionId", "expectedRevision", "decision");
        String request = Fields.id(input, "exceptionId");
        var row = DomainInput.found(db.one("budget.request", tenant, request));
        String applicant = row.text("applicant");
        if (access.person(tenant, actor.actor()).equals(access.person(tenant, applicant))
                || !access.eligible(tenant, applicant, "budget.exception")) throw Failure.forbidden();
        if (row.number("rule_rev") != ledger.number("rule_rev")) throw conflict();
        long revision = Fields.positive(input, "expectedRevision");
        String decision = DomainInput.choice(input, "decision", "approved", "rejected");
        changed(db.update("budget.decide", actor.actor(), decision, tenant, request, revision, now));
        return Map.of("exceptionId", request, "revision", revision + 1, "state", decision);
    }

    Map<String, Object> balance(Db03Actor actor) {
        checkEnabled();
        var row = ledger(actor.tenant());
        return Map.of("limitE8", row.number("limit_e8"), "heldE8", row.number("held_e8"),
                "spentE8", row.number("spent_e8"), "currency", row.text("currency"),
                "revision", row.number("revision"), "ruleRevision", row.number("rule_rev"));
    }

    private void checkEnabled() {
        if (!enabled) throw Failure.unavailable();
    }

    record Usage(String basis, String job, String agent, String model) {
        static final Usage EMPTY = new Usage(null, null, null, null);
        static Usage forJob(Database.Row job) {
            return new Usage(job.text("basis_id"), job.text("job_id"), null, null);
        }
    }

    private Db03Rates.Subjects subjects(String tenant, Usage usage, Database.Row basis) {
        String agent = basis == null ? usage.agent : basis.text("agent_id");
        String root = null, staff = null;
        if (usage.job != null) {
            var job = DomainInput.found(db.one("job.get", tenant, usage.job));
            root = job.text("agent_id");
            if ("staff".equals(job.text("channel"))) {
                var selected = DomainInput.found(db.one("staff.selected", tenant, usage.job, job.text("space_id")));
                staff = selected.text("staff_id");
            }
        }
        return new Db03Rates.Subjects(agent, root, usage.model, usage.job, staff);
    }

    void reserve(Db03Actor actor, String origin, String purpose, long maxE8) {
        reserve(actor, origin, purpose, maxE8, Usage.EMPTY);
    }

    void reserve(Db03Actor actor, String origin, String purpose, long maxE8, Usage usage) {
        reserve(actor, origin, purpose, maxE8, null, usage);
    }

    void reserveModel(Db03Actor actor, String origin, String purpose, long tokens, long rateE8) {
        reserveModel(actor, origin, purpose, tokens, rateE8, Usage.EMPTY);
    }

    void reserveModel(Db03Actor actor, String origin, String purpose, long tokens, long rateE8, Usage usage) {
        if (tokens < 1 || rateE8 < 0 || rateE8 > 9_007_199_254_740_991L / tokens) throw Failure.invalid();
        reserve(actor, origin, "model." + purpose, tokens * rateE8, rateE8, usage);
    }

    private void reserve(Db03Actor producer, String origin, String purpose, long maxE8, Long tokenRate, Usage usage) {
        check();
        db.requireRecovery();
        if (origin == null || origin.isBlank() || origin.length() > 256 || purpose == null
                || purpose.isBlank() || purpose.length() > 128 || maxE8 < 0 || maxE8 > 9_007_199_254_740_991L)
            throw Failure.invalid();
        String tenant = producer.tenant(), basisId = usage.basis;
        var basis = basisId == null ? null : DomainInput.found(db.one("grant.get", tenant, basisId));
        var actor = Db03Funding.payer(db, access, producer, basis, clock.millis());
        var subjects = subjects(tenant, usage, basis);
        var previous = db.one("budget.call", tenant, origin);
        if (previous != null) {
            owned(producer, origin);
            var pin = funding(previous);
            if (!subjects.equals(Db03Rates.Subjects.pinned(previous))
                    || !Objects.equals(basisId, pin == null ? null : pin.text("basis_id"))
                    || !actor.actor().equals(previous.text("payer"))
                    || !Objects.equals(actor.space(), previous.text("space_id"))
                    || !purpose.equals(previous.text("purpose"))
                    || maxE8 != previous.number("max_e8")
                    || !"held".equals(previous.text("state"))) throw conflict();
            if (tokenRate != null && rates.quote(actor, origin, purpose, maxE8, clock.millis(), tokenRate)
                    != previous.number("price_rev")) throw conflict();
            return;
        }
        var ledger = ledger(tenant);
        long now = clock.millis();
        long version = rates.quote(actor, origin, purpose, maxE8, now, tokenRate);
        long cap = rates.cap(actor, purpose, origin, maxE8, ledger, now, false, subjects);
        if (db.update("budget.reserve", maxE8, tenant, ledger.number("revision"), cap, maxE8) != 1)
            throw new Failure(429, "BUDGET_EXCEEDED");
        long revision = ledger.number("rule_rev");
        String digest = binding(tenant, actor.actor(), actor.space(), origin, purpose, maxE8, version, revision);
        if (basis != null) digest = funded(digest, producer.actor(), producer.space(), basisId, basis.number("revision"));
        digest = subjects.bind(digest);
        String group = purpose.contains("trial") || purpose.contains("probe") || purpose.equals("model.quality")
                ? "test" : "run";
        long deadline = purpose.startsWith("model.") ? now + 60_000L : Long.MAX_VALUE;
        changed(db.update("budget.holdCall", tenant, origin, purpose, producer.actor(), actor.actor(),
                actor.space(), version, revision, maxE8, now, digest, deadline, group, subjects.agent(),
                subjects.root(), subjects.model(), subjects.job(), subjects.staff()));
        if (basis != null)
            changed(db.update("grant.fund", tenant, origin, basisId, basis.number("revision"), producer.space()));
        changed(db.update("budget.hold", tenant, origin, maxE8));
    }

    void sent(Db03Actor producer, String origin) {
        check();
        db.requireRecovery();
        var row = owned(producer, origin);
        long now = clock.millis();
        var pin = funding(row);
        var basis = pin == null ? null : DomainInput.found(db.one("grant.get", producer.tenant(), pin.text("basis_id")));
        if (basis != null && basis.number("revision") != pin.number("basis_revision")) throw conflict();
        var actor = Db03Funding.payer(db, access, producer, basis, now);
        if (!actor.actor().equals(row.text("payer")) || !Objects.equals(actor.space(), row.text("space_id"))) throw conflict();
        if (row.number("send_deadline") <= now || !row.text("state").equals("held")
                || rates.quote(actor, origin, row.text("purpose"), row.number("max_e8"), now, null) != row.number("price_rev"))
            throw conflict();
        rates.cap(actor, row.text("purpose"), origin, row.number("max_e8"), ledger(actor.tenant()), now, true,
                Db03Rates.Subjects.pinned(row));
        changed(db.update("budget.sent", now, actor.tenant(), origin));
    }

    private static String binding(String tenant, String payer, String space, String origin,
            String purpose, long maximum, long price, long rule) {
        return Secrets.hash(Json.bytes(java.util.Arrays.asList(tenant, payer, space,
                origin, purpose, maximum, price, rule)));
    }

    private static String funded(String digest, String actor, String space, String basis, long revision) {
        return Secrets.hash(Json.bytes(java.util.Arrays.asList(digest, actor, space, basis, revision)));
    }

    private Database.Row funding(Database.Row row) {
        return access.config().capabilities().contains("release")
                ? db.one("grant.funding", row.text("tenant_id"), row.text("origin_key")) : null;
    }

    private String producerSpace(Database.Row row) {
        var pin = funding(row);
        return pin == null ? row.text("space_id") : pin.text("producer_space");
    }

    private Database.Row owned(Db03Actor actor, String origin) {
        var row = call(actor, origin);
        if (!actor.actor().equals(row.text("producer")) || !Objects.equals(actor.space(), producerSpace(row)))
            throw Failure.forbidden();
        return row;
    }

    private Database.Row call(Db03Actor actor, String origin) {
        check();
        var row = db.one("budget.call", actor.tenant(), origin);
        if (row == null) throw Failure.invisible();
        String digest = binding(actor.tenant(), row.text("payer"), row.text("space_id"), origin, row.text("purpose"),
                row.number("max_e8"), row.number("price_rev"), row.number("rule_rev"));
        var pin = funding(row);
        if (pin != null) digest = funded(digest, row.text("producer"), pin.text("producer_space"),
                pin.text("basis_id"), pin.number("basis_revision"));
        else if (!row.text("producer").equals(row.text("payer"))) throw Failure.forbidden();
        if (!Db03Rates.Subjects.pinned(row).bind(digest).equals(row.text("request_digest"))) throw Failure.forbidden();
        return row;
    }

    void releaseUnsent(Db03Actor actor, String origin) {
        var row = owned(actor, origin);
        if ("released".equals(row.text("state"))) return;
        changed(db.update("budget.finish", "released", actor.tenant(), origin, "held"));
        close(actor.tenant(), origin, row.number("max_e8"), 0);
    }

    private void close(String tenant, String origin, long held, long spent) {
        changed(db.update("budget.clear", tenant, origin, held));
        changed(db.update("budget.post", held, spent, tenant, held, spent));
    }

    void settle(Db03Actor actor, String origin, long actualE8) {
        var row = owned(actor, origin);
        if (actualE8 < 0 || actualE8 > 9_007_199_254_740_991L) throw Failure.invalid();
        if ("settled".equals(row.text("state"))) {
            var original = db.one("budget.previous", actor.tenant(), origin, "original");
            if (original == null || actualE8 != original.number("amount_e8")) throw conflict();
            return;
        }
        recordCharge(actor, row, origin, "original", actualE8);
    }

    private void recordCharge(Db03Actor actor, Database.Row row, String origin, String receipt, long actualE8) {
        String tenant = actor.tenant();
        changed(db.update("budget.finish", "settled", tenant, origin, "sent"));
        changed(db.update("budget.report", tenant, origin, 1, receipt, actualE8, clock.millis()));
        changed(db.update("budget.settle", tenant, origin));
        append(row, 1, actualE8, actualE8);
        if (actualE8 > row.number("max_e8")) rates.alert(actor, origin, row.number("rule_rev"), "overrun");
        changed(db.update("budget.invoice", tenant, origin, 1, actor.actor(), actualE8));
        close(tenant, origin, row.number("max_e8"), actualE8);
        if (ledger(tenant).number("spent_e8") > 9_007_199_254_740_991L) throw Failure.invalid();
    }

    private void append(Database.Row row, long revision, long amount, long delta) {
        String tenant = row.text("tenant_id");
        String origin = row.text("origin_key");
        changed(db.update("budget.metric", tenant, origin, revision, amount));
        changed(db.update("budget.item", tenant, origin, revision, row.text("payer"),
                row.number("price_rev"), row.number("rule_rev"), delta));
    }

    Object correct(Db03Actor actor, JsonNode input) {
        return access.command(actor, "budget.correct", input, () -> {
            if (!input.has("items")) {
                if (!(input instanceof ObjectNode body)) throw Failure.invalid();
                var line = body.deepCopy().without("requestId");
                long delta = amend(actor, line);
                return Map.of("revision", amount(line, "expectedRevision") + 1, "deltaE8", delta);
            }
            Fields.shape(input, "requestId", "items");
            var lines = input.path("items");
            if (!lines.isArray() || lines.isEmpty() || lines.size() > 500) throw Failure.invalid();
            var origins = new HashSet<String>();
            long delta = 0;
            for (var line : lines) {
                if (!origins.add(Fields.string(line, "origin"))) throw conflict();
                delta += amend(actor, line);
            }
            if (Math.abs(delta) > 9_007_199_254_740_991L) throw Failure.invalid();
            return Map.of("count", lines.size(), "deltaE8", delta);
        });
    }

    private record MissingBill(String unit, long unitE8) {}

    private MissingBill missingBill(Database.Row row) {
        if (!"sent".equals(row.text("state"))) return null;
        String tenant = row.text("tenant_id");
        String origin = row.text("origin_key");
        String purpose = row.text("purpose");
        String producer = row.text("producer");
        long max = row.number("max_e8");
        MissingBill bill;
        var domains = access.config().capabilities();
        if (purpose.startsWith("model.") && domains.contains("model")) {
            var d = db.one("model.delivery", tenant, origin);
            if (d == null || !producer.equals(d.text("actor")) || !purpose.equals("model." + d.text("purpose"))
                    || !"unknown".equals(d.text("state")) || d.fields().get("tokens") != null) return null;
            var model = db.one("model.version", tenant, d.text("model_id"), d.number("model_ver"));
            long limit = model.number("context_limit");
            if (limit <= 0 || max % limit != 0) return null;
            bill = new MissingBill("token", max / limit);
        } else if (purpose.startsWith("knowledge.") && domains.contains("knowledge")) {
            var d = db.one("kb.read", tenant, origin, producer, producerSpace(row));
            if (d == null || !purpose.equals(d.text("action"))
                    || !Set.of("unknown", "mismatch").contains(d.text("state"))) return null;
            bill = new MissingBill("request", max);
        } else return null;
        var price = db.one("budget.rateGet", tenant, purpose, row.number("price_rev"));
        if (price.text("source_ref") == null) return access.rehearsal() ? bill : null;
        return bill.unit.equals(price.text("unit")) && bill.unitE8 == price.number("rate_e8") ? bill : null;
    }

    private long amend(Db03Actor actor, JsonNode line) {
        String tenant = actor.tenant();
        String origin = Fields.string(line, "origin");
        String receipt = Fields.id(line, "receipt");
        String previous = line.has("previousReceipt") ? Fields.id(line, "previousReceipt") : "original";
        long revision = amount(line, "expectedRevision");
        long actual = amount(line, "actualE8");
        var row = call(actor, origin);
        if (revision == 0) {
            Fields.shape(line, "origin", "expectedRevision", "receipt", "priceRevision", "quantity", "actualE8");
            var bill = missingBill(row);
            long quantity = amount(line, "quantity");
            if (bill == null || receipt.equals("original") || Fields.positive(line, "priceRevision") != row.number("price_rev")
                    || bill.unit.equals("request") && quantity > 1
                    || quantity > 0 && bill.unitE8 > 9_007_199_254_740_991L / quantity
                    || bill.unitE8 * quantity != actual) throw conflict();
            recordCharge(actor, row, origin, receipt, actual);
            changed(db.update("budget.quantity", tenant, origin, quantity, bill.unit));
            return actual;
        }
        DomainInput.only(line, "origin", "expectedRevision", "receipt", "previousReceipt", "actualE8");
        var prior = db.one("budget.previous", tenant, origin, previous);
        if (receipt.equals("original") || !"settled".equals(row.text("state")) || revision != row.number("revision")
                || prior == null || prior.number("revision") != revision
                || db.one("budget.previous", tenant, origin, receipt) != null) throw conflict();
        long delta = actual - row.number("amount_e8");
        changed(db.update("budget.report", tenant, origin, revision + 1, receipt, actual, clock.millis()));
        changed(db.update("budget.invoice", tenant, origin, revision + 1, actor.actor(), delta));
        changed(db.update("budget.correct", revision + 1, tenant, origin, revision));
        append(row, revision + 1, actual, delta);
        if (actual > row.number("max_e8")) rates.alert(actor, origin, row.number("rule_rev"), "overrun");
        changed(db.update("budget.post", 0, delta, tenant, 0, delta));
        if (ledger(tenant).number("spent_e8") > 9_007_199_254_740_991L) throw Failure.invalid();
        return delta;
    }
}
