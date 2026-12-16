"""Measure the marginal value of the article model over production findings.

A candidate rule can only pass the no-regression gate if it adds true positives
without adding false positives. This script matches the article model's tokens
to the production token dump by source offset, then reports standalone and
marginal counts for each operating threshold.
"""

import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "training"))
from predicted_syntax import PredictedSyntaxFeatures
from train_realec_articles import MODEL_DIR, collect
from train_realec_context import read_data, tokenize

ARTICLE_MODEL = ROOT / ".cache/datasets/realec/article-model.json"
TOKEN_DUMP = ROOT / ".cache/datasets/realec/dev-token-predictions.json"


def main():
    model = json.loads(ARTICLE_MODEL.read_text(encoding="utf-8"))
    weights = np.asarray(model["coefficients"]["weights"], dtype=np.float32)
    intercept = model["coefficients"]["intercept"]
    dump = {
        document["id"]: document
        for document in json.loads(TOKEN_DUMP.read_text(encoding="utf-8"))
    }
    documents = [d for d in read_data() if d["split"] == "development"]
    rows, article_labels, names = collect(documents, PredictedSyntaxFeatures(MODEL_DIR))
    scores = 1.0 / (1.0 + np.exp(-(rows @ weights + intercept)))
    # Reconstruct source offsets by re-tokenizing, since names carry document and index.
    offsets = {}
    for document in documents:
        spans = tokenize(document["text"])
        offsets[document["id"]] = [(start, end) for _, start, end in spans]
    production = {}
    for document_id, record in dump.items():
        for index, span in enumerate(record["tokenSpans"]):
            production[(document_id, tuple(span))] = (
                bool(record["goldFlags"][index]),
                bool(record["predictedFlags"][index]),
            )
    rows_by_threshold = []
    for threshold in (0.5, 0.6, 0.7, 0.8, 0.9, 0.95):
        standalone_tp = standalone_fp = marginal_tp = marginal_fp = matched = 0
        article_overlap = 0
        for (document_id, index), score, article_label in zip(
            names, scores, article_labels
        ):
            if score < threshold:
                continue
            span = offsets[document_id][index]
            reference = production.get((document_id, span))
            if reference is None:
                continue
            matched += 1
            gold, predicted = reference
            article_overlap += int(bool(article_label) and gold)
            if gold:
                standalone_tp += 1
            else:
                standalone_fp += 1
            if not predicted:
                if gold:
                    marginal_tp += 1
                else:
                    marginal_fp += 1
        rows_by_threshold.append(
            {
                "threshold": threshold,
                "matched": matched,
                "standalone": {
                    "TP": standalone_tp,
                    "FP": standalone_fp,
                    "articleGoldOverlap": article_overlap,
                },
                "marginal": {"TP": marginal_tp, "FP": marginal_fp},
                "passesZeroNewFalsePositives": marginal_fp == 0 and marginal_tp > 0,
            }
        )
    print(json.dumps(rows_by_threshold, indent=2))


if __name__ == "__main__":
    main()
