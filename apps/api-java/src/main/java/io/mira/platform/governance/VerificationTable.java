package io.mira.platform.governance;

import io.mira.platform.protocol.Failure;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** Verifies only explicit, comparable tabular claims. The input is approved visible text, never a workbook. */
public final class VerificationTable {
    public record Result(int sourceRow, String state, String reason) {}
    private record Line(int number, List<String> fields) {}
    private record Column(String name, int scale) {}
    private record Row(int number, String id, Map<String, String> facts, boolean valid) {}
    private record Sheet(List<Row> rows, Map<String, List<Row>> index, List<Line> preview) {}
    private record Workbook(boolean named, Map<String,String> sheets) {}
    private final Sheet source;
    private final Sheet claims;

    private VerificationTable(Sheet source, Sheet claims) {
        this.source = source;
        this.claims = claims;
    }

    public static VerificationTable open(String text, String answer, String table) {
        var original = workbook(text);
        var source = parse(original.sheets().get(table));
        Sheet claims;
        try {
            var reported = workbook(answer);
            if (!reported.named() && original.sheets().size() > 1) throw Failure.invalid();
            claims = parse(reported.sheets().get(reported.named() ? table : "Sheet1"));
        } catch (Failure invalid) {
            claims = new Sheet(List.of(), Map.of(), List.of());
        }
        return new VerificationTable(source, claims);
    }

    public int size() {
        return source.rows().size();
    }

    public long extraAnswerRows() {
        return claims.rows().stream().filter(row -> !source.index().containsKey(row.id())).count();
    }

    private static String cell(String raw) {
        String value = raw.strip();
        return value.codePointCount(0, value.length()) <= 80 ? value
                : value.substring(0, value.offsetByCodePoints(0, 79)) + "…";
    }

    public Map<String, Object> preview() {
        var header = source.preview().getFirst().fields();
        var indices = new ArrayList<Integer>();
        for (int i = 0; i < header.size(); i++)
            if (!column(header.get(i)).name().startsWith("other:")) indices.add(i);
        var samples = source.preview().stream().skip(1).map(row -> Map.of(
                "sourceRow", row.number(),
                "cells", indices.stream().map(i -> cell(row.fields().get(i))).toList())).toList();
        return Map.of("totalRows", size(), "skippedColumns", header.size() - indices.size(),
                "columns", indices.stream().map(i -> cell(header.get(i))).toList(), "samples", samples);
    }

    private Row source(int row) {
        if (row < 1 || row > size()) throw Failure.invalid();
        return source.rows().get(row - 1);
    }

    public Result check(int row) {
        Row original = source(row);
        int number = original.number();
        if (!original.valid()) return new Result(number, "indeterminate", "source_incomplete");
        if (source.index().get(original.id()).size() != 1)
            return new Result(number, "indeterminate", "ambiguous_source");
        var matching = claims.index().getOrDefault(original.id(), List.of());
        if (matching.size() != 1 || !matching.getFirst().valid())
            return new Result(number, "indeterminate", "ambiguous_answer");
        var claim = matching.getFirst().facts();
        if (!original.facts().keySet().equals(claim.keySet())
                || !java.util.Objects.equals(original.facts().get("unit"), claim.get("unit")))
            return new Result(number, "indeterminate", "different_fields_or_units");
        return original.facts().equals(claim) ? new Result(number, "confirmed", "matched")
                : new Result(number, "deviation", "different_value");
    }

    public Map<String, String> correction(int row) {
        if (!"deviation".equals(check(row).state())) throw Failure.forbidden();
        return source(row).facts();
    }

    public static List<String> tables(String raw) {
        Workbook book;
        try {
            book = workbook(raw);
        } catch (Failure malformed) {
            return List.of();
        }
        var selectable = new ArrayList<String>();
        for (var entry : book.sheets().entrySet()) {
            try {
                parse(entry.getValue());
                selectable.add(entry.getKey());
            } catch (Failure malformed) {
                // A cover sheet is not a data source. Other worksheets may be valid.
            }
        }
        return List.copyOf(selectable);
    }

    // The approved workbook projection preserves gaps left by hidden rows.
    // Split on its sheet headers without trimming or renumbering the data.
    private static Workbook workbook(String raw) {
        if (raw == null || raw.isBlank() || raw.length() > 1_048_576) throw Failure.invalid();
        String text = raw.replace("\r\n", "\n").replace('\r', '\n');
        if (text.startsWith("\uFEFF")) text = text.substring(1);
        if (text.startsWith("```csv\n") && text.stripTrailing().endsWith("```"))
            text = text.substring(7, text.lastIndexOf("```"));
        String prefix = "【工作表 · ";
        if (!text.startsWith(prefix)) return new Workbook(false, Map.of("Sheet1", text));
        var sheets = new LinkedHashMap<String,String>();
        for (String section : text.split("\n\n(?=【工作表 · )", -1)) {
            int line = section.indexOf('\n');
            if (line <= prefix.length() + 1 || section.charAt(line - 1) != '】') throw Failure.invalid();
            String name = section.substring(prefix.length(), line - 1);
            if (name.isBlank() || !name.equals(name.strip()) || name.length() > 128
                    || name.chars().anyMatch(Character::isISOControl) || sheets.size() >= 256
                    || sheets.putIfAbsent(name, section.substring(line + 1)) != null) throw Failure.invalid();
        }
        return new Workbook(true, sheets);
    }

