package io.mira.platform.tools;

import io.mira.platform.protocol.Failure;

/** Minimum action requirements. A registered alias never participates in risk classification. */
public record ToolPolicy(
        String action,
        String effect,
        int reviews,
        boolean intent,
        boolean enterprise,
        boolean lookup) {
    public static ToolPolicy forAction(String action) {
        return switch (action) {
            case "stock.read", "stock.receipt" ->
                    new ToolPolicy(action, "read", 1, false, false, false);
            case "stock.submit", "stock.cancel", "procurement.fulfill" ->
                    new ToolPolicy(action, "write", 2, true, true, true);
            default -> throw Failure.invalid();
        };
    }

    public static ToolPolicy warehouse(String operation) {
        return forAction(
                switch (operation) {
                    case "stock_lookup", "stock_availability" -> "stock.read";
                    case "submit_outbound" -> "stock.submit";
                    case "cancel_outbound" -> "stock.cancel";
                    case "get_outbound" -> "stock.receipt";
                    case "purchase_fulfillment" -> "procurement.fulfill";
                    default -> throw Failure.invalid();
                });
    }
}
