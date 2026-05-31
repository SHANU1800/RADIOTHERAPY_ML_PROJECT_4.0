import logging
import os
from typing import Any

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from .analytics import compute_patient_calibration, compute_session_analytics
from .analyze import analyze_sessions
from .constants import DEFAULT_SAFETY_THRESHOLD
from .free_breathing_inference import load_free_breathing_predictor
from .inference import load_predictor
from .schemas import (
    FreeBreathingPredictResponse,
    HealthResponse,
    PredictRequest,
    PredictResponse,
)


app = FastAPI(title="RDT Breath-Hold Predictor")

MODEL_PATH = os.environ.get("RDT_MODEL_PATH", os.path.join("backend", "models", "model.pt"))
CFG_PATH = os.environ.get("RDT_MODEL_CFG_PATH", os.path.join("backend", "models", "config.json"))
FREE_BREATHING_MODEL_PATH = os.environ.get(
    "RDT_FREE_BREATHING_MODEL_PATH",
    os.path.join("backend", "models", "free_breathing_model.pkl"),
)

_predictor = None
_model_loaded = False
_model_error: str | None = None
_free_breathing_predictor = None
_free_breathing_model_loaded = False
_free_breathing_model_error: str | None = None
_last_analysis: dict[str, Any] | None = None
logger = logging.getLogger(__name__)

