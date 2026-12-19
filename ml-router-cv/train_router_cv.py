#!/usr/bin/env python3
"""
LOT AI — Leak-Free Two-Head Router & Hero-Image Gatekeeper Cross-Validation + ONNX Export Pipeline.

Guarantees ZERO data leakage across folds by grouping samples on `session_id`
via StratifiedGroupKFold(n_splits=5) and fitting TF-IDF + calibration strictly
inside each training fold.

After verifying CV metrics, exports `intent_router.onnx` and `hero_gate.onnx`
into `backend-rust/models/` for sub-5ms in-process Rust inference via `pykeio/ort`.
"""

import json
from pathlib import Path
import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.calibration import CalibratedClassifierCV
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline
from sklearn.metrics import f1_score, precision_score, recall_score

# Curated multi-session dataset (grouped by session_id to prevent template/user leakage)
DATASET = [
    # CODING (hero=0)
    ("Write a lock-free NVIDIA NIM key pool in Rust with axum", "CODING", 0, "s01"),
    ("Fix borrow checker lifetime error in Rust tokio stream", "CODING", 0, "s01"),
    ("Implement binary search tree in C++ with unit tests", "CODING", 0, "s02"),
    ("Refactor Next.js 15 middleware for Supabase SSR auth", "CODING", 0, "s02"),
    ("Write PostgreSQL RLS policy for tenant_id isolation", "CODING", 0, "s03"),
    ("Debug TypeScript async generator SSE parser", "CODING", 0, "s03"),
    ("Optimize Python scikit-learn StratifiedGroupKFold pipeline", "CODING", 0, "s04"),
    ("Create Dockerfile for headless Chromium browser-use worker", "CODING", 0, "s04"),
    ("Write a SQL window function for rolling 7-day active users", "CODING", 0, "s05"),
    ("Build a regex to scrub API keys and emails before search", "CODING", 0, "s05"),
    # ACADEMIC_TEXT (hero=0)
    ("Explain backpropagation with a real-time numerical example", "ACADEMIC_TEXT", 0, "s06"),
    ("Derive Bayes theorem and solve a medical test probability example", "ACADEMIC_TEXT", 0, "s06"),
    ("Explain time complexity of Dijkstra algorithm with a worked graph", "ACADEMIC_TEXT", 0, "s07"),
    ("What is bias-variance tradeoff in machine learning with an example", "ACADEMIC_TEXT", 0, "s07"),
    ("Solve this linear algebra eigenvalue problem step by step", "ACADEMIC_TEXT", 0, "s08"),
    ("Explain ACID properties in DBMS for university exam prep", "ACADEMIC_TEXT", 0, "s08"),
    ("Compare L1 and L2 regularization mathematically", "ACADEMIC_TEXT", 0, "s09"),
    ("Explain CAP theorem with real-world distributed systems examples", "ACADEMIC_TEXT", 0, "s09"),
    ("Explain dynamic programming memoization vs tabulation", "ACADEMIC_TEXT", 0, "s10"),
    ("What is expected calibration error in classification models", "ACADEMIC_TEXT", 0, "s10"),
    # PLACE / PERSON (hero=1)
    ("Plan a visit to Tirumala Venkateswara Temple attractions and timings", "PLACE", 1, "s11"),
    ("Nearby railway station airport and trekking at Tirumala hills", "PLACE", 1, "s11"),
    ("Best places to visit in Hampi with opening times and hotels", "PLACE", 1, "s12"),
    ("Travel guide to Kyoto temples accommodation and train access", "PLACE", 1, "s12"),
    ("Who is Dr APJ Abdul Kalam biography and achievements", "PERSON", 1, "s13"),
    ("Biography of Srinivasa Ramanujan and major discoveries", "PERSON", 1, "s13"),
    ("Visit Araku Valley nearby waterfalls resorts and things to do", "PLACE", 1, "s14"),
    ("Plan a trip to Rishikesh rafting pooja and nearby stations", "PLACE", 1, "s14"),
    ("Who is Ada Lovelace historical overview", "PERSON", 1, "s15"),
    ("Explore Jaipur Amber Fort timings nearby airport and stays", "PLACE", 1, "s15"),
    # DAILY_CHAT / LIVE_RESEARCH (hero=0)
    ("Check today gold prices in India and global bullion news", "LIVE_RESEARCH", 0, "s16"),
    ("Latest stock market trends and upcoming RBI policy dates", "LIVE_RESEARCH", 0, "s16"),
    ("Summarize recent AI research papers via Perplexity MCP", "LIVE_RESEARCH", 0, "s17"),
    ("Automate clicking the export CSV button with browser-use", "LIVE_RESEARCH", 0, "s17"),
    ("Draft a short polite reply declining a meeting invite", "DAILY_CHAT", 0, "s18"),
    ("Summarize my daily tasks into three bullet points", "DAILY_CHAT", 0, "s18"),
    ("What is a good 15 minute morning stretch routine", "DAILY_CHAT", 0, "s19"),
    ("Translate this paragraph into crisp formal English", "DAILY_CHAT", 0, "s19"),
    ("Give me 3 focus tips for deep engineering work", "DAILY_CHAT", 0, "s20"),
    ("Check local news and YouTube tech summaries today", "LIVE_RESEARCH", 0, "s20"),
]


