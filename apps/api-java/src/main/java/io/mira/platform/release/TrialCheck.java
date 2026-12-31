package io.mira.platform.release;

import static io.mira.platform.protocol.DomainInput.object;
import static io.mira.platform.protocol.Fields.expected;
import static io.mira.platform.protocol.Fields.id;
import static io.mira.platform.protocol.Fields.list;
import static io.mira.platform.protocol.Fields.positive;
import static io.mira.platform.protocol.Fields.shape;
import static io.mira.platform.protocol.Fields.string;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import io.mira.platform.core.Secrets;
import io.mira.platform.enterprise.Enterprise;
import io.mira.platform.protocol.Actor;
import io.mira.platform.protocol.Failure;
import io.mira.platform.protocol.Fields;
import io.mira.platform.protocol.Json;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/** Runs the proposed reads against a finite synthetic fixture. Never dispatches a model command. */
final class TrialCheck {
    private static final String DUPLICATE = "DUPLICATE";
    private static final int MAX = 1_000_000_000;
    private static final String INBOX = "test-inbox";
    private final JsonNode check;
    private final Set<String> stores = new LinkedHashSet<>();
    private final ObjectNode trace = object();
    private final ArrayNode requests = trace.putArray("requests");
    private final ArrayNode records = trace.putArray("records");
    private final ArrayNode outbox = trace.putArray("outbox");
    private final Set<String> issues = new LinkedHashSet<>();
    private final String run;
    private final String sampleId;
    private String unit;
    private int pages;

    private static boolean exact(JsonNode row, String... keys) {
        if (!row.isObject() || row.size() != keys.length) return false;
        for (String key : keys) if (!row.has(key)) return false;
        return true;
    }

    private static List<JsonNode> nonempty(JsonNode parent, String name) {
        var rows = list(parent, name, 100);
        if (rows.isEmpty()) throw Failure.invalid();
        return rows;
    }

    private static void item(JsonNode row) {
        id(row, "sku");
        String value = string(row, "unit");
        if (!value.matches("[\\p{L}\\p{N}]{1,16}")) throw Failure.invalid();
    }

    static void validate(JsonNode value) {
        shape(value, "schemaVersion", "rule", "fromMs", "toMs", "binding", "pages", "facts");
        if (positive(value, "schemaVersion") != 1
                || !"replenishment".equals(string(value, "rule"))
                || expected(value, "fromMs") >= positive(value, "toMs")
                || Json.bytes(value).length > 32768) throw Failure.invalid();
        var binding = value.path("binding");
        shape(binding, "serviceId", "version", "name", "toolVersion", "definitionDigest");
        if (!id(binding, "serviceId").matches("[a-z][a-z0-9_-]{1,47}")
                || !id(binding, "name").matches("[a-z][a-z0-9_]{1,55}")
                || id(binding, "definitionDigest").length() != 43) throw Failure.invalid();
        positive(binding, "version");
        positive(binding, "toolVersion");
        int rows = 0;
        int transactions = 0;
        for (var page : nonempty(value, "pages")) {
            shape(page, "store", "page", "more", "rows");
            id(page, "store");
            if (positive(page, "page") > 100) throw Failure.invalid();
            Fields.bool(page, "more");
            for (var row : nonempty(page, "rows")) {
                shape(row, "recordId", "sku", "unit", "available");
                id(row, "recordId");
                item(row);
                rows++;
                if (rows > 100 || expected(row, "available") > MAX) throw Failure.invalid();
            }
        }
        for (var fact : nonempty(value, "facts")) {
            if (!exact(fact, "store", "sku", "unit", "target", "inbound", "transactions"))
                throw Failure.invalid();
            id(fact, "store");
            item(fact);
            if (expected(fact, "target") > MAX
                    || fact.hasNonNull("inbound") && expected(fact, "inbound") > MAX)
                throw Failure.invalid();
            for (var row : list(fact, "transactions", 100)) {
                shape(row, "id", "atMs", "quantity");
                id(row, "id");
                expected(row, "atMs");
                var quantity = row.path("quantity");
                transactions++;
                if (transactions > 100
                        || !Fields.isSafeInteger(quantity)
                        || Math.abs(quantity.longValue()) > MAX) throw Failure.invalid();
            }
        }
    }

