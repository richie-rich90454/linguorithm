"""Independently verify production-emitted findings on the v2 development split.

The verifier sees only findings the engine already emitted, plus their context.
It is trained with document-disjoint cross-validation, and its operating
threshold is chosen on the training folds (retain every training positive), so
the held-out numbers are not tuned on themselves. Development only: the sealed
test split is never opened.

Usage: python training/train_edit_verifier.py
"""

import json
import re
from pathlib import Path

import numpy as np
from sklearn.feature_extraction import DictVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.model_selection import GroupKFold

ROOT = Path(__file__).resolve().parents[1]
BENCHMARK = ROOT / ".cache/datasets/realec/benchmark.json"
FINDINGS = ROOT / ".cache/datasets/realec/all-findings.json"
MANIFEST = ROOT / ".cache/datasets/realec/v2/manifest.json"
OUTPUT = ROOT / "reports/edit-verifier.json"
FOLDS = 5
WORD = re.compile(r"[A-Za-z']+")


def overlaps(left, right):
    start, end = left
    other_start, other_end = right
    if start == end:
        return other_start <= start <= other_end
    if other_start == other_end:
        return start <= other_start <= end
    return start < other_end and end > other_start


def read_documents():
    benchmark = json.loads(BENCHMARK.read_text(encoding="utf-8"))
    development = {
        document["id"]
        for document in json.loads(MANIFEST.read_text(encoding="utf-8"))["documents"][
            "development"
        ]
    }
    return {
        document["id"]: document
        for document in benchmark["documents"]
        if document["id"] in development
    }


def features(document, finding, density):
    text = document["text"]
    start, end = finding["start"], finding["end"]
    span = text[start:end]
    context = text[max(0, start - 40) : min(len(text), end + 40)].lower()
    left = text[max(0, start - 1) : start]
    right = text[end : end + 1]
    length = end - start
    values = {
        f"rule={finding['ruleId']}": 1.0,
        f"category={finding['category']}": 1.0,
        f"certainty={finding['certainty']}": 1.0,
        f"length={'1-3' if length <= 3 else '4-8' if length <= 8 else '9-16' if length <= 16 else '17+'}": 1.0,
        f"words={min(len(WORD.findall(span)), 4)}": 1.0,
        f"density={min(density, 4)}": 1.0,
        "boundary-left": 1.0 if left and left in ".!?" else 0.0,
        "boundary-right": 1.0 if right and right in ".!?" else 0.0,
        "insertion": 1.0 if start == end else 0.0,
    }
    for word in set(WORD.findall(context)):
        values[f"ctx={word}"] = 1.0
    return values


def build_rows():
    documents = read_documents()
    findings = json.loads(FINDINGS.read_text(encoding="utf-8"))["items"]
    findings = [finding for finding in findings if finding["documentId"] in documents]
    positions = {}
    for finding in findings:
        positions.setdefault(finding["documentId"], []).append(finding["start"])
    rows = []
    for finding in findings:
        document = documents[finding["documentId"]]
        gold = [
            span
            for annotation in document["annotations"]
            for span in annotation["spans"]
        ]
        label = int(
            any(overlaps((finding["start"], finding["end"]), span) for span in gold)
        )
        density = sum(
            1
            for position in positions[finding["documentId"]]
            if abs(position - finding["start"]) <= 100
        )
        rows.append(
            {
                "group": finding["documentId"],
                "label": label,
                "ruleId": finding["ruleId"],
                "features": features(document, finding, density),
            }
        )
    return rows


def operating_points(labels, scores):
    order = np.argsort(-scores)
    sorted_labels = labels[order]
    sorted_scores = scores[order]
    cumulative = np.cumsum(sorted_labels)
    seen = np.arange(1, len(sorted_labels) + 1)
    precision = cumulative / seen
    recall = cumulative / max(1, labels.sum())
    points = {}
    for target in (0.3, 0.4, 0.5, 0.6):
        eligible = np.where(precision >= target)[0]
        if len(eligible):
            index = eligible[-1]
            points[f"precisionAtLeast{int(target * 100)}"] = {
                "threshold": float(sorted_scores[index]),
                "precision": float(precision[index]),
                "recall": float(recall[index]),
                "kept": int(seen[index]),
            }
    f1 = np.where(
        precision + recall > 0, 2 * precision * recall / (precision + recall), 0
    )
    best = int(np.argmax(f1))
    positive_scores = scores[labels == 1]
    optimistic = positive_scores.min() if len(positive_scores) else 1.0
    kept = scores >= optimistic
    return {
        "bestF1": {
            "threshold": float(sorted_scores[best]),
            "precision": float(precision[best]),
            "recall": float(recall[best]),
            "f1": float(f1[best]),
        },
        "precisionPoints": points,
        "optimisticZeroTpLoss": {
            "threshold": float(optimistic),
            "positivesKept": int((kept & (labels == 1)).sum()),
            "negativesRemoved": int((~kept & (labels == 0)).sum()),
            "note": "Threshold selected on the same out-of-fold scores, so this is optimistic; the nested fold result is the honest one.",
        },
    }