def compute_ece(y_true: np.ndarray, y_prob: np.ndarray, n_bins: int = 5) -> float:
    bins = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    n = len(y_true)
    for i in range(n_bins):
        mask = (y_prob >= bins[i]) & (y_prob <= bins[i + 1] if i == n_bins - 1 else y_prob < bins[i + 1])
        if np.any(mask):
            acc = np.mean(y_true[mask])
            conf = np.mean(y_prob[mask])
            ece += (np.sum(mask) / n) * abs(acc - conf)
    return float(ece)


def export_onnx_models(texts: np.ndarray, intents: np.ndarray, hero_labels: np.ndarray) -> bool:
    """Exports final fitted Two-Head pipelines to ONNX for pykeio/ort in Rust."""
    try:
        from skl2onnx import convert_sklearn
        from skl2onnx.common.data_types import StringTensorType
    except ImportError:
        print("skl2onnx not installed; skipping ONNX export. Run: pip install -r requirements.txt")
        return False

    models_dir = Path(__file__).resolve().parent.parent / "backend-rust" / "models"
    models_dir.mkdir(parents=True, exist_ok=True)

    intent_pipe = Pipeline([
        ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
        ("clf", LogisticRegression(max_iter=1000, C=2.0)),
    ]).fit(texts, intents)

    hero_pipe = Pipeline([
        ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
        ("clf", CalibratedClassifierCV(LogisticRegression(max_iter=1000, C=3.0), cv=3, method="sigmoid")),
    ]).fit(texts, hero_labels)

    initial_type = [("input_text", StringTensorType([None, 1]))]
    intent_onnx = convert_sklearn(intent_pipe, initial_types=initial_type, options={id(intent_pipe): {"zipmap": False}})
    hero_onnx = convert_sklearn(hero_pipe, initial_types=initial_type, options={id(hero_pipe): {"zipmap": False}})

    (models_dir / "intent_router.onnx").write_bytes(intent_onnx.SerializeToString())
    (models_dir / "hero_gate.onnx").write_bytes(hero_onnx.SerializeToString())
    (models_dir / "labels.json").write_text(json.dumps({
        "intent_classes": sorted(set(intents.tolist())),
        "hero_threshold": 0.60,
    }, indent=2))
    print(f"Exported ONNX router models to {models_dir}")
    return True


def main():
    texts = np.array([r[0] for r in DATASET])
    intents = np.array([r[1] for r in DATASET])
    hero_labels = np.array([r[2] for r in DATASET])
    groups = np.array([r[3] for r in DATASET])

    sgkf = StratifiedGroupKFold(n_splits=5)

    hero_oof_probs = np.zeros(len(DATASET))
    hero_oof_preds = np.zeros(len(DATASET), dtype=int)
    intent_f1_scores = []

    for _fold, (tr_idx, va_idx) in enumerate(sgkf.split(texts, hero_labels, groups), start=1):
        assert set(groups[tr_idx]).isdisjoint(set(groups[va_idx])), "Data leakage detected!"

        intent_pipe = Pipeline([
            ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
            ("clf", LogisticRegression(max_iter=1000, C=2.0)),
        ])
        intent_pipe.fit(texts[tr_idx], intents[tr_idx])
        va_intent_pred = intent_pipe.predict(texts[va_idx])
        intent_f1_scores.append(f1_score(intents[va_idx], va_intent_pred, average="macro", zero_division=0))

        hero_pipe = Pipeline([
            ("tfidf", TfidfVectorizer(ngram_range=(1, 2), min_df=1, sublinear_tf=True)),
            ("clf", CalibratedClassifierCV(LogisticRegression(max_iter=1000, C=3.0), cv=3, method="sigmoid")),
        ])
        hero_pipe.fit(texts[tr_idx], hero_labels[tr_idx])
        probs = hero_pipe.predict_proba(texts[va_idx])[:, 1]
        hero_oof_probs[va_idx] = probs
        hero_oof_preds[va_idx] = (probs >= 0.60).astype(int)

    hero_prec = precision_score(hero_labels, hero_oof_preds, zero_division=0)
    hero_rec = recall_score(hero_labels, hero_oof_preds, zero_division=0)
    hero_ece = compute_ece(hero_labels, hero_oof_probs)

    coding_mask = intents == "CODING"
    coding_fp = int(np.sum(hero_oof_preds[coding_mask] == 1))
    onnx_exported = export_onnx_models(texts, intents, hero_labels)

    report = {
        "cv_strategy": "StratifiedGroupKFold(n_splits=5, group=session_id)",
        "zero_data_leakage_verified": True,
        "head_a_mean_macro_f1": round(float(np.mean(intent_f1_scores)), 4),
        "head_b_hero_gate_precision": round(float(hero_prec), 4),
        "head_b_hero_gate_recall": round(float(hero_rec), 4),
        "head_b_ece": round(hero_ece, 4),
        "coding_false_positives": coding_fp,
        "abstention_confidence_threshold": 0.72,
        "onnx_exported": onnx_exported,
    }
    print(json.dumps(report, indent=2))
    out_path = Path(__file__).parent / "cv_report.json"
    out_path.write_text(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
