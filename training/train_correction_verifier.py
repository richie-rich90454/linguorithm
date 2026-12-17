"""Train and evaluate an independent correction verifier.

Candidates come from build-verifier-dataset: engine proposals plus constructed
hard negatives, labeled restoring / invalid / alternative / ambiguous. Only
restoring and invalid candidates train the verifier; alternatives are counted
because a non-restoring correction is often still grammatical.
"""

import json
from pathlib import Path

import numpy as np
from sklearn.feature_extraction import DictVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import GroupKFold

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "reports/correction-verifier.json"
FOLDS = 5


def load():
    data = json.loads(
        (ROOT / ".cache/verifier-dataset.json").read_text(encoding="utf-8")
    )
    return data["train"], data["development"]


def binary(rows):
    kept = [row for row in rows if row["label"] in {"restoring", "invalid"}]
    labels = np.asarray([1 if row["label"] == "invalid" else 0 for row in kept])
    return kept, labels


def cross_validate(rows):
    kept, labels = binary(rows)
    groups = np.asarray([row["documentId"] for row in kept])
    scores = np.zeros(len(kept))
    fold_sizes = []
    for train, test in GroupKFold(n_splits=FOLDS).split(kept, labels, groups):
        vectorizer = DictVectorizer(sparse=True)
        x_train = vectorizer.fit_transform([kept[i]["features"] for i in train])
        x_test = vectorizer.transform([kept[i]["features"] for i in test])
        y_train = labels[train]
        if y_train.sum() == 0 or y_train.sum() == len(y_train):
            continue
        model = LogisticRegression(max_iter=2000, class_weight="balanced")
        model.fit(x_train, y_train)
        scores[test] = model.predict_proba(x_test)[:, 1]
        fold_sizes.append(len(test))
    return {
        "candidates": len(kept),
        "invalid": int(labels.sum()),
        "restoring": int((labels == 0).sum()),
        "documents": len(set(groups)),
        "foldHoldouts": fold_sizes,
        "auc": float(roc_auc_score(labels, scores))
        if 0 < labels.sum() < len(labels)
        else None,
        "averagePrecision": float(average_precision_score(labels, scores))
        if 0 < labels.sum() < len(labels)
        else None,
        "baseRate": float(labels.mean()),
    }


def holdout(train_rows, development_rows):
    train_kept, train_labels = binary(train_rows)
    development_kept, development_labels = binary(development_rows)
    vectorizer = DictVectorizer(sparse=True)
    x_train = vectorizer.fit_transform([row["features"] for row in train_kept])
    x_development = vectorizer.transform([row["features"] for row in development_kept])
    model = LogisticRegression(max_iter=2000, class_weight="balanced")
    model.fit(x_train, train_labels)
    scores = model.predict_proba(x_development)[:, 1]
    predicted = scores >= 0.5
    return {
        "candidates": len(development_kept),
        "invalid": int(development_labels.sum()),
        "auc": float(roc_auc_score(development_labels, scores))
        if 0 < development_labels.sum() < len(development_labels)
        else None,
        "atThreshold05": {
            "flagged": int(predicted.sum()),
            "invalidCaught": int((predicted & (development_labels == 1)).sum()),
            "restoringRejected": int((predicted & (development_labels == 0)).sum()),
        },
    }


def main():
    train_rows, development_rows = load()
    label_counts = {
        split: {
            label: sum(1 for row in rows if row["label"] == label)
            for label in ("restoring", "invalid", "alternative", "ambiguous")
        }
        for split, rows in (("train", train_rows), ("development", development_rows))
    }
    report = {
        "format": "linguorithm-correction-verifier-v1",
        "labelCounts": label_counts,
        "crossValidated": cross_validate(train_rows),
        "developmentHoldout": holdout(train_rows, development_rows),
        "alternativeShare": {
            split: label_counts[split]["alternative"]
            / max(
                1, label_counts[split]["alternative"] + label_counts[split]["invalid"]
            )
            for split in ("train", "development")
        },
        "conclusion": "A non-restoring correction is usually a valid alternative, not an error. Hard negatives are scarce, so a verifier can only be justified if it separates invalid from restoring candidates out of fold.",
    }
    OUTPUT.write_text(json.dumps(report, indent=4) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