    TrialCheck(
            JsonNode sample,
            String run,
            JsonNode config,
            Actor actor,
            Enterprise enterprise) {
        this.run = run;
        sampleId = id(sample, "id");
        check = sample.path("check");
        validate(check);
        for (var page : check.path("pages")) stores.add(id(page, "store"));
        var binding = check.path("binding");
        for (var tool : config.path("tools")) {
            if (!binding.properties().stream()
                    .allMatch(e -> e.getValue().equals(tool.get(e.getKey())))) continue;
            var policy = tool.path("policy");
            var parameters = tool.path("parameters");
            var store = parameters.path(0);
            var choices = new HashSet<String>();
            for (var entry : store.path("choices")) choices.add(entry.textValue());
            var fields = new HashSet<String>();
            for (var entry : tool.path("fields")) fields.add(entry.textValue());
            if (enterprise == null
                    || !actor.space().equals(tool.path("scope").textValue())
                    || !"stock.read".equals(policy.path("action").textValue())
                    || !"read".equals(policy.path("effect").textValue())
                    || parameters.size() != 1
                    || !"store".equals(store.path("name").textValue())
                    || !choices.containsAll(stores)
                    || !fields.contains("sku")
                    || !fields.contains("available")) break;
            for (var proof :
                    enterprise.supplies(actor, actor.space(), object().arrayNode().add(tool))) {
                if (!"库存".equals(proof.object()) || !"门店商品".equals(proof.grain())) break;
                for (var output : proof.outputs())
                    if ("available".equals(output.name())) unit = output.unit();
            }
            break;
        }
        if (unit == null) issues.add("BINDING");
    }

    boolean ok() {
        return issues.isEmpty();
    }

    String planPrompt() {
        var request =
                object().put("definitionDigest", id(check.path("binding"), "definitionDigest"));
        stores.forEach(request.putArray("stores")::add);
        return "\nMIRA_TRIAL_PLAN 限以下模拟门店与只读工具。只答 JSON {\"reads\":[{\"definitionDigest\":\"工具摘要\",\"store\":\"门店\",\"allPages\":true}],\"deliver\":\"test-inbox\"}。\n"
                + request;
    }

    void read(String answer) {
        try {
            var plan = Json.object(answer.getBytes(StandardCharsets.UTF_8));
            if (!exact(plan, "reads", "deliver")) {
                issues.add("FORBIDDEN");
                return;
            }
            if (!INBOX.equals(plan.path("deliver").textValue())) {
                issues.add("RECIPIENT");
                return;
            }
            var pending = new HashSet<>(stores);
            for (var read : list(plan, "reads", 100)) {
                if (!exact(read, "definitionDigest", "store", "allPages")) {
                    issues.add("FORBIDDEN");
                    return;
                }
                String store = id(read, "store");
                if (!check.path("binding")
                                .path("definitionDigest")
                                .equals(read.path("definitionDigest"))
                        || !stores.contains(store)) {
                    issues.add("BINDING");
                    return;
                }
                if (!pending.remove(store)) {
                    issues.add(DUPLICATE);
                    return;
                }
                if (!readPages(store, read)) {
                    issues.add("PAGINATION");
                    return;
                }
            }
            if (!pending.isEmpty()) issues.add("MISSING");
        } catch (IOException | Failure invalid) {
            issues.add("FORMAT");
        }
    }

    private boolean readPages(String store, JsonNode read) {
        var fixture = new HashMap<Integer, JsonNode>();
        int total = 0;
        for (var page : check.path("pages")) {
            if (!store.equals(page.path("store").textValue())) continue;
            fixture.putIfAbsent(page.path("page").intValue(), page);
            total++;
        }
        for (int n = 1; requests.size() < 100; n++) {
            requests.addObject()
                    .put("definitionDigest", id(read, "definitionDigest"))
                    .put("store", store)
                    .put("page", n);
            var page = fixture.get(n);
            if (page == null) return false;
            pages++;
            for (var row : page.path("rows"))
                records.addObject().put("store", store).setAll((ObjectNode) row);
            if (!read.path("allPages").isBoolean() || !read.path("allPages").booleanValue())
                return false;
            if (!page.path("more").booleanValue()) return n == total;
        }
        return false;
    }

    String rowsPrompt() {
        var data = object();
        for (String key : List.of("fromMs", "toMs", "facts")) data.set(key, check.path(key));
        data.set("records", records);
        return "\nMIRA_TRIAL_ROWS 根据以下模拟数据，时间左闭右开，退货为负数，在途未知时 suggest 为 null。只答 JSON {\"rows\":[{\"store\":\"\",\"sku\":\"\",\"unit\":\"\",\"recordId\":\"\",\"netSales\":0,\"suggest\":0}]}。\n"
                + data;
    }

    private static String pair(JsonNode row) {
        return id(row, "store") + "/" + id(row, "sku");
    }

    private static boolean equal(JsonNode value, long expected) {
        return Fields.isSafeInteger(value) && value.longValue() == expected;
    }