def cross_validate(rows, use_rule):
    groups = np.asarray([row["group"] for row in rows])
    labels = np.asarray([row["label"] for row in rows])
    scores = np.zeros(len(rows))
    folds = []
    for train, test in GroupKFold(n_splits=FOLDS).split(rows, labels, groups):
        train_rows = [rows[i] for i in train]
        test_rows = [rows[i] for i in test]
        if not use_rule:
            train_rows = [
                {
                    **row,
                    "features": {
                        k: v
                        for k, v in row["features"].items()
                        if not k.startswith("rule=")
                    },
                }
                for row in train_rows
            ]
            test_rows = [
                {
                    **row,
                    "features": {
                        k: v
                        for k, v in row["features"].items()
                        if not k.startswith("rule=")
                    },
                }
                for row in test_rows
            ]
        vectorizer = DictVectorizer(sparse=True)
        x_train = vectorizer.fit_transform([row["features"] for row in train_rows])
        x_test = vectorizer.transform([row["features"] for row in test_rows])
        y_train = np.asarray([row["label"] for row in train_rows])
        if y_train.sum() == 0 or y_train.sum() == len(y_train):
            continue
        model = LogisticRegression(max_iter=2000, class_weight="balanced")
        model.fit(x_train, y_train)
        train_scores = model.predict_proba(x_train)[:, 1]
        threshold = float(train_scores[y_train == 1].min())
        test_scores = model.predict_proba(x_test)[:, 1]
        scores[test] = test_scores
        y_test = labels[test]
        folds.append(
            {
                "documents": len(set(groups[test])),
                "threshold": threshold,
                "positives": int(y_test.sum()),
                "positivesKept": int(
                    ((test_scores >= threshold) & (y_test == 1)).sum()
                ),
                "negatives": int((y_test == 0).sum()),
                "negativesRemoved": int(
                    ((test_scores < threshold) & (y_test == 0)).sum()
                ),
            }
        )
    positives = int(labels.sum())
    negatives = int((labels == 0).sum())
    return {
        "auc": float(roc_auc_score(labels, scores))
        if 0 < positives < len(labels)
        else None,
        "averagePrecision": float(average_precision_score(labels, scores))
        if 0 < positives < len(labels)
        else None,
        **operating_points(labels, scores),
        "folds": folds,
        "aggregate": {
            "positives": positives,
            "positivesKept": sum(fold["positivesKept"] for fold in folds),
            "negatives": negatives,
            "negativesRemoved": sum(fold["negativesRemoved"] for fold in folds),
            "negativeRemovalRate": sum(fold["negativesRemoved"] for fold in folds)
            / negatives
            if negatives
            else None,
            "positiveRetentionRate": sum(fold["positivesKept"] for fold in folds)
            / positives
            if positives
            else None,
        },
    }


def main():
    rows = build_rows()
    labels = [row["label"] for row in rows]
    report = {
        "format": "linguorithm-edit-verifier-v1",
        "generatedAt": __import__("datetime")
        .datetime.now(__import__("datetime").timezone.utc)
        .isoformat(),
        "split": "v2 development",
        "documents": len({row["group"] for row in rows}),
        "findings": len(rows),
        "positives": sum(labels),
        "negatives": len(labels) - sum(labels),
        "labelPolicy": "A finding is positive when its character span overlaps any REALEC annotation span; this is character overlap, not the evaluator's token projection.",
        "thresholdPolicy": "Per fold, the threshold is the minimum score among training positives, so training loses no true positive. It is applied unchanged to the held-out fold.",
        "full": cross_validate(rows, use_rule=True),
        "noRuleFeatures": cross_validate(rows, use_rule=False),
    }
    OUTPUT.write_text(json.dumps(report, indent=4) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
