from __future__ import annotations

import json
import math
from dataclasses import dataclass
from typing import Optional

import numpy as np
import torch
from torch import nn

from .constants import DEFAULT_SAFETY_THRESHOLD, DEFAULT_SEQ_LEN, STATUS_SCALE_DIV
from .model import BreathHoldPredictor


@dataclass(frozen=True)
class ModelConfig:
    seq_len: int = DEFAULT_SEQ_LEN
    in_channels: int = 2
    n_aux_features: int = 1
    volume_mean: float = 0.0
    volume_std: float = 1.0
    success_threshold: float = DEFAULT_SAFETY_THRESHOLD
    calibration_temperature: float = 1.0
    device: str = "cpu"
    model_arch: str = "BreathHoldPredictor.v2"


def _log_duration_feature(duration_sec: float) -> float:
    """Equivalent of training/dataset.py::log_duration_feature."""
    return float(math.log1p(max(float(duration_sec), 0.0)))


class Predictor:
    def __init__(self, model: nn.Module, cfg: ModelConfig, model_path: str | None = None) -> None:
        self.model = model
        self.cfg = cfg
        self.model.eval()
        self.model.to(cfg.device)
        self.model_path = model_path

    @torch.inference_mode()
    def predict_from_context_detailed(
        self,
        times: list[float],
        volumes: list[float],
        balloon_status: list[int],
    ) -> tuple[float, bool, Optional[float]]:
        """
        Returns:
            predicted_deviation_percent: float       e.g. 4.3 means 4.3%
            predicted_success:           bool        dev_pred <= success_threshold
            prob_success:                float|None  P(safe), temperature-calibrated
        """
        if len(times) == 0 or len(times) != len(volumes) or len(times) != len(balloon_status):
            raise ValueError("times/volumes/balloon_status must be non-empty and have the same length")

        t = np.asarray(times, dtype=np.float32)
        v = np.asarray(volumes, dtype=np.float32)
        s = np.asarray(balloon_status, dtype=np.float32)

        order = np.argsort(t)
        t = t[order]
        v = v[order]
        s = s[order]

        if t.size < 2:
            raise ValueError("Need at least 2 time points for resampling")

        ctx_duration_sec = float(t[-1] - t[0])

        target_t = np.linspace(float(t[0]), float(t[-1]), self.cfg.seq_len, dtype=np.float32)
        v_resampled = np.interp(target_t, t, v).astype(np.float32)
        s_resampled = np.interp(target_t, t, s).astype(np.float32)
        s_resampled = np.rint(s_resampled).astype(np.int32)
        s_resampled = np.clip(s_resampled, 0, int(STATUS_SCALE_DIV)).astype(np.float32) / float(STATUS_SCALE_DIV)

        v_norm = (v_resampled - float(self.cfg.volume_mean)) / (float(self.cfg.volume_std) + 1e-12)
        x = np.stack([v_norm, s_resampled], axis=-1)
        x_t = torch.from_numpy(x).permute(1, 0).unsqueeze(0).to(self.cfg.device)

        aux_t: Optional[torch.Tensor] = None
        if self.cfg.n_aux_features > 0:
            aux = np.asarray([[_log_duration_feature(ctx_duration_sec)]], dtype=np.float32)
            aux_t = torch.from_numpy(aux).to(self.cfg.device)

        out = self.model(x_t, aux_t) if aux_t is not None else self.model(x_t)

        # Robust extraction across model variants:
        #   - new model: NamedTuple/tuple of (dev, safe_logit)
        #   - legacy:    single tensor (dev only)
        safe_logit_val: Optional[float] = None
        if isinstance(out, tuple):
            dev_t = out[0]
            if len(out) > 1:
                safe_logit_val = float(out[1].reshape(-1)[0].item())
            dev_val = float(dev_t.reshape(-1)[0].item())
        else:
            flat = out.reshape(-1)
            dev_val = float(flat[0].item())
            if flat.numel() >= 2:
                safe_logit_val = float(flat[1].item())

        prob_success: Optional[float]
        if safe_logit_val is not None:
            T = max(float(self.cfg.calibration_temperature), 1e-6)
            prob_success = 1.0 / (1.0 + math.exp(-(safe_logit_val / T)))
        else:
            # Heuristic fallback when running on an old single-head checkpoint.
            prob_success = 1.0 / (1.0 + math.exp((dev_val - DEFAULT_SAFETY_THRESHOLD) / 0.01))

        predicted_success = dev_val <= float(self.cfg.success_threshold)
        return float(dev_val * 100.0), bool(predicted_success), float(prob_success)

    @torch.inference_mode()
    def predict_from_context(
        self,
        times: list[float],
        volumes: list[float],
        balloon_status: list[int],
    ) -> tuple[float, bool]:
        dev_pct, success, _ = self.predict_from_context_detailed(times, volumes, balloon_status)
        return dev_pct, success


def load_predictor(model_path: str, cfg_path: str, device: str = "cpu") -> Predictor:
    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg_raw = json.load(f)

    cfg = ModelConfig(
        seq_len=int(cfg_raw.get("seq_len", DEFAULT_SEQ_LEN)),
        in_channels=int(cfg_raw.get("in_channels", 2)),
        n_aux_features=int(cfg_raw.get("n_aux_features", 0)),
        volume_mean=float(cfg_raw.get("volume_mean", 0.0)),
        volume_std=float(cfg_raw.get("volume_std", 1.0)),
        success_threshold=float(cfg_raw.get("success_threshold", DEFAULT_SAFETY_THRESHOLD)),
        calibration_temperature=float(cfg_raw.get("calibration_temperature", 1.0)),
        device=device,
        model_arch=str(cfg_raw.get("model_arch", "BreathHoldPredictor.v2")),
    )

    model = BreathHoldPredictor(in_channels=cfg.in_channels, n_aux_features=cfg.n_aux_features)
    state = torch.load(model_path, map_location=device)
    # Be permissive when loading legacy checkpoints. `strict=False` lets us
    # still serve predictions if the user has an older model.pt around.
    missing, unexpected = model.load_state_dict(state, strict=False)
    if missing or unexpected:
        # Surface this in logs so the operator knows they should retrain.
        print(
            f"[Predictor] Loaded with mismatched keys "
            f"(missing={len(missing)} unexpected={len(unexpected)}); "
            f"consider retraining for full accuracy."
        )

    return Predictor(model=model, cfg=cfg, model_path=model_path)
