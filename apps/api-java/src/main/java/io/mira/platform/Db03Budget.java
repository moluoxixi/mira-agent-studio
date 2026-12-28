package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.time.Clock;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

final class Db03Budget {
    private static final String BUDGET_QUOTA = "budget.quota";
    private static final String BUDGET_EXCEPTION = "budget.exception";
    private static final String MODEL_PURPOSE_PREFIX = "model.";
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
        db.transaction(
                () -> {
                    for (var tenant : access.config().tenants()) {
                        if (!tenant.has("budgetE8")) continue;
                        String id = Fields.id(tenant, "tenant");
                        long limit = Fields.nonNegativeInteger(tenant, "budgetE8");
                        db.budget.write(new BudgetStore.BudgetRule(id, limit));
                        db.budget.write(new BudgetStore.BudgetInit(id));
                        rates.install(id, tenant);
                        // The deployment value pins only the installation rule.
                        if (db.budget.read(new BudgetStore.BudgetRuleGet(id, 1)).limit_e8()
                                != limit) throw Failure.invalid();
                    }
                    return null;
                });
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

    private BudgetStore.BudgetBalanceView ledger(String tenant) {
        var ledger = db.budget.read(new BudgetStore.BudgetBalance(tenant));
        if (ledger == null) throw new Failure(503, "BUDGET_UNAVAILABLE");
        return ledger;
    }

