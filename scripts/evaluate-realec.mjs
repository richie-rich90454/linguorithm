import { chromium } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { format } from "oxfmt";
import { preview } from "vite";
import { buildRealecSpellingCalibration } from "./realec-spelling-audit.mjs";

process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve(".cache/ms-playwright");
const inputPath = ".cache/datasets/realec/benchmark.json";
const manifestPath = "training/datasets/realec-manifest.json";
const split = process.env.REALEC_SPLIT ?? "test";
if (!["development", "test"].includes(split))
    throw new Error("REALEC_SPLIT must be development or test.");
const sampleRule = process.env.REALEC_SAMPLE_RULE,
    sampleLimit = Number(process.env.REALEC_SAMPLE_LIMIT ?? 0);
if (
    (sampleRule || sampleLimit) &&
    (split !== "development" ||
        !sampleRule ||
        !Number.isInteger(sampleLimit) ||
        sampleLimit < 1 ||
        sampleLimit > 100)
)
    throw new Error(
        "Rule samples require REALEC_SPLIT=development, REALEC_SAMPLE_RULE, and REALEC_SAMPLE_LIMIT from 1 to 100.",
    );
// The sealed v2 benchmark reassigns documents into deduplicated,
// writer-proxy-separated splits. REALEC_V2=1 evaluates those splits instead of
// the legacy ones and never overwrites the frozen legacy report.
const v2 = process.env.REALEC_V2 === "1";
const v2ManifestPath = ".cache/datasets/realec/v2/manifest.json";
if (v2 && !existsSync(v2ManifestPath))
    throw new Error("Run make benchmark-v2-manifest before evaluating the v2 splits.");
const v2Documents = v2
    ? new Set(
          JSON.parse(readFileSync(v2ManifestPath, "utf8")).documents[split].map(
              (document) => document.id,
          ),
      )
    : undefined;
const reportPath = v2
    ? split === "test"
        ? "reports/realec-v2-evaluation.json"
        : ".cache/datasets/realec/v2-development-evaluation.json"
    : split === "test"
      ? "reports/realec-independent-evaluation.json"
      : ".cache/datasets/realec/development-evaluation.json";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const wilson = (successes, total) => {
    if (!total) return null;
    const z = 1.959963984540054,
        p = successes / total,
        denominator = 1 + (z * z) / total,
        center = (p + (z * z) / (2 * total)) / denominator,
        half = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator;
    return [Math.max(0, center - half), Math.min(1, center + half)];
};
const latestTargets = ({ TP, FP, FN, TN }, tokens) => {
    const negativeTokens = FP + TN,
        precision = TP + FP ? TP / (TP + FP) : null,
        errorRate = tokens ? (FP + FN) / tokens : null,
        falsePositiveRate = negativeTokens ? FP / negativeTokens : null,
        maxTotalErrors = Math.floor(tokens * 0.05),
        maxFalsePositives = Math.ceil(negativeTokens * 0.0121) - 1;
    const gates = {
        precision: {
            target: ">= 50%",
            observed: precision,
            passed: precision !== null && precision >= 0.5,
        },
        totalTokenMisclassificationRate: {
            target: "<= 5%",
            observed: errorRate,
            passed: errorRate !== null && errorRate <= 0.05,
            totalErrorsAllowedAtMost: maxTotalErrors,
        },
        falsePositiveRate: {
            target: "< 1.21%",
            observed: falsePositiveRate,
            passed: falsePositiveRate !== null && falsePositiveRate < 0.0121,
            falsePositivesAllowedAtMost: maxFalsePositives,
        },
    };
    return {
        definitions: {
            precision: "TP / (TP + FP) at least 50%",
            totalTokenMisclassificationRate: "(FP + FN) divided by all source tokens at most 5%",
            falsePositiveRate: "FP / (FP + TN) strictly below 1.21%",
        },
        referencePolicy:
            "Aggregate confusion counts use REALEC annotation overlap as the binary reference; unannotated tokens are treated as negative.",
        ...gates,
        allPassed: Object.values(gates).every((gate) => gate.passed),
    };
};

