# Linguorithm accuracy work handoff

## Continuation queue (2026-12-17, latest state)

Mission status: objective NOT met. Sealed v2 test remains 16.39% precision, 3.19% recall, 7.76% total error, 1.201% FPR (four failing gates, calibration pending). Do not reopen the sealed test except for one run of a frozen candidate.

Provenance tiers in use: human-validated ground truth (none collected), public human-annotated reference (REALEC corpus reference), independently adjudicated machine labels (none), provisional AI annotations (20-document pass, `reports/verification.md`), synthetic transformations with known provenance (correction suite, correction dataset).

Ranked next tasks:

1. Correction verifier with constructed hard negatives: the engine's proposals are 494/513 correct on train, so negatives must be built from known-invalid transformations of the restored source, with "valid alternative" cases excluded by a grammaticality proxy. Do not label a non-restoring correction incorrect without evidence.
2. Document-mode adjudication: `scripts/analyze-document-annotations.mts` accepts several exports; add an adjudicated export format only if a second independent pass exists.
3. Spelling coverage: extend evaluated technical/regional vocabulary only with measured false-positive reductions on the v2 development split.
4. Browser performance: re-run `scripts/benchmark-browser.mjs` after any engine change; the long-document profile is the scaling gate.

Resume commands:

- `make check`
- `make controls`
- `$env:REALEC_SPLIT='development'; $env:REALEC_V2='1'; make evaluate-realec`
- `make benchmark-v2` then open `tools/annotate/index.html`
- `pnpm exec tsx scripts/evaluate-corrections.mts`
- `pnpm exec tsx scripts/build-correction-dataset.mts`

## Active objective

Continue improving Linguorithm's fully local writing detector for real tutoring use, without generative language models. The latest explicit benchmark request is **at least 50% precision, at most 5% total token misclassification, and false-positive rate below 1.21%**. Earlier requests also set stricter goals, including sub-0.5% error rates; keep those as long-term goals and report each metric honestly. Do not claim a target is met unless a frozen, reproducible evaluation supports it.

The current production bar is stricter: **no metric may regress**, and a production-grade change needs at least a 20x improvement in useful detection. Treat that as a gate, not a slogan. The present corpus cannot demonstrate it.

Keep the product general across writing levels and intents. Preserve the current interface identity, accessible behavior, no-full-capital text rule, and prohibition on left-border accent stripes. Do not add course-specific detector behavior.

## Project constraints

- Keep runtimes, dependencies, datasets, models, and caches inside this repository. Do not install global packages.
- Use `make` for project workflows.
- Keep runtime inference offline and local; no generative-model integration or paid service.
- Preserve current passing behavior and controls. Do not reduce false positives by suppressing valid learner language or dialects.
- Use the development split for candidate analysis. Keep the fixed learner-corpus test split untouched until a candidate and its operating threshold are frozen.
- User's standing preference, if delegation is explicitly requested: use the Luna model at extra-high effort for subagents.

## Current repository state

Repository: `C:\Users\rjian\Desktop\grammar-practice`.

Recent work (2026-12-17) is committed on `main`: a character-bounded LRU for the paragraph and sentence caches (long-document warm analysis 4.2-5.1 s → 192 ms), Commonwealth spellings treated as known words, per-category/certainty/calibration reporting in the evaluator, the annotation guide and adjudication tooling, and an AI-assisted document annotation pass (20 documents, 75.0% strict-span recall). Two general rules - pronoun agreement and possessive apostrophes - passed engine tests and all 107 controls but were rejected on the v2 development split (0 gold overlap) and reverted. The sealed test split has not been reopened. Read [reports/verification.md](reports/verification.md), the [model card](docs/model-card.md), [detector coverage](docs/detector-coverage.md), and the [training guide](training/README.md) before changing detector behavior.

## Measured state

The fixed production-browser evaluation on 184 held-out essay documents (60,825 tokens) is unchanged from the previous frozen baseline: TP 128, FP 688, FN 3,889, TN 56,120; **15.69% precision**, **3.19% recall**, **7.525% token misclassification**, and **1.211% false-positive rate**. Exact counts, intervals, latest-target checks, and the feasibility section are in [reports/realec-independent-evaluation.json](reports/realec-independent-evaluation.json). The false-positive target is not met by 0.0011 points (688 observed against a 687 limit).

On the unchanged development split (198 documents, 70,165 tokens, 4,721 annotated-positive tokens), the retained guard removes 32 false positives with no true-positive change: TP 165, FP 690, FN 4,556, TN 64,754; **19.30% precision**, **3.50% recall**, **7.477% total error**, and **1.054% false-positive rate**. The previous development result was 165/722/4,556/64,722 with 18.60%/3.50%/7.522%/1.103%. All four fields improve or remain equal.

The precision-first candidate that was reverted reached 18.80% precision, 2.74% recall, 7.204% total error, and 0.836% false-positive rate on the fixed test. It is not shipped because recall fell 0.45 points.

