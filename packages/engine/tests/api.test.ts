import { describe, expect, it } from "vitest";
import { MAX_TEXT, analyzeText, summarize, toJson } from "../src";

const ERROR_TEXT = "She has wrote an essay.";

describe("public analysis API", () => {
    it("emits the versioned stable JSON schema", () => {
        const parsed = JSON.parse(toJson(analyzeText(ERROR_TEXT)));
        expect(parsed.schema).toBe("linguorithm-analysis-v1");
        expect(Object.keys(parsed)).toEqual([
            "schema",
            "text",
            "revision",
            "findings",
            "summary",
        ]);
        expect(parsed.text).toBe(ERROR_TEXT);
        expect(parsed.revision).toBe(0);
        expect(parsed.findings.length).toBeGreaterThan(0);
        expect(Object.keys(parsed.findings[0])).toEqual([
            "id",
            "ruleId",
            "category",
            "certainty",
            "start",
            "end",
            "title",
            "explanation",
            "evidence",
            "proposals",
        ]);
        expect(Object.keys(parsed.summary)).toEqual([
            "findings",
            "byCategory",
            "byCertainty",
        ]);
    });

    it("summarizes findings by category and certainty", () => {
        const report = analyzeText(ERROR_TEXT);
        const summary = summarize(report);
        expect(summary.findings).toBe(report.diagnostics.length);
        expect(summary.byCategory.Grammar).toBeGreaterThanOrEqual(1);
        expect(Object.values(summary.byCategory).reduce((a, b) => a + b, 0)).toBe(
            summary.findings,
        );
        expect(Object.values(summary.byCertainty).reduce((a, b) => a + b, 0)).toBe(
            summary.findings,
        );
        for (const d of report.diagnostics) {
            expect(summary.byCategory[d.category]).toBeGreaterThanOrEqual(1);
            expect(summary.byCertainty[d.certainty]).toBeGreaterThanOrEqual(1);
        }
    });

    it("rejects text above MAX_TEXT with a clear error", () => {
        expect(() => analyzeText("a".repeat(MAX_TEXT + 1))).toThrow(/150,000/);
        expect(() => analyzeText("a".repeat(MAX_TEXT))).not.toThrow();
    });

    it("is deterministic for the same input", () => {
        expect(toJson(analyzeText(ERROR_TEXT))).toBe(toJson(analyzeText(ERROR_TEXT)));
        expect(summarize(analyzeText(ERROR_TEXT))).toEqual(summarize(analyzeText(ERROR_TEXT)));
    });
});
