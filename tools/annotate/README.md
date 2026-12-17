# Annotation workspace

Local-only adjudication tool for the RealEC candidate pool. It is static files with no build step, no dependencies, and no network access. Read the [annotation guide](../docs/annotation-guide.md) before your first pass.

## Build the pool

```powershell
pnpm exec tsx scripts/build-annotation-pool.mts --self-test
```

The command writes `.cache/datasets/realec/v2/pool.json`. Use `--self-test` to check unique ids, forbidden label fields, span bounds, counts, and deterministic output.

## Open the tool

```powershell
start .\tools\annotate\index.html
```

On macOS use `open tools/annotate/index.html`; on Linux use `xdg-open tools/annotate/index.html`. No server is required because the pool is loaded with a file input, not `fetch`.

## Workflow

1. One person builds the pool and shares `pool.json`.
2. Annotator A opens the tool, enters a name, and labels every item independently. Keys: `1` error, `2` not an error, `3` different correction, `4` valid dialect/register, `0` skip, arrows navigate, `Ctrl/Cmd+Z` undo, `S` save. Progress autosaves in `localStorage` under `linguorithm:annotations:<poolFormat>`. Export `annotations-<name>.json` when finished.
3. Annotator B repeats the pass in a separate browser profile or machine, without seeing A's export. Do not share decisions before both passes are complete.
4. The adjudicator compares the two exports by `id`. Items with matching labels are accepted; disagreements are reviewed against the pool sentence, grammar evidence, and register context. Record the final decision in the project's adjudicated file.
5. Keep exports together, for example beside the pool: `.cache/datasets/realec/v2/annotations-<name>.json`.

## Agreement and adjudication

Once both passes are exported, generate the agreement report and the adjudication file:

```powershell
pnpm exec tsx scripts/adjudicate-annotations.mts `
  .cache/datasets/realec/v2/pool.json `
  .cache/datasets/realec/v2/annotations-a.json `
  .cache/datasets/realec/v2/annotations-b.json `
  .cache/datasets/realec/v2
```

This writes `annotation-agreement.json` (exact and binary agreement, Cohen's kappa, a label confusion matrix, item coverage) and `adjudication.json`. Items where both passes agree are pre-filled; every disagreement has `final: null` and shows both labels, both correction lists and both notes.

Fill every `final` (and `finalCorrections` where the correction needs a decision), then produce the gold manifest:

```powershell
pnpm exec tsx scripts/adjudicate-annotations.mts --finalize .cache/datasets/realec/v2/adjudication.json
```

Finalizing refuses to run while any item is undecided. The output is `gold.json` with the adjudicated label, its binary collapse and the accepted corrections for every item. Machine-generated suggestions are never written as `final`; only an adjudicator's decision is.

Publish the kappa before any v2 accuracy metric. Low agreement means the instructions or the taxonomy need revision, not that the labels are ready.

## Full-document annotation

The span pool only shows candidates the engine already produced, so it cannot measure recall. For that there is a separate document benchmark:

```powershell
pnpm exec tsx scripts/build-document-pool.mts --count 12
```

This writes `.cache/datasets/realec/v2/document-pool.json` with 12 evenly spaced v2 development documents and no gold labels. Load it into the same tool: document mode opens automatically when the pool format is `linguorithm-document-annotation-pool-v1`. Select text to mark an error, or place the cursor to mark an insertion; choose a category and press Mark selection. Marks autosave per document, and Export writes `document-annotations-<name>.json`.

After two independent passes, compare them with the machine output:

```powershell
pnpm exec tsx scripts/analyze-document-annotations.mts `
  .cache/datasets/realec/v2/document-pool.json `
  .cache/datasets/realec/all-findings.json `
  .cache/datasets/realec/v2/document-annotations-a.json `
  .cache/datasets/realec/v2/document-annotations-b.json
```

`all-findings.json` comes from a development evaluation run with `REALEC_DUMP_ALL=1`. The script writes `document-analysis.json` with per-annotator detected and missed spans, recall, per-category counts, unmatched machine findings, and span agreement between annotators. An unmatched machine finding is a possible false positive, not a confirmed one: the annotator may simply have missed it, so it needs review before it is counted.

The pool contains engine findings plus unlabeled controls and probes. It contains no gold labels and no annotation spans copied from the corpus; controls were only filtered against annotation ranges so they do not overlap annotated text.