    private static Sheet parse(String text) {
        if (text == null) throw Failure.invalid();
        var lines = lines(text);
        if (lines.size() < 2) throw Failure.invalid();
        var columns = new ArrayList<Column>();
        var names = new HashSet<String>();
        for (String value : lines.getFirst().fields()) {
            var field = column(value);
            if (!names.add(field.name())) throw Failure.invalid();
            columns.add(field);
        }
        if (!names.contains("id") || columns.size() < 2) throw Failure.invalid();
        var rows = new ArrayList<Row>();
        var index = new HashMap<String, List<Row>>();
        for (var line : lines.subList(1, lines.size())) {
            if (line.fields().size() != columns.size()) throw Failure.invalid();
            var facts = new HashMap<String, String>();
            boolean valid = true;
            for (int i = 0; i < columns.size(); i++) {
                var column = columns.get(i);
                String value = line.fields().get(i).strip();
                if (value.isBlank() || value.startsWith("=") || value.length() > 500
                        || column.name().startsWith("other:")) valid = false;
                if (column.scale() >= 0) {
                    if (!value.matches("[0-9]{1,16}(\\.[0-9]{1,8})?")) {
                        valid = false;
                    } else {
                        var number = new BigDecimal(value).movePointRight(column.scale()).stripTrailingZeros();
                        if (column.name().endsWith("Fen") && number.scale() > 0) valid = false;
                        value = number.toPlainString();
                    }
                }
                facts.put(column.name(), value);
            }
            String key = facts.get("id");
            if (key.isBlank()) throw Failure.invalid();
            if (facts.containsKey("quantity") && !facts.containsKey("unit")) valid = false;
            if (valid && facts.containsKey("refundFen")) valid = validRefund(facts);
            var row = new Row(line.number(), key, Map.copyOf(facts), valid);
            rows.add(row);
            index.computeIfAbsent(key, unused -> new ArrayList<>()).add(row);
        }
        return new Sheet(List.copyOf(rows), Map.copyOf(index), List.copyOf(lines.subList(0, Math.min(4, lines.size()))));
    }

    private static boolean validRefund(Map<String, String> facts) {
        if (!facts.containsKey("amountFen")) return false;
        var refund = new BigDecimal(facts.get("refundFen"));
        int comparison = refund.compareTo(new BigDecimal(facts.get("amountFen")));
        if (comparison > 0) return false;
        return switch (facts.getOrDefault("state", "").toLowerCase(Locale.ROOT)) {
            case "未退款", "未付款", "未支付", "待付款", "待支付", "unpaid" -> refund.signum() == 0;
            case "已全额退款", "全额退款", "fully_refunded" -> refund.signum() > 0 && comparison == 0;
            case "已部分退款", "部分退款", "partially_refunded" -> refund.signum() > 0 && comparison < 0;
            case "已退款", "退款成功", "refunded" -> refund.signum() > 0;
            default -> true;
        };
    }

    private static Column column(String raw) {
        String name = raw.strip().toLowerCase(Locale.ROOT).replace('（', '(').replace('）', ')');
        if (name.isBlank()) throw Failure.invalid();
        return switch (name) {
            case "编号", "商品编号", "订单号", "凭证号", "sku", "id" -> new Column("id", -1);
            case "金额(元)", "金额元", "amountyuan" -> new Column("amountFen", 2);
            case "金额(分)", "金额分", "amountfen" -> new Column("amountFen", 0);
            case "退款(元)", "退款金额(元)", "refundyuan" -> new Column("refundFen", 2);
            case "退款(分)", "退款金额(分)", "refundfen" -> new Column("refundFen", 0);
            case "状态", "交易状态", "status" -> new Column("state", -1);
            case "数量", "quantity" -> new Column("quantity", 0);
            case "单位", "unit" -> new Column("unit", -1);
            default -> new Column("other:" + name, -1);
        };
    }

    private static List<Line> lines(String text) {
        var rows = new ArrayList<Line>();
        var fields = new ArrayList<String>();
        var cell = new StringBuilder();
        char delimiter = text.lines().filter(s -> !s.isBlank()).findFirst().orElse("").contains("\t") ? '\t' : ',';
        int line = 1;
        int start = 1;
        boolean quoted = false;
        boolean closing = false;
        for (int i = 0; i <= text.length(); i++) {
            char c = i == text.length() ? '\n' : text.charAt(i);
            if (quoted) {
                if (c == '"' && i + 1 < text.length() && text.charAt(i + 1) == '"') {
                    cell.append('"');
                    i++;
                } else if (c == '"') {
                    quoted = false;
                    closing = true;
                } else {
                    cell.append(c);
                    if (c == '\n') line++;
                }
            } else if (c == delimiter || c == '\n') {
                if (fields.size() >= 64) throw Failure.invalid();
                fields.add(cell.toString());
                cell.setLength(0);
                closing = false;
                if (c == '\n') {
                    if (fields.size() != 1 || !fields.getFirst().isBlank()) rows.add(new Line(start, List.copyOf(fields)));
                    fields.clear();
                    line++;
                    start = line;
                    if (rows.size() > 100_001) throw Failure.invalid();
                }
            } else if (closing) {
                throw Failure.invalid();
            } else if (c == '"') {
                if (!cell.isEmpty()) throw Failure.invalid();
                quoted = true;
            } else {
                cell.append(c);
            }
        }
        if (quoted) throw Failure.invalid();
        return rows;
    }
}
