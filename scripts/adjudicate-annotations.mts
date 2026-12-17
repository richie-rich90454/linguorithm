import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const LABELS: Record<number, string> = {
    0: "skip",
    1: "error",
    2: "not an error",
    3: "different correction",
    4: "valid dialect/register",
};
const BINARY: Record<number, "error" | "not an error" | "skip"> = {
    0: "skip",
    1: "error",
    2: "not an error",
    3: "error",
    4: "not an error",
};

interface PoolItem {
    id: string;
    kind: string;
    documentId: string;
    sentence: string;
    span: { start: number; end: number };
    category?: string;
    ruleId?: string;
}
interface Pool {
    format: string;
    items: PoolItem[];
}
interface ExportItem {
    id: string;
    label: number;
    category?: string | null;
    corrections?: string[];
    note?: string;
}
interface Export {
    format: string;
    poolFormat: string;
    annotator: string;
    items: ExportItem[];
}

function read<T>(path: string): T {
    return JSON.parse(readFileSync(resolve(path), "utf8")) as T;
}

function validate(pool: Pool, a: Export, b: Export) {
    if (!pool || !Array.isArray(pool.items)) throw new Error("Not an annotation pool.");
    for (const [name, exported] of [
        ["A", a],
        ["B", b],
    ] as const) {
        if (exported.poolFormat !== pool.format)
            throw new Error(`Pass ${name} was made against a different pool format.`);
        if (exported.annotator === a.annotator && name === "B" && b.annotator === a.annotator)
            throw new Error("The two passes must be independent annotators, not the same name.");
        const ids = new Set(exported.items.map((item) => item.id));
        if (ids.size !== exported.items.length)
            throw new Error(`Pass ${name} contains duplicate ids.`);
        for (const item of exported.items)
            if (!Object.hasOwn(LABELS, item.label))
                throw new Error(`Pass ${name} has an invalid label on ${item.id}.`);
    }
}

function cohensKappa(pairs: [number, number][]) {
    if (!pairs.length) return { observed: null, expected: null, kappa: null };
    const n = pairs.length;
    const labels = [...new Set(pairs.flat())];
    const observed = pairs.filter(([left, right]) => left === right).length / n;
    const expected = labels.reduce((sum, label) => {
        const left = pairs.filter(([value]) => value === label).length / n;
        const right = pairs.filter(([, value]) => value === label).length / n;
        return sum + left * right;
    }, 0);
    return {
        observed,
        expected,
        kappa: expected === 1 ? null : (observed - expected) / (1 - expected),
    };
}

function finalize(path: string) {
    const adjudication = read<{
        format: string;
        poolFormat: string;
        items: {
            id: string;
            kind: string;
            documentId: string;
            sentence: string;
            span: { start: number; end: number };
            final: number | null;
            category?: string | null;
            corrections?: string[];
        }[];
    }>(path);
    if (adjudication.format !== "linguorithm-adjudication-v1")
        throw new Error("Not an adjudication file.");
    const pending = adjudication.items.filter((item) => item.final === null);
    if (pending.length)
        throw new Error(`${pending.length} items are still undecided; adjudicate them first.`);
    const gold = {
        format: "linguorithm-gold-annotations-v1",
        poolFormat: adjudication.poolFormat,
        finalizedAt: new Date().toISOString(),
        items: adjudication.items.map((item) => ({
            id: item.id,
            kind: item.kind,
            documentId: item.documentId,
            sentence: item.sentence,
            span: item.span,
            label: item.final,
            binary: BINARY[item.final!] ?? null,
            category: item.category ?? null,
            corrections: item.finalCorrections ?? item.corrections ?? [],
        })),
    };
    const output = join(dirname(resolve(path)), "gold.json");
    writeFileSync(output, `${JSON.stringify(gold, null, 2)}\n`, "utf8");
    const counts: Record<string, number> = {};
    for (const item of gold.items)
        counts[item.binary ?? "skip"] = (counts[item.binary ?? "skip"] ?? 0) + 1;
    console.log(JSON.stringify({ goldPath: output, items: gold.items.length, counts }));
}

