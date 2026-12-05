from datetime import datetime, timedelta
from pathlib import Path
import math
import os
import joblib
from fastapi import FastAPI
from pydantic import BaseModel, ConfigDict, field_validator, model_validator

app = FastAPI(title="Cow Health anomaly demo")
artifact = joblib.load(Path(__file__).parent / os.environ.get("MODEL_ARTIFACT", "artifacts/model.joblib"))
feature_count = artifact["model"].n_features_in_

class PredictionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    cow_id: str
    window_start: datetime
    window_end: datetime
    features: list[float] | None
    feature_schema_version: int

    @field_validator("features")
    @classmethod
    def finite_features(cls, value):
        if value is not None and not all(math.isfinite(x) for x in value):
            raise ValueError("Expected finite features or null")
        return value

    @model_validator(mode="after")
    def valid_window(self):
        if self.window_start.tzinfo is None or self.window_end.tzinfo is None:
            raise ValueError("Timezone required")
        if self.window_end - self.window_start != timedelta(hours=1):
            raise ValueError("Expected one-hour window")
        if (self.features is not None and self.feature_schema_version == artifact["schema"]
                and len(self.features) != feature_count):
            raise ValueError(f"Expected {feature_count} features for this schema")
        return self

@app.get("/health/ready")
def ready():
    return {"ready": True, "model_version": artifact["version"]}

@app.post("/predict")
def predict(req: PredictionRequest):
    if req.features is None or req.feature_schema_version != artifact["schema"]:
        return {"status": "insufficient_data", "anomaly_score": None, "model_version": artifact["version"]}
    # Keep the API score centered on zero for each model's own decision threshold.
    raw_score = float(-artifact["model"].decision_function([req.features])[0])
    score = raw_score - artifact.get("threshold", 0.0)
    return {"status": "anomaly" if score > 0 else "no_anomaly",
            "anomaly_score": score, "model_version": artifact["version"]}
