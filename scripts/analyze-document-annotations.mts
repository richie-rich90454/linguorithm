import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

interface Span {
    start: number;
    end: number;
    category?: string | null;
    note?: string;
    text?: string;
}
interface Pool {
    format: string;
    documents: { id: string; text: string }[];
}
interface Export {
    format: string;
    poolFormat: string;
    annotator: string;
    documents: { id: string; spans: Span[] }[];
}
interface Finding {
    documentId: string;
    ruleId: string;
    category: string;
    certainty: string;
    start: number;
    end: number;
}
interface Findings {
    items: Finding[];
}

function read<T>(path: string): T {
    return JSON.parse(readFileSync(resolve(path), "utf8")) as T;
}

function overlaps(left: { start: number; end: number }, right: { start: number; end: number }) {
    if (left.start === left.end) return right.start <= left.start && right.end >= left.end;
    if (right.start === right.end) return left.start <= right.start && left.end >= right.end;
    return left.start < right.end && left.end > right.start;
}

interface LocatedSpan extends Span {
    documentId: string;
    sentence?: string;
}

function summarize(annotator: string, spans: LocatedSpan[], findings: Finding[]) {
    const detected = spans.filter((span) => findings.some((finding) => overlaps(span, finding)));
    const missed = spans.filter((span) => !findings.some((finding) => overlaps(span, finding)));
    const matchedFindings = findings.filter((finding) =>
        spans.some((span) => overlaps(span, finding)),
    );
    const categories: Record<string, { spans: number; detected: number }> = {};
    for (const span of spans) {
        const key = span.category ?? "Uncategorized";
        const counts = (categories[key] ??= { spans: 0, detected: 0 });
        counts.spans++;
        if (detected.includes(span)) counts.detected++;
    }
    return {
        annotator,
        documents: new Set(spans.map((span) => span.documentId)).size,
        markedSpans: spans.length,
        detectedSpans: detected.length,
        missedSpans: missed.length,
        recall: spans.length ? detected.length / spans.length : null,
        machineFindings: findings.length,
        machineFindingsMatchingHuman: matchedFindings.length,
        machineFindingsUnmatched: findings.length - matchedFindings.length,
        machinePrecisionAgainstHuman: findings.length
            ? matchedFindings.length / findings.length
            : null,
        categories,
        missed: missed.map((span) => ({
            start: span.start,
            end: span.end,
            category: span.category ?? null,
            text: span.text ?? "",
            sentence: span.sentence ?? "",
        })),
    };
}

const args = process.argv.slice(2);
if (args.length < 3)
    throw new Error(
        "Usage: analyze-document-annotations.mts <document-pool.json> <all-findings.json> <annotations.json> [annotations-b.json ...]",
    );
const [poolPath, findingsPath, ...exportPaths] = args;
const pool = read<Pool>(poolPath!);
const findings = read<Findings>(findingsPath!);
if (!pool.format.startsWith("linguorithm-document-annotation"))
    throw new Error("Not a document annotation pool.");
const textById = new Map(pool.documents.map((document) => [document.id, document.text]));
const findingsById = new Map<string, Finding[]>();
for (const finding of findings.items) {
    if (!textById.has(finding.documentId)) continue;
    const list = findingsById.get(finding.documentId) ?? [];
    list.push(finding);
    findingsById.set(finding.documentId, list);
}
const exports = exportPaths.map((path) => read<Export>(path));
for (const exported of exports) {
    if (exported.poolFormat !== pool.format)
        throw new Error(`${exported.annotator} annotated a different document pool.`);
    for (const document of exported.documents) {
        const text = textById.get(document.id);
        if (text === undefined) throw new Error(`Unknown document ${document.id}.`);
        for (const span of document.spans)
            if (
                !Number.isInteger(span.start) ||
                !Number.isInteger(span.end) ||
                span.start < 0 ||
                span.end < span.start ||
                span.end > text.length
            )
                throw new Error(`Invalid span ${span.start}-${span.end} in ${document.id}.`);
    }
}
const poolFindings = [...findingsById.values()].flat();
const perAnnotator = exports.map((exported) => {
    const spans: LocatedSpan[] = [];
    for (const document of exported.documents)
        for (const span of document.spans)
            spans.push({
                ...span,
                documentId: document.id,
                sentence: textById
                    .get(document.id)!
                    .slice(
                        Math.max(0, span.start - 80),
                        Math.min(textById.get(document.id)!.length, span.end + 80),
                    ),
            });
    return summarize(exported.annotator, spans, poolFindings);
});
const agreement =
    exports.length >= 2
        ? (() => {
              const [left, right] = exports;
              const flatten = (exported: Export): LocatedSpan[] =>
                  exported.documents.flatMap((document) =>
                      document.spans.map((span) => ({ ...span, documentId: document.id })),
                  );
              const leftSpans = flatten(left!);
              const rightSpans = flatten(right!);
              const matches = (span: LocatedSpan, other: LocatedSpan) =>
                  span.documentId === other.documentId &&
                  (span.category ?? null) === (other.category ?? null) &&
                  overlaps(span, other);
              const leftMatched = leftSpans.filter((span) =>
                  rightSpans.some((other) => matches(span, other)),
              );
              const rightMatched = rightSpans.filter((span) =>
                  leftSpans.some((other) => matches(span, other)),
              );
              const intersection = (leftMatched.length + rightMatched.length) / 2;
              const union = leftSpans.length + rightSpans.length - intersection;
              return {
                  annotators: [left!.annotator, right!.annotator],
                  leftSpans: leftSpans.length,
                  rightSpans: rightSpans.length,
                  leftMatchedByRight: leftMatched.length,
                  rightMatchedByLeft: rightMatched.length,
                  jaccard: union ? intersection / union : null,
                  note: "A match is an overlapping span with the same category in the same document.",
              };
          })()
        : null;
const report = {
    format: "linguorithm-document-analysis-v1",
    generatedAt: new Date().toISOString(),
    pool: poolPath,
    findings: findingsPath,
    poolDocuments: pool.documents.length,
    findingsInPoolDocuments: [...findingsById.values()].reduce((sum, list) => sum + list.length, 0),
    perAnnotator,
    agreement,
    caveat: "Machine findings that no annotator marked are possible false positives, but they may also be errors the annotator missed. Do not treat them as confirmed false positives without review.",
};
const outputPath = resolve(dirname(resolve(poolPath!)), "document-analysis.json");
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
console.log(
    JSON.stringify(
        {
            path: outputPath,
            poolDocuments: report.poolDocuments,
            findingsInPoolDocuments: report.findingsInPoolDocuments,
            perAnnotator: perAnnotator.map((entry) => ({
                annotator: entry.annotator,
                markedSpans: entry.markedSpans,
                detectedSpans: entry.detectedSpans,
                missedSpans: entry.missedSpans,
                recall: entry.recall,
                machineFindings: entry.machineFindings,
                machineFindingsUnmatched: entry.machineFindingsUnmatched,
            })),
            agreement,
        },
        null,
        2,
    ),
);
