"""Train a category-specific article/determiner detector on REALEC train documents.

The corpus annotates roughly 1,550 article-family spans in train but production
rules detect only a handful. This experiment asks whether a compact logistic
model over frozen syntax features can recover them at usable precision. It is
development only: the fixed test split is never opened, and the model is not
integrated unless it adds true positives without new false positives.
"""

import json
import sys
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "training"))
from predicted_syntax import PredictedSyntaxFeatures
from train_realec_context import MODEL_DIR, read_data, split_sentences, tokenize

ARTICLE_TYPES = {"Art_choice", "Articles", "Art_form", "Det_choice", "Determiners"}
HOLDOUT_MODULUS = 7


def label_tokens(spans, annotations):
    labels = np.zeros(len(spans), dtype=np.uint8)
    for annotation in annotations:
        if annotation["type"] not in ARTICLE_TYPES:
            continue
        for start, end in annotation["spans"]:
            if start == end:
                index = next((i for i, (_, s, _) in enumerate(spans) if s >= start), -1)
                if index >= 0:
                    labels[index] = 1
                continue
            for index, (_, token_start, token_end) in enumerate(spans):
                if token_start < end and token_end > start:
                    labels[index] = 1
    return labels


POS_GROUPS = {
    "noun": {"NOUN", "PROPN"},
    "adj": {"ADJ"},
    "verb": {"VERB", "AUX"},
    "adp": {"ADP"},
    "punct": {"PUNCT"},
    "pron": {"PRON"},
    "det": {"DET"},
}
REL_GROUPS = {
    "det": {"det"},
    "nsubj": {"nsubj", "nsubj:pass"},
    "obj": {"obj", "iobj"},
    "amod": {"amod"},
    "nmod": {"nmod", "obl"},
    "case": {"case"},
    "conj": {"conj"},
}


def group(one_of, value, default):
    for name, members in one_of.items():
        if value in members:
            return name
    return default


def features(tokens, tags, heads, relations, index, predictor):
    token = tokens[index]
    lower = token.lower()
    head = heads[index]
    relation = relations[index]
    next_token = tokens[index + 1] if index + 1 < len(tokens) else ""
    next_tag = tags[index + 1] if index + 1 < len(tags) else ""
    prev_tag = tags[index - 1] if index else ""
    forms = predictor.lexicon["forms"].get(lower, [])
    numbers = {entry.get("number") for entry in forms if entry.get("number")}
    next_forms = predictor.lexicon["forms"].get(next_token.lower(), [])
    next_numbers = {entry.get("number") for entry in next_forms if entry.get("number")}
    vector = [
        1.0,
        float(lower in {"a", "an", "the"}),
        float(lower == "a"),
        float(lower == "an"),
        float(lower == "the"),
        float(tags[index] == "DET"),
        1.0 if numbers == {"singular"} else -1.0 if numbers == {"plural"} else 0.0,
        1.0
        if next_numbers == {"singular"}
        else -1.0
        if next_numbers == {"plural"}
        else 0.0,
        float(next_tag in POS_GROUPS["noun"]),
        float(next_tag in POS_GROUPS["adj"]),
        float(next_tag in POS_GROUPS["verb"]),
        float(next_tag in POS_GROUPS["punct"]),
        float(next_tag in POS_GROUPS["adp"]),
        float(prev_tag in POS_GROUPS["verb"]),
        float(prev_tag in POS_GROUPS["adp"]),
        float(prev_tag in POS_GROUPS["noun"]),
        float(prev_tag in POS_GROUPS["punct"]),
        float(relation in REL_GROUPS["det"]),
        float(relation in REL_GROUPS["nsubj"]),
        float(relation in REL_GROUPS["obj"]),
        float(relation in REL_GROUPS["amod"]),
        float(relation in REL_GROUPS["nmod"]),
        float(relation in REL_GROUPS["case"]),
        float(relation in REL_GROUPS["conj"]),
        float(
            0 <= head < len(heads)
            and heads[head] >= 0
            and relations[head] in REL_GROUPS["nsubj"]
        ),
        float(0 <= head < len(heads) and relations[head] in REL_GROUPS["obj"]),
        float(0 <= head < len(heads) and relations[head] in REL_GROUPS["nmod"]),
        0.0
        if head < 0 or head == index
        else float(np.clip((head - index) / 8.0, -1, 1)),
        min(len(token), 16) / 16.0,
        min(len(next_token), 16) / 16.0,
        float(next_token[:1].isupper()),
        float(index > 0 and tokens[index - 1].lower() == "of"),
        index / max(1, len(tokens)),
        float(index == 0),
        float(next_tag in POS_GROUPS["pron"]),
    ]
    return vector


