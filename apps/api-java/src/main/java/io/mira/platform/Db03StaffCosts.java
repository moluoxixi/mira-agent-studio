package io.mira.platform;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.mira.platform.Database.Row;
import java.util.HashSet;
import java.util.Map;

import static io.mira.platform.DomainInput.changed;
import static io.mira.platform.DomainInput.expected;
import static io.mira.platform.DomainInput.found;
import static io.mira.platform.DomainInput.object;
import static io.mira.platform.DomainInput.revision;
import static io.mira.platform.DomainInput.text;
import static io.mira.platform.DomainInput.write;
import static io.mira.platform.Fields.id;

/** A reviewed time sample and a settled bill are independent facts. */
final class Db03StaffCosts {
    private final Db03Staff staff;
    private final Database db;
    private final Db03Access access;

    Db03StaffCosts(Db03Staff staff) {
        this.staff = staff;
        db = staff.db;
        access = staff.access;
    }

    Object handle(Db03Actor a, String op, JsonNode in) {
        if (op.equals("staff.costs.record"))
            return access.command(a, op, "budget.baseline", in, () -> supervisor(a, id(in, "staffId")),
                    () -> record(a, in));
        return db.transaction(() -> {
            if (op.equals("staff.costs.report")) {
                Fields.shape(in, "caseId");
                access.require(a, "budget.ledger");
                var item = found(db.one("staff.case", a.tenant(), a.space(), id(in, "caseId")));
                if (item.text("private_owner") != null) throw Failure.invisible();
                supervisor(a, item.text("staff_id"));
                return report(a, item);
            }
            Fields.shape(in, "staffId");
            access.require(a, "budget.baseline");
            String key = id(in, "staffId");
            supervisor(a, key);
            var out = object();
            var rows = out.putArray("items");
            for (var r : db.all("staff.costVersions", a.tenant(), a.space(), key)) {
                var proof = access.content(a, "staff.costProof", r.text("proof_ref"));
                rows.addObject().put("version", r.number("baseline_ver"))
                        .put("sampleFrom", r.number("sample_from")).put("sampleTo", r.number("sample_to"))
                        .put("samples", r.number("sample_count")).put("durationMs", r.number("duration_ms"))
                        .put("reviewer", r.text("reviewer")).put("reviewedMs", r.number("reviewed_ms"))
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
        long from = expected(in, "sampleFrom"), to = Fields.positive(in, "sampleTo"), now = System.currentTimeMillis();
        if (to <= from || to > now) throw Failure.invalid();
        long version = revision(in, db.one("staff.costVersion", a.tenant(), a.space(), key).number("ver"));
        String reference = access.putContent(a, "staff.costProof", object().put("proof", text(in, "proof", 2000)));
        changed(db.update("staff.costRecord", a.tenant(), a.space(), key, version, from, to,
                Fields.positive(in, "samples"), expected(in, "durationMs"), a.actor(), now, reference, now));
        return Map.of("staffId", key, "version", version, "reviewedMs", now);
    }

    private final class Costs {
        private final HashSet<String> seen = new HashSet<>();
        private int pending;
        private int unpriced;

        long sum(String t, String job, String query) {
            long total = 0;
            for (var origin : db.all(query, t, job)) {
                String key = origin.text("origin");
                if (!seen.add(key)) continue;
                var call = db.one("budget.call", t, key);
                if (call == null) {
                    unpriced++;
                    continue;
                }
                if ("released".equals(call.text("state"))) continue;
                if (!"settled".equals(call.text("state")) || call.fields().get("amount_e8") == null) {
                    pending++;
                    continue;
                }
                if (origin.number("uncertain") != 0) pending++;
                total = Math.addExact(total, call.number("amount_e8"));
            }
            return total;
        }
    }

    private ObjectNode report(Db03Actor a, Row item) {
        String caseId = item.text("case_id"), t = a.tenant();
        var rounds = db.all("staff.rounds", t, caseId);
        var costs = new Costs();
        var installed = access.config().capabilities();
        long main = 0, collaboration = 0, tools = 0;
        for (var round : rounds) {
            String job = round.text("job_id");
            main = Math.addExact(main, costs.sum(t, job, "staff.costMain"));
            if (installed.contains("collaboration"))
                collaboration = Math.addExact(collaboration, costs.sum(t, job, "collab.costOrigins"));
            if (installed.contains("enterprise"))
                tools = Math.addExact(tools, costs.sum(t, job, "enterprise.costOrigins"));
        }
        var out = object().put("caseId", caseId).put("rounds", rounds.size()).put("mainE8", main)
                .put("collaborationE8", collaboration).put("toolE8", tools)
                .put("amountE8", Math.addExact(Math.addExact(main, collaboration), tools))
                .put("pending", costs.pending).put("unpriced", costs.unpriced);
        var measure = db.one("staff.costMeasure", t, a.space(), item.text("staff_id"), caseId);
        if (measure != null && measure.fields().get("baseline_ver") != null)
            out.put("baselineVersion", measure.number("baseline_ver")).put("durationMs", measure.number("duration_ms"));
        if (measure != null && measure.fields().get("review_ms") != null) out.put("reviewMs", measure.number("review_ms"));
        if (item.number("trial") != 0) return out.put("stage", "trial");
        if (!"closed".equals(item.text("state"))) return out.put("stage", "open");
        if (item.text("verified_job") == null) return out.put("stage", "manual");
        if (costs.pending > 0 || costs.unpriced > 0 || costs.seen.isEmpty()) return out.put("stage", "unsettled");
        if (!out.has("baselineVersion")) return out.put("stage", "no_baseline");
        if (!out.has("reviewMs")) return out.put("stage", "missing_duration");
        return out.put("stage", "measured").put("estimatedSavingMs", measure.number("duration_ms") - measure.number("review_ms"));
    }
}