const args = process.argv.slice(2);
if (args[0] === "--finalize") {
    if (!args[1])
        throw new Error("Usage: adjudicate-annotations.mts --finalize <adjudication.json>");
    finalize(args[1]);
} else {
    const [poolPath, aPath, bPath, outputDirectory] = args;
    if (!poolPath || !aPath || !bPath)
        throw new Error(
            "Usage: adjudicate-annotations.mts <pool.json> <annotations-a.json> <annotations-b.json> [output-dir]",
        );
    const pool = read<Pool>(poolPath);
    const a = read<Export>(aPath);
    const b = read<Export>(bPath);
    validate(pool, a, b);
    const byIdA = new Map(a.items.map((item) => [item.id, item]));
    const byIdB = new Map(b.items.map((item) => [item.id, item]));
    const pairs: [number, number][] = [];
    const binaryPairs: [string, string][] = [];
    const items = pool.items.map((item) => {
        const left = byIdA.get(item.id);
        const right = byIdB.get(item.id);
        const agreed = left && right ? left.label === right.label : null;
        if (left && right) {
            pairs.push([left.label, right.label]);
            const leftBinary = BINARY[left.label]!;
            const rightBinary = BINARY[right.label]!;
            if (leftBinary !== "skip" && rightBinary !== "skip")
                binaryPairs.push([leftBinary, rightBinary]);
        }
        const binaryAgreed = left && right ? BINARY[left.label] === BINARY[right.label] : null;
        return {
            id: item.id,
            kind: item.kind,
            documentId: item.documentId,
            sentence: item.sentence,
            span: item.span,
            ruleId: item.ruleId ?? null,
            category: left?.category ?? right?.category ?? item.category ?? null,
            a: left?.label ?? null,
            b: right?.label ?? null,
            agreed,
            binaryAgreed,
            correctionsA: left?.corrections ?? [],
            correctionsB: right?.corrections ?? [],
            notesA: left?.note ?? "",
            notesB: right?.note ?? "",
            final: agreed ? left!.label : null,
            finalCorrections: agreed ? (left!.corrections ?? []) : [],
        };
    });
    const binaryKappa = cohensKappa(
        binaryPairs.map(([left, right]) => [left === "error" ? 1 : 0, right === "error" ? 1 : 0]),
    );
    const report = {
        format: "linguorithm-annotation-agreement-v1",
        poolFormat: pool.format,
        annotators: [a.annotator, b.annotator],
        items: pool.items.length,
        labeledByBoth: pairs.length,
        labeledByOne: pool.items.filter((item) => byIdA.has(item.id) !== byIdB.has(item.id)).length,
        labeledByNeither: pool.items.filter((item) => !byIdA.has(item.id) && !byIdB.has(item.id))
            .length,
        exactAgreement: pairs.length
            ? pairs.filter(([left, right]) => left === right).length / pairs.length
            : null,
        binaryAgreement: binaryPairs.length
            ? binaryPairs.filter(([left, right]) => left === right).length / binaryPairs.length
            : null,
        kappa: cohensKappa(pairs),
        binaryKappa,
        confusion: Object.fromEntries(
            [...new Set(pairs.flat())]
                .sort()
                .map((label) => [
                    LABELS[label],
                    Object.fromEntries(
                        [...new Set(pairs.flat())]
                            .sort()
                            .map((other) => [
                                LABELS[other],
                                pairs.filter(([left, right]) => left === label && right === other)
                                    .length,
                            ]),
                    ),
                ]),
        ),
    };
    const directory = resolve(outputDirectory ?? dirname(resolve(poolPath)));
    mkdirSync(directory, { recursive: true });
    const adjudicationPath = join(directory, "adjudication.json");
    writeFileSync(
        adjudicationPath,
        `${JSON.stringify(
            {
                format: "linguorithm-adjudication-v1",
                poolFormat: pool.format,
                annotators: [a.annotator, b.annotator],
                generatedAt: new Date().toISOString(),
                items,
            },
            null,
            2,
        )}\n`,
        "utf8",
    );
    writeFileSync(
        join(directory, "annotation-agreement.json"),
        `${JSON.stringify(report, null, 2)}\n`,
        "utf8",
    );
    console.log(
        JSON.stringify({
            adjudicationPath,
            agreementPath: join(directory, "annotation-agreement.json"),
            exactAgreement: report.exactAgreement,
            binaryAgreement: report.binaryAgreement,
            kappa: report.kappa.kappa,
            binaryKappa: binaryKappa.kappa,
            disagreements: items.filter((item) => item.agreed === false).length,
            unlabeled: items.filter((item) => item.a === null || item.b === null).length,
        }),
    );
}