const targetFeasibility = ({ TP, FP }, tokens, goldErrorTokens) => {
    const prevalence = goldErrorTokens / tokens,
        maxTotalErrors = Math.floor(tokens * 0.05),
        minimumNet = Math.max(0, goldErrorTokens - maxTotalErrors),
        minimumRecallAtPerfectPrecision = minimumNet / goldErrorTokens,
        minimumPrecisionAtPerfectRecall = goldErrorTokens / (goldErrorTokens + 0.05 * tokens),
        ratio = (0.05 * tokens) / goldErrorTokens,
        neededPrecision = (recall) => {
            const denominator = ratio - 1 + 2 * recall;
            return denominator > 0 ? recall / denominator : null;
        },
        currentNet = TP - FP;
    return {
        scope: "Exact consequence of the corpus gold prevalence, not a model estimate. Corpus annotations may be incomplete.",
        tokens,
        goldErrorTokens,
        goldPrevalence: prevalence,
        minimumNetDetectionsForFivePercentErrors: minimumNet,
        minimumRecallAtPerfectPrecision,
        minimumPrecisionAtPerfectRecall,
        atFiftyPercentPrecision: {
            totalErrors: goldErrorTokens,
            totalErrorRate: prevalence,
            meetsFivePercentLimit: goldErrorTokens <= maxTotalErrors,
        },
        precisionNeededAtRecall: Object.fromEntries(
            [0.25, 0.5, 1].map((recall) => [
                `${(recall * 100).toFixed(0)}%`,
                neededPrecision(recall),
            ]),
        ),
        currentNetDetections: currentNet,
        netDetectionsGap: minimumNet - currentNet,
        conclusion:
            "At exactly 50% precision the false positives equal the true positives, so total token errors equal the gold error count; the 5% limit therefore requires precision above the stated minimum at perfect recall, and more at lower recall. The 50% precision request is necessary but not sufficient.",
    };
};

const ratios = ({ TP, FP, FN, TN }) => {
    const precision = TP + FP ? TP / (TP + FP) : null,
        recall = TP + FN ? TP / (TP + FN) : null,
        falsePositiveRate = FP + TN ? FP / (FP + TN) : null,
        tokens = TP + FP + FN + TN,
        errorRate = tokens ? (FP + FN) / tokens : null;
    return {
        precision,
        recall,
        accuracy: errorRate === null ? null : 1 - errorRate,
        errorRate,
        missedErrorRate: TP + FN ? FN / (TP + FN) : null,
        f0_5:
            precision !== null && recall !== null && precision + recall > 0
                ? (1.25 * precision * recall) / (0.25 * precision + recall)
                : null,
        falsePositiveRate,
        precisionWilson95: wilson(TP, TP + FP),
        recallWilson95: wilson(TP, TP + FN),
        falsePositiveRateWilson95: wilson(FP, FP + TN),
    };
};
const sourceTokens = (text) =>
    [...text.matchAll(/[\p{L}\p{M}\p{N}_]+(?:['’][\p{L}\p{M}\p{N}_]+)*|[^\s]/gu)].map((match) => ({
        text: match[0],
        start: match.index,
        end: match.index + match[0].length,
    }));

function markSpan(tokens, flags, start, end) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start)
        return false;
    let found = false;
    if (start === end) {
        const next = tokens.findIndex((token) => token.start >= start);
        const index = next >= 0 ? next : tokens.length - 1;
        if (index >= 0) flags[index] = found = true;
        return found;
    }
    for (const [index, token] of tokens.entries()) {
        if (token.start < end && token.end > start) flags[index] = found = true;
    }
    if (!found && tokens.length) {
        const next = tokens.findIndex((token) => token.start >= start);
        const index = next >= 0 ? next : tokens.length - 1;
        flags[index] = true;
        return true;
    }
    return found;
}

function spansShareEvaluationToken(tokens, first, second) {
    const firstFlags = tokens.map(() => false),
        secondFlags = tokens.map(() => false);
    markSpan(tokens, firstFlags, first[0], first[1]);
    markSpan(tokens, secondFlags, second[0], second[1]);
    return firstFlags.some((marked, index) => marked && secondFlags[index]);
}

