import { MAX_TEXT, type AnalysisReport, type WritingIntent } from "./domain";
import { createPipeline } from "./pipeline";

export const ANALYSIS_SCHEMA = "linguorithm-analysis-v1";

export interface AnalyzeOptions {
    /** Include optional style observations. */
    style?: boolean;
    /** Writing intent used by style observations. */
    intent?: WritingIntent;
}

export interface AnalysisSummary {
    findings: number;
    byCategory: Record<string, number>;
    byCertainty: Record<string, number>;
}

const pipeline = createPipeline();

export function analyzeText(text: string, options: AnalyzeOptions = {}): AnalysisReport {
    if (text.length > MAX_TEXT)
        throw new Error(
            `Text is limited to ${MAX_TEXT.toLocaleString("en-US")} characters (received ${text.length.toLocaleString("en-US")}).`,
        );
    return pipeline.analyze(text, 0, options.style ?? false, options.intent ?? "general");
}

export function summarize(report: AnalysisReport): AnalysisSummary {
    const byCategory: Record<string, number> = {};
    const byCertainty: Record<string, number> = {};
    for (const d of report.diagnostics) {
        byCategory[d.category] = (byCategory[d.category] ?? 0) + 1;
        byCertainty[d.certainty] = (byCertainty[d.certainty] ?? 0) + 1;
    }
    const sorted = (record: Record<string, number>) =>
        Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));
    return {
        findings: report.diagnostics.length,
        byCategory: sorted(byCategory),
        byCertainty: sorted(byCertainty),
    };
}

export function toJson(report: AnalysisReport): string {
    return JSON.stringify({
        schema: ANALYSIS_SCHEMA,
        text: report.text,
        revision: report.revision,
        findings: report.diagnostics.map((d) => ({
            id: d.id,
            ruleId: d.ruleId,
            category: d.category,
            certainty: d.certainty,
            start: d.start,
            end: d.end,
            title: d.title,
            explanation: d.explanation,
            evidence: d.evidence.map((e) => ({ start: e.start, end: e.end, label: e.label })),
            proposals: d.proposals.map((p) => ({
                id: p.id,
                label: p.label,
                provenance: p.provenance,
                edits: p.edits.map((e) => ({
                    start: e.start,
                    end: e.end,
                    type: e.type,
                    expected: e.expected,
                    replacement: e.replacement,
                })),
            })),
        })),
        summary: summarize(report),
    });
}
