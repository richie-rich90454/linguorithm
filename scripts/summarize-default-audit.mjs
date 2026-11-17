import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dumpPath = join(root, ".cache/datasets/realec/default-findings.json");
const audit = JSON.parse(readFileSync(join(root, "training/default-surface-audit.json"), "utf8"));
if (!existsSync(dumpPath))
    throw new Error(
        "Missing development findings. Run make evaluate-realec REALEC_SPLIT=development REALEC_DUMP_DEFAULT=1 first.",
    );
const dump = JSON.parse(readFileSync(dumpPath, "utf8"));
const rows = [];
for (const item of dump.items) {
    const key = `${item.documentId}|${item.ruleId}|${item.finding}`;
    const entry = audit.labels[key];
    if (!entry) throw new Error(`Missing audit label for ${key}`);
    rows.push({
        ruleId: item.ruleId,
        annotated: item.annotated,
        label: entry.label,
    });
}
const counts = (subset) => {
    const errors = subset.filter((item) => item.label === "error").length;
    return {
        findings: subset.length,
        errors,
        falsePositives: subset.length - errors,
        precision: subset.length ? errors / subset.length : null,
    };
};
const all = counts(rows);
const objective = counts(rows.filter((item) => item.ruleId !== "introductory-comma"));
const unannotatedErrors = rows.filter((item) => item.label === "error" && !item.annotated).length;
const referenceTruePositives = rows.filter((item) => item.annotated).length;
const byRule = Object.fromEntries(
    [...new Set(rows.map((item) => item.ruleId))]
        .sort()
        .map((ruleId) => [ruleId, counts(rows.filter((item) => item.ruleId === ruleId))]),
);
const result = {
    format: "linguorithm-default-surface-audit-report-v1",
    generatedAt: new Date().toISOString(),
    annotator: audit.annotator,
    scope: audit.scope,
    reference: {
        truePositives: referenceTruePositives,
        precision: rows.length ? referenceTruePositives / rows.length : null,
    },
    all,
    objective,
    unannotatedTrueErrors: unannotatedErrors,
    byRule,
    limitation:
        "These labels are AI-assisted adjudications of development findings, not human-independent gold. They show where the corpus reference under-annotates; they cannot replace the sealed test or a human audit.",
};
writeFileSync(
    join(root, "reports/default-surface-audit.json"),
    `${JSON.stringify(result, null, 2)}\n`,
    "utf8",
);
console.log(
    JSON.stringify({
        findings: all.findings,
        auditedPrecision: all.precision,
        referencePrecision: result.reference.precision,
        objectivePrecision: objective.precision,
        unannotatedTrueErrors: unannotatedErrors,
    }),
);