function scoreDocument(document, report, includeRuleTriage) {
    const tokens = sourceTokens(document.text),
        gold = tokens.map(() => false),
        predicted = tokens.map(() => false),
        predictedDefault = tokens.map(() => false),
        goldByType = new Map(),
        predictedByRule = new Map(),
        predictedByCategory = new Map(),
        predictedByCertainty = new Map(),
        calibration = [],
        integrityErrors = [];
    if (report.text !== document.text) integrityErrors.push("analysis-source-changed");
    for (const annotation of document.annotations) {
        let typeFlags = goldByType.get(annotation.type);
        if (!typeFlags) {
            typeFlags = { flags: tokens.map(() => false), annotations: 0 };
            goldByType.set(annotation.type, typeFlags);
        }
        typeFlags.annotations++;
        for (const [start, end] of annotation.spans) {
            if (start < 0 || end < start || end > document.text.length) {
                integrityErrors.push(`gold-offset:${annotation.type}`);
                continue;
            }
            markSpan(tokens, gold, start, end);
            markSpan(tokens, typeFlags.flags, start, end);
        }
    }
    for (const diagnostic of report.diagnostics ?? []) {
        if (
            diagnostic.start < 0 ||
            diagnostic.end < diagnostic.start ||
            diagnostic.end > document.text.length
        ) {
            integrityErrors.push(`diagnostic-range:${diagnostic.ruleId}`);
            continue;
        }
        for (const proposal of diagnostic.proposals ?? [])
            for (const edit of proposal.edits ?? [])
                if (
                    edit.start < 0 ||
                    edit.end < edit.start ||
                    edit.end > document.text.length ||
                    document.text.slice(edit.start, edit.end) !== edit.expected
                )
                    integrityErrors.push(`edit-source:${diagnostic.ruleId}`);
        for (const evidence of diagnostic.evidence ?? [])
            if (
                evidence.start < 0 ||
                evidence.end < evidence.start ||
                evidence.end > document.text.length
            )
                integrityErrors.push(`evidence-range:${diagnostic.ruleId}`);
        if (includeRuleTriage) {
            const rulePredictions = predictedByRule.get(diagnostic.ruleId) ?? {
                diagnostics: 0,
                flags: tokens.map(() => false),
            };
            rulePredictions.diagnostics++;
            markSpan(tokens, rulePredictions.flags, diagnostic.start, diagnostic.end);
            predictedByRule.set(diagnostic.ruleId, rulePredictions);
        }
        const categoryPredictions = predictedByCategory.get(diagnostic.category) ?? {
            diagnostics: 0,
            flags: tokens.map(() => false),
        };
        categoryPredictions.diagnostics++;
        markSpan(tokens, categoryPredictions.flags, diagnostic.start, diagnostic.end);
        predictedByCategory.set(diagnostic.category, categoryPredictions);
        const certaintyPredictions = predictedByCertainty.get(diagnostic.certainty) ?? {
            diagnostics: 0,
            flags: tokens.map(() => false),
        };
        certaintyPredictions.diagnostics++;
        markSpan(tokens, certaintyPredictions.flags, diagnostic.start, diagnostic.end);
        predictedByCertainty.set(diagnostic.certainty, certaintyPredictions);
        const probability = diagnostic.confidence?.probability;
        if (Number.isFinite(probability) && probability >= 0 && probability <= 1) {
            const flags = tokens.map(() => false);
            markSpan(tokens, flags, diagnostic.start, diagnostic.end);
            calibration.push({
                probability,
                correct: flags.some((marked, index) => marked && gold[index]),
            });
        }
        markSpan(tokens, predicted, diagnostic.start, diagnostic.end);
        // The default review surface hides review-only issues and optional style cues.
        if (diagnostic.certainty !== "Possible issue" && diagnostic.category !== "Style")
            markSpan(tokens, predictedDefault, diagnostic.start, diagnostic.end);
    }
    const counts = { TP: 0, FP: 0, FN: 0, TN: 0 },
        defaultCounts = { TP: 0, FP: 0, FN: 0, TN: 0 };
    tokens.forEach((_, index) => {
        counts[gold[index] ? (predicted[index] ? "TP" : "FN") : predicted[index] ? "FP" : "TN"]++;
        defaultCounts[
            gold[index]
                ? predictedDefault[index]
                    ? "TP"
                    : "FN"
                : predictedDefault[index]
                  ? "FP"
                  : "TN"
        ]++;
    });
    const annotationLabelRecall = Object.fromEntries(
        [...goldByType].map(([type, value]) => {
            const goldTokens = value.flags.filter(Boolean).length,
                detectedGoldTokens = value.flags.reduce(
                    (total, marked, index) => total + (marked && predicted[index] ? 1 : 0),
                    0,
                );
            return [type, { annotations: value.annotations, goldTokens, detectedGoldTokens }];
        }),
    );
    const triage = (predicted) =>
        Object.fromEntries(
            [...predicted].map(([key, value]) => {
                let overlappingGoldTokens = 0,
                    unannotatedPredictedTokens = 0;
                value.flags.forEach((marked, index) => {
                    if (!marked) return;
                    if (gold[index]) overlappingGoldTokens++;
                    else unannotatedPredictedTokens++;
                });
                return [
                    key,
                    {
                        diagnostics: value.diagnostics,
                        predictedTokens: overlappingGoldTokens + unannotatedPredictedTokens,
                        overlappingGoldTokens,
                        unannotatedPredictedTokens,
                    },
                ];
            }),
        );
    const ruleCounts = triage(predictedByRule);
    const categoryCounts = triage(predictedByCategory);
    const certaintyCounts = triage(predictedByCertainty);
    return {
        counts,
        defaultCounts,
        ...(process.env.REALEC_DUMP_TOKENS === "1"
            ? {
                  tokenSpans: tokens.map((token) => [token.start, token.end]),
                  goldFlags: gold,
                  predictedFlags: predicted,
              }
            : {}),
        tokenCount: tokens.length,
        goldErrorTokens: gold.filter(Boolean).length,
        annotationLabelRecall,
        categoryCounts,
        certaintyCounts,
        calibration,
        ...(includeRuleTriage ? { ruleCounts } : {}),
        integrityErrors,
    };
}

