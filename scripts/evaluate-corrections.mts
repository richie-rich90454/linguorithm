import { readFileSync, writeFileSync } from "node:fs";
import type { AnalysisReport, Morphology } from "../packages/engine/src/domain";
import { EssayDocument } from "../packages/engine/src/domain";
import { HybridAnalysisPipeline } from "../packages/engine/src/hybrid";
import { mutationOperators } from "../packages/engine/src/mutations";
import { createPipeline } from "../packages/engine/src/pipeline";
import {
    ConservativeDependencyParser,
    LexicalTagger,
    Tokenizer,
} from "../packages/engine/src/text";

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

const dictionary = JSON.parse(readFileSync("apps/web/public/models/dictionary.json", "utf8")) as {
    words: string[];
};
const lexicon = JSON.parse(readFileSync("apps/web/public/models/lexicon.json", "utf8")) as {
    forms: Record<string, Morphology[]>;
    frequency: Record<string, number>;
};
const lexical = createPipeline();
const hybrid = new HybridAnalysisPipeline({
    dictionary: dictionary.words,
    lexicon,
    metadata: { version: "correction-evaluation", limitations: [] },
    sentence: async (sentence) => {
        const tokens = new LexicalTagger()
            .tag(new Tokenizer().tokenize(sentence.text))
            .map((token) => {
                // Use the shipped morphology so number-sensitive rules see what
                // they see in the browser, where the tagger is neural.
                const analyses = lexicon.forms[token.text.toLowerCase()];
                return analyses?.length ? { ...token, pos: analyses[0]!.pos, analyses } : token;
            });
        return {
            ...sentence,
            start: 0,
            end: sentence.text.length,
            tokens,
            ...new ConservativeDependencyParser().parse(tokens),
            ambiguous: false,
            syntaxSource: "lexical",
        };
    },
});

async function evaluate(analyze: (text: string) => Promise<AnalysisReport> | AnalysisReport) {
    const cases = [];
    for (const source of sources) {
        for (const operator of mutationOperators) {
            const mutated = operator.mutate(source);
            if (!mutated || mutated === source) continue;
            const report = await analyze(mutated);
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
    return {
        cases: cases.length,
        detected: cases.filter((entry) => entry.detected).length,
        topOneRestoresSource: cases.filter((entry) => entry.topOneRestoresSource).length,
        anyProposalRestoresSource: cases.filter((entry) => entry.anyProposalRestoresSource).length,
        operators,
        failures: cases.filter((entry) => entry.detected && !entry.topOneRestoresSource),
        undetected: cases.filter((entry) => !entry.detected),
    };
}

const report = {
    format: "linguorithm-correction-evaluation-v2",
    generatedAt: new Date().toISOString(),
    method: "Each mutation operator is applied to every authored or control valid sentence it matches. The expected correction is the original sentence. Detection is a diagnostic with the operator's rule id; validity and meaning preservation are exact string restoration. The hybrid path uses the real dictionary and lexicon with a local conservative parse, so advanced rules run without the browser neural model.",
    sources: sources.length,
    paths: {
        lexical: await evaluate((text) => lexical.analyze(text)),
        hybrid: await evaluate((text) => hybrid.analyze(text)),
    },
    limitations:
        "Seven mutation operators over authored sentences plus the valid-English controls. The hybrid path uses a local conservative parse, not the browser neural parser, so its numbers are not production browser results. This measures correction validity on controlled minimal pairs, not natural learner correction quality. Exact restoration is the strictest meaning-preservation check.",
};
writeFileSync("reports/correction-evaluation.json", `${JSON.stringify(report, null, 4)}\n`, "utf8");
console.log(
    JSON.stringify(
        {
            sources: report.sources,
            paths: Object.fromEntries(
                Object.entries(report.paths).map(([name, path]) => [
                    name,
                    {
                        cases: path.cases,
                        detected: path.detected,
                        topOneRestoresSource: path.topOneRestoresSource,
                        operators: Object.fromEntries(
                            Object.entries(path.operators).map(([id, value]) => [
                                id,
                                `${value.cases}/${value.detected}/${value.topOneRestoresSource}`,
                            ]),
                        ),
                        failures: path.failures.map((entry) => ({
                            operator: entry.operator,
                            mutated: entry.mutated,
                            topOne: entry.topOne,
                        })),
                    },
                ]),
            ),
        },
        null,
        2,
    ),
);
