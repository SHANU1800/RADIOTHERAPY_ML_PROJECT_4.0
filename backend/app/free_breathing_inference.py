from __future__ import annotations

import pickle
from dataclasses import dataclass
from typing import Any, Optional

import numpy as np

from .constants import HOLD_STATUS
from .free_breathing_features import FEATURE_NAMES, compute_window_features


@dataclass(frozen=True)
class FreeBreathingModelConfig:
    window_sec: float = 10.0
    feature_names: tuple = FEATURE_NAMES


class FreeBreathingPredictor:
    """
    Predicts the *next* free-breathing window's volume mean and std from
    the *last* free-breathing window's features. Uses a quantile-regression
    model trio (q10, q50, q90) when available so we can surface a confidence
    interval to the UI; falls back to point estimate otherwise.
    """

    def __init__(
        self,
        model_q50: Any,
        cfg: FreeBreathingModelConfig,
        model_path: str | None = None,
        model_q10: Any | None = None,
        model_q90: Any | None = None,
        feature_names: tuple | None = None,
    ) -> None:
        self.model_q50 = model_q50
        self.model_q10 = model_q10
        self.model_q90 = model_q90
        self.cfg = cfg
        self.model_path = model_path
        self.feature_names = tuple(feature_names) if feature_names else cfg.feature_names

    @staticmethod
    def _extract_free(
        times: list[float],
        volumes: list[float],
        balloon_status: list[int],
    ) -> tuple[np.ndarray, np.ndarray]:
        t = np.asarray(times, dtype=np.float64)
        v = np.asarray(volumes, dtype=np.float64)
        s = np.asarray(balloon_status, dtype=np.int32)
        if t.size == 0 or t.size != v.size or t.size != s.size:
            raise ValueError("times/volumes/balloon_status must be non-empty and same length")
        mask = s != HOLD_STATUS
        t = t[mask]
        v = v[mask]
        if t.size < 3:
            raise ValueError("Need at least 3 free-breathing samples (status != hold)")
        order = np.argsort(t)
        return t[order], v[order]

    def _featurize(self, t: np.ndarray, v: np.ndarray) -> np.ndarray:
        # Use the last `window_sec` of data so the inference distribution
        # matches the training distribution (training uses fixed windows).
        if t.size > 0:
            t_end = float(t[-1])
            t_start = t_end - float(self.cfg.window_sec)
            mask = t >= t_start
            if int(mask.sum()) >= 3:
                t = t[mask]
                v = v[mask]
        feats = compute_window_features(t, v, window_sec=float(self.cfg.window_sec))
        return feats.reshape(1, -1)

    def predict_next_window(
        self,
        times: list[float],
        volumes: list[float],
        balloon_status: list[int],
    ) -> dict:
        """
        Returns a dict with:
            predicted_next_window_mean_volume: float
            predicted_next_window_std_volume:  float
            predicted_mean_p10:                float|None
            predicted_mean_p90:                float|None
            window_sec:                        float
            input_n_samples:                   int
        """
        t, v = self._extract_free(times, volumes, balloon_status)
        x = self._featurize(t, v)
        pred = np.asarray(self.model_q50.predict(x)).reshape(-1)
        mean_next = float(pred[0])
        std_next = float(pred[1]) if pred.size >= 2 else 0.0
        std_next = max(0.0, std_next)

        p10 = None
        p90 = None
        if self.model_q10 is not None and self.model_q90 is not None:
            try:
                lo = np.asarray(self.model_q10.predict(x)).reshape(-1)
                hi = np.asarray(self.model_q90.predict(x)).reshape(-1)
                p10 = float(lo[0])
                p90 = float(hi[0])
            except Exception:
                p10 = None
                p90 = None

        return {
            "predicted_next_window_mean_volume": mean_next,
            "predicted_next_window_std_volume": std_next,
            "predicted_mean_p10": p10,
            "predicted_mean_p90": p90,
            "window_sec": float(self.cfg.window_sec),
            "input_n_samples": int(t.size),
        }


def load_free_breathing_predictor(model_path: str) -> FreeBreathingPredictor:
    with open(model_path, "rb") as f:
        payload = pickle.load(f)

    model_q50: Optional[Any] = payload.get("model_q50") or payload.get("model")
    model_q10: Optional[Any] = payload.get("model_q10")
    model_q90: Optional[Any] = payload.get("model_q90")
    if model_q50 is None:
        raise RuntimeError("Invalid free-breathing model file: missing 'model' / 'model_q50'")

    cfg = FreeBreathingModelConfig(
        window_sec=float(payload.get("window_sec", 10.0)),
        feature_names=tuple(payload.get("feature_names", FEATURE_NAMES)),
    )
    return FreeBreathingPredictor(
        model_q50=model_q50,
        model_q10=model_q10,
        model_q90=model_q90,
        cfg=cfg,
        model_path=model_path,
        feature_names=tuple(payload.get("feature_names", FEATURE_NAMES)),
    )