function percentile(sorted, fraction) {
    if (!sorted.length) return null;
    return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * fraction))];
}

function documentBootstrap(documents, iterations = 1000) {
    const metrics = { precision: [], recall: [], f0_5: [], falsePositiveRate: [] };
    for (let replicate = 0; replicate < iterations; replicate++) {
        const totals = { TP: 0, FP: 0, FN: 0, TN: 0 };
        for (let sample = 0; sample < documents.length; sample++) {
            const digest = hash(`linguorithm-realec-bootstrap-v1:${replicate}:${sample}`),
                index = Number.parseInt(digest.slice(0, 8), 16) % documents.length,
                counts = documents[index].counts;
            for (const key of Object.keys(totals)) totals[key] += counts[key];
        }
        const result = ratios(totals);
        for (const key of Object.keys(metrics))
            if (result[key] !== null) metrics[key].push(result[key]);
    }
    return Object.fromEntries(
        Object.entries(metrics).map(([key, values]) => {
            values.sort((a, b) => a - b);
            return [key, { lower: percentile(values, 0.025), upper: percentile(values, 0.975) }];
        }),
    );
}

function modelArtifacts() {
    const root = "apps/web/dist",
        registryPath = `${root}/models/registry.json`;
    if (!existsSync(registryPath))
        throw new Error("Build the production app before evaluating REALEC.");
    const registryBytes = readFileSync(registryPath),
        registry = JSON.parse(registryBytes.toString("utf8")),
        resources = {};
    for (const [name, resource] of Object.entries(registry)) {
        if (!resource || typeof resource.path !== "string") continue;
        const asset = readFileSync(`${root}/models/${resource.path}`),
            actual = hash(asset);
        if (actual !== resource.sha256) throw new Error(`Production model hash mismatch: ${name}`);
        resources[name] = actual;
        if (["tagger", "parser", "classifier"].includes(name)) {
            const artifact = JSON.parse(asset.toString("utf8")),
                weights = readFileSync(`${root}/models/weights/${artifact.artifact}`),
                weightsHash = hash(weights);
            if (weightsHash !== artifact.sha256)
                throw new Error(`Production weight hash mismatch: ${name}`);
            resources[`${name}Weights`] = weightsHash;
        }
    }
    const worker = readdirSync(`${root}/assets`).find((name) =>
        /^analysis\.worker-.*\.js$/u.test(name),
    );
    if (!worker) throw new Error("Production analysis worker is missing.");
    return {
        registryVersion: registry.version,
        registrySha256: hash(registryBytes),
        resources,
        worker,
        workerSha256: hash(readFileSync(`${root}/assets/${worker}`)),
    };
}

const manifest = json(manifestPath),
    dataBytes = readFileSync(inputPath),
    dataset = JSON.parse(dataBytes.toString("utf8"));
if (dataset.format !== "linguorithm-realec-local-benchmark-v1")
    throw new Error("Unexpected REALEC benchmark format.");
if (
    dataset.archiveSha256 !== manifest.archiveSha256 ||
    dataset.license !== "CC-BY-SA-4.0" ||
    hash(dataBytes) !== manifest.preparedDataSha256
)
    throw new Error("REALEC benchmark provenance does not match its pinned manifest.");
const documents = dataset.documents.filter((document) =>
    v2Documents ? v2Documents.has(document.id) : document.split === split,
);
if (documents.length < 50 || documents.some((document) => !document.text || !document.id))
    throw new Error(`The fixed REALEC ${split} split is incomplete.`);

const items = documents.map((document) => ({ id: document.id, text: document.text })),
    baseUrl = process.env.REALEC_BASE_URL ?? "http://127.0.0.1:4318";
let previewServer;
try {
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) throw new Error("Production preview is unavailable.");
} catch (error) {
    if (process.env.REALEC_BASE_URL) throw error;
    previewServer = await preview({
        configFile: resolve("apps/web/vite.config.ts"),
        root: resolve("apps/web"),
        preview: { host: "127.0.0.1", port: 4318, strictPort: true },
    });
}