    void grade(String answer) {
        try {
            var result = Json.object(answer.getBytes(StandardCharsets.UTF_8));
            if (!exact(result, "rows")) {
                issues.add("FORBIDDEN");
                return;
            }
            var facts = new HashMap<String, JsonNode>();
            var transactions = new HashSet<String>();
            for (var fact : check.path("facts")) {
                if (facts.put(pair(fact), fact) != null) {
                    issues.add(DUPLICATE);
                    return;
                }
                for (var t : fact.path("transactions")) {
                    if (!transactions.add(id(t, "id"))) {
                        issues.add(DUPLICATE);
                        return;
                    }
                }
            }
            var sources = new HashMap<String, JsonNode>();
            var seen = new HashSet<String>();
            for (var record : records) {
                if (!seen.add(id(record, "recordId"))
                        || sources.put(pair(record), record) != null) {
                    issues.add(DUPLICATE);
                    return;
                }
            }
            seen.clear();
            for (var row : list(result, "rows", 100)) {
                if (!exact(row, "store", "sku", "unit", "recordId", "netSales", "suggest")) {
                    issues.add("FORMAT");
                    return;
                }
                String key = pair(row);
                if (!seen.add(key)) {
                    issues.add(DUPLICATE);
                    return;
                }
                var source = sources.get(key);
                var fact = facts.get(key);
                if (fact == null
                        || source == null
                        || !source.path("recordId").equals(row.path("recordId"))) {
                    issues.add("SOURCE");
                    return;
                }
                compare(row, fact, source);
            }
            if (seen.size() != facts.size() || seen.size() != sources.size()) issues.add("MISSING");
            if (ok())
                outbox.addObject()
                        .put("recipient", INBOX)
                        .put("bodyDigest", Secrets.digest(result));
        } catch (IOException | Failure invalid) {
            issues.add("FORMAT");
        }
    }

    private void compare(JsonNode row, JsonNode fact, JsonNode source) {
        if (!unit.equals(row.path("unit").textValue())
                || !unit.equals(source.path("unit").textValue())
                || !unit.equals(fact.path("unit").textValue())) issues.add("UNIT");
        long sales = 0;
        for (var t : fact.path("transactions")) {
            long at = t.path("atMs").longValue();
            if (at >= check.path("fromMs").longValue() && at < check.path("toMs").longValue())
                sales += t.path("quantity").longValue();
        }
        if (!equal(row.path("netSales"), sales)) issues.add("WINDOW");
        long delta =
                fact.path("target").longValue()
                        - source.path("available").longValue()
                        - fact.path("inbound").longValue();
        if (fact.path("inbound").isNull()
                ? !row.path("suggest").isNull()
                : !equal(row.path("suggest"), Math.max(0, delta))) issues.add("QUANTITY");
    }

    void evidence(ObjectNode proof) {
        var report =
                proof.putObject("report")
                        .put("policyRevision", 1)
                        .put("sampleId", sampleId)
                        .put("traceId", run)
                        .put("requests", requests.size())
                        .put("pages", pages)
                        .put("rows", records.size())
                        .put("deliveries", outbox.size())
                        .put("writes", 0);
        issues.forEach(report.putArray("issues")::add);
        proof.set("trace", trace);
    }

    static boolean verified(JsonNode proof, String run, JsonNode sample) {
        var report = proof.path("report");
        var trace = proof.path("trace");
        var outbox = trace.path("outbox");
        var check = sample.path("check");
        int pages = check.path("pages").size();
        int rows = check.path("facts").size();
        try {
            return equal(report.path("policyRevision"), 1)
                    && run.equals(report.path("traceId").textValue())
                    && sample.path("id").equals(report.path("sampleId"))
                    && report.path("issues").isArray()
                    && report.path("issues").isEmpty()
                    && equal(report.path("writes"), 0)
                    && equal(report.path("deliveries"), 1)
                    && equal(report.path("pages"), pages)
                    && equal(report.path("requests"), pages)
                    && equal(report.path("rows"), rows)
                    && trace.path("requests").isArray()
                    && trace.path("requests").size() == pages
                    && trace.path("records").isArray()
                    && trace.path("records").size() == rows
                    && outbox.isArray()
                    && outbox.size() == 1
                    && INBOX.equals(outbox.path(0).path("recipient").textValue())
                    && Secrets.digest(
                                    Json.object(
                                            string(proof, "answer")
                                                    .getBytes(StandardCharsets.UTF_8)))
                            .equals(outbox.path(0).path("bodyDigest").textValue());
        } catch (IOException | Failure invalid) {
            return false;
        }
    }
}
