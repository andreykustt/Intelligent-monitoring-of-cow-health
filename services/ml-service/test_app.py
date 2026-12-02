import numpy as np
import pytest
from fastapi.testclient import TestClient
from app import app, artifact
from evaluate import SIMULATOR_BASE, SIMULATOR_NOISE, START_MINUTE
from features import METRICS, minute_means, window_features

client = TestClient(app)
BASE = {"cow_id": "COW-001", "window_start": "2026-11-11T10:00:00Z",
        "window_end": "2026-11-11T11:00:00Z", "feature_schema_version": 1,
        "features": [38.6, .2, 0, 65, .4, 0, .5, .003, 0]}

def normal_features(interval):
    rng = np.random.default_rng(108)
    values = rng.normal(SIMULATOR_BASE, SIMULATOR_BASE * SIMULATOR_NOISE,
                        size=(60, 60 // interval, len(METRICS)))
    readings = (((START_MINUTE + minute) * 60 + sample * interval, metric, float(value))
                for minute, rows in enumerate(values) for sample, row in enumerate(rows)
                for metric, value in zip(METRICS, row))
    return window_features(minute_means(readings), START_MINUTE + 60)


@pytest.mark.parametrize("interval", [5, 60])
def test_deterministic(interval):
    request = BASE | {"features": normal_features(interval)}
    a = client.post("/predict", json=request)
    assert a.status_code == 200
    assert a.json() == client.post("/predict", json=request).json()
    assert a.json()["status"] == "no_anomaly"
    assert a.json()["anomaly_score"] <= 0
    assert a.json()["model_version"] == "synthetic-lof-v1"


def test_ready_reports_lof():
    assert artifact["model"][-1].novelty is True
    assert client.get("/health/ready").json() == {"ready": True, "model_version": "synthetic-lof-v1"}

def test_missing_and_version():
    for change in ({"features": None}, {"feature_schema_version": 2}):
        r = client.post("/predict", json=BASE | change)
        assert r.json()["status"] == "insufficient_data"
        assert r.json()["anomaly_score"] is None

def test_validation():
    for change in ({"features": [1]}, {"window_end": "2026-11-11T09:00:00Z"}, {"cow_id": None}):
        assert client.post("/predict", json=BASE | change).status_code == 422

def test_anomaly():
    features = [41, 1, .1, 120, 4, 1, .1, .01, .01]
    r = client.post("/predict", json=BASE | {"features": features})
    assert r.json()["status"] == "anomaly"
    raw_score = -artifact["model"].decision_function([features])[0]
    assert r.json()["anomaly_score"] == pytest.approx(raw_score - artifact["threshold"])