    Object handle(Db03Actor actor, String action, JsonNode input) {
        return switch (action) {
            case "budget.correct" -> correct(actor, input);
            case "budget.quotaReceipt" ->
                    access.command(
                            actor,
                            BUDGET_QUOTA,
                            input,
                            () -> {
                                throw Failure.invisible();
                            });
            case "budget.quotaInfo", "budget.exceptionRule" ->
                    db.transaction(
                            () -> {
                                boolean applicant = "budget.exceptionRule".equals(action);
                                access.require(
                                        actor, applicant ? BUDGET_EXCEPTION : BUDGET_QUOTA);
                                Fields.shape(input);
                                var row = ledger(actor.tenant());
                                if (applicant) return Map.of("ruleRevision", row.rule_rev());
                                return Map.of(
                                        "limitE8",
                                        row.limit_e8(),
                                        "revision",
                                        row.revision(),
                                        "ruleRevision",
                                        row.rule_rev());
                            });
            case "budget.balance",
                    "budget.mine",
                    "budget.alerts",
                    "budget.ledger",
                    "budget.requests",
                    "budget.baselines" ->
                    db.transaction(
                            () -> {
                                if ("budget.baselines".equals(action)) {
                                    access.require(actor, "budget.baseline");
                                    return Map.of(
                                            "items",
                                            access.history(
                                                    input,
                                                    before ->
                                                            db.budget.list(
                                                                    new BudgetStore.BudgetBaselines(
                                                                            actor.tenant(),
                                                                            before)),
                                                    before ->
                                                            db.budget.list(
                                                                    new BudgetStore
                                                                            .BudgetBaselinesAt(
                                                                            actor.tenant(),
                                                                            before)),
                                                    BudgetStore.BudgetBaselinesView::baselineId));
                                }
                                access.require(actor, action);
                                if ("budget.balance".equals(action)) {
                                    Fields.shape(input);
                                    return balance(actor);
                                }
                                if ("budget.requests".equals(action)) {
                                    if (!(input instanceof ObjectNode body))
                                        throw Failure.invalid();
                                    String key =
                                            body.has("exceptionId")
                                                    ? Fields.id(body, "exceptionId")
                                                    : "";
                                    int review =
                                            access.permissions(actor).contains("budget.decide")
                                                    ? 1
                                                    : 0;
                                    boolean pending =
                                            body.has("pendingOnly")
                                                    && Fields.bool(body, "pendingOnly");
                                    if (pending && review == 0) throw Failure.forbidden();
                                    if (!key.isEmpty()) Fields.shape(body, "exceptionId");
                                    long now = clock.millis();
                                    var cursor =
                                            body.deepCopy()
                                                    .without(List.of("pendingOnly", "exceptionId"));
                                    return Map.of(
                                            "items",
                                            access.history(
                                                    cursor,
                                                    before ->
                                                            db.budget.list(
                                                                    new BudgetStore.BudgetRequests(
                                                                            actor.tenant(),
                                                                            review,
                                                                            actor.actor(),
                                                                            key,
                                                                            pending ? 1 : 0,
                                                                            now,
                                                                            before)),
                                                    before ->
                                                            db.budget.list(
                                                                    new BudgetStore
                                                                            .BudgetRequestsAt(
                                                                            actor.tenant(),
                                                                            review,
                                                                            actor.actor(),
                                                                            key,
                                                                            pending ? 1 : 0,
                                                                            now,
                                                                            before)),
                                                    BudgetStore.BudgetRequestsView::exceptionId));
                                }
                                if ("budget.ledger".equals(action)
                                        || "budget.mine".equals(action)) {
                                    boolean mine = "budget.mine".equals(action);
                                    var result = DomainInput.object();
                                    var items = result.putArray("items");
                                    boolean correct =
                                            !mine
                                                    && access.permissions(actor)
                                                            .contains("budget.correct");
                                    List<? extends Projections.Reservation> rows =
                                            mine
                                                    ? access.history(
                                                            input,
                                                            before ->
                                                                    db.budget.list(
                                                                            new BudgetStore
                                                                                    .BudgetMine(
                                                                                    actor.tenant(),
                                                                                    actor.actor(),
                                                                                    before)),
                                                            before ->
                                                                    db.budget.list(
                                                                            new BudgetStore
                                                                                    .BudgetMineAt(
                                                                                    actor.tenant(),
                                                                                    actor.actor(),
                                                                                    before)),
                                                            value ->
                                                                    Secrets.hash(
                                                                            actor.tenant(),
                                                                            value.origin_key()))
                                                    : access.history(
                                                            input,
                                                            before ->
                                                                    db.budget.list(
                                                                            new BudgetStore
                                                                                    .BudgetLedger(
                                                                                    actor.tenant(),
                                                                                    before)),
                                                            before ->
                                                                    db.budget.list(
                                                                            new BudgetStore
                                                                                    .BudgetLedgerAt(
                                                                                    actor.tenant(),
                                                                                    before)),
                                                            value ->
                                                                    Secrets.hash(
                                                                            actor.tenant(),
                                                                            value.origin_key()));
                                    for (var row : rows) {
                                        String origin = row.origin_key();
                                        var item =
                                                items.addObject()
                                                        .put(
                                                                "reference",
                                                                Secrets.hash(
                                                                        actor.tenant(), origin))
                                                        .put("purpose", row.purpose())
                                                        .put("state", row.state())
                                                        .put("reservedMs", row.reserved_ms());
                                        long maximum;
                                        if (row instanceof BudgetStore.BudgetMineView personal) {
                                            boolean covered = personal.covered() == 1;
                                            item.put("covered", covered);
                                            if (covered) continue;
                                            item.put("ruleRevision", personal.rule_rev());
                                            maximum = personal.max_e8();
                                        } else
                                            maximum = ((BudgetStore.BudgetLedgerView) row).max_e8();
                                        item.put("priceRevision", row.price_rev())
                                                .put("maximumE8", maximum);
                                        if (row.revision() != null)
                                            item.put("revision", row.revision())
                                                    .put("actualE8", row.amount_e8());
                                        if (correct
                                                && row
                                                        instanceof
                                                        BudgetStore.BudgetLedgerView ledger) {
                                            item.put("origin", origin);
                                            if (ledger.source() != null
                                                    && !"original".equals(ledger.source()))
                                                item.put("receipt", ledger.source());
                                            if ("sent".equals(row.state())) {
                                                var missing = missingBill(call(actor, origin));
                                                if (missing != null)
                                                    item.put("revision", 0)
                                                            .put("unit", missing.unit)
                                                            .put("unitE8", missing.unitE8);
                                            }
                                        }
                                    }
                                    if (mine)
                                        return Map.of(
                                                "items",
                                                items,
                                                "totals",
                                                db.budget.read(
                                                        new BudgetStore.BudgetMineTotals(
                                                                actor.tenant(), actor.actor())));
                                    return result;
                                }
                                return Map.of(
                                        "items",
                                        access.history(
                                                input,
                                                before ->
                                                        db.budget.list(
                                                                new BudgetStore.BudgetAlerts(
                                                                        actor.tenant(), before)),
                                                before ->
                                                        db.budget.list(
                                                                new BudgetStore.BudgetAlertsAt(
                                                                        actor.tenant(), before)),
                                                BudgetStore.BudgetAlertsView::alertId));
                            });
            case BUDGET_EXCEPTION, "budget.decide", "budget.baseline", BUDGET_QUOTA ->
                    access.command(actor, action, input, () -> manage(actor, action, input));
            default -> throw Failure.invisible();
        };
    }

