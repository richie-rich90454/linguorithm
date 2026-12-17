"""Bounded edit tagging on the v2 REALEC splits.

The corpus has no reference corrections, so the edit vocabulary is inferred
from span geometry: a zero-width annotation is an INSERT, a single covered
token is a REPLACE, and a multi-token annotation is a MULTI run. The tagger is
a bounded-edit tagger in that sense (KEEP/INSERT/REPLACE/MULTI), trained on the
v2 train split and validated document-disjointly on v2 development.

It reports token-level detection, span-level exact-boundary precision and
recall, per-operation counts, and selective precision at coverage levels.
Correction validity is not measurable on this corpus and is recorded as such.

Usage: python training/train_realec_edit.py
"""

import json
import sys
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
from sklearn.feature_extraction import DictVectorizer
from sklearn.linear_model import SGDClassifier

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "training"))
from train_realec_context import BENCHMARK, V2_MANIFEST, split_sentences, tokenize

OUTPUT = ROOT / "reports/realec-edit-tagger.json"
TAGS = ["OUT", "INSERT", "REPLACE", "MULTI"]
MAX_TRAIN_TOKENS = 200_000


def read_splits():
    benchmark = json.loads(BENCHMARK.read_text(encoding="utf-8"))
    manifest = json.loads(V2_MANIFEST.read_text(encoding="utf-8"))
    assignment = {
        document["id"]: name
        for name in ("train", "development")
        for document in manifest["documents"][name]
    }
    documents = [d for d in benchmark["documents"] if d["id"] in assignment]
    return (
        [d for d in documents if assignment[d["id"]] == "train"],
        [d for d in documents if assignment[d["id"]] == "development"],
    )


def span_tags(spans, annotations):
    tags = ["OUT"] * len(spans)
    for annotation in annotations:
        for start, end in annotation["spans"]:
            if start == end:
                index = next(
                    (i for i, (_, s, _) in enumerate(spans) if s >= start),
                    len(spans) - 1,
                )
                if index >= 0 and tags[index] == "OUT":
                    tags[index] = "INSERT"
                continue
            covered = [i for i, (_, s, e) in enumerate(spans) if s < end and e > start]
            if not covered:
                index = next(
                    (i for i, (_, s, _) in enumerate(spans) if s >= start),
                    len(spans) - 1,
                )
                if index >= 0 and tags[index] == "OUT":
                    tags[index] = "INSERT"
                continue
            label = "REPLACE" if len(covered) == 1 else "MULTI"
            for index in covered:
                if tags[index] == "OUT":
                    tags[index] = label
    return tags


def features(words, index, sentence_length):
    word = words[index]
    lower = word.lower()
    previous = words[index - 1].lower() if index > 0 else "<s>"
    following = words[index + 1].lower() if index + 1 < len(words) else "</s>"
    previous2 = words[index - 2].lower() if index > 1 else "<s2>"
    following2 = words[index + 2].lower() if index + 2 < len(words) else "</s2>"
    values = {
        f"w={lower}": 1.0,
        f"prev={previous}": 1.0,
        f"next={following}": 1.0,
        f"prev2={previous2}": 1.0,
        f"next2={following2}": 1.0,
        f"position={'first' if index == 0 else 'last' if index == len(words) - 1 else 'inner'}": 1.0,
        f"length={min(sentence_length // 10, 6)}": 1.0,
    }
    for size in (1, 2, 3):
        if len(lower) >= size:
            values[f"suffix{size}={lower[-size:]}"] = 1.0
            values[f"prefix{size}={lower[:size]}"] = 1.0
    values[
        "alpha" if word.isalpha() else "punct" if not word[0].isalnum() else "mixed"
    ] = 1.0
    return values


def rows_for(document, training):
    spans = tokenize(document["text"])
    words = [text for text, _, _ in spans]
    tags = span_tags(spans, document["annotations"]) if training else None
    rows = []
    for start, end in split_sentences(spans):
        sentence = words[start:end]
        for offset in range(start, end):
            rows.append(
                {
                    "documentId": document["id"],
                    "index": offset,
                    "features": features(words, offset, len(sentence)),
                    "label": tags[offset] if training else None,
                }
            )
    return rows, spans, tags


def spans_from_tags(spans, tags):
    predicted = []
    index = 0
    while index < len(tags):
        tag = tags[index]
        if tag == "OUT":
            index += 1
            continue
        if tag == "MULTI":
            end = index
            while end + 1 < len(tags) and tags[end + 1] == "MULTI":
                end += 1
            predicted.append((index, end + 1, "MULTI"))
            index = end + 1
        else:
            predicted.append((index, index + 1, tag))
            index += 1
    return predicted


def gold_spans(spans, annotations):
    gold = []
    for annotation in annotations:
        for start, end in annotation["spans"]:
            if start == end:
                index = next(
                    (i for i, (_, s, _) in enumerate(spans) if s >= start),
                    len(spans) - 1,
                )
                if index >= 0:
                    gold.append((index, index, "INSERT"))
                continue
            covered = [i for i, (_, s, e) in enumerate(spans) if s < end and e > start]
            if covered:
                gold.append((covered[0], covered[-1] + 1, "SPAN"))
            else:
                index = next(
                    (i for i, (_, s, _) in enumerate(spans) if s >= start),
                    len(spans) - 1,
                )
                if index >= 0:
                    gold.append((index, index, "INSERT"))
    return gold


