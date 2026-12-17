# Annotation guide

Instructions and taxonomy for labeling the Linguorithm benchmark pools. Two annotators label independently; a third adjudicates. Nothing here is a gold label until adjudication.

## Rules that protect independence

- Do not discuss items, labels or corrections with the other annotator before both exports exist.
- Use a separate browser profile or machine. The tool autosaves per pool, so shared storage would leak decisions.
- Do not consult the engine's rule id, category or certainty as if they were evidence. They are hints that may be wrong; judge the sentence.
- Do not consult the corpus annotations, this guide's examples as an answer key, or any model output beyond what the item shows.
- Mark every item, including clean controls and probes. "Not an error" is a decision, not a skip.

## Labels

| Key | Label | Meaning |
| --- | --- | --- |
| 1 | Error | The marked span contains an error that a careful teacher would correct. |
| 2 | Not an error | The span is acceptable English, or the flagged text is not the error. |
| 3 | Different correction | There is an error, but the engine's proposed correction is wrong or incomplete. Record your correction. |
| 4 | Valid dialect/register | The construction is non-standard in edited English but valid for the writer's dialect or register. |
| 0 | Skip | You cannot decide from the item alone (missing context, unreadable text, out-of-taxonomy). Explain why in the note. |

Use 1 only when you can state the correction. If the span is awkward but you cannot say what is wrong, use 2 with a note about the doubt.

## What counts as an error

Count it when all three hold:

1. There is a defect: agreement, tense, article, preposition, word form, word order, spelling, punctuation, a missing or extra word, or an ungrammatical clause.
2. The correction is determined by the sentence, not by writer intent. "I have went" is an error; "I went" versus "I have gone" may be a tense choice.
3. A careful reader would mark it. Ignore typos that are clearly keyboard slips only if they change meaning; otherwise they are spelling errors.

Do not count:

- Style preferences: wordiness, passive voice, informal wording, sentence variety, weak verbs.
- Coherence or argument quality.
- Register alone, unless the register is invalid for any context.
- Punctuation that is optional or a house-style choice (serial comma, dash choice, comma after a short introductory phrase).
- Claims that depend on an unstated alternative: "the data is" (plural in some registers), singular "they", split infinitives, ending a sentence with a preposition.

Sentence-level problems: if the sentence is a fragment or run-on, mark the smallest span that shows the defect, or the whole sentence if no smaller span does.

## Categories

Use the same category for the same phenomenon in both passes.

| Category | Includes |
| --- | --- |
| Grammar | Agreement, articles, determiners, pronouns, verb tense/form, modality, prepositions, word order, missing/extra words, clause structure, conditionals, comparatives, countability, relative clauses, dangling modifiers, sentence fragments and run-ons. |
| Spelling | Misspellings, wrong word form caused by spelling, missing or extra letters, phonetically plausible substitutions, wrong homophone when the intended word is clear. |
| Punctuation | Missing or wrong commas that change structure, apostrophes for possession/contraction, terminal punctuation, quotation and bracket pairing, hyphenation that changes meaning, capitalization at sentence starts and proper nouns. |
| Usage | Word choice and collocation where the word exists but does not fit: wrong preposition in a fixed expression, confused near-synonyms, idiom errors, redundancy that is clearly wrong rather than verbose. |
| Style | Only when an item is explicitly a style cue. Never use it to mark a real error as optional. |

If two categories fit, choose the one that names the fix: a missing comma that changes meaning is Punctuation; a wrong verb form is Grammar.

## Dialect and register

Use 4 for constructions that are grammatical in a recognized variety even if not in edited academic English. Examples include AAVE habitual or leveled _be_, negative concord, British and Commonwealth spelling and agreement (_labour_, collective nouns with plural verbs), Indian English constructions with established use, and poetry or fiction used deliberately.

- Do not use 4 for a construction that is simply ungrammatical in every variety.
- Spelling variants that are standard in another variety are not errors: mark 4 or 2, never 1.
- Register alone is not an error. If academic register is required by the prompt and the item shows it, note it but do not mark 1.

## Spans

- Mark the smallest span that contains the error and the fix. For an omitted word, place the cursor where the word belongs (an insertion with no text).
- Do not extend a span over correct neighboring text.
- Overlapping errors: mark each one separately if each needs its own correction.
- Multi-word errors: select the whole construction, for example the auxiliary and participle.

## Document mode

The full-document pool contains no engine candidates. Read each document completely and mark every error you find, including ones the engine probably missed. This mode is the only recall evidence, so under-marking is the main risk. When in doubt about a real error, mark it and explain the doubt in the note. Do not mark style.

## Disagreements and adjudication

The adjudication script pre-fills exact agreements and leaves every disagreement undecided.

- 1 versus 3: decide the correction. Keep 1 with the annotator's correction, or 3 with the adjudicator's.
- 1 versus 2: re-read the sentence. Decide by the three error conditions above, not by majority.
- 2 versus 4: both mean "do not correct". Prefer 4 only when the dialect or register explanation is the reason.
- 0 is never final. If an item is truly undecidable after review, use 2 and record the limitation.
- Record the rationale for every adjudicated item in the note.

## Agreement targets

Compute Cohen's kappa on both the exact labels and the binary error/not-error collapse before publishing any v2 metric.

- Binary kappa at or above 0.80: proceed.
- 0.60 to 0.80: revise ambiguous instructions, re-annotate a sample, then proceed with a documented caveat.
- Below 0.60: do not use the labels. Fix the taxonomy or the item pool first.

## Files

- Pool: `.cache/datasets/realec/v2/pool.json` (span items) or `document-pool.json` (full documents).
- Exports: `annotations-<name>.json` and `document-annotations-<name>.json`.
- Agreement and adjudication: `annotation-agreement.json`, `adjudication.json`.
- Final manifest: `gold.json`, produced only by `scripts/adjudicate-annotations.mts --finalize`.

Machine-generated suggestions may be shown to the adjudicator, but they are never written as a final label and never substitute for a human pass.
