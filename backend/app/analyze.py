from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from .constants import (
    DEFAULT_SAFETY_THRESHOLD,
    HOLD_STATUS,
    MIN_CT_BASELINE_HOLD_DURATION_SEC,
)
from .dat_parser import HoldPlateau, extract_gap_context_features, parse_dat_text, segment_holds
from .inference import Predictor


def classify_filename_lower(fname_lower: str) -> Optional[str]:
    """
    Returns:
      - 'ct' for CT baseline sessions
      - 'tx' for treatment sessions
      - None otherwise
    """
    is_tx = ("tx" in fname_lower) or ("trt" in fname_lower)
    is_sbrt = "sbrt" in fname_lower
    is_ct = ("ct" in fname_lower) and (not is_tx) and (not is_sbrt)
    if is_ct:
        return "ct"
    if is_tx:
        return "tx"
    return None


def downsample_1d(arr: np.ndarray, max_points: int = 600) -> Tuple[np.ndarray, np.ndarray]:
    """
    Returns (indices, sampled_values) such that sampled_values length <= max_points.
    """
    n = int(arr.shape[0])
    if n <= max_points:
        idx = np.arange(n, dtype=np.int32)
        return idx, arr
    step = max(1, n // max_points)
    idx = np.arange(0, n, step, dtype=np.int32)
    if idx[-1] != n - 1:
        idx = np.concatenate([idx, np.asarray([n - 1], dtype=np.int32)], axis=0)
    return idx, arr[idx]


def plateau_to_dict(h: HoldPlateau) -> Dict[str, Any]:
    return {
        "start_idx": h.start_idx,
        "end_idx": h.end_idx,
        "t_start": h.t_start,
        "t_end": h.t_end,
        "held_volume_mean": h.held_volume,
        "n_samples": h.n_samples,
    }


def compute_ct_baseline_V(
    plateaus: List[HoldPlateau],
    min_duration_sec: float = MIN_CT_BASELINE_HOLD_DURATION_SEC,
) -> Optional[float]:
    """
    CT baseline volume V is the mean held volume over CT plateaus, restricted
    to plateaus whose duration is >= `min_duration_sec`. Short status==4
    segments are typically gating glitches rather than real holds.

    If no plateau passes the duration filter, fall back to the mean over all
    plateaus so the caller still gets a usable baseline (with a `degraded`
    flag the caller can inspect via the second tuple element).
    """
    long_vals = [
        h.held_volume
        for h in plateaus
        if (not np.isnan(h.held_volume)) and ((h.t_end - h.t_start) >= min_duration_sec)
    ]
    if long_vals:
        return float(np.mean(long_vals))

    fallback_vals = [h.held_volume for h in plateaus if not np.isnan(h.held_volume)]
    if not fallback_vals:
        return None
    return float(np.mean(fallback_vals))


def compute_ct_baseline_V_with_meta(
    plateaus: List[HoldPlateau],
    min_duration_sec: float = MIN_CT_BASELINE_HOLD_DURATION_SEC,
) -> Tuple[Optional[float], Dict[str, Any]]:
    """
    Returns baseline V plus diagnostic metadata describing how it was computed.
    The metadata can be exposed to the UI so users understand whether the
    filter applied or whether the fallback path was used.
    """
    valid = [h for h in plateaus if not np.isnan(h.held_volume)]
    long = [h for h in valid if (h.t_end - h.t_start) >= min_duration_sec]
    used = long if long else valid
    if not used:
        return None, {
            "n_plateaus_total": len(plateaus),
            "n_plateaus_valid": len(valid),
            "n_plateaus_used": 0,
            "min_duration_filter_sec": float(min_duration_sec),
            "fallback_used": False,
        }
    V = float(np.mean([h.held_volume for h in used]))
    return V, {
        "n_plateaus_total": len(plateaus),
        "n_plateaus_valid": len(valid),
        "n_plateaus_used": len(used),
        "min_duration_filter_sec": float(min_duration_sec),
        "fallback_used": not bool(long),
    }


def extract_context_arrays(
    times: np.ndarray,
    volumes: np.ndarray,
    statuses: np.ndarray,
    hold_i: HoldPlateau,
    hold_next: HoldPlateau,
) -> Optional[Tuple[np.ndarray, np.ndarray, np.ndarray]]:
    context_start = hold_i.end_idx + 1
    context_end = hold_next.start_idx - 1
    if context_end < context_start:
        return None
    t_ctx = times[context_start : context_end + 1]
    v_ctx = volumes[context_start : context_end + 1]
    s_ctx = statuses[context_start : context_end + 1]
    if t_ctx.size < 2:
        return None
    return t_ctx, v_ctx, s_ctx


def analyze_sessions(
    files: List[Tuple[str, str]],
    predictor: Optional[Predictor] = None,
) -> Dict[str, Any]:
    """
    Args:
      files: list of (filename, file_text_content)
      predictor: optional loaded predictor for deviation regression
    """
    # First pass: parse each file and store by patient_id + session type
    parsed: List[Dict[str, Any]] = []
    for filename, text in files:
        fname_lower = filename.lower()
        cls = classify_filename_lower(fname_lower)
        if cls is None:
            continue
        pid, times, vols, sts = parse_dat_text(text)
        if pid is None:
            continue
        if times.size == 0:
            continue

        parsed.append(
            {
                "filename": filename,
                "file_type": cls,
                "pid": str(pid),
                "times": times,
                "vols": vols,
                "sts": sts,
            }
        )

    # Collect CT plateaus per patient to compute V
    patient_ct_plateaus: Dict[str, List[HoldPlateau]] = {}
    for p in parsed:
        if p["file_type"] != "ct":
            continue
        plateaus = segment_holds(p["times"], p["vols"], p["sts"], hold_status=HOLD_STATUS)
        if not plateaus:
            continue
        patient_ct_plateaus.setdefault(p["pid"], []).extend(plateaus)

    patient_V: Dict[str, Optional[float]] = {}
    patient_V_meta: Dict[str, Dict[str, Any]] = {}
    for pid, pls in patient_ct_plateaus.items():
        V, meta = compute_ct_baseline_V_with_meta(pls)
        patient_V[pid] = V
        patient_V_meta[pid] = meta

    # Build response per patient
    patients: Dict[str, Any] = {}

    for p in parsed:
        pid = p["pid"]
        V = patient_V.get(pid)

        times = p["times"]
        vols = p["vols"]
        sts = p["sts"]

        # Prepare time-series for charts (downsample)
        t_idx, t_s = downsample_1d(times, max_points=700)
        v_s = vols[t_idx]
        s_s = sts[t_idx]

        plateaus = segment_holds(times, vols, sts, hold_status=HOLD_STATUS)
        plateaus_sorted = sorted(plateaus, key=lambda h: h.t_start)

        session_block = {
            "filename": p["filename"],
            "plateaus": [plateau_to_dict(h) for h in plateaus_sorted],
            "charts": {
                "times": [float(x) for x in t_s.tolist()],
                "volumes": [float(x) for x in v_s.tolist()],
                "balloon_status": [int(x) for x in s_s.tolist()],
            },
        }

        if pid not in patients:
            patients[pid] = {
                "medical_id": pid,
                "baseline_V": V,
                "baseline_meta": patient_V_meta.get(pid),
                "sessions": {"ct": [], "tx": []},
                "summary": {
                    "n_ct_sessions": 0,
                    "n_tx_sessions": 0,
                    "n_pairs": 0,
                    "n_actual_success": 0,
                    "mean_actual_error": None,
                    "median_actual_error": None,
                    "mean_predicted_error": None,
                    "median_predicted_error": None,
                    "mean_abs_prediction_error": None,
                    "prediction_bias": None,
                    "unsafe_predicted_operation_rate": None,
                    "n_predicted_pairs": 0,
                },
            }

        if p["file_type"] == "ct":
            patients[pid]["sessions"]["ct"].append(session_block)
            patients[pid]["summary"]["n_ct_sessions"] += 1
        elif p["file_type"] == "tx":
            pairs: List[Dict[str, Any]] = []
            errors: List[float] = []
            pred_errors: List[float] = []
            abs_pred_errors: List[float] = []
            pred_minus_actual: List[float] = []
            unsafe_flags: List[bool] = []
            n_predicted = 0

            if V is not None and V != 0 and len(plateaus_sorted) >= 2:
                denom = abs(V)
                for j in range(len(plateaus_sorted) - 1):
                    h_i = plateaus_sorted[j]
                    h_next = plateaus_sorted[j + 1]
                    if np.isnan(h_next.held_volume):
                        continue

                    actual_err_frac = abs(float(h_next.held_volume) - float(V)) / denom
                    actual_err_pct = actual_err_frac * 100.0
                    actual_success = actual_err_frac <= DEFAULT_SAFETY_THRESHOLD

                    predicted_err_pct: Optional[float] = None
                    predicted_success: Optional[bool] = None
                    prob_success: Optional[float] = None
                    context_t_start: Optional[float] = None
                    context_t_end: Optional[float] = None
                    gap_duration_sec: Optional[float] = None

                    ctx = extract_context_arrays(times, vols, sts, h_i, h_next)
                    if ctx is not None:
                        t_ctx, v_ctx, s_ctx = ctx
                        context_t_start = float(t_ctx[0])
                        context_t_end = float(t_ctx[-1])
                        gap_duration_sec = context_t_end - context_t_start

                        if predictor is not None:
                            try:
                                predicted_err_pct, predicted_success, prob_success = (
                                    predictor.predict_from_context_detailed(
                                        times=t_ctx.astype(float).tolist(),
                                        volumes=v_ctx.astype(float).tolist(),
                                        balloon_status=s_ctx.astype(int).tolist(),
                                    )
                                )
                            except Exception:
                                predicted_err_pct = None
                                predicted_success = None
                                prob_success = None

                    if predicted_err_pct is not None:
                        pred_frac = float(predicted_err_pct) / 100.0
                        pred_errors.append(pred_frac)
                        abs_pred_errors.append(abs(pred_frac - actual_err_frac))
                        pred_minus_actual.append(pred_frac - actual_err_frac)
                        unsafe_flags.append(bool(predicted_success and (not actual_success)))
                        n_predicted += 1

                    pairs.append(
                        {
                            "hold_i_index": j,
                            "hold_next_index": j + 1,
                            "hold_next_t_start": h_next.t_start,
                            "hold_next_held_volume_mean": h_next.held_volume,
                            "actual_error_pct": actual_err_pct,
                            "actual_success": actual_success,
                            "predicted_error_pct": predicted_err_pct,
                            "predicted_success": predicted_success,
                            "prob_success": prob_success,
                            "context_t_start": context_t_start,
                            "context_t_end": context_t_end,
                            "gap_duration_sec": gap_duration_sec,
                        }
                    )
                    errors.append(actual_err_frac)

            session_block["pairs_one_ahead"] = pairs
            patients[pid]["sessions"]["tx"].append(session_block)
            patients[pid]["summary"]["n_tx_sessions"] += 1
            patients[pid]["summary"]["n_pairs"] += len(pairs)
            patients[pid]["summary"]["n_actual_success"] += int(
                sum(1 for pr in pairs if pr["actual_success"])
            )
            patients[pid]["summary"]["n_predicted_pairs"] += int(n_predicted)
            if errors:
                patients[pid]["summary"]["mean_actual_error"] = float(np.mean(errors)) * 100.0
                patients[pid]["summary"]["median_actual_error"] = float(np.median(errors)) * 100.0
            if pred_errors:
                patients[pid]["summary"]["mean_predicted_error"] = float(np.mean(pred_errors)) * 100.0
                patients[pid]["summary"]["median_predicted_error"] = float(np.median(pred_errors)) * 100.0
            if abs_pred_errors:
                patients[pid]["summary"]["mean_abs_prediction_error"] = float(np.mean(abs_pred_errors)) * 100.0
            if pred_minus_actual:
                patients[pid]["summary"]["prediction_bias"] = float(np.mean(pred_minus_actual)) * 100.0
            if unsafe_flags:
                patients[pid]["summary"]["unsafe_predicted_operation_rate"] = float(np.mean(unsafe_flags))

    return {"patients": patients}