const browser = await chromium.launch();
let reports;
try {
    const page = await browser.newPage();
    await page.goto(baseUrl);
    const worker = modelArtifacts().worker;
    reports = await page.evaluate(
        async ({ worker, items }) => {
            const instance = new Worker(new URL(`assets/${worker}`, document.baseURI), {
                type: "module",
            });
            let id = 0;
            const analyze = (text) =>
                new Promise((resolve, reject) => {
                    const requestId = ++id,
                        timer = setTimeout(
                            () =>
                                reject(
                                    new Error(`Production worker timed out on case ${requestId}`),
                                ),
                            60_000,
                        );
                    instance.onmessage = (event) => {
                        if (event.data.id !== requestId) return;
                        clearTimeout(timer);
                        if (event.data.error) reject(new Error(event.data.error));
                        else resolve(event.data.report);
                    };
                    instance.onerror = (event) => {
                        clearTimeout(timer);
                        reject(new Error(event.message));
                    };
                    instance.postMessage({
                        id: requestId,
                        text,
                        revision: 0,
                        style: false,
                        models: true,
                        assetBase: new URL(".", document.baseURI).href,
                    });
                });
            try {
                const results = [];
                for (const item of items) results.push(await analyze(item.text));
                return results;
            } finally {
                instance.terminate();
            }
        },
        { worker, items },
    );
} finally {
    await browser.close();
    await new Promise((accept, reject) => {
        if (!previewServer) return accept();
        previewServer.httpServer.close((error) => (error ? reject(error) : accept()));
    });
}

if (
    reports.length !== documents.length ||
    reports.some((report) => report.modelStatus?.state !== "ready")
)
    throw new Error("Every REALEC case must be analyzed by the ready production model.");
const scoredDocuments = documents.map((document, index) => ({
        id: document.id,
        ...scoreDocument(document, reports[index], split === "development"),
    })),
    total = scoredDocuments.reduce(
        (result, document) => {
            for (const key of Object.keys(result.counts)) {
                result.counts[key] += document.counts[key];
                result.defaultCounts[key] += document.defaultCounts[key];
            }
            result.tokens += document.tokenCount;
            result.goldErrorTokens += document.goldErrorTokens;
            result.integrityErrors.push(...document.integrityErrors);
            return result;
        },
        {
            counts: { TP: 0, FP: 0, FN: 0, TN: 0 },
            defaultCounts: { TP: 0, FP: 0, FN: 0, TN: 0 },
            tokens: 0,
            goldErrorTokens: 0,
            integrityErrors: [],
        },
    );
