import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const benchmarkPath = resolve(root, ".cache/datasets/realec/benchmark.json");
const manifestPath = resolve(root, ".cache/datasets/realec/v2/manifest.json");
const outputPath = resolve(root, ".cache/datasets/realec/v2/document-pool.json");
const POOL_FORMAT = "linguorithm-document-annotation-pool-v1";
const DEFAULT_COUNT = 12;

interface Document {
    id: string;
    split: string;
    text: string;
    annotations?: unknown;
}

const args = process.argv.slice(2);
const countIndex = args.indexOf("--count");
const count = countIndex === -1 ? DEFAULT_COUNT : Number(args[countIndex + 1]);
if (!Number.isInteger(count) || count < 1 || count > 60)
    throw new Error("--count must be an integer between 1 and 60.");

const benchmark = JSON.parse(readFileSync(benchmarkPath, "utf8")) as { documents: Document[] };
const development = new Set<string>(
    existsSync(manifestPath)
        ? (
              JSON.parse(readFileSync(manifestPath, "utf8")) as {
                  documents: Record<string, { id: string }[]>;
              }
          ).documents.development.map((document) => document.id)
        : benchmark.documents
              .filter((document) => document.split === "development")
              .map((document) => document.id),
);
const candidates = benchmark.documents
    .filter((document) => development.has(document.id) && document.text.length >= 200)
    .sort((left, right) => left.id.localeCompare(right.id));
if (candidates.length < count)
    throw new Error(`Only ${candidates.length} development documents are available.`);
// Even spacing over the sorted ids keeps the sample deterministic and spread
// across the split instead of clustering on the first documents.
const step = candidates.length / count;
const documents = Array.from({ length: count }, (_, index) => {
    const document = candidates[Math.floor(index * step)]!;
    return { id: document.id, text: document.text, characters: document.text.length };
});
const ids = new Set(documents.map((document) => document.id));
if (ids.size !== documents.length) throw new Error("Document selection produced duplicate ids.");
if (documents.some((document) => !document.text))
    throw new Error("A selected document has no text.");
const pool = {
    format: POOL_FORMAT,
    generatedAt: new Date().toISOString(),
    parameters: { count, source: "benchmark-v2 development split", step },
    instructions:
        "Mark every error you find in each document, including errors the machine checker did not flag. Do not correct acceptable dialect or register. This file carries no gold labels.",
    documents,
};
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(pool, null, 2)}\n`, "utf8");
console.log(
    JSON.stringify({
        path: outputPath,
        documents: documents.length,
        characters: documents.reduce((sum, document) => sum + document.characters, 0),
    }),
);
