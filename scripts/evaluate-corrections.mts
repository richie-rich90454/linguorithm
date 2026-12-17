import { readFileSync, writeFileSync } from "node:fs";
import { EssayDocument } from "../packages/engine/src/domain";
import { mutationOperators } from "../packages/engine/src/mutations";
import { createPipeline } from "../packages/engine/src/pipeline";

// Authored valid sentences plus the independently written valid-English
// control suite. The expected correction is always the original sentence, so
// it is independent of the engine. Cases are not filtered by whether the
// engine repairs them.
const authored = [
    "The student in the laboratory is ready.",
    "The books on the desk are useful.",
    "The experiment with several results is important.",
    "She can write an essay.",
    "We must go home.",
    "They should study the results.",
    "She has written three essays.",
    "They have eaten an apple.",
    "We had seen the results.",
    "The teacher works with them.",
    "She has a book for him.",
    "The student walks beside her.",
    "She has an apple.",
    "He has a useful book.",
    "They have an unusual idea.",
    "We have a university nearby.",
    "It took an hour.",
    "She gave an honest answer.",
    "However, the students are ready.",
    "Therefore, the experiment is useful.",
    "Moreover, the results are important.",
    "I work; she works.",
    "She is ready; they are careful.",
    "We have the book; he has the notes.",
];
const controls = JSON.parse(
    readFileSync("packages/engine/tests/fixtures/language-controls.json", "utf8"),
) as { text: string }[];
const sources = [...new Set([...authored, ...controls.map((entry) => entry.text)])];

const pipeline = createPipeline();
const cases = [];
for (const source of sources) {
    for (const operator of mutationOperators) {
        const mutated = operator.mutate(source);
        if (!mutated || mutated === source) continue;
        const report = pipeline.analyze(mutated);
        const diagnostic = report.diagnostics.find((d) => d.ruleId === operator.ruleId);
        const repaired = (diagnostic?.proposals ?? []).map(
            (proposal) => EssayDocument.create(mutated).apply(proposal).text,
        );
        cases.push({
            operator: operator.id,
            ruleId: operator.ruleId,
            source,
            mutated,
            detected: Boolean(diagnostic),
            topOneRestoresSource: repaired[0] === source,
            anyProposalRestoresSource: repaired.includes(source),
            topOne: repaired[0] ?? null,
        });
    }
}
const operators = {};
for (const entry of cases) {
    const total = (operators[entry.operator] ??= {
        cases: 0,
        detected: 0,
        topOneRestoresSource: 0,
        anyProposalRestoresSource: 0,
    });
    total.cases++;
    if (entry.detected) total.detected++;
    if (entry.topOneRestoresSource) total.topOneRestoresSource++;
    if (entry.anyProposalRestoresSource) total.anyProposalRestoresSource++;
}
for (const total of Object.values(operators)) {
    total.detectionRate = total.detected / total.cases;
    total.topOneRate = total.topOneRestoresSource / total.cases;
    total.anyProposalRate = total.anyProposalRestoresSource / total.cases;
}
const report = {
    format: "linguorithm-correction-evaluation-v1",
    generatedAt: new Date().toISOString(),
    method: "Each mutation operator is applied to every authored valid sentence it matches. The expected correction is the original sentence. Detection is a diagnostic with the operator's rule id; validity is exact string restoration; meaning preservation is the same exact restoration.",
    sources: sources.length,
    cases: cases.length,
    detected: cases.filter((entry) => entry.detected).length,
    topOneRestoresSource: cases.filter((entry) => entry.topOneRestoresSource).length,
    anyProposalRestoresSource: cases.filter((entry) => entry.anyProposalRestoresSource).length,
    operators,
    failures: cases.filter((entry) => entry.detected && !entry.topOneRestoresSource),
    undetected: cases.filter((entry) => !entry.detected),
    limitations:
        "Runs the deterministic lexical pipeline (createPipeline), not the browser neural path, so undetected agreement cases may be fallback-only. Seven mutation operators over authored sentences plus the valid-English controls; this measures correction validity on controlled minimal pairs, not natural learner correction quality. Exact restoration is the strictest meaning-preservation check.",
};
writeFileSync("reports/correction-evaluation.json", `${JSON.stringify(report, null, 4)}\n`, "utf8");
console.log(
    JSON.stringify(
        {
            cases: report.cases,
            detected: report.detected,
            topOneRestoresSource: report.topOneRestoresSource,
            anyProposalRestoresSource: report.anyProposalRestoresSource,
            operators,
            failures: report.failures.map((entry) => ({
                operator: entry.operator,
                mutated: entry.mutated,
                topOne: entry.topOne,
            })),
        },
        null,
        2,
    ),
);