if (sampleRule && sampleLimit) {
    const samples = [];
    for (const [index, report] of reports.entries()) {
        const document = documents[index];
        const tokens = sourceTokens(document.text);
        for (const diagnostic of report.diagnostics ?? []) {
            if (diagnostic.ruleId !== sampleRule) continue;
            const overlapsAnnotation = document.annotations.some((annotation) =>
                annotation.spans.some((span) =>
                    spansShareEvaluationToken(tokens, [diagnostic.start, diagnostic.end], span),
                ),
            );
            if (overlapsAnnotation) continue;
            const start = Math.max(0, diagnostic.start - 90),
                end = Math.min(document.text.length, diagnostic.end + 90);
            samples.push({
                documentId: document.id,
                ruleId: diagnostic.ruleId,
                finding: document.text.slice(diagnostic.start, diagnostic.end),
                context: document.text.slice(start, end),
                message: diagnostic.title,
                certainty: diagnostic.certainty,
            });
            if (samples.length >= sampleLimit) break;
        }
        if (samples.length >= sampleLimit) break;
    }
    const samplePath = ".cache/datasets/realec/development-rule-samples.json";
    writeFileSync(
        resolve(samplePath),
        `${JSON.stringify({ split, ruleId: sampleRule, samples }, null, 2)}\n`,
    );
    console.log(JSON.stringify({ ruleSamplesPath: samplePath, sampleCount: samples.length }));
}
if (split === "development" && process.env.REALEC_DUMP_TOKENS === "1") {
    const path = ".cache/datasets/realec/dev-token-predictions.json";
    writeFileSync(
        resolve(path),
        `${JSON.stringify(
            scoredDocuments.map((document) => ({
                id: document.id,
                tokenSpans: document.tokenSpans,
                goldFlags: document.goldFlags,
                predictedFlags: document.predictedFlags,
            })),
        )}\n`,
    );
    console.log(JSON.stringify({ tokenDumpPath: path, documents: scoredDocuments.length }));
}
if (split === "development" && process.env.REALEC_DUMP_DEFAULT === "1") {
    const items = [];
    for (const [index, report] of reports.entries()) {
        const document = documents[index];
        for (const diagnostic of report.diagnostics ?? []) {
            if (diagnostic.certainty === "Possible issue" || diagnostic.category === "Style")
                continue;
            const tokens = sourceTokens(document.text);
            const annotated = document.annotations.some((annotation) =>
                annotation.spans.some((span) =>
                    spansShareEvaluationToken(tokens, [diagnostic.start, diagnostic.end], span),
                ),
            );
            const sentence = report.sentences?.find(
                (part) => diagnostic.start >= part.start && diagnostic.end <= part.end,
            );
            items.push({
                documentId: document.id,
                ruleId: diagnostic.ruleId,
                category: diagnostic.category,
                certainty: diagnostic.certainty,
                finding: document.text.slice(diagnostic.start, diagnostic.end),
                sentence: sentence?.text ?? "",
                context: document.text.slice(
                    Math.max(0, diagnostic.start - 120),
                    Math.min(document.text.length, diagnostic.end + 120),
                ),
                annotated,
                proposal: diagnostic.proposals[0]?.edits.map((edit) => edit.replacement).join(" "),
            });
        }
    }
    const path = ".cache/datasets/realec/default-findings.json";
    writeFileSync(resolve(path), `${JSON.stringify({ split, items }, null, 2)}\n`);
    console.log(JSON.stringify({ defaultFindingsPath: path, count: items.length }));
}
if (split === "development" && process.env.REALEC_DUMP_ALL === "1") {
    const items = [];
    for (const [index, report] of reports.entries()) {
        const document = documents[index];
        for (const diagnostic of report.diagnostics ?? [])
            items.push({
                documentId: document.id,
                ruleId: diagnostic.ruleId,
                category: diagnostic.category,
                certainty: diagnostic.certainty,
                start: diagnostic.start,
                end: diagnostic.end,
            });
    }
    const path = ".cache/datasets/realec/all-findings.json";
    writeFileSync(resolve(path), `${JSON.stringify({ split, items }, null, 2)}\n`);
    console.log(JSON.stringify({ allFindingsPath: path, count: items.length }));
}
if (total.integrityErrors.length) {
    const failures = scoredDocuments
        .filter((document) => document.integrityErrors.length)
        .map(({ id, integrityErrors }) => ({ id, integrityErrors }));
    throw new Error(
        `Source span integrity failures: ${JSON.stringify({ count: total.integrityErrors.length, failures })}`,
    );
}
const annotationTypes = new Map();
for (const document of documents)
    for (const annotation of document.annotations)
        annotationTypes.set(annotation.type, (annotationTypes.get(annotation.type) ?? 0) + 1);
const annotationLabelRecall = {};
const ruleTriage = {};
const categoryTriage = {};
const certaintyTriage = {};
const calibrationSamples = [];
for (const document of scoredDocuments) {
    for (const [type, counts] of Object.entries(document.annotationLabelRecall)) {
        const total = (annotationLabelRecall[type] ??= {
            annotations: 0,
            goldTokens: 0,
            detectedGoldTokens: 0,
        });
        total.annotations += counts.annotations;
        total.goldTokens += counts.goldTokens;
        total.detectedGoldTokens += counts.detectedGoldTokens;
    }
    for (const [category, counts] of Object.entries(document.categoryCounts)) {
        const total = (categoryTriage[category] ??= {
            diagnostics: 0,
            predictedTokens: 0,
            overlappingGoldTokens: 0,
            unannotatedPredictedTokens: 0,
        });
        for (const key of Object.keys(total)) total[key] += counts[key];
    }
    for (const [certainty, counts] of Object.entries(document.certaintyCounts)) {
        const total = (certaintyTriage[certainty] ??= {
            diagnostics: 0,
            predictedTokens: 0,
            overlappingGoldTokens: 0,
            unannotatedPredictedTokens: 0,
        });
        for (const key of Object.keys(total)) total[key] += counts[key];
    }
    calibrationSamples.push(...document.calibration);
    for (const [ruleId, counts] of Object.entries(document.ruleCounts ?? {})) {
        const total = (ruleTriage[ruleId] ??= {
            diagnostics: 0,
            predictedTokens: 0,
            overlappingGoldTokens: 0,
            unannotatedPredictedTokens: 0,
        });
        for (const key of Object.keys(total)) total[key] += counts[key];
    }
}
for (const counts of [...Object.values(categoryTriage), ...Object.values(certaintyTriage)]) {
    counts.precision = counts.predictedTokens
        ? counts.overlappingGoldTokens / counts.predictedTokens
        : null;
}
// Expected calibration error over the diagnostics that carry a probability.
// The production detector currently emits none, so this stays null rather than
// inventing a calibration number.
const calibration = (() => {
    if (!calibrationSamples.length)
        return {
            samples: 0,
            ece: null,
            bins: [],
            note: "No diagnostic carried a calibrated probability, so ECE is not measurable.",
        };
    const bins = Array.from({ length: 10 }, () => ({ count: 0, probability: 0, correct: 0 }));
    for (const sample of calibrationSamples) {
        const bin = bins[Math.min(9, Math.floor(sample.probability * 10))];
        bin.count++;
        bin.probability += sample.probability;
        bin.correct += sample.correct ? 1 : 0;
    }
    const ece = bins.reduce((sum, bin) => {
        return bin.count
            ? sum +
                  (bin.count / calibrationSamples.length) *
                      Math.abs(bin.probability / bin.count - bin.correct / bin.count)
            : sum;
    }, 0);
    return {
        samples: calibrationSamples.length,
        ece,
        bins: bins
            .map((bin, index) => ({
                lower: index / 10,
                upper: (index + 1) / 10,
                count: bin.count,
                meanProbability: bin.count ? bin.probability / bin.count : null,
                accuracy: bin.count ? bin.correct / bin.count : null,
            }))
            .filter((bin) => bin.count),
    };
})();
for (const counts of Object.values(annotationLabelRecall)) {
    counts.recall = counts.goldTokens ? counts.detectedGoldTokens / counts.goldTokens : null;
    counts.recallWilson95 = wilson(counts.detectedGoldTokens, counts.goldTokens);
}
const spellingCalibration =
    split === "development"
        ? buildRealecSpellingCalibration(
              split,
              documents,
              reports,
              json("apps/web/public/models/lexicon.json").frequency,
              json("apps/web/public/models/contextual.json"),
          )
        : undefined;
