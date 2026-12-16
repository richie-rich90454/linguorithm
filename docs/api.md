# API and CLI

Linguorithm exposes its engine as a local TypeScript API and a command-line tool. Both run entirely on your machine: no network calls, no accounts, no uploads.

## Programmatic API

```ts
import { analyzeText, summarize, toJson } from "@grammar/engine";

const report = analyzeText("She has wrote a detailed report.");
console.log(summarize(report));
// { findings: 1, byCategory: { Grammar: 1 }, byCertainty: { "Likely error": 1 } }

const json = toJson(report);
```

| Export | Purpose |
| --- | --- |
| `analyzeText(text, options?)` | Analyze up to 150,000 characters. `options.style` adds optional style observations; `options.intent` selects a writing intent. Throws above the limit. |
| `summarize(report)` | Finding counts by category and certainty, sorted for stable output. |
| `toJson(report)` | A versioned JSON document, `linguorithm-analysis-v1`. |
| `ANALYSIS_SCHEMA` | The schema string emitted by `toJson`. |

The JSON document contains the analyzed text, the revision, every finding with its source span, rule id, category, certainty, explanation, evidence spans, and bounded correction proposals, plus the summary. It contains no timestamps or paths, so identical input produces identical output.

## CLI

```sh
linguorithm analyze <file|-> [--json] [--style] [--intent <intent>]
linguorithm summary <file|->
linguorithm --help
linguorithm --version
```

`-` reads standard input. Without an installed shim, run the same commands with the project-local runner:

```sh
pnpm exec tsx apps/cli/src/index.ts analyze essay.txt --json
cat essay.txt | pnpm exec tsx apps/cli/src/index.ts analyze -
```

Exit codes are `0` when no findings are reported, `2` when findings exist, and `1` for an error. That makes the CLI usable as a check in a pipeline:

```sh
linguorithm analyze draft.md || echo "Review the findings above"
```

### JSON output

`--json` prints the same `linguorithm-analysis-v1` document as `toJson`, so API and CLI consumers share one schema.

## Privacy and model scope

Both surfaces use the same deterministic pipeline code as the web application, and nothing is sent anywhere; there is no configuration that could enable a remote call.

The API and CLI run the lexical tagger and parser in-process. The web application additionally loads the shipped ONNX syntax models in a browser worker, so a finding can differ between the two. The browser path is the production path and the one measured by the [benchmark](/benchmark).
