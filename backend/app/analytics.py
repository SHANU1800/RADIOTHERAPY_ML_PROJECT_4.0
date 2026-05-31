"""
Higher-level analytics computed from an `/analyze` response.

These helpers are intentionally pure-Python (operating on the JSON-like
structures returned by `analyze_sessions`) so they can also be reused from
diagnostic scripts without re-parsing the .dat files.
"""
from __future__ import annotations

import math
from typing import Any, Dict, Iterable, List, Optional, Tuple

import numpy as np

from .constants import DEFAULT_SAFETY_THRESHOLD


def _finite(values: Iterable[Any]) -> List[float]:
    out: List[float] = []
    for v in values:
        try:
            f = float(v)
            if math.isfinite(f):
                out.append(f)
        except (TypeError, ValueError):
            continue
    return out


def estimate_respiratory_bpm_from_trace(
    times: List[float],
    volumes: List[float],
    balloon_status: List[int],
    use_only_free_breathing: bool = True,
    hold_status: int = 4,
) -> Optional[float]:
    """
    True respiratory BPM via FFT of the volume trace.

    Differences from the UI "hold-gap cadence" metric:
      - Operates on the breathing waveform itself, not the inter-hold gap
      - By default ignores samples while `balloon_status == hold_status`
      - Returns BPM in [4, 60] (anything outside is treated as spurious)
    """
    t = np.asarray(times, dtype=np.float64).reshape(-1)
    v = np.asarray(volumes, dtype=np.float64).reshape(-1)
    s = np.asarray(balloon_status, dtype=np.int32).reshape(-1) if balloon_status else None
    if t.size < 16 or t.size != v.size:
        return None

    if use_only_free_breathing and s is not None and s.size == t.size:
        mask = s != int(hold_status)
        t = t[mask]
        v = v[mask]
        if t.size < 16:
            return None

    order = np.argsort(t)
    t = t[order]
    v = v[order]

    diffs = np.diff(t)
    positive = diffs[diffs > 0]
    if positive.size == 0:
        return None
    dt = float(np.median(positive))
    if not math.isfinite(dt) or dt <= 0:
        return None

    target_t = np.arange(float(t[0]), float(t[-1]), dt, dtype=np.float64)
    if target_t.size < 16:
        return None
    v_uniform = np.interp(target_t, t, v)
    v_centered = v_uniform - float(v_uniform.mean())

    spec = np.fft.rfft(v_centered)
    mag = np.abs(spec)
    if mag.size < 2:
        return None
    freqs = np.fft.rfftfreq(v_centered.size, d=dt)

    bpm_min, bpm_max = 4.0, 60.0
    band_mask = (freqs * 60.0 >= bpm_min) & (freqs * 60.0 <= bpm_max)
    if not np.any(band_mask):
        return None

    band_mag = mag[band_mask]
    band_freqs = freqs[band_mask]
    if band_mag.size == 0:
        return None
    idx = int(np.argmax(band_mag))
    bpm = float(band_freqs[idx] * 60.0)
    if not math.isfinite(bpm):
        return None
    return bpm


