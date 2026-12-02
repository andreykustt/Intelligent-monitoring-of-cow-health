"""Isolation Forest reference models for offline comparison."""

import numpy as np
from sklearn.ensemble import IsolationForest
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

BASELINE_VERSION = "synthetic-iforest-v1"


def isolation_forest():
    return make_pipeline(StandardScaler(), IsolationForest(
        n_estimators=150, contamination=0.03, random_state=42, n_jobs=1))


def fit_baseline():
    rng = np.random.default_rng(42)
    mean = np.array([38.6, 0.2, 0, 65, 0.4, 0, 0.5, 0.003, 0])
    scale = np.array([0.2, 0.04, 0.002, 2, 0.08, 0.01, 0.03, 0.0007, 0.0001])
    x = rng.normal(mean, scale, size=(2000, 9))
    x[:, [1, 4, 7]] = np.abs(x[:, [1, 4, 7]])
    return isolation_forest().fit(x[:1600])