origins = [
    "http://localhost:7575",
    "http://127.0.0.1:7575",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
def _load_model() -> None:
    global _predictor, _model_loaded, _model_error
    global _free_breathing_predictor, _free_breathing_model_loaded, _free_breathing_model_error
    try:
        _predictor = load_predictor(MODEL_PATH, CFG_PATH, device=os.environ.get("RDT_DEVICE", "cpu"))
        _model_loaded = True
        _model_error = None
    except Exception as exc:
        _predictor = None
        _model_loaded = False
        _model_error = f"{type(exc).__name__}: {exc}"
        logger.exception(
            "Failed to load predictor from model_path=%s cfg_path=%s", MODEL_PATH, CFG_PATH
        )

    try:
        _free_breathing_predictor = load_free_breathing_predictor(FREE_BREATHING_MODEL_PATH)
        _free_breathing_model_loaded = True
        _free_breathing_model_error = None
    except Exception as exc:
        _free_breathing_predictor = None
        _free_breathing_model_loaded = False
        _free_breathing_model_error = f"{type(exc).__name__}: {exc}"
        logger.warning(
            "Free-breathing predictor unavailable (%s: %s). "
            "Run `python -m backend.training.train_free_breathing` to build it.",
            type(exc).__name__,
            exc,
        )


@app.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    if _model_loaded and _predictor is not None:
        return HealthResponse(
            status="ok",
            model_loaded=True,
            seq_len=_predictor.cfg.seq_len,
            model_arch=_predictor.cfg.model_arch,
            success_threshold=_predictor.cfg.success_threshold,
            calibration_temperature=_predictor.cfg.calibration_temperature,
            n_aux_features=_predictor.cfg.n_aux_features,
            free_breathing_model_loaded=_free_breathing_model_loaded,
            free_breathing_window_sec=(
                float(_free_breathing_predictor.cfg.window_sec)
                if _free_breathing_predictor is not None
                else None
            ),
            free_breathing_model_error=_free_breathing_model_error,
        )
    return HealthResponse(
        status="degraded",
        model_loaded=False,
        free_breathing_model_loaded=_free_breathing_model_loaded,
        free_breathing_model_error=_free_breathing_model_error,
        model_error=_model_error,
    )


@app.post("/predict", response_model=PredictResponse)
def predict(req: PredictRequest) -> PredictResponse:
    if not _model_loaded or _predictor is None:
        raise HTTPException(status_code=503, detail="Model not loaded")
    try:
        predicted_dev_percent, predicted_success, prob_success = (
            _predictor.predict_from_context_detailed(
                req.times, req.volumes, req.balloon_status
            )
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    ctx_duration = None
    if req.times:
        try:
            ctx_duration = float(max(req.times) - min(req.times))
        except Exception:
            ctx_duration = None

    return PredictResponse(
        predicted_deviation_percent=predicted_dev_percent,
        predicted_success=predicted_success,
        prob_success=prob_success,
        success_threshold=float(_predictor.cfg.success_threshold),
        context_duration_sec=ctx_duration,
    )


@app.post("/predict/free-breathing", response_model=FreeBreathingPredictResponse)
def predict_free_breathing(req: PredictRequest) -> FreeBreathingPredictResponse:
    if not _free_breathing_model_loaded or _free_breathing_predictor is None:
        raise HTTPException(status_code=503, detail="Free-breathing model not loaded")
    try:
        result = _free_breathing_predictor.predict_next_window(
            req.times,
            req.volumes,
            req.balloon_status,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return FreeBreathingPredictResponse(
        predicted_next_window_mean_volume=float(result["predicted_next_window_mean_volume"]),
        predicted_next_window_std_volume=float(result["predicted_next_window_std_volume"]),
        predicted_mean_p10=(
            float(result["predicted_mean_p10"])
            if result.get("predicted_mean_p10") is not None
            else None
        ),
        predicted_mean_p90=(
            float(result["predicted_mean_p90"])
            if result.get("predicted_mean_p90") is not None
            else None
        ),
        window_sec=float(result["window_sec"]),
        input_n_samples=int(result.get("input_n_samples", 0)) or None,
    )


def _summary(values: list[float]) -> dict[str, float | int] | None:
    vals = [float(v) for v in values if isinstance(v, (int, float))]
    if not vals:
        return None
    vals_sorted = sorted(vals)
    n = len(vals_sorted)
    mean = sum(vals_sorted) / n
    if n > 1:
        var = sum((v - mean) ** 2 for v in vals_sorted) / (n - 1)
        std = var ** 0.5
    else:
        std = 0.0
    mid = n // 2
    median = vals_sorted[mid] if n % 2 == 1 else (vals_sorted[mid - 1] + vals_sorted[mid]) / 2
    return {
        "n": n,
        "mean": mean,
        "std": std,
        "median": median,
        "min": vals_sorted[0],
        "max": vals_sorted[-1],
    }


def _resolve_session(patient_id: str, session_type: str, session_index: int) -> tuple[dict, dict]:
    if _last_analysis is None:
        raise HTTPException(status_code=404, detail="No analyzed sessions cached. Run /analyze first.")

    patients = _last_analysis.get("patients", {})
    if patient_id not in patients:
        raise HTTPException(status_code=404, detail=f"Patient '{patient_id}' not found")

    st = session_type.lower()
    if st not in {"ct", "tx"}:
        raise HTTPException(status_code=400, detail="session_type must be 'ct' or 'tx'")

    sessions = patients[patient_id].get("sessions", {}).get(st, [])
    if session_index < 0 or session_index >= len(sessions):
        raise HTTPException(status_code=404, detail=f"Session index {session_index} out of range")

    return patients[patient_id], sessions[session_index]


@app.get("/stats/{patient_id}/{session_type}/{session_index}")
def session_stats(patient_id: str, session_type: str, session_index: int) -> dict[str, Any]:
    _patient, session = _resolve_session(patient_id, session_type, session_index)
    plateaus = session.get("plateaus", [])

    held_volumes: list[float] = []
    durations: list[float] = []
    for p in plateaus:
        hv = p.get("held_volume_mean")
        t0 = p.get("t_start")
        t1 = p.get("t_end")
        if isinstance(hv, (int, float)):
            held_volumes.append(float(hv))
        if isinstance(t0, (int, float)) and isinstance(t1, (int, float)):
            durations.append(float(t1) - float(t0))

    gaps: list[float] = []
    for i in range(len(plateaus) - 1):
        a_end = plateaus[i].get("t_end")
        b_start = plateaus[i + 1].get("t_start")
        if isinstance(a_end, (int, float)) and isinstance(b_start, (int, float)):
            gaps.append(float(b_start) - float(a_end))

    return {
        "patient_id": patient_id,
        "session_type": session_type.lower(),
        "session_index": session_index,
        "filename": session.get("filename"),
        "held_volume": _summary(held_volumes),
        "duration": _summary(durations),
        "gap": _summary(gaps),
    }


@app.get("/analytics/session/{patient_id}/{session_type}/{session_index}")
def session_analytics(patient_id: str, session_type: str, session_index: int) -> dict[str, Any]:
    """
    Derived analytics on a single session:
      - true respiratory BPM via FFT (free-breathing only)
      - hold-gap cadence BPM for comparison
      - held volume coefficient of variation
      - hold duration percentiles
    """
    _patient, session = _resolve_session(patient_id, session_type, session_index)
    payload = compute_session_analytics(session)
    payload.update({
        "patient_id": patient_id,
        "session_type": session_type.lower(),
        "session_index": session_index,
        "filename": session.get("filename"),
    })
    return payload


@app.get("/analytics/calibration/{patient_id}")
def patient_calibration(patient_id: str) -> dict[str, Any]:
    """
    Reliability-diagram data + Brier score + ECE for a patient's TX pairs.
    Useful for the Patient Explorer / Comparative views.
    """
    if _last_analysis is None:
        raise HTTPException(status_code=404, detail="No analyzed sessions cached. Run /analyze first.")
    patients = _last_analysis.get("patients", {})
    if patient_id not in patients:
        raise HTTPException(status_code=404, detail=f"Patient '{patient_id}' not found")

    threshold = (
        float(_predictor.cfg.success_threshold)
        if _predictor is not None
        else float(DEFAULT_SAFETY_THRESHOLD)
    )
    payload = compute_patient_calibration(patients[patient_id], safety_threshold=threshold)
    payload["patient_id"] = patient_id
    return payload


@app.post("/analyze")
async def analyze_dat_files(files: list[UploadFile] = File(...)) -> dict:
    """
    Upload multiple `.dat` files and get patient-wise analysis:
    - breath-hold plateau segmentation (Balloon Valve Status == 4)
    - CT baseline V computed from CT files (with duration filter)
    - one-ahead actual deviation for each consecutive plateau in tx files
    - optional predicted deviation + probability if the model is loaded
    """
    payload: list[tuple[str, str]] = []
    for uf in files:
        raw = await uf.read()
        text = raw.decode("utf-8", errors="ignore")
        payload.append((uf.filename or "uploaded.dat", text))

    global _last_analysis
    _last_analysis = analyze_sessions(payload, predictor=_predictor)
    return _last_analysis
