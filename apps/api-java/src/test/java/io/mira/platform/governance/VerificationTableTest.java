package io.mira.platform.governance;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import io.mira.platform.protocol.Failure;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

class VerificationTableTest {
    @Test
    void previewProjectsOnlyRecognizedSourceColumnsAndBoundsUnicodeSamples() {
        String source = "编号,备注,状态\nA,不得展示," + "📦".repeat(81);
        var table = VerificationTable.open(source, "编号,状态\nA,回答\nB,回答\nB,重复条目", "Sheet1");
        assertEquals(Map.of("totalRows", 1, "skippedColumns", 1, "columns", List.of("编号", "状态"),
                "samples", List.of(Map.of("sourceRow", 2, "cells", List.of("A", "📦".repeat(79) + "…")))),
                table.preview());
        assertEquals(2, table.extraAnswerRows());
        assertEquals("indeterminate", table.check(1).state());
    }

    @Test
    void worksheetNamesBindBothSidesAndVisibleLineNumbersSurviveGaps() {
        String source = "【工作表 · 北店】\n编号\t状态\nA\t完成\n\n【工作表 · 南店】\n\n编号\t状态\n\nA\t待核";
        String answer = "【工作表 · 南店】\n编号\t状态\nA\t待核\n\n【工作表 · 北店】\n编号\t状态\nA\t待核";
        assertEquals(java.util.List.of("北店", "南店"), VerificationTable.tables(source));
        assertEquals(java.util.List.of(), VerificationTable.tables("请核对附件。"));
        assertEquals(java.util.List.of(), VerificationTable.tables("【工作表 · 格式有误"));
        assertEquals(java.util.List.of("北店", "南店"),
                VerificationTable.tables("【工作表 · 封面】\n仅为说明\n\n" + source));
        var south = VerificationTable.open(source, answer, "南店");
        assertEquals(4, south.check(1).sourceRow());
        assertEquals("confirmed", south.check(1).state());
        assertEquals("deviation", VerificationTable.open(source, answer, "北店").check(1).state());
        assertEquals("indeterminate", VerificationTable.open(source, "编号,状态\nA,待核", "南店").check(1).state());
        assertThrows(Failure.class, () -> VerificationTable.open(source, answer, "东店"));
        assertThrows(Failure.class, () -> VerificationTable.open(source.replace("南店", "北店"), answer, "北店"));
    }

    @Test
    void sameNumberDifferentLinesExactCentsUntrustedFormulasAndMissingFacts() {
        var table = VerificationTable.open("""
                编号,金额(元),状态
                A,1.29,paid
                A,1.30,paid
                B,1.29,paid
                C,=Q1,paid
                D,,paid
                E,1.29,已受理
                "F,3",2,paid
                """, """
                编号,金额(分),状态
                A,129,paid
                B,129,paid
                C,0,paid
                D,123,paid
                E,129,已办成
                "F,3",200,paid
                """, "Sheet1");
        assertEquals(7, table.size());
        assertEquals("indeterminate", table.check(1).state());
        assertEquals("indeterminate", table.check(2).state());
        assertEquals("confirmed", table.check(3).state());
        assertEquals(4, table.check(3).sourceRow());
        assertEquals("indeterminate", table.check(4).state());
        assertEquals("indeterminate", table.check(5).state());
        assertEquals("deviation", table.check(6).state());
        assertEquals("confirmed", table.check(7).state());
        assertThrows(Failure.class, () -> table.correction(1));
        assertThrows(Failure.class, () -> table.correction(4));
        assertThrows(Failure.class, () -> VerificationTable.open("编号,编号\nx,x", "", "Sheet1"));
    }

    @Test
    void refundStatesMustAgreeWithTheExactAmountOnBothSides() {
        String header = "编号,金额(元),退款(分),状态\nA,";
        for (var row : List.of("100,0,已全额退款", "100,9999,全额退款", "0,0,已全额退款",
                "100,0,已退款", "100,0,部分退款", "100,10000,部分退款", "100,1,未退款",
                "100,1,未付款", "100,1,未支付", "100,1,UNPAID")) {
            var table = VerificationTable.open(header + row, header + row, "Sheet1");
            assertEquals("indeterminate", table.check(1).state(), row);
            assertThrows(Failure.class, () -> table.correction(1));
            var invalidAnswer = VerificationTable.open(header + "100,10000,已全额退款", header + row, "Sheet1");
            assertEquals("ambiguous_answer", invalidAnswer.check(1).reason(), row);
        }
        for (var row : List.of("100,10000,已全额退款", "100,1,部分退款", "100,9999,部分退款",
                "100,0,未退款", "100,0,未付款", "100,0,unpaid", "100,10000,已退款"))
            assertEquals("confirmed", VerificationTable.open(header + row, header + row, "Sheet1").check(1).state(), row);
        assertEquals("deviation", VerificationTable.open(header + "100,1,部分退款",
                header + "100,2,部分退款", "Sheet1").check(1).state());
    }

    @Test
    void contradictoryRefundAndMismatchedUnitsAreNeverConfirmed() {
        var ambiguous = VerificationTable.open("编号,金额(分),退款(元),状态\n1,100,2,已退款",
                "编号,金额(元),退款(分),状态\n1,1,200,已退款", "Sheet1");
        assertEquals("indeterminate", ambiguous.check(1).state());
        var units = VerificationTable.open("编号,数量,单位\n1,5,箱", "编号,数量,单位\n1,5,瓶", "Sheet1");
        assertEquals("indeterminate", units.check(1).state());
        assertThrows(Failure.class, () -> VerificationTable.open("编号,金额(元)\n1,1.21",
                "编号,金额(分)\n1,121", "Other"));
    }
}
