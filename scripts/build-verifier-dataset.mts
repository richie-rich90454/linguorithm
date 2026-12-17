import { readFileSync, writeFileSync } from "node:fs";
import type { Diagnostic } from "../packages/engine/src/domain";
import { createPipeline } from "../packages/engine/src/pipeline";
import { editDistance } from "../packages/engine/src/spelling";

// Labels correction candidates for the independent verifier.
//   restoring   - the candidate text equals the original valid sentence
//   invalid     - it differs and the engine still reports a likely/confirmed error
//   alternative - it differs but the engine reports nothing (a valid rewrite)
//   ambiguous   - it differs and the engine reports only review-level issues
// A non-restoring correction is never assumed incorrect: only the engine's
// grammaticality evidence separates invalid from alternative.

interface Edit {
    type: string;
    start: number;
    end: number;
    expected: string;
    replacement: string;
}
interface Proposal {
    ruleId: string;
    category: string;
    certainty: string;
    targetRule: boolean;
    edits: Edit[];
    restoresSource: boolean;
}
interface Example {
    documentId: string;
    operator: string;
    source: string;
    mutated: string;
    proposals: Proposal[];
}
interface Dataset {
    train: Example[];
    development: Example[];
}

const FUNCTION_WORDS = ["the", "a", "is", "are", "to", "of", "not", "and", "that", "in"];
const pipeline = createPipeline();
const dataset = JSON.parse(readFileSync(".cache/correction-dataset.json", "utf8")) as Dataset;
const lexicon = JSON.parse(readFileSync("apps/web/public/models/lexicon.json", "utf8")) as {
    forms: Record<string, unknown>;
};
const forms = new Set(Object.keys(lexicon.forms).map((word) => word.toLowerCase()));

function applyEdits(text: string, edits: Edit[]): string | undefined {
    let result = text;
    for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
        if (result.slice(edit.start, edit.end) !== edit.expected) return undefined;
        result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    }
    return result;
}

function classify(candidate: string, source: string) {
    if (candidate === source) return "restoring" as const;
    const diagnostics: Diagnostic[] = pipeline.analyze(candidate).diagnostics;
    if (
        diagnostics.some(
            (diagnostic) =>
                diagnostic.certainty === "Likely error" ||
                diagnostic.certainty === "Confirmed error",
        )
    )
        return "invalid" as const;
    if (!diagnostics.length) return "alternative" as const;
    return "ambiguous" as const;
}

function features(mutated: string, edits: Edit[]) {
    const first = edits[0]!;
    const context =
        mutated
            .slice(Math.max(0, first.start - 30), Math.min(mutated.length, first.end + 30))
            .toLowerCase()
            .match(/[a-z']+/gu) ?? [];
    const expected = edits.map((edit) => edit.expected).join(" ");
    const replacement = edits.map((edit) => edit.replacement).join(" ");
    const values: Record<string, number> = {
        bias: 1,
        [`rule=${first.type}`]: 1,
        [`types=${edits.map((edit) => edit.type).join("+")}`]: 1,
        [`edits=${Math.min(edits.length, 3)}`]: 1,
        [`expectedLength=${Math.min(expected.length, 12)}`]: 1,
        [`replacementLength=${Math.min(replacement.length, 12)}`]: 1,
        [`editDistance=${Math.min(editDistance(expected.toLowerCase(), replacement.toLowerCase()), 6)}`]: 1,
        [`lengthDelta=${Math.max(-3, Math.min(3, replacement.length - expected.length))}`]: 1,
        replacementAlphabetic: /^[\p{L} ]+$/u.test(replacement) ? 1 : 0,
        replacementKnown: forms.has(replacement.toLowerCase().trim()) ? 1 : 0,
        expectedKnown: forms.has(expected.toLowerCase().trim()) ? 1 : 0,
    };
    for (const word of new Set(context)) values[`context=${word}`] = 1;
    return values;
}

const rows = { train: [], development: [] } as {
    train: unknown[];
    development: unknown[];
};
for (const split of ["train", "development"] as const) {
    for (const example of dataset[split]) {
        const restoring = example.proposals.filter((proposal) => proposal.restoresSource);
        const candidates: { edits: Edit[]; origin: string }[] = example.proposals.map(
            (proposal) => ({ edits: proposal.edits, origin: "engine" }),
        );
        for (const proposal of restoring.slice(0, 12)) {
            const edits = proposal.edits;
            const single = edits.length === 1 ? edits[0] : undefined;
            if (single && single.replacement.length > 1 && /^[a-z]+$/u.test(single.replacement)) {
                candidates.push({
                    edits: [{ ...single, replacement: single.replacement.slice(0, -1) }],
                    origin: "typo",
                });
                candidates.push({
                    edits: [
                        { ...single, replacement: `${single.replacement[0]}${single.replacement}` },
                    ],
                    origin: "duplicated-letter",
                });
            }
            if (single) {
                const wrong = FUNCTION_WORDS.find(
                    (word) => word !== single.replacement.toLowerCase(),
                )!;
                candidates.push({
                    edits: [{ ...single, replacement: wrong }],
                    origin: "wrong-word",
                });
            }
            if (edits.length > 1)
                candidates.push({ edits: edits.slice(0, 1), origin: "partial-edit" });
            if (single) {
                const insertAt = Math.min(example.mutated.length, single.end + 8);
                candidates.push({
                    edits: [
                        ...edits,
                        {
                            type: "INSERT",
                            start: insertAt,
                            end: insertAt,
                            expected: "",
                            replacement: " the",
                        },
                    ],
                    origin: "over-edit",
                });
            }
        }
        for (const candidate of candidates) {
            const text = applyEdits(example.mutated, candidate.edits);
            if (text === undefined || text === example.mutated) continue;
            rows[split].push({
                documentId: example.documentId,
                operator: example.operator,
                origin: candidate.origin,
                label: classify(text, example.source),
                features: features(example.mutated, candidate.edits),
            });
        }
    }
}
const summary = (entries: unknown[]) => {
    const list = entries as { label: string; origin: string }[];
    const counts = (items: { label: string }[]) =>
        items.reduce((result: Record<string, number>, item) => {
            result[item.label] = (result[item.label] ?? 0) + 1;
            return result;
        }, {});
    return {
        candidates: list.length,
        labels: counts(list),
        engineCandidates: counts(list.filter((item) => item.origin === "engine")),
        syntheticCandidates: counts(list.filter((item) => item.origin !== "engine")),
    };
};
writeFileSync(
    ".cache/verifier-dataset.json",
    `${JSON.stringify({ format: "linguorithm-verifier-dataset-v1", ...rows }, null, 2)}\n`,
    "utf8",
);
console.log(
    JSON.stringify({ train: summary(rows.train), development: summary(rows.development) }, null, 2),
);
