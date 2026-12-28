package io.mira.platform;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.id;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;

import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** A reviewed time sample and a settled bill are independent facts. */
final class Db03StaffCosts {
    private final Database db;
    private final Db03Access access;
    private final Db03StaffAssignments staff;

    Db03StaffCosts(Database db, Db03Access access, Db03StaffAssignments staff) {
        this.db = db;
        this.access = access;
        this.staff = staff;
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        if ("staff.costs.record".equals(op))
            return access.command(a, op, "budget.baseline", in, () -> supervisor(a, id(in, "staffId")),
                    () -> record(a, in));
        return db.transaction(
                () -> {
                    if ("staff.costs.report".equals(op)) {
                        Fields.shape(in, "caseId");
                        access.require(a, "budget.ledger");
                        var item =
                                found(
                                        db.staff.read(
                                                new StaffStore.StaffCase(
                                                        a.tenant(), a.space(), id(in, "caseId"))));
                        if (item.private_owner() != null) throw Failure.invisible();
                        supervisor(a, item.staff_id());
                        return report(a, item);
                    }
                    Fields.shape(in, "staffId");
                    access.require(a, "budget.baseline");
                    String key = id(in, "staffId");
                    supervisor(a, key);
                    var out = object();
                    var rows = out.putArray("items");
                    for (var r :
                            db.staff.list(
                                    new StaffStore.StaffCostVersions(a.tenant(), a.space(), key))) {
                        var proof = access.content(a, "staff.costProof", r.proof_ref());
                        rows.addObject()
                                .put("version", r.baseline_ver())
                                .put("sampleFrom", r.sample_from())
                                .put("sampleTo", r.sample_to())
                                .put("samples", r.sample_count())
                                .put("durationMs", r.duration_ms())
                                .put("reviewer", r.reviewer())
                                .put("reviewedMs", r.reviewed_ms())
                                .put("proof", Fields.string(proof, "proof"));
                    }
                    return out;
                });
    }

    private void supervisor(Db03Actor a, String key) {
        access.require(a, "staff.read");
        staff.requireSupervisor(a, staff.profile(a, key));
    }

    private Object record(Db03Actor a, JsonNode in) {
        write(in, "staffId", "sampleFrom", "sampleTo", "samples", "durationMs", "proof");
        String key = id(in, "staffId");
        supervisor(a, key);
        long from = expected(in, "sampleFrom");
        long to = Fields.positive(in, "sampleTo");
        long now = System.currentTimeMillis();
        if (to <= from || to > now) throw Failure.invalid();
        long version =
                revision(
                        in,
                        db.staff
                                .read(new StaffStore.StaffCostVersion(a.tenant(), a.space(), key))
                                .ver());
        String reference = access.putContent(a, "staff.costProof", object().put("proof", text(in, "proof", 2000)));
        changed(
                db.staff.write(
                        new StaffStore.StaffCostRecord(
                                a.tenant(),
                                a.space(),
                                key,
                                version,
                                from,
                                to,
                                Fields.positive(in, "samples"),
                                expected(in, "durationMs"),
                                a.actor(),
                                now,
                                reference,
                                now)));
        return Map.of("staffId", key, "version", version, "reviewedMs", now);
    }

    private final class Costs {
        private final Set<String> seen = new HashSet<>();
        private int pending;
        private int unpriced;

        long sum(String t, java.util.List<? extends Projections.CostOrigin> origins) {
            long total = 0;
            for (var origin : origins) {
                String key = origin.origin();
                if (!seen.add(key)) continue;
                var call = db.budget.read(new BudgetStore.BudgetCall(t, key));
                if (call == null) {
                    unpriced++;
                    continue;
                }
                if ("released".equals(call.state())) continue;
                if (!"settled".equals(call.state()) || call.amount_e8() == null) {
                    pending++;
                    continue;
                }
                if (origin.uncertain() != 0) pending++;
                total = Math.addExact(total, call.amount_e8());
            }
            return total;
        }
    }

    private ObjectNode report(Db03Actor a, StaffStore.StaffCaseView item) {
        String caseId = item.case_id();
        String t = a.tenant();
        var rounds = db.staff.list(new StaffStore.StaffRounds(t, caseId));
        var costs = new Costs();
        var installed = access.config().capabilities();
        long main = 0;
        long collaboration = 0;
        long tools = 0;
        for (var round : rounds) {
            String job = round.job_id();
            main =
                    Math.addExact(
                            main,
                            costs.sum(t, db.staff.list(new StaffStore.StaffCostMain(t, job))));
            if (installed.contains("collaboration"))
                collaboration =
                        Math.addExact(
                                collaboration,
                                costs.sum(
                                        t,
                                        db.collaboration.list(
                                                new CollaborationStore.CollabCostOrigins(t, job))));
            if (installed.contains("enterprise"))
                tools =
                        Math.addExact(
                                tools,
                                costs.sum(
                                        t,
                                        db.enterprise.list(
                                                new EnterpriseStore.EnterpriseCostOrigins(
                                                        t, job))));
        }
        var out = object().put("caseId", caseId).put("rounds", rounds.size()).put("mainE8", main)
                .put("collaborationE8", collaboration).put("toolE8", tools)
                .put("amountE8", Math.addExact(Math.addExact(main, collaboration), tools))
                .put("pending", costs.pending).put("unpriced", costs.unpriced);
        var measure =
                db.staff.read(
                        new StaffStore.StaffCostMeasure(t, a.space(), item.staff_id(), caseId));
        if (measure != null && measure.baseline_ver() != null)
            out.put("baselineVersion", measure.baseline_ver())
                    .put("durationMs", measure.duration_ms());
        if (measure != null && measure.review_ms() != null)
            out.put("reviewMs", measure.review_ms());
        if (item.trial() != 0) return out.put("stage", "trial");
        if (!"closed".equals(item.state())) return out.put("stage", "open");
        if (item.verified_job() == null) return out.put("stage", "manual");
        if (costs.pending > 0 || costs.unpriced > 0 || costs.seen.isEmpty()) return out.put("stage", "unsettled");
        if (!out.has("baselineVersion")) return out.put("stage", "no_baseline");
        if (!out.has("reviewMs")) return out.put("stage", "missing_duration");
        return out.put("stage", "measured")
                .put("estimatedSavingMs", measure.duration_ms() - measure.review_ms());
    }
}
