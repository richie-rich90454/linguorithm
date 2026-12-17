import { readFileSync, writeFileSync } from "node:fs";
import { EssayDocument } from "../packages/engine/src/domain";
import { mutationOperators } from "../packages/engine/src/mutations";
import { createPipeline } from "../packages/engine/src/pipeline";

// Builds correction-verification examples from clean v2 sentences. A mutation
// is applied to a valid sentence, the engine sees the mutated text, and each of
// its proposals is labeled by whether applying it restores the original exactly.
// Labels therefore come from the input sentence, not from the corpus reference.

const MAX_TRAIN = 1200;
const MAX_DEVELOPMENT = 400;

interface Document {
    id: string;
    text: string;
    annotations: { spans: [number, number][] }[];
}
interface Manifest {
    documents: Record<string, { id: string }[]>;
}

const pipeline = createPipeline();
const benchmark = JSON.parse(readFileSync(".cache/datasets/realec/benchmark.json", "utf8")) as {
    documents: Document[];
};
const manifest = JSON.parse(
    readFileSync(".cache/datasets/realec/v2/manifest.json", "utf8"),
) as Manifest;
const assignment = new Map<string, string>();
for (const name of ["train", "development"])
    for (const document of manifest.documents[name]!) assignment.set(document.id, name);

function sentenceRanges(text: string) {
    const ranges: { start: number; end: number; text: string }[] = [];
    const pattern = /[^.!?]+[.!?]*/gu;
    for (const match of text.matchAll(pattern)) {
        const start = match.index!;
        const end = start + match[0].length;
        if (match[0].trim()) ranges.push({ start, end, text: text.slice(start, end) });
    }
    return ranges;
}

function annotated(document: Document, start: number, end: number) {
    return document.annotations.some((annotation) =>
        annotation.spans.some(([left, right]) =>
            left === right ? left >= start && left <= end : left < end && right > start,
        ),
    );
}

const rows = { train: [], development: [] } as {
    train: unknown[];
    development: unknown[];
};
for (const document of benchmark.documents) {
    const split = assignment.get(document.id);
    if (split !== "train" && split !== "development") continue;
    const cap = split === "train" ? MAX_TRAIN : MAX_DEVELOPMENT;
    if (rows[split].length >= cap) continue;
    for (const sentence of sentenceRanges(document.text)) {
        if (rows[split].length >= cap) break;
        const tokens = sentence.text.split(/\s+/u).filter(Boolean);
        if (tokens.length < 5 || tokens.length > 40) continue;
        if (annotated(document, sentence.start, sentence.end)) continue;
        for (const operator of mutationOperators) {
            if (rows[split].length >= cap) break;
            const mutated = operator.mutate(sentence.text);
            if (!mutated || mutated === sentence.text) continue;
            const report = pipeline.analyze(mutated);
            const diagnostic = report.diagnostics.find((d) => d.ruleId === operator.ruleId);
            // Every proposal is a verification candidate, not just the rule the
            // mutation targeted: unrelated false-positive findings also propose
            // corrections and can be judged by exact restoration.
            const proposals = report.diagnostics
                .flatMap((finding) => finding.proposals.map((proposal) => ({ finding, proposal })))
                .slice(0, 20)
                .map(({ finding, proposal }) => {
                    const repaired = EssayDocument.create(mutated).apply(proposal).text;
                    return {
                        ruleId: finding.ruleId,
                        category: finding.category,
                        certainty: finding.certainty,
                        targetRule: finding.ruleId === operator.ruleId,
                        edits: proposal.edits.map((edit) => ({
                            type: edit.type,
                            start: edit.start,
                            end: edit.end,
                            expected: edit.expected,
                            replacement: edit.replacement,
                        })),
                        restoresSource: repaired === sentence.text,
                    };
                });
            rows[split].push({
                documentId: document.id,
                operator: operator.id,
                ruleId: operator.ruleId,
                source: sentence.text,
                mutated,
                tokenCount: tokens.length,
                detected: Boolean(diagnostic),
                proposals,
            });
        }
    }
}
const output = {
    format: "linguorithm-correction-dataset-v1",
    generatedAt: new Date().toISOString(),
    policy: "Clean v2 sentences (no corpus annotation) mutated by the verified operators. A proposal is positive only when it restores the original sentence exactly.",
    train: rows.train,
    development: rows.development,
};
writeFileSync(".cache/correction-dataset.json", `${JSON.stringify(output, null, 2)}\n`, "utf8");
const summary = (entries: unknown[]) => {
    const list = entries as {
        detected: boolean;
        proposals: { restoresSource: boolean }[];
    }[];
    return {
        examples: list.length,
        detected: list.filter((entry) => entry.detected).length,
        proposals: list.reduce((sum, entry) => sum + entry.proposals.length, 0),
        restoringProposals: list.reduce(
            (sum, entry) => sum + entry.proposals.filter((p) => p.restoresSource).length,
            0,
        ),
    };
};
console.log(JSON.stringify({ train: summary(rows.train), development: summary(rows.development) }));
