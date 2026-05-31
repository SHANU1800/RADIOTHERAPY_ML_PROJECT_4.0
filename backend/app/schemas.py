from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, Field


class PredictRequest(BaseModel):
    times: List[float] = Field(..., description="Time values for the context window (gap between holds).")
    volumes: List[float] = Field(..., description="Volume (liters) sampled over the same time window.")
    balloon_status: List[int] = Field(..., description="Balloon Valve Status over the same time window.")


class PredictResponse(BaseModel):
    predicted_deviation_percent: float
    predicted_success: bool
    prob_success: Optional[float] = None
    success_threshold: Optional[float] = Field(
        default=None,
        description="Decision threshold (fraction) used to compute predicted_success.",
    )
    context_duration_sec: Optional[float] = Field(
        default=None,
        description="Wall-clock duration of the context window the model saw.",
    )


class FreeBreathingPredictResponse(BaseModel):
    predicted_next_window_mean_volume: float
    predicted_next_window_std_volume: float
    predicted_mean_p10: Optional[float] = None
    predicted_mean_p90: Optional[float] = None
    window_sec: float
    input_n_samples: Optional[int] = None


class HealthResponse(BaseModel):
    status: str = "ok"
    model_loaded: bool = False
    seq_len: Optional[int] = None
    model_arch: Optional[str] = None
    success_threshold: Optional[float] = None
    calibration_temperature: Optional[float] = None
    n_aux_features: Optional[int] = None
    free_breathing_model_loaded: bool = False
    free_breathing_window_sec: Optional[float] = None
    model_error: Optional[str] = None
    free_breathing_model_error: Optional[str] = None
