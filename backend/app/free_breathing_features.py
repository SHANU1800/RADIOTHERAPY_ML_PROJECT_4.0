from __future__ import annotations

from dataclasses import dataclass
from typing import List, Tuple

import numpy as np


FEATURE_NAMES: Tuple[str, ...] = (
    "mean",
    "std",
    "amp",
    "slope",
    "median",
    "iqr",
    "skewness",
    "kurtosis",
    "zero_crossing_rate",
    "energy",
    "dominant_freq_hz",
    "spectral_entropy",
    "acf_lag1",
    "n_samples",
    "window_sec",
)


@dataclass(frozen=True)
class WindowStats:
    start: float
    end: float
    features: np.ndarray  # shape (len(FEATURE_NAMES),)


def _safe_std(arr: np.ndarray) -> float:
    if arr.size < 2:
        return 0.0
    return float(np.std(arr, ddof=1))


def _compute_fft(values: np.ndarray, dt: float) -> Tuple[float, float]:
    """Returns (dominant_freq_hz, normalized_spectral_entropy in [0, 1])."""
    n = values.size
    if n < 8 or not np.isfinite(dt) or dt <= 0:
        return 0.0, 0.0
    centered = values - float(values.mean())
    spec = np.fft.rfft(centered)
    mag = np.abs(spec)
    if mag.size < 2:
        return 0.0, 0.0
    # Drop the DC bin
    mag = mag[1:]
    freqs = np.fft.rfftfreq(n, d=dt)[1:]
    if mag.size == 0:
        return 0.0, 0.0

    idx_max = int(np.argmax(mag))
    dom_hz = float(freqs[idx_max]) if mag.size else 0.0

    power = mag ** 2
    total = float(power.sum())
    if total <= 0:
        return dom_hz, 0.0
    p = power / total
    p = p[p > 0]
    if p.size <= 1:
        return dom_hz, 0.0
    entropy = float(-(p * np.log(p)).sum()) / float(np.log(p.size))
    return dom_hz, max(0.0, min(1.0, entropy))


def _acf_lag1(values: np.ndarray) -> float:
    n = values.size
    if n < 4:
        return 0.0
    centered = values - float(values.mean())
    var = float((centered ** 2).mean())
    if var <= 0:
        return 0.0
    return float((centered[:-1] * centered[1:]).mean() / var)


def _zero_crossing_rate(values: np.ndarray) -> float:
    if values.size < 2:
        return 0.0
    centered = values - float(values.mean())
    signs = np.sign(centered)
    crossings = int(np.sum(signs[:-1] * signs[1:] < 0))
    return float(crossings / (values.size - 1))


def compute_window_features(
    times: np.ndarray,
    values: np.ndarray,
    window_sec: float,
) -> np.ndarray:
    """
    Compute the feature vector for a single window. Returns a 1D np.ndarray
    aligned with `FEATURE_NAMES`. Empty / unusable inputs return zeros.

    `times` and `values` must be the samples *inside* the window. The window
    length is passed in `window_sec` (used as a feature so the model can
    distinguish e.g. partial-end windows from full windows).
    """
    t = np.asarray(times, dtype=np.float64).reshape(-1)
    v = np.asarray(values, dtype=np.float64).reshape(-1)
    if t.size != v.size or t.size < 2:
        return np.zeros(len(FEATURE_NAMES), dtype=np.float32)

    mean = float(v.mean())
    std = _safe_std(v)
    amp = float(v.max() - v.min())
    median = float(np.median(v))
    q75, q25 = float(np.quantile(v, 0.75)), float(np.quantile(v, 0.25))
    iqr = q75 - q25

    tt = t - float(t[0])
    den = float((tt * tt).sum())
    slope = float((tt * (v - mean)).sum() / den) if den > 0 else 0.0

    # Higher moments
    if std > 1e-12 and v.size >= 3:
        z = (v - mean) / std
        skew = float((z ** 3).mean())
        kurt = float((z ** 4).mean()) - 3.0
    else:
        skew = 0.0
        kurt = 0.0

    diffs = np.diff(t)
    dt = float(np.median(diffs[diffs > 0])) if np.any(diffs > 0) else 0.0

    dom_hz, spec_entropy = _compute_fft(v, dt)
    acf1 = _acf_lag1(v)
    zcr = _zero_crossing_rate(v)
    energy = float(((v - mean) ** 2).mean())

    feats = np.asarray(
        [
            mean,
            std,
            amp,
            slope,
            median,
            iqr,
            skew,
            kurt,
            zcr,
            energy,
            dom_hz,
            spec_entropy,
            acf1,
            float(v.size),
            float(window_sec),
        ],
        dtype=np.float32,
    )
    feats = np.nan_to_num(feats, nan=0.0, posinf=0.0, neginf=0.0)
    return feats


def slide_windows(
    times: np.ndarray,
    values: np.ndarray,
    window_sec: float,
    stride_sec: float | None = None,
) -> List[WindowStats]:
    """
    Slide windows of length `window_sec` over `times`/`values`. If
    `stride_sec` is None it defaults to `window_sec` (non-overlapping).
    Skips windows with fewer than 3 valid samples.
    """
    if times.size < 3 or window_sec <= 0:
        return []
    if stride_sec is None or stride_sec <= 0:
        stride_sec = float(window_sec)

    t0 = float(times[0])
    tN = float(times[-1])
    if tN <= t0:
        return []

    out: List[WindowStats] = []
    w_start = t0
    while w_start <= tN:
        w_end = w_start + window_sec
        mask = (times >= w_start) & (times < w_end)
        if int(mask.sum()) >= 3:
            feats = compute_window_features(times[mask], values[mask], window_sec=window_sec)
            out.append(WindowStats(start=float(w_start), end=float(w_end), features=feats))
        w_start = w_start + stride_sec

    return out