def as_32bit(matrix):
    matrix = matrix.tocsr()
    matrix.indices = matrix.indices.astype(np.int32)
    matrix.indptr = matrix.indptr.astype(np.int32)
    return matrix


def main():
    train_documents, development_documents = read_splits()
    rows = []
    for document in train_documents:
        document_rows, _, _ = rows_for(document, training=True)
        rows.extend(document_rows)
        if len(rows) >= MAX_TRAIN_TOKENS:
            break
    rows = rows[:MAX_TRAIN_TOKENS]
    vectorizer = DictVectorizer(sparse=True)
    x_train = as_32bit(vectorizer.fit_transform([row["features"] for row in rows]))
    y_train = np.asarray([row["label"] for row in rows])
    model = SGDClassifier(
        loss="log_loss",
        class_weight="balanced",
        max_iter=30,
        tol=1e-4,
        random_state=0,
    )
    model.fit(x_train, y_train)

    counts = {"TP": 0, "FP": 0, "FN": 0, "TN": 0}
    operations = {}
    span_hits = {"predicted": 0, "matched": 0, "gold": 0, "goldMatched": 0}
    confidences = []
    outcomes = []
    documents = 0
    for document in development_documents:
        spans = tokenize(document["text"])
        words = [text for text, _, _ in spans]
        document_rows = [
            {
                "features": features(words, offset, len(spans)),
                "index": offset,
            }
            for start, end in split_sentences(spans)
            for offset in range(start, end)
        ]
        x = vectorizer.transform([row["features"] for row in document_rows])
        predicted_tags = model.predict(x)
        probabilities = model.predict_proba(x)
        confidence = probabilities.max(axis=1)
        gold_tags = span_tags(spans, document["annotations"])
        for row, tag, gold, score in zip(
            document_rows, predicted_tags, gold_tags, confidence
        ):
            predicted_error = tag != "OUT"
            gold_error = gold != "OUT"
            counts[
                "TP"
                if predicted_error and gold_error
                else "FP"
                if predicted_error
                else "FN"
                if gold_error
                else "TN"
            ] += 1
            if predicted_error:
                operations[tag] = operations.get(tag, 0) + 1
            confidences.append(float(score))
            outcomes.append((float(score), predicted_error, gold_error))
        predicted = spans_from_tags(spans, predicted_tags)
        gold = gold_spans(spans, document["annotations"])
        span_hits["predicted"] += len(predicted)
        span_hits["gold"] += len(gold)

        def overlaps(left, right):
            if left[0] == left[1]:
                return right[0] <= left[0] <= right[1]
            if right[0] == right[1]:
                return left[0] <= right[0] <= left[1]
            return left[0] < right[1] and left[1] > right[0]

        span_hits["matched"] += sum(
            1 for span in predicted if any(overlaps(span, g) for g in gold)
        )
        span_hits["goldMatched"] += sum(
            1 for span in gold if any(overlaps(span, p) for p in predicted)
        )
        documents += 1

    total = counts["TP"] + counts["FP"] + counts["FN"] + counts["TN"]
    positives = counts["TP"] + counts["FN"]
    negatives = counts["FP"] + counts["TN"]
    order = np.argsort([-entry[0] for entry in outcomes])
    selective = {}
    for coverage in (0.25, 0.5, 0.75, 1.0):
        keep = int(len(order) * coverage)
        selected = [outcomes[i] for i in order[:keep]]
        flagged = [entry for entry in selected if entry[1]]
        correct = [entry for entry in flagged if entry[2]]
        selective[f"coverage{int(coverage * 100)}"] = {
            "tokens": len(selected),
            "flagged": len(flagged),
            "correct": len(correct),
            "precision": len(correct) / len(flagged) if flagged else None,
            "recall": len(correct) / positives if positives else None,
        }
    report = {
        "format": "linguorithm-realec-edit-tagger-v1",
        "generatedAt": datetime.now(UTC).isoformat(),
        "validation": "document-disjoint: trained on the v2 train split, evaluated on the v2 development split",
        "trainDocuments": len(train_documents),
        "trainTokens": len(rows),
        "developmentDocuments": documents,
        "tagVocabulary": sorted(set(y_train.tolist())),
        "tagPolicy": "OUT is KEEP. INSERT is a zero-width annotation. REPLACE covers one token. MULTI covers a contiguous multi-token annotation run.",
        "counts": counts,
        "tokens": total,
        "precision": counts["TP"] / (counts["TP"] + counts["FP"])
        if counts["TP"] + counts["FP"]
        else None,
        "recall": counts["TP"] / positives if positives else None,
        "falsePositiveRate": counts["FP"] / negatives if negatives else None,
        "totalErrorRate": (counts["FP"] + counts["FN"]) / total if total else None,
        "operations": operations,
        "spanLevel": {
            "predictedSpans": span_hits["predicted"],
            "matchedSpans": span_hits["matched"],
            "precision": span_hits["matched"] / span_hits["predicted"]
            if span_hits["predicted"]
            else None,
            "goldSpans": span_hits["gold"],
            "matchedGoldSpans": span_hits["goldMatched"],
            "recall": span_hits["goldMatched"] / span_hits["gold"]
            if span_hits["gold"]
            else None,
            "note": "A span matches when its token range overlaps a gold span of any type; exact boundaries are not required.",
        },
        "selective": selective,
        "correctionValidity": "Not measurable: REALEC supplies error spans and types, never reference corrections.",
        "splitDiscipline": "The sealed v2 test split was not opened.",
    }
    OUTPUT.write_text(json.dumps(report, indent=4) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
