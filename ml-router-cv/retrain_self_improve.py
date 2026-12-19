#!/usr/bin/env python3
"""
LOT AI — Automated Closed-Loop Self-Improvement Retrainer for ONNX Router & Hero Gate.

Reads PII-scrubbed user feedback events from `learning_events.jsonl`, merges confirmed
or corrected routing labels with the curated baseline dataset, runs leak-free 5-fold
StratifiedGroupKFold validation, and ONLY promotes new `.onnx` models into
`backend-rust/models/` if:
  1. coding_false_positives == 0 (hard product invariant)
  2. head_a_mean_macro_f1 >= previous baseline
  3. head_b_ece <= previous baseline + 0.02
"""

import json
import os
from pathlib import Path
import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import f1_score, precision_score, recall_score
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline

from train_router_cv import DATASET, compute_ece, export_onnx_models

VALID_INTENTS = {"CODING", "ACADEMIC_TEXT", "PLACE", "PERSON", "LIVE_RESEARCH", "DAILY_CHAT"}


def load_feedback_rows(log_path: Path):
    rows = []
    if not log_path.exists():
        return rows
    for line in log_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            evt = json.loads(line)
        except json.JSONDecodeError:
            continue
        prompt = (evt.get("prompt") or "").strip()
        if not prompt:
            continue
        label = evt.get("corrected_intent") or (evt.get("predicted_intent") if evt.get("signal") == "up" else None)
        if label not in VALID_INTENTS:
            continue
        hero = 1 if label in ("PLACE", "PERSON") else 0
        group = evt.get("session_group") or "u_feedback"
        rows.append((prompt, label, hero, group))
    return rows


def main():
    base_dir = Path(__file__).resolve().parent
    log_path = Path(os.environ.get("LEARNING_LOG_PATH", str(base_dir / "learning_events.jsonl")))
    report_path = base_dir / "cv_report.json"

    prev_report = {}
    if report_path.exists():
        try:
            prev_report = json.loads(report_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            prev_report = {}

    extra_rows = load_feedback_rows(log_path)
    combined = list(DATASET) + extra_rows

    texts = np.array([r[0] for r in combined])
    intents = np.array([r[1] for r in combined])
    hero_labels = np.array([r[2] for r in combined])
    groups = np.array([r[3] for r in combined])

    sgkf = StratifiedGroupKFold(n_splits=5)
    hero_oof_probs = np.zeros(len(combined))
    hero_oof_preds = np.zeros(len(combined), dtype=int)
    intent_f1_scores = []

    for tr_idx, va_idx in sgkf.split(texts, hero_labels, groups):
        assert set(groups[tr_idx]).isdisjoint(set(groups[va_idx])), "Data leakage detected!"

        intent_pipe = Pipeline([
            ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
            ("clf", LogisticRegression(max_iter=1000, C=2.0)),
        ])
        intent_pipe.fit(texts[tr_idx], intents[tr_idx])
        va_pred = intent_pipe.predict(texts[va_idx])
        intent_f1_scores.append(f1_score(intents[va_idx], va_pred, average="macro", zero_division=0))

        hero_pipe = Pipeline([
            ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
            ("clf", CalibratedClassifierCV(LogisticRegression(max_iter=1000, C=3.0), cv=3, method="sigmoid")),
        ])
        hero_pipe.fit(texts[tr_idx], hero_labels[tr_idx])
        probs = hero_pipe.predict_proba(texts[va_idx])[:, 1]
        hero_oof_probs[va_idx] = probs
        hero_oof_preds[va_idx] = (probs >= 0.60).astype(int)

    new_f1 = round(float(np.mean(intent_f1_scores)), 4)
    new_prec = round(float(precision_score(hero_labels, hero_oof_preds, zero_division=0)), 4)
    new_rec = round(float(recall_score(hero_labels, hero_oof_preds, zero_division=0)), 4)
    new_ece = round(float(compute_ece(hero_labels, hero_oof_probs)), 4)
    coding_fp = int(np.sum(hero_oof_preds[intents == "CODING"] == 1))

    prev_f1 = float(prev_report.get("head_a_mean_macro_f1", 0.0))
    prev_ece = float(prev_report.get("head_b_ece", 1.0))

    should_promote = (coding_fp == 0) and (new_f1 >= prev_f1) and (new_ece <= prev_ece + 0.02)
    promoted = export_onnx_models(texts, intents, hero_labels) if should_promote else False

    result = {
        "feedback_samples_merged": len(extra_rows),
        "total_samples": len(combined),
        "head_a_mean_macro_f1": new_f1,
        "head_b_hero_gate_precision": new_prec,
        "head_b_hero_gate_recall": new_rec,
        "head_b_ece": new_ece,
        "coding_false_positives": coding_fp,
        "promoted_to_onnx": promoted,
    }
    print(json.dumps(result, indent=2))
    if promoted:
        report_path.write_text(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