The learner-facing default surface is narrower than the headline: it excludes review-only possible issues and optional style cues. On development it shows 84 findings (32 annotated TP, 52 FP): **38.1% precision**, 0.678% recall, 6.757% total error, 0.0795% FPR. On the fixed test it shows 45 findings (13 TP, 32 FP): **28.9% precision**, 0.324% recall, 6.635% total error, 0.0563% FPR. The headline counts are unchanged.

An AI-assisted audit of all 84 default development findings judged **64 real errors and 20 false positives (76.2% precision)**; **41 of those real errors are not annotated by the corpus**. The audit is disclosed as AI-assisted, is not human-independent, and does not replace the frozen reference. Item labels are in `training/default-surface-audit.json`; aggregates are in [reports/default-surface-audit.json](reports/default-surface-audit.json) and reproduce with `make audit-default`.

## The 20x production-grade bar

The current fixed-test detector finds 128 true-positive tokens. A 20x improvement is 2,560 true positives. Holding false positives at or below the current 688 would give precision about 78.8%, recall about 63.7%, total token error about 3.53%, and false-positive rate at the 1.21% ceiling. That operating point would pass the latest target combination, but no rule, threshold, or candidate so far has approached it.

The benchmark itself is contaminated: 5 of 184 fixed-test documents (9,312 tokens, 569 gold tokens, 14.2% of test gold) have an exact or near-duplicate in train/development at word 5-gram Jaccard at or above 0.9. Even perfect label transfer from those duplicates would add at most 569 true positives; with no new false positives the test result would be TP 697, FP 688, precision 50.3%, recall 17.3%, total error 6.59%, and false-positive rate 1.211%. That still fails the 5% and 1.21% limits. Deduplicate the split before any independent generalization claim.

The corpus limits what a correctness-only detector can reach. Unique-token triage of the 4,017 fixed-test gold tokens gives about 2,068 Grammar/Spelling/Punctuation tokens, 993 Vocabulary tokens, and 1,116 Discourse/suggestion tokens, with 159 tokens carrying more than one class. A perfect objective-only detector would find 2,068 true positives — about 16.2x the current count — and still leave 1,949 lexical/advisory misses (3.20% total error). Reaching 20x therefore requires detecting at least 492 additional lexical or discourse tokens, or using a corpus with more objective errors. Generic token classifiers, a category-aware BiLSTM, and rule/threshold sweeps have not come close; the best development-only classifiers found roughly 228–258 true positives under the false-positive ceiling.

The no-regression rule is binding here: the fixed-test false-positive rate is 1.211% with 688 false positives, so any candidate that adds even one false positive regresses a gated metric. A candidate can only pass by adding true positives with zero new false positives, or by removing false positives. No measured model has done either; the best models trade true positives for false positives at roughly 1:3. Either the gate must change (for example, precision and false-positive rate may not regress while recall must improve) or the reference must be replaced with one that has far fewer unannotated errors.

At exactly 50% precision, false positives equal true positives, so total token errors equal the 4,017 gold tokens (6.604%) regardless of recall. The 5% limit requires precision above 56.91% even at perfect recall, and 97.24% at 25% recall. The current fixed-test run has 560 fewer true positives than false positives and needs 1,536 more net correct detections. These are exact consequences of the annotation prevalence, not model estimates.

## Benchmark v2 and trust infrastructure

The v2 measurement system is implemented and the labels are the remaining blocker.

- `training/benchmark_v2.py` deduplicates at word 5-gram Jaccard ≥ 0.8, groups documents with a writer proxy, drops cross-split duplicates, and writes a sealed 70/15/15 split plus a 200-sentence recall probe. Current result: 42 duplicate components, 36 cross-split documents dropped, 842/180/180 documents.
- `scripts/build-annotation-pool.mts` builds the 402-item pool (68 findings, 134 matched controls, 200 probes) from the 180 v2 development documents with no gold labels; `scripts/build-document-pool.mts` builds the full-document pool.
- `tools/annotate` is an offline, dependency-free adjudication app: two independent passes, then adjudication (`scripts/adjudicate-annotations.mts`), plus a document mode for marking errors the engine never proposed (`scripts/analyze-document-annotations.mts`).
- `packages/engine/tests/language-controls.test.ts` checks 107 valid-English controls. All produce no confirmed error; dialect cases produce no likely grammar error. AAVE leveled past _be_ and negative concord are review-only possible issues, which leaves benchmark counts unchanged.
- `scripts/verify-offline.mjs` proves zero external requests and an offline reload.
- `scripts/scorecard.mjs` aggregates legacy gates, controls, offline proof, parity, and v2 readiness into `reports/scorecard.json`.
- The documentation site is VitePress under `docs/.vitepress`, built into `apps/web/dist/docs`; `make docs-dev`, `make docs-build`, and `make docs-preview` are available.

Current scorecard: 8 pass, 4 fail, 1 pending. The four failures are the measured v2 accuracy gates on the sealed test run (precision 16.39%, recall 3.19%, total error 7.76%, FPR 1.201%); calibration is pending because the detector emits no calibrated probabilities. Development remains TP 165, FP 690, FN 4,556, TN 64,754; the fixed test is unchanged.

## Rejected approaches