def collect(documents, predictor):
    rows, labels, names = [], [], []
    for document in documents:
        spans = tokenize(document["text"])
        if not spans:
            continue
        gold = label_tokens(spans, document["annotations"])
        for start, end in split_sentences(spans):
            chunk = spans[start:end]
            tokens = [span[0] for span in chunk]
            if not tokens or not all(token.isascii() for token in tokens):
                continue
            predictor.cache.clear()
            result = predictor.extract(tokens, strict=False)
            if result is None or predictor.last_syntax is None:
                continue
            tags, heads, relations = predictor.last_syntax
            for local in range(len(tokens)):
                rows.append(features(tokens, tags, heads, relations, local, predictor))
                labels.append(int(gold[start + local]))
                names.append((document["id"], start + local))
    return np.asarray(rows, dtype=np.float32), np.asarray(labels), names


def metrics(scores, labels, threshold):
    predicted = scores >= threshold
    gold = labels.astype(bool)
    tp = int((predicted & gold).sum())
    fp = int((predicted & ~gold).sum())
    fn = int((~predicted & gold).sum())
    tn = int((~predicted & ~gold).sum())
    return {
        "TP": tp,
        "FP": fp,
        "FN": fn,
        "TN": tn,
        "precision": tp / (tp + fp) if tp + fp else 0.0,
        "recall": tp / (tp + fn) if tp + fn else 0.0,
        "falsePositiveRate": fp / (fp + tn) if fp + tn else 0.0,
        "threshold": float(threshold),
    }


def main():
    documents = read_data()
    predictor = PredictedSyntaxFeatures(MODEL_DIR)
    train_docs = [d for d in documents if d["split"] == "train"]
    dev_docs = [d for d in documents if d["split"] == "development"]
    x_train_all, y_train_all, names_train = collect(train_docs, predictor)
    x_dev, y_dev, _ = collect(dev_docs, predictor)
    print(
        json.dumps(
            {
                "trainRows": len(y_train_all),
                "trainPositive": int(y_train_all.sum()),
                "devRows": len(y_dev),
                "devPositive": int(y_dev.sum()),
            }
        ),
        flush=True,
    )
    holdout = np.asarray(
        [
            int(document.split("_")[-1]) % HOLDOUT_MODULUS == 0
            if document.split("_")[-1].isdigit()
            else False
            for document, _ in names_train
        ]
    )
    if not holdout.any() or holdout.all():
        raise SystemExit("Document holdout is empty; check the document identifiers.")
    model = LogisticRegression(class_weight="balanced", max_iter=2000, C=0.5)
    model.fit(x_train_all[~holdout], y_train_all[~holdout])
    holdout_scores = model.predict_proba(x_train_all[holdout])[:, 1]
    holdout_labels = y_train_all[holdout]
    thresholds = np.unique(np.quantile(holdout_scores, np.linspace(0, 1, 500)))
    candidates = [metrics(holdout_scores, holdout_labels, float(t)) for t in thresholds]
    under = [m for m in candidates if m["falsePositiveRate"] < 0.0105]
    best_net = max(under, key=lambda m: (m["TP"] - m["FP"], m["precision"]))
    precise = [m for m in candidates if m["precision"] >= 0.5]
    best_precision = max(precise, key=lambda m: m["recall"]) if precise else None
    dev_scores = model.predict_proba(x_dev)[:, 1]
    result = {
        "holdout": {"bestNet": best_net, "bestPrecision": best_precision},
        "development": {
            "bestNet": metrics(dev_scores, y_dev, best_net["threshold"]),
            "bestPrecision": metrics(dev_scores, y_dev, best_precision["threshold"])
            if best_precision
            else None,
        },
        "coefficients": {
            "intercept": float(model.intercept_[0]),
            "weights": [float(value) for value in model.coef_[0]],
        },
    }
    print(json.dumps(result, indent=2))
    (ROOT / ".cache/datasets/realec/article-model.json").write_text(
        json.dumps(result, indent=2)
    )


if __name__ == "__main__":
    main()