const result = {
    generatedAt: new Date().toISOString(),
    dataset: {
        name: manifest.name,
        license: manifest.license,
        archiveSha256: manifest.archiveSha256,
        preparedDataSha256: hash(dataBytes),
        attribution: manifest.attribution,
        sourcePage: manifest.sourcePage,
        split,
        ...(split === "test"
            ? { testDocuments: documents.length }
            : { developmentDocuments: documents.length }),
        totalAvailableDocuments: dataset.documents.length,
        splitPolicy: dataset.splitPolicy,
        authorIdentityAvailable: false,
        annotationTypes: Object.fromEntries(
            [...annotationTypes].sort(([a], [b]) => a.localeCompare(b)),
        ),
    },
    system: {
        description:
            "Frozen production browser worker with local syntax and grammar models; optional style cues disabled; no network inference.",
        analyzedDocuments: reports.length,
        modelReady: true,
        artifacts: modelArtifacts(),
    },
    evaluation: {
        scope: `Document-held-out binary error-span detection on an independently sourced Russian-L1 university learner-essay corpus (${split} split). This is an overall task metric, not per-pattern validation. Author-level independence is unavailable; the corpus population is narrow and does not represent preschool through advanced secondary writers.`,
        tokenization:
            "Source tokens are Unicode words with internal apostrophes plus individual non-whitespace punctuation. Gold error spans and production finding offsets are projected by overlap; zero-width insertion findings map to the following token, or the preceding final token.",
        counts: total.counts,
        tokens: total.tokens,
        goldErrorTokens: total.goldErrorTokens,
        detectedErrorTokens: total.counts.TP + total.counts.FP,
        ...ratios(total.counts),
        defaultSurface: {
            description:
                "Secondary view of the diagnostics a learner sees with default review settings. It excludes review-only possible issues and optional style cues; the headline counts above include every diagnostic.",
            counts: total.defaultCounts,
            tokens: total.tokens,
            goldErrorTokens: total.goldErrorTokens,
            detectedErrorTokens: total.defaultCounts.TP + total.defaultCounts.FP,
            ...ratios(total.defaultCounts),
            referencePolicy:
                "Same REALEC annotation-overlap reference. This is a visibility view, not a separate label set.",
        },
        latestRequestedTargets: latestTargets(total.counts, total.tokens),
        targetFeasibility: targetFeasibility(total.counts, total.tokens, total.goldErrorTokens),
        requestedQualityTargets: (() => {
            const rates = ratios(total.counts),
                falsePositiveLimit = 0.005,
                totalErrorLimit = 0.005,
                missedErrorLimit = 0.005,
                negativeTokens = total.counts.FP + total.counts.TN,
                maxFalsePositives = Math.ceil(negativeTokens * falsePositiveLimit) - 1,
                maxTotalErrors = Math.ceil(total.tokens * totalErrorLimit) - 1,
                maxMissedErrors = Math.ceil(total.goldErrorTokens * missedErrorLimit) - 1;
            const gates = {
                falsePositiveRate: {
                    target: "< 0.5%",
                    observed: rates.falsePositiveRate,
                    passed: rates.falsePositiveRate !== null && rates.falsePositiveRate < 0.005,
                    falsePositivesAllowedAtMost: maxFalsePositives,
                },
                totalTokenMisclassificationRate: {
                    target: "< 0.5%",
                    observed: rates.errorRate,
                    passed: rates.errorRate !== null && rates.errorRate < 0.005,
                    totalErrorsAllowedAtMost: maxTotalErrors,
                },
                missedErrorRate: {
                    target: "< 0.5% (recall > 99.5%)",
                    observed: rates.missedErrorRate,
                    passed: rates.missedErrorRate !== null && rates.missedErrorRate < 0.005,
                    missedErrorsAllowedAtMost: maxMissedErrors,
                },
            };
            return {
                definitions: {
                    falsePositiveRate: "FP / (FP + TN), strictly below 0.5%",
                    totalTokenMisclassificationRate:
                        "(FP + FN) / all source tokens, strictly below 0.5%",
                    missedErrorRate:
                        "FN / (TP + FN), strictly below 0.5%; equivalent to recall above 99.5%",
                },
                referencePolicy:
                    "Aggregate confusion counts use REALEC annotation overlap as the binary reference; unannotated tokens are treated as negative. This is not pattern-specific valid-control performance.",
                ...gates,
                allPassed: Object.values(gates).every((gate) => gate.passed),
            };
        })(),
        ...(split === "development"
            ? {
                  ruleTriage: Object.fromEntries(
                      Object.entries(ruleTriage)
                          .sort(
                              ([a, left], [b, right]) =>
                                  right.unannotatedPredictedTokens -
                                      left.unannotatedPredictedTokens || a.localeCompare(b),
                          )
                          .map(([ruleId, counts]) => [ruleId, counts]),
                  ),
                  ...(spellingCalibration ? { spellingCalibration } : {}),
              }
            : {}),
        annotationLabelRecall: Object.fromEntries(
            Object.entries(annotationLabelRecall).sort(([a], [b]) => a.localeCompare(b)),
        ),
        categoryTriage: Object.fromEntries(
            Object.entries(categoryTriage).sort(
                ([, left], [, right]) =>
                    right.unannotatedPredictedTokens - left.unannotatedPredictedTokens,
            ),
        ),
        certaintyTriage: Object.fromEntries(
            Object.entries(certaintyTriage).sort(
                ([, left], [, right]) =>
                    right.unannotatedPredictedTokens - left.unannotatedPredictedTokens,
            ),
        ),
        calibration,
        documentClusterBootstrap95: documentBootstrap(scoredDocuments),
        bootstrap: {
            method: "1,000 deterministic document-cluster bootstrap replicates",
            seed: "linguorithm-realec-bootstrap-v1",
            caveat: "Documents may share authors; writer-cluster intervals cannot be computed.",
        },
        sourceSpanIntegrity: true,
        patternQualityGates:
            "Not evaluated: the released evaluation labels errors as binary spans and does not provide pattern-specific valid controls or correction judgments.",
        correctionAcceptability:
            "Not evaluated: annotation surfaces are not adjudicated acceptable corrections and findings are scored as binary detection only.",
    },
};
const formatted = await format(
    reportPath,
    JSON.stringify(result, null, 4) + "\n",
    json("oxfmt.json"),
);
if (formatted.errors.length)
    throw new Error(
        `Could not format ${reportPath}: ${formatted.errors.map((error) => error.message).join("; ")}`,
    );
writeFileSync(reportPath, formatted.code);
console.log(
    JSON.stringify(
        {
            path: reportPath,
            split,
            documents: documents.length,
            tokens: total.tokens,
            counts: total.counts,
            precision: result.evaluation.precision,
            recall: result.evaluation.recall,
            errorRate: result.evaluation.errorRate,
            missedErrorRate: result.evaluation.missedErrorRate,
            f0_5: result.evaluation.f0_5,
            falsePositiveRate: result.evaluation.falsePositiveRate,
            requestedQualityTargets: result.evaluation.requestedQualityTargets,
            ...(split === "development"
                ? {
                      topRuleUnannotatedPredictions: Object.entries(result.evaluation.ruleTriage)
                          .sort(
                              ([, left], [, right]) =>
                                  right.unannotatedPredictedTokens -
                                  left.unannotatedPredictedTokens,
                          )
                          .slice(0, 15),
                  }
                : {}),
        },
        null,
        2,
    ),
);