    private Object manage(Db03Actor actor, String action, JsonNode input) {
        long now = clock.millis();
        String tenant = actor.tenant();
        String id = Database.id();
        if ("budget.baseline".equals(action)) {
            Fields.shape(input, "requestId", "purpose", "amountE8", "startMs", "endMs", "samples");
            long start = Fields.positive(input, "startMs");
            long end = Fields.positive(input, "endMs");
            if (end <= start || end > now) throw Failure.invalid();
            changed(
                    db.budget.write(
                            new BudgetStore.BudgetBaseline(
                                    tenant,
                                    id,
                                    DomainInput.text(input, "purpose", 128),
                                    Fields.nonNegativeInteger(input, "amountE8"),
                                    start,
                                    end,
                                    Fields.positive(input, "samples"),
                                    actor.actor(),
                                    now)));
            return Map.of("baselineId", id);
        }
        var ledger = ledger(tenant);
        if (BUDGET_QUOTA.equals(action)) {
            Fields.shape(input, "requestId", "expectedRevision", "limitE8");
            long revision = Fields.positive(input, "expectedRevision");
            long limit = Fields.nonNegativeInteger(input, "limitE8");
            if (revision != ledger.revision() || limit == ledger.limit_e8()) throw conflict();
            long last = db.budget.read(new BudgetStore.BudgetNextRule(tenant)).last();
            if (last >= Fields.MAX_SAFE_INTEGER) throw conflict();
            long next = last + 1;
            long threshold =
                    db.budget
                            .read(new BudgetStore.BudgetThresholdGet(tenant, ledger.rule_rev()))
                            .threshold();
            changed(db.budget.write(new BudgetStore.BudgetNewQuota(tenant, next, limit)));
            changed(db.budget.write(new BudgetStore.BudgetThreshold(tenant, next, threshold)));
            changed(db.budget.write(new BudgetStore.BudgetSetQuota(next, tenant, revision, limit)));
            return Map.of("revision", revision + 1, "ruleRevision", next, "limitE8", limit);
        }
        if (BUDGET_EXCEPTION.equals(action)) {
            Fields.shape(input, "requestId", "purpose", "amountE8", "expiresMs", "ruleRevision");
            long expires = Fields.positive(input, "expiresMs");
            if (expires <= now || expires - now > 31L * 86_400_000) throw Failure.invalid();
            long rule = Fields.positive(input, "ruleRevision");
            if (rule != ledger.rule_rev()) throw conflict();
            changed(
                    db.budget.write(
                            new BudgetStore.BudgetException(
                                    tenant,
                                    id,
                                    rule,
                                    actor.actor(),
                                    DomainInput.text(input, "purpose", 128),
                                    Fields.positive(input, "amountE8"),
                                    expires,
                                    now)));
            return Map.of("exceptionId", id, "revision", 1, "state", "pending");
        }
        Fields.shape(input, "requestId", "exceptionId", "expectedRevision", "decision");
        String request = Fields.id(input, "exceptionId");
        var row = DomainInput.found(db.budget.read(new BudgetStore.BudgetRequest(tenant, request)));
        String applicant = row.applicant();
        if (access.person(tenant, actor.actor()).equals(access.person(tenant, applicant))
                || !access.eligible(tenant, applicant, BUDGET_EXCEPTION)) throw Failure.forbidden();
        if (row.rule_rev() != ledger.rule_rev()) throw conflict();
        long revision = Fields.positive(input, "expectedRevision");
        String decision = Fields.choice(input, "decision", "approved", "rejected");
        changed(
                db.budget.write(
                        new BudgetStore.BudgetDecide(
                                actor.actor(), decision, tenant, request, revision, now)));
        return Map.of("exceptionId", request, "revision", revision + 1, "state", decision);
    }