def compute_session_analytics(session: Dict[str, Any]) -> Dict[str, Any]:
    """
    Per-session derived metrics that aren't already in the response.

    Includes:
      - True respiratory BPM (FFT-based, free-breathing only)
      - Hold-gap cadence BPM (for comparison with the UI metric)
      - Held-volume coefficient of variation
      - Hold duration percentiles
    """
    charts = session.get("charts") or {}
    plateaus = session.get("plateaus") or []

    held_volumes = _finite([p.get("held_volume_mean") for p in plateaus])
    durations = _finite([
        (p.get("t_end") or 0.0) - (p.get("t_start") or 0.0) for p in plateaus
    ])
    gaps: List[float] = []
    for i in range(len(plateaus) - 1):
        a = plateaus[i].get("t_end")
        b = plateaus[i + 1].get("t_start")
        if isinstance(a, (int, float)) and isinstance(b, (int, float)):
            gaps.append(float(b) - float(a))

    bpm_resp = estimate_respiratory_bpm_from_trace(
        times=charts.get("times") or [],
        volumes=charts.get("volumes") or [],
        balloon_status=charts.get("balloon_status") or [],
    )

    bpm_hold_gap: List[float] = []
    for g in gaps:
        if g and g > 0:
            bpm_hold_gap.append(60.0 / g)

    def _pct(arr: List[float], p: float) -> Optional[float]:
        return float(np.percentile(arr, p)) if arr else None

    return {
        "respiratory_bpm_fft": bpm_resp,
        "hold_gap_cadence_bpm_mean": float(np.mean(bpm_hold_gap)) if bpm_hold_gap else None,
        "hold_gap_cadence_bpm_median": float(np.median(bpm_hold_gap)) if bpm_hold_gap else None,
        "held_volume_cv_percent": (
            float((np.std(held_volumes, ddof=1) / np.mean(held_volumes)) * 100.0)
            if len(held_volumes) > 1 and np.mean(held_volumes) != 0
            else None
        ),
        "hold_duration_p25": _pct(durations, 25),
        "hold_duration_p50": _pct(durations, 50),
        "hold_duration_p75": _pct(durations, 75),
        "n_plateaus": len(plateaus),
        "n_gaps": len(gaps),
    }


def compute_patient_calibration(
    patient: Dict[str, Any],
    safety_threshold: float = DEFAULT_SAFETY_THRESHOLD,
) -> Dict[str, Any]:
    """
    Builds a reliability-diagram payload from a patient's TX pairs.

    Splits predicted probability of success into 10 equal-width bins and
    reports the empirical fraction of actually-safe holds inside each bin.
    Also returns the Brier score and an "expected calibration error".
    """
    tx_sessions = (patient.get("sessions") or {}).get("tx") or []
    rows: List[Tuple[float, bool, Optional[float]]] = []
    for s in tx_sessions:
        for pair in s.get("pairs_one_ahead") or []:
            act = pair.get("actual_success")
            prob = pair.get("prob_success")
            err = pair.get("predicted_error_pct")
            if act is None or prob is None:
                continue
            rows.append((float(prob), bool(act), float(err) if isinstance(err, (int, float)) else None))

    if not rows:
        return {
            "n": 0,
            "bins": [],
            "brier_score": None,
            "expected_calibration_error": None,
            "safety_threshold_pct": float(safety_threshold) * 100.0,
        }

    n_bins = 10
    edges = np.linspace(0.0, 1.0, n_bins + 1)
    bins_out: List[Dict[str, Any]] = []
    n_total = len(rows)
    ece = 0.0
    for i in range(n_bins):
        lo, hi = float(edges[i]), float(edges[i + 1])
        in_bin = [(p, a) for (p, a, _e) in rows if (p >= lo and (p < hi or (i == n_bins - 1 and p <= hi)))]
        if not in_bin:
            bins_out.append({
                "bin_low": lo, "bin_high": hi, "n": 0,
                "mean_predicted_prob": None, "empirical_success_rate": None,
            })
            continue
        ps = [p for (p, _a) in in_bin]
        accs = [1.0 if a else 0.0 for (_p, a) in in_bin]
        mean_p = float(np.mean(ps))
        mean_a = float(np.mean(accs))
        bins_out.append({
            "bin_low": lo,
            "bin_high": hi,
            "n": len(in_bin),
            "mean_predicted_prob": mean_p,
            "empirical_success_rate": mean_a,
        })
        ece += (len(in_bin) / n_total) * abs(mean_p - mean_a)

    brier = float(np.mean([(p - (1.0 if a else 0.0)) ** 2 for (p, a, _e) in rows]))

    return {
        "n": n_total,
        "bins": bins_out,
        "brier_score": brier,
        "expected_calibration_error": float(ece),
        "safety_threshold_pct": float(safety_threshold) * 100.0,
    }
