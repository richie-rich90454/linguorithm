"""Evaluate a gradient-boosted token model on frozen parser features.

This reuses the REALEC row extraction from train_realec_context and swaps the
neural head for scikit-learn's histogram gradient boosting. It is development
only: the fixed test split is never opened, and a candidate must beat the
production operating point without exceeding the false-positive ceiling.
"""

import json
import sys
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "training"))
from predicted_syntax import PredictedSyntaxFeatures
from train_realec_context import MODEL_DIR, extract_rows, metrics, read_data, select


def matrix(rows):
    numeric = np.asarray([row["numeric"] for row in rows], dtype=np.float32)
    chars = np.asarray([row["chars"] for row in rows], dtype=np.float32)
    words = np.asarray([row["word_ids"] for row in rows], dtype=np.float32)
    tags = np.asarray([row["tag_ids"] for row in rows], dtype=np.float32)
    return np.hstack([numeric, chars, words, tags])


def main():
    documents = read_data()
    predictor = PredictedSyntaxFeatures(MODEL_DIR)
    rows = extract_rows(documents, predictor, predictor.metadata["vocabulary"])
    train_rows = [
        row
        for row in rows
        if row["split"] == "train"
        and row["document"].split("_")[-1].isdigit()
        and int(row["document"].split("_")[-1]) % 7 != 0
    ]
    holdout_rows = [
        row
        for row in rows
        if row["split"] == "train"
        and row["document"].split("_")[-1].isdigit()
        and int(row["document"].split("_")[-1]) % 7 == 0
    ]
    dev_rows = [row for row in rows if row["split"] == "development"]
    x_train, y_train = (
        matrix(train_rows),
        np.asarray([row["label"] for row in train_rows]),
    )
    x_holdout, y_holdout = (
        matrix(holdout_rows),
        np.asarray([row["label"] for row in holdout_rows]),
    )
    x_dev, y_dev = matrix(dev_rows), np.asarray([row["label"] for row in dev_rows])
    model = HistGradientBoostingClassifier(
        max_iter=300,
        learning_rate=0.06,
        max_leaf_nodes=31,
        min_samples_leaf=40,
        l2_regularization=1.0,
        class_weight="balanced",
        random_state=20261027,
    )
    model.fit(x_train, y_train)
    holdout_scores = model.predict_proba(x_holdout)[:, 1]
    dev_scores = model.predict_proba(x_dev)[:, 1]
    best, best_recall, best_precision = select(holdout_scores, y_holdout)
    result = {
        "rows": len(rows),
        "holdout": {
            "selected": best,
            "bestRecall": best_recall,
            "bestPrecision": best_precision,
        },
        "development": {
            "rows": len(dev_rows),
            "selected": metrics(dev_scores, y_dev, best["threshold"]),
            "bestRecall": metrics(dev_scores, y_dev, best_recall["threshold"]),
            "bestPrecision": metrics(dev_scores, y_dev, best_precision["threshold"])
            if best_precision
            else None,
        },
    }
    print(json.dumps(result, indent=2))
    (ROOT / ".cache/datasets/realec/hgb-report.json").write_text(
        json.dumps(result, indent=2)
    )


if __name__ == "__main__":
    main()
