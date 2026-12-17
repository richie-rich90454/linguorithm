import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

interface Pool {
    format: string;
    documents: { id: string; text: string }[];
}
interface Pass {
    pass: string;
    policy: string;
    provenance: Record<string, unknown>;
    items: { documentId: string; quote: string; category?: string; note?: string }[];
}

function read<T>(path: string): T {
    return JSON.parse(readFileSync(resolve(path), "utf8")) as T;
}

function argument(name: string) {
    const args = process.argv.slice(2);
    const index = args.indexOf(`--${name}`);
    if (index === -1 || !args[index + 1]) throw new Error(`Missing --${name}.`);
    return args[index + 1]!;
}

const pool = read<Pool>(argument("pool"));
const pass = read<Pass>(argument("pass"));
const annotator = argument("annotator");
const output = argument("output");
if (!pool.format.startsWith("linguorithm-document-annotation"))
    throw new Error("Not a document annotation pool.");
const texts = new Map(pool.documents.map((document) => [document.id, document.text]));
const spansByDocument = new Map<
    string,
    { start: number; end: number; category: string | null; note: string; text: string }[]
>();
const unresolved: { documentId: string; quote: string; reason: string }[] = [];
for (const item of pass.items) {
    const text = texts.get(item.documentId);
    if (text === undefined) {
        unresolved.push({ ...item, reason: "unknown document" });
        continue;
    }
    // A quote is matched literally except for whitespace, which is collapsed
    // because the source contains irregular spacing and tabs.
    const pattern = item.quote
        .trim()
        .split(/\s+/u)
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
        .join("\\s+");
    const matches = [...text.matchAll(new RegExp(pattern, "gu"))];
    if (matches.length !== 1) {
        unresolved.push({
            documentId: item.documentId,
            quote: item.quote,
            reason: matches.length ? "ambiguous" : "not found",
        });
        continue;
    }
    const match = matches[0]!;
    const spans = spansByDocument.get(item.documentId) ?? [];
    spans.push({
        start: match.index,
        end: match.index + match[0].length,
        category: item.category ?? null,
        note: item.note ?? "",
        text: match[0],
    });
    spansByDocument.set(item.documentId, spans);
}
const exportFile = {
    format: "linguorithm-document-annotations-v1",
    poolFormat: pool.format,
    annotator,
    pass: pass.pass,
    policy: pass.policy,
    provenance: pass.provenance,
    completedAt: new Date().toISOString(),
    documents: pool.documents.map((document) => ({
        id: document.id,
        spans: (spansByDocument.get(document.id) ?? []).sort(
            (left, right) => left.start - right.start || left.end - right.end,
        ),
    })),
};
if (unresolved.length) {
    console.error(JSON.stringify({ unresolved }, null, 2));
    process.exitCode = 1;
}
writeFileSync(resolve(output), `${JSON.stringify(exportFile, null, 2)}\n`, "utf8");
console.log(
    JSON.stringify({
        output,
        annotator,
        documents: exportFile.documents.length,
        spans: exportFile.documents.reduce((sum, document) => sum + document.spans.length, 0),
        unresolved: unresolved.length,
    }),
);
