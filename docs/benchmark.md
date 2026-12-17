# Benchmark

Benchmark v2 is being rebuilt. Until its test labels are sealed, the only published numbers are the frozen v1 baseline below. They are a measurement of the current build, not a quality claim.

## Frozen v1 baseline

The production browser worker was run once on a fixed, document-held-out split of the manually annotated REALEC learner-essay corpus: 184 documents and 60,825 Unicode tokens, of which 4,017 tokens carry at least one error annotation. Source text stays in the ignored local cache; the tracked [report](https://github.com/richie-rich90454/linguorithm/blob/main/reports/realec-independent-evaluation.json) contains aggregate counts and label names only.

| Outcome             | Annotated error | Unannotated |
| ------------------- | --------------: | ----------: |
| Finding reported    |          TP 128 |      FP 688 |
| No finding reported |        FN 3,889 |   TN 56,120 |

| Metric                                      |  Value | 95% Wilson interval |
| ------------------------------------------- | -----: | ------------------- |
| Precision                                   | 15.69% | 13.35–18.34%        |
| Recall                                      |  3.19% | 2.69–3.78%          |
| F0.5                                        |  8.79% | 7.02–10.64%         |
| Total token error, `(FP + FN) / all tokens` | 7.525% | —                   |
| False-positive rate on unannotated tokens   | 1.211% | 1.12–1.30%          |

A 1,000-replicate document-cluster bootstrap widens these intervals: precision 11.97–20.16%, recall 2.47–3.89%, F0.5 7.02–10.64%, false-positive rate 0.98–1.47%. Tokens inside a document are correlated, so the Wilson intervals are optimistic and secondary.

The reference is narrow: Russian-L1 university essays, no writer or prompt identifiers, no valid-English controls, and no adjudicated correction judgments. It cannot establish performance for preschool through advanced secondary writers, and it cannot satisfy a per-pattern precision or direct-correction gate.

## Default review surface

The headline counts include every diagnostic the engine produces, including review-only possible issues and optional style cues. The learner sees a narrower surface: findings that are not review-only and not style.

On development, the default surface now shows **84 findings**: 32 annotated true positives and 52 false positives. That is **38.1% precision**, **0.678% recall**, **6.757% total token error**, and **0.0795% false-positive rate** — 6× below the 0.5% ceiling. The all-diagnostics counts are unchanged at TP 165, FP 690, FN 4,556, TN 64,754.

On the fixed test split, the same surface shows **45 findings**: 13 annotated true positives and 32 false positives. That is **28.9% precision**, **0.324% recall**, **6.635% total token error**, and **0.0563% false-positive rate**. The test findings were not audited, and the all-diagnostics test counts are unchanged at TP 128, FP 688, FN 3,889, TN 56,120.

An AI-assisted audit of all 84 default development findings judged **64 real errors and 20 false positives (76.2% precision)**. Of those, **41 are real errors that the corpus does not annotate**, including misspellings such as _advertisment_, _simplier_, _technicaly_, _methaporical_, _abberation_, _begining_, _goverment_, and _neccessary_. The audit is not human-independent and is not a replacement for the corpus reference; item labels and aggregates are in [default-surface-audit.json](https://github.com/richie-rich90454/linguorithm/blob/main/reports/default-surface-audit.json) and `training/default-surface-audit.json`.

The gap between 38.1% and 76.2% is the annotation problem, not a detector change: the same findings are counted differently. The audit is evidence that the reference under-annotates, not permission to relabel the sealed test.

A development-calibrated emission change moved `missing-word-space` (28/58 annotated overlap, 48.3%) onto the default surface. It is a clear spacing defect, and the change raised default precision from 19.4% to 37.2% before the dialect guard. A Commonwealth spelling guard now prevents valid British spellings such as _labour_ from being segmented as “lab our”; the all-diagnostics development counts are unchanged.

## Why 20× is arithmetically impossible on this reference

Twenty times the measured recall is 63.7%, which requires **2,560 true-positive tokens** out of the 4,017 annotated tokens.

Only about **2,068** of those annotations are objective gold under Linguorithm's goal definitions: clear, correction-ready errors that do not depend on writer intent, register, or a contested alternative. The remaining spans are ambiguous, style-adjacent, or outside the product's taxonomy.

2,560 exceeds 2,068 by roughly 492 tokens. A detector that found every objective error and no others would cap recall near **51.5%** on the 4,017-token denominator. The requested 20× target is unreachable by arithmetic on this split before any modelling question is asked.

## Near-duplicate contamination

A content audit found that **5 of 184** test documents — 9,312 tokens and 569 gold tokens — have an exact or near-duplicate in the train/development pool. Even perfect label transfer from those duplicates would reach only:

| Metric              | Best case with leakage |
| ------------------- | ---------------------: |
| True positives      |                    697 |
| Precision           |                  50.3% |
| Recall              |                  17.3% |
| Total token error   |                  6.59% |
| False-positive rate |                 1.211% |

That still fails every proposed gate. The v1 split cannot support an independent generalization claim, and it must not be deduplicated after inspection in an attempt to rescue the result.

## Benchmark v2 design

v2 is built before the test set is opened.

1. **Candidate pool.** A documented, deduplicated pool of naturally occurring learner writing with per-document provenance. Test sentences never enter training, rule design, or prompt tuning.
2. **Two independent annotators.** Each document is labelled blind against the published schema: span, category, correction, accepted alternatives, and meaning preservation.
3. **Adjudication.** A third reviewer resolves disputed spans, categories, and corrections. Original submissions are retained, and adjudicated labels are never reported as independent agreement.
4. **Matched controls.** Every target pattern gets valid-English controls matched on dialect, register, genre, and length, so false positives are measured rather than inferred.
5. **Writer-separated splits.** Connected documents — same author, prompt, or source — are grouped and assigned to one split. Near-duplicates are removed before splitting.
6. **Sealed test.** Prompts and reference labels are frozen and withheld. Rules, weights, settings, and the evaluation script are frozen before the test is opened. Any fix driven by test inspection requires a new sealed cohort.

## v2 preparation status

The v2 tooling is built; the labels are not collected yet.

| Step | Current state |
| --- | --- |
| Near-duplicate audit | 42 duplicate components found at word 5-gram Jaccard ≥ 0.8; 18 components cross split boundaries |
| Contaminated documents removed | 36 total (train 17, development 8, test 11) |
| v2 documents | 842 train / 180 development / 180 test |
| v2 tokens | 281,820 / 58,862 / 57,956 |
| Writer proxy | 1,152 clusters at 0.985; largest cluster 5; 1,107 singletons |
| Recall probe | 200 development sentences across 180 documents |
| Candidate pool | 402 items: 68 findings, 134 matched controls, 200 probes, built from the 180 v2 development documents |
| Annotations collected | 0 of 402 |

Writer identity is unavailable in REALEC, so clusters are a proxy from function-word profiles and sentence statistics. “Cluster never split” holds only within that proxy's accuracy. Paraphrase reuse and copies shorter than five words survive deduplication.

The annotation workflow is in [`tools/annotate`](https://github.com/richie-rich90454/linguorithm/tree/main/tools/annotate). Two annotators label independently; a third pass adjudicates. The label definitions, error taxonomy, dialect policy, span rules and agreement thresholds are in the [annotation guide](/annotation-guide). `make benchmark-v2` rebuilds the pool and `make benchmark-v2-manifest` rebuilds the deduplicated splits.

The span pool cannot measure recall, because it only contains candidates the engine already produced. A separate full-document benchmark selects v2 development documents with no gold labels, has annotators mark every error they find (including ones the engine missed), and compares their spans against all machine findings. It reports detected and missed spans, recall, per-category counts, unmatched findings and inter-annotator span agreement. The workflow is documented in the annotation README; the analysis is `scripts/analyze-document-annotations.mts`.

`make scorecard` aggregates the frozen gates into `reports/scorecard.json`. The [scorecard](/scorecard) shows the current state: legacy gates, controls, offline proof, parity, and the v2 split freeze pass; the four measured v2 accuracy gates fail and calibration is pending.

## v2 development baseline

The current build was run on the v2 development split: 180 documents and 58,852 tokens, of which 4,140 carry an annotation.

| Metric                              |                 Value |
| ----------------------------------- | --------------------: |
| True positives                      |                   133 |
| False positives                     |                   583 |
| Missed annotations                  |                 4,007 |
| Precision                           |                18.57% |
| Recall                              |                 3.21% |
| Total token error                   |                7.799% |
| False-positive rate                 |                1.066% |
| Default-surface precision           | 36.0% (18 TP / 32 FP) |
| Default-surface false-positive rate |               0.0585% |

This is a baseline on a cleaner, deduplicated split, not a pass. The counts changed from the earlier 135/621 run because Commonwealth spellings (including regular inflections) are no longer flagged and a surface comma-splice fallback was kept; the sealed test report below is from the earlier build and is not reopened.

Per-category precision on the same v2 development run: Spelling 23.13% (294 diagnostics), Grammar 14.34% (171), Punctuation 15.91% (175), Usage 100% (2). Calibration is not measurable: the production detector marks its confidence as uncalibrated and emits no probability, so the expected calibration error stays pending rather than being estimated.

By certainty, the run emitted 592 `Possible issue` diagnostics at 17.27% corpus overlap and 50 `Likely error` diagnostics at 36.0%. No diagnostic was emitted at `Confirmed error` certainty. The default review surface is exactly the `Likely error` set here, so the highest-confidence mode is 36% precise against the corpus reference. The AI-assisted audit of the default surface judged 76.2% of findings to be real errors on the legacy split, which is still far from the 99% target.

The v2 test split was then opened once for the same frozen production candidate: 180 documents, 57,941 tokens, 3,978 annotated. It measured TP 127, FP 648, precision 16.39%, recall 3.19%, total token error 7.76%, and false-positive rate 1.201%; the default surface found 13 TP and 51 FP. The near-identical result to the legacy split is itself informative: removing the near-duplicate documents did not materially change production accuracy, so the contamination was not inflating the measured number. The v2 test report is in `reports/realec-v2-evaluation.json` and stays sealed for any future candidate.

The v2-trained parser-feature ranker was rejected on development: 82 TP and 495 FP at best recall, with no threshold reaching 50% precision.

## Predeclared gates

These thresholds were published before the v2 result existed. The frozen build's measured values are in the baseline section above; none are met.

| Gate                              | Predeclared threshold                |
| --------------------------------- | ------------------------------------ |
| Diagnostic precision              | ≥ 60%, with Wilson lower bound ≥ 55% |
| Objective recall                  | ≥ 25%                                |
| Valid-control false-positive rate | < 0.5%                               |
| Total token error                 | ≤ 4%                                 |
| Legacy regression                 | No regression on the frozen v1 suite |
| Calibration                       | Expected calibration error ≤ 0.05    |

Passing these gates would be an engineering signal, not independent certification. Annotation independence, representativeness, control clustering, semantic review, and operational measurement still need their own study record. See the [evaluation protocol](/evaluation-protocol) for the full annotation and uncertainty contract.
