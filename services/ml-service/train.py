"""Train and export the LOF artifact used by the ML service."""

import json
from pathlib import Path

import joblib

from evaluate import SAMPLE_INTERVALS, SEED, calibrate, development_splits, feature_matrix, fit_lof, summarize
from features import FEATURE_SCHEMA_VERSION

VERSION = "synthetic-lof-v1"


def train(output: Path = Path("artifacts/model.joblib")):
    training, validation = development_splits()
    _, training_features = feature_matrix(training)
    windows, validation_features = feature_matrix(validation)
    model = fit_lof(training_features)
    scores = -model.decision_function(validation_features)
    threshold = calibrate(windows, validation.episodes, scores)

    output.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump({"model": model, "version": VERSION, "schema": FEATURE_SCHEMA_VERSION,
                 "threshold": threshold}, output)
    report = {
        "model_version": VERSION,
        "schema": FEATURE_SCHEMA_VERSION,
        "threshold": threshold,
        "source": "fixed-seed synthetic telemetry",
        "seed": SEED,
        "sample_intervals_seconds": SAMPLE_INTERVALS,
        "train_windows": len(training_features),
        "validation": summarize(windows, validation.episodes, scores, threshold),
    }
    output.with_suffix(".json").write_text(json.dumps(report, indent=2, allow_nan=False))
    return report

if __name__ == "__main__":
    print(json.dumps(train(), indent=2))