- A sparse token classifier trained on REALEC training documents using token identity, affixes, neighboring words, and punctuation reached 258 true positives at its best-recall operating point below the 1.21% false-positive ceiling, with 24.67% precision and 7.48% total error.
- A category-aware BiLSTM with word, character-CNN, and shape features reached 228 true positives at its best-recall operating point below the false-positive ceiling, with 22.4% precision. Its development oracle threshold still had negative net detections.
- Precision-first rule filtering improved precision but reduced recall; it was reverted under the no-regression gate.
- A sentence-initial missing-article rule found 4 true positives and 14 false positives on development; it was rejected.
- A parser-feature MLP trained on 291,580 REALEC training tokens found 24 true positives and 46 false positives at its max-net threshold on 58,385 retained development rows (34.3% precision, 0.6% recall); its best-recall threshold found 146/609 (19.3% precision, 3.65% recall). No threshold reached 50% precision. It is not integrated; see `reports/realec-context-model.json`.
- Gradient-boosted token classification on the same parser features reached 160 TP/681 FP (19.0% precision, 4.0% recall) on development at its best-recall threshold under the ceiling, and no threshold reached 50% precision. See `training/train_realec_hgb.py`.
- A clean-English anomaly model (EWT POS/dependency/word likelihoods over production syntax) reached AUC 0.609 on development and 1 TP/9 FP at the 99th-percentile threshold. Not integrated.
- Harper.js 2.13.0 (browser WASM) found 77 true positives and 516 false positives on the first 20 development documents: 12.98% precision, 19.25% recall, 10.46% false-positive rate.
- LingoTweaker 0.2.8 (browser WASM, LanguageTool rules) found 38 true positives and 153 false positives on the same sample: 19.90% precision, 9.50% recall, 3.10% false-positive rate.
- Both browser grammar engines were removed; neither beat the production rules.
- An independent edit verifier over the production findings (document-disjoint 5-fold CV on v2 development, 682 findings, 135 positive) reached AUC 0.663 and AP 0.309. At a threshold with zero training true-positive loss it retained only 10.4% of held-out positives; even the optimistic out-of-fold threshold removed just 18 of 547 negatives at zero true-positive loss. A no-rule ablation was equal, so it adds nothing beyond rule identity. Rejected; see `training/train_edit_verifier.py` and `reports/edit-verifier.json`.
- A bounded edit tagger (KEEP/INSERT/REPLACE/MULTI inferred from span geometry, since REALEC has no corrections) trained on v2 train reached 41 TP/123 FP on v2 development: 25.0% precision, 0.99% recall, 0.225% FPR. It trades about 70% of production recall for fewer false positives, so the no-regression gate rejects it; selective abstention flagged nothing above the 75th percentile. See `training/train_realec_edit.py` and `reports/realec-edit-tagger.json`.
- Per-category selective thresholds were rejected: keeping categories at 20% precision or better gives 21.4% precision at 1.74% recall (from 3.26%), and a 50% threshold keeps 2 true positives at 0.048% recall.

Do not repeat generic token-feature, sequence-tagger, threshold, or rule-filter sweeps as the proposed solution.

## Recommended next investigation

1. Collect the v2 labels. Run two independent annotation passes over the 572-item pool with `tools/annotate`, adjudicate disagreements, and publish inter-annotator agreement before reporting any v2 metric. This is the only remaining path to a defensible accuracy claim.
2. Build or license a materially stronger objective-error detector. The current corpus cannot support 20x from rules; a production-grade jump needs a model trained on writer-separated, adjudicated objective errors with usable corrections. Use predicted morphology/dependencies and category-specific targets; keep advisory and lexical labels separate.
3. If using REALEC, preserve the fixed test split as untouched and use the training/documents split for fitting. The corpus lacks writer identities, valid controls, and correction-acceptability labels, so it cannot alone justify production-grade claims.
4. Evaluate precision, recall, false-positive rate, total token misclassification, and net detections together, with sample counts and uncertainty. Reject any candidate that regresses a metric, even if it improves another.
5. Check dialect/register controls, ambiguous and meaning-changing cases, and acceptable corrections before enabling tutoring feedback. Do not reduce false positives by suppressing valid learner language or dialects.
6. Promote only candidates that improve all predeclared gates and pass the regression suite. Then run the fixed evaluation once for confirmation, update the model card and verification report, and preserve the released model if the candidate regresses.

Useful entry points: `packages/engine/src/advanced-grammar.ts`, `packages/engine/src/hybrid.ts`, `packages/engine/src/spelling.ts`, `scripts/evaluate-realec.mjs`, `training/train_errors.py`, `training/predicted_syntax.py`, and the local workflow in the training guide. Do not rely on ignored scratch files in `.cache` for reproducibility.

## Suggested skills

- `diagnosing-bugs` to trace the large precision/recall gap through evaluation, annotation mapping, and current detector behavior.
- `research` if sourcing additional no-cost, license-compatible learner-writing data or researching annotation definitions.
- `implement` to build a narrowly defined candidate after its data and evaluation design are established.
- `code-review` before promoting detector or model changes.