    long available(Db03Actor actor) {
        check();
        var row = ledger(actor.tenant());
        return Math.max(0, row.limit_e8() - row.held_e8() - row.spent_e8());
    }

    Map<String, Object> balance(Db03Actor actor) {
        checkEnabled();
        var row = ledger(actor.tenant());
        return Map.of(
                "limitE8",
                row.limit_e8(),
                "heldE8",
                row.held_e8(),
                "spentE8",
                row.spent_e8(),
                "currency",
                row.currency(),
                "revision",
                row.revision(),
                "ruleRevision",
                row.rule_rev());
    }

    private void checkEnabled() {
        if (!enabled) throw Failure.unavailable();
    }

    record Usage(String basis, String job, String agent, String model) {
        static final Usage EMPTY = new Usage(null, null, null, null);

        static Usage forJob(JobsStore.JobGetView job) {
            return new Usage(job.basis_id(), job.job_id(), null, null);
        }
    }

    private Db03Rates.Subjects subjects(
            String tenant, Usage usage, ReleaseStore.GrantGetView basis) {
        String agent = basis == null ? usage.agent : basis.agent_id();
        String root = null;
        String staff = null;
        if (usage.job != null) {
            var job = DomainInput.found(db.jobs.read(new JobsStore.JobGet(tenant, usage.job)));
            root = job.agent_id();
            if ("staff".equals(job.channel())) {
                var selected =
                        DomainInput.found(
                                db.staff.read(
                                        new StaffStore.StaffSelected(
                                                tenant, usage.job, job.space_id())));
                staff = selected.staff_id();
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

    void reserveModel(Db03Actor actor, String origin, String purpose, long tokens, long rateE8, Usage usage) {
        if (tokens < 1 || rateE8 < 0 || rateE8 > Fields.MAX_SAFE_INTEGER / tokens) throw Failure.invalid();
        reserve(actor, origin, MODEL_PURPOSE_PREFIX + purpose, tokens * rateE8, rateE8, usage);
    }

    private void reserve(Db03Actor producer, String origin, String purpose, long maxE8, Long tokenRate, Usage usage) {
        check();
        db.requireRecovery();
        if (origin == null || origin.isBlank() || origin.length() > 256 || purpose == null
                || purpose.isBlank() || purpose.length() > 128 || maxE8 < 0 || maxE8 > Fields.MAX_SAFE_INTEGER)
            throw Failure.invalid();
        String tenant = producer.tenant();
        String basisId = usage.basis;
        var basis =
                basisId == null
                        ? null
                        : DomainInput.found(
                                db.release.read(new ReleaseStore.GrantGet(tenant, basisId)));
        var actor = Db03Funding.payer(db, access, producer, basis, clock.millis());
        var subjects = subjects(tenant, usage, basis);
        var previous = db.budget.read(new BudgetStore.BudgetCall(tenant, origin));
        if (previous != null) {
            owned(producer, origin);
            var pin = funding(previous);
            if (!subjects.equals(Db03Rates.Subjects.pinned(previous))
                    || !Objects.equals(basisId, pin == null ? null : pin.basis_id())
                    || !actor.actor().equals(previous.payer())
                    || !Objects.equals(actor.space(), previous.space_id())
                    || !purpose.equals(previous.purpose())
                    || maxE8 != previous.max_e8()
                    || !"held".equals(previous.state())) throw conflict();
            if (tokenRate != null
                    && rates.quote(actor, origin, purpose, maxE8, clock.millis(), tokenRate)
                            != previous.price_rev()) throw conflict();
            return;
        }
        var ledger = ledger(tenant);
        long now = clock.millis();
        long version = rates.quote(actor, origin, purpose, maxE8, now, tokenRate);
        long cap = rates.cap(actor, purpose, origin, maxE8, ledger, now, false, subjects);
        if (db.budget.write(
                        new BudgetStore.BudgetReserve(maxE8, tenant, ledger.revision(), cap, maxE8))
                != 1) throw new Failure(429, "BUDGET_EXCEEDED");
        long revision = ledger.rule_rev();
        String digest = binding(tenant, actor.actor(), actor.space(), origin, purpose, maxE8, version, revision);
        if (basis != null)
            digest = funded(digest, producer.actor(), producer.space(), basisId, basis.revision());
        digest = subjects.bind(digest);
        String group = purpose.contains("trial") || purpose.contains("probe") || "model.quality".equals(purpose)
                ? "test" : "run";
        long deadline = purpose.startsWith(MODEL_PURPOSE_PREFIX) ? now + 60_000L : Fields.MAX_SAFE_INTEGER;
        changed(
                db.budget.write(
                        new BudgetStore.BudgetHoldCall(
                                tenant,
                                origin,
                                Secrets.hash(tenant, origin),
                                purpose,
                                producer.actor(),
                                actor.actor(),
                                actor.space(),
                                version,
                                revision,
                                maxE8,
                                now,
                                digest,
                                deadline,
                                group,
                                subjects.agent(),
                                subjects.root(),
                                subjects.model(),
                                subjects.job(),
                                subjects.staff())));
        if (basis != null)
            changed(
                    db.release.write(
                            new ReleaseStore.GrantFund(
                                    tenant, origin, basisId, basis.revision(), producer.space())));
        changed(db.budget.write(new BudgetStore.BudgetHold(tenant, origin, maxE8)));
    }

    void sent(Db03Actor producer, String origin) {
        check();
        db.requireRecovery();
        var row = owned(producer, origin);
        long now = clock.millis();
        var pin = funding(row);
        var basis =
                pin == null
                        ? null
                        : DomainInput.found(
                                db.release.read(
                                        new ReleaseStore.GrantGet(
                                                producer.tenant(), pin.basis_id())));
        if (basis != null && basis.revision() != pin.basis_revision()) throw conflict();
        var actor = Db03Funding.payer(db, access, producer, basis, now);
        if (!actor.actor().equals(row.payer()) || !Objects.equals(actor.space(), row.space_id()))
            throw conflict();
        if (row.send_deadline() <= now
                || !"held".equals(row.state())
                || rates.quote(actor, origin, row.purpose(), row.max_e8(), now, null)
                        != row.price_rev()) throw conflict();
        rates.cap(
                actor,
                row.purpose(),
                origin,
                row.max_e8(),
                ledger(actor.tenant()),
                now,
                true,
                Db03Rates.Subjects.pinned(row));
        changed(db.budget.write(new BudgetStore.BudgetSent(now, actor.tenant(), origin)));
    }

    private static String binding(String tenant, String payer, String space, String origin,
            String purpose, long maximum, long price, long rule) {
        return Secrets.hash(Json.bytes(java.util.Arrays.asList(tenant, payer, space,
                origin, purpose, maximum, price, rule)));
    }

    private static String funded(String digest, String actor, String space, String basis, long revision) {
        return Secrets.hash(Json.bytes(java.util.Arrays.asList(digest, actor, space, basis, revision)));
    }

    private ReleaseStore.GrantFundingView funding(BudgetStore.BudgetCallView row) {
        return access.config().capabilities().contains("release")
                ? db.release.read(new ReleaseStore.GrantFunding(row.tenant_id(), row.origin_key()))
                : null;
    }

    private String producerSpace(BudgetStore.BudgetCallView row) {
        var pin = funding(row);
        return pin == null ? row.space_id() : pin.producer_space();
    }

    private BudgetStore.BudgetCallView owned(Db03Actor actor, String origin) {
        var row = call(actor, origin);
        if (!actor.actor().equals(row.producer())
                || !Objects.equals(actor.space(), producerSpace(row))) throw Failure.forbidden();
        return row;
    }

    private BudgetStore.BudgetCallView call(Db03Actor actor, String origin) {
        check();
        var row = db.budget.read(new BudgetStore.BudgetCall(actor.tenant(), origin));
        if (row == null) throw Failure.invisible();
        String digest =
                binding(
                        actor.tenant(),
                        row.payer(),
                        row.space_id(),
                        origin,
                        row.purpose(),
                        row.max_e8(),
                        row.price_rev(),
                        row.rule_rev());
        var pin = funding(row);
        if (pin != null)
            digest =
                    funded(
                            digest,
                            row.producer(),
                            pin.producer_space(),
                            pin.basis_id(),
                            pin.basis_revision());
        else if (!row.producer().equals(row.payer())) throw Failure.forbidden();
        if (!Db03Rates.Subjects.pinned(row).bind(digest).equals(row.request_digest()))
            throw Failure.forbidden();
        return row;
    }

    void releaseUnsent(Db03Actor actor, String origin) {
        var row = owned(actor, origin);
        if ("released".equals(row.state())) return;
        changed(
                db.budget.write(
                        new BudgetStore.BudgetFinish("released", actor.tenant(), origin, "held")));
        close(actor.tenant(), origin, row.max_e8(), 0);
    }

    private void close(String tenant, String origin, long held, long spent) {
        changed(db.budget.write(new BudgetStore.BudgetClear(tenant, origin, held)));
        changed(db.budget.write(new BudgetStore.BudgetPost(held, spent, tenant, held, spent)));
    }

    void settle(Db03Actor actor, String origin, long actualE8) {
        var row = owned(actor, origin);
        if (actualE8 < 0 || actualE8 > Fields.MAX_SAFE_INTEGER) throw Failure.invalid();
        if ("settled".equals(row.state())) {
            var original =
                    db.budget.read(
                            new BudgetStore.BudgetPrevious(actor.tenant(), origin, "original"));
            if (original == null || actualE8 != original.amount_e8()) throw conflict();
            return;
        }
        recordCharge(actor, row, origin, "original", actualE8);
    }

    private void recordCharge(
            Db03Actor actor,
            BudgetStore.BudgetCallView row,
            String origin,
            String receipt,
            long actualE8) {
        String tenant = actor.tenant();
        changed(db.budget.write(new BudgetStore.BudgetFinish("settled", tenant, origin, "sent")));
        changed(
                db.budget.write(
                        new BudgetStore.BudgetReport(
                                tenant, origin, 1, receipt, actualE8, clock.millis())));
        changed(db.budget.write(new BudgetStore.BudgetSettle(tenant, origin)));
        append(row, 1, actualE8, actualE8);
        if (actualE8 > row.max_e8()) rates.alert(actor, origin, row.rule_rev(), "overrun");
        changed(
                db.budget.write(
                        new BudgetStore.BudgetInvoice(tenant, origin, 1, actor.actor(), actualE8)));
        close(tenant, origin, row.max_e8(), actualE8);
        if (ledger(tenant).spent_e8() > Fields.MAX_SAFE_INTEGER) throw Failure.invalid();
    }

    private void append(BudgetStore.BudgetCallView row, long revision, long amount, long delta) {
        String tenant = row.tenant_id();
        String origin = row.origin_key();
        changed(db.budget.write(new BudgetStore.BudgetMetric(tenant, origin, revision, amount)));
        changed(
                db.budget.write(
                        new BudgetStore.BudgetItem(
                                tenant,
                                origin,
                                revision,
                                row.payer(),
                                row.price_rev(),
                                row.rule_rev(),
                                delta)));
    }

    Object correct(Db03Actor actor, JsonNode input) {
        return access.command(actor, "budget.correct", input, () -> {
            if (!input.has("items")) {
                if (!(input instanceof ObjectNode body)) throw Failure.invalid();
                var line = body.deepCopy().without("requestId");
                long delta = amend(actor, line);
                return Map.of("revision", Fields.nonNegativeInteger(line, "expectedRevision") + 1, "deltaE8", delta);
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
            if (Math.abs(delta) > Fields.MAX_SAFE_INTEGER) throw Failure.invalid();
            return Map.of("count", lines.size(), "deltaE8", delta);
        });
    }

    private record MissingBill(String unit, long unitE8) {}

    private MissingBill missingBill(BudgetStore.BudgetCallView row) {
        if (!"sent".equals(row.state())) return null;
        String tenant = row.tenant_id();
        String origin = row.origin_key();
        String purpose = row.purpose();
        String producer = row.producer();
        long max = row.max_e8();
        MissingBill bill;
        var domains = access.config().capabilities();
        if (purpose.startsWith(MODEL_PURPOSE_PREFIX) && domains.contains("model")) {
            var d = db.model.read(new ModelStore.ModelDelivery(tenant, origin));
            if (d == null
                    || !producer.equals(d.actor())
                    || !purpose.equals(MODEL_PURPOSE_PREFIX + d.purpose())
                    || !"unknown".equals(d.state())
                    || d.tokens() != null) return null;
            var model =
                    db.model.read(new ModelStore.ModelVersion(tenant, d.model_id(), d.model_ver()));
            long limit = model.context_limit();
            if (limit <= 0 || max % limit != 0) return null;
            bill = new MissingBill("token", max / limit);
        } else if (purpose.startsWith("knowledge.") && domains.contains("knowledge")) {
            var d =
                    db.knowledge.read(
                            new KnowledgeStore.KbRead(
                                    tenant, origin, producer, producerSpace(row)));
            if (d == null
                    || !purpose.equals(d.action())
                    || !Set.of("unknown", "mismatch").contains(d.state())) return null;
            bill = new MissingBill("request", max);
        } else return null;
        var price = db.budget.read(new BudgetStore.BudgetRateGet(tenant, purpose, row.price_rev()));
        if (price.source_ref() == null) return access.rehearsal() ? bill : null;
        return bill.unit.equals(price.unit()) && bill.unitE8 == price.rate_e8() ? bill : null;
    }

    private long amend(Db03Actor actor, JsonNode line) {
        String tenant = actor.tenant();
        String origin = Fields.string(line, "origin");
        String receipt = Fields.id(line, "receipt");
        String previous = line.has("previousReceipt") ? Fields.id(line, "previousReceipt") : "original";
        long revision = Fields.nonNegativeInteger(line, "expectedRevision");
        long actual = Fields.nonNegativeInteger(line, "actualE8");
        var row = call(actor, origin);
        if (revision == 0) {
            Fields.shape(line, "origin", "expectedRevision", "receipt", "priceRevision", "quantity", "actualE8");
            var bill = missingBill(row);
            long quantity = Fields.nonNegativeInteger(line, "quantity");
            if (bill == null
                    || "original".equals(receipt)
                    || Fields.positive(line, "priceRevision") != row.price_rev()
                    || "request".equals(bill.unit) && quantity > 1
                    || quantity > 0 && bill.unitE8 > Fields.MAX_SAFE_INTEGER / quantity
                    || bill.unitE8 * quantity != actual) throw conflict();
            recordCharge(actor, row, origin, receipt, actual);
            changed(
                    db.budget.write(
                            new BudgetStore.BudgetQuantity(tenant, origin, quantity, bill.unit)));
            return actual;
        }
        Fields.only(line, "origin", "expectedRevision", "receipt", "previousReceipt", "actualE8");
        var prior = db.budget.read(new BudgetStore.BudgetPrevious(tenant, origin, previous));
        if ("original".equals(receipt)
                || !"settled".equals(row.state())
                || revision != row.revision()
                || prior == null
                || prior.revision() != revision
                || db.budget.read(new BudgetStore.BudgetPrevious(tenant, origin, receipt)) != null)
            throw conflict();
        long delta = actual - row.amount_e8();
        changed(
                db.budget.write(
                        new BudgetStore.BudgetReport(
                                tenant, origin, revision + 1, receipt, actual, clock.millis())));
        changed(
                db.budget.write(
                        new BudgetStore.BudgetInvoice(
                                tenant, origin, revision + 1, actor.actor(), delta)));
        changed(
                db.budget.write(
                        new BudgetStore.BudgetCorrect(revision + 1, tenant, origin, revision)));
        append(row, revision + 1, actual, delta);
        if (actual > row.max_e8()) rates.alert(actor, origin, row.rule_rev(), "overrun");
        changed(db.budget.write(new BudgetStore.BudgetPost(0, delta, tenant, 0, delta)));
        if (ledger(tenant).spent_e8() > Fields.MAX_SAFE_INTEGER) throw Failure.invalid();
        return delta;
    }
}
