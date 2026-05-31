from __future__ import annotations

import math
from typing import Tuple

import numpy as np
import torch
from torch.utils.data import Dataset


def log_duration_feature(duration_sec: np.ndarray | float) -> np.ndarray | float:
    """
    Map a wall-clock context-window duration to the auxiliary scalar the model
    consumes. Using log1p compresses the long tail (a 60s gap and a 6s gap
    differ by 10x, but only ~2.3 in log space) and keeps the feature on a
    similar scale to the normalized volume channel.

    Equivalent function is implemented in `backend/app/inference.py` so the
    training and runtime feature definitions stay in sync.
    """
    if isinstance(duration_sec, np.ndarray):
        return np.log1p(np.maximum(duration_sec, 0.0)).astype(np.float32)
    return float(math.log1p(max(float(duration_sec), 0.0)))


class BreathHoldTrainingDataset(Dataset):
    """
    Wraps preprocessed examples for the breath-hold predictor.

    X:                (N, seq_len, 2)  channels = [raw_volume, status/5]
    y:                (N,)             binary safe label (1 if dev <= threshold)
    dev:              (N,)             true relative deviation fraction
    ctx_duration_sec: (N,) or None     wall-clock duration of context window
                                       (None => filled with zeros, matches the
                                        legacy preprocessing format)
    """

    def __init__(
        self,
        X: np.ndarray,
        y: np.ndarray,
        dev: np.ndarray,
        volume_mean: float,
        volume_std: float,
        ctx_duration_sec: np.ndarray | None = None,
        augment: bool = False,
        aug_volume_jitter_std: float = 0.005,
        aug_volume_scale_range: tuple[float, float] = (0.97, 1.03),
        aug_time_shift_frac: float = 0.05,
    ) -> None:
        assert X.ndim == 3 and X.shape[-1] == 2
        assert y.ndim == 1 and y.shape[0] == X.shape[0]
        assert dev.ndim == 1 and dev.shape[0] == X.shape[0]

        if ctx_duration_sec is None:
            ctx_duration_sec = np.zeros((X.shape[0],), dtype=np.float32)
        assert ctx_duration_sec.shape[0] == X.shape[0]

        self.X = X.astype(np.float32, copy=False)
        self.y = y.astype(np.float32, copy=False)
        self.dev = dev.astype(np.float32, copy=False)
        self.ctx_duration_sec = ctx_duration_sec.astype(np.float32, copy=False)
        self.volume_mean = float(volume_mean)
        self.volume_std = float(volume_std)

        self.augment = bool(augment)
        self.aug_volume_jitter_std = float(aug_volume_jitter_std)
        self.aug_volume_scale_range = (
            float(aug_volume_scale_range[0]),
            float(aug_volume_scale_range[1]),
        )
        self.aug_time_shift_frac = float(aug_time_shift_frac)

    def __len__(self) -> int:
        return int(self.X.shape[0])

    def _augment(self, xi: np.ndarray) -> np.ndarray:
        """
        Light, label-preserving augmentation on the resampled context.
        - Multiplicative volume scaling: simulates per-session gain shifts
          (does not change relative deviation against the same baseline,
          so this is approximate; we keep the magnitude small).
        - Additive Gaussian jitter: simulates measurement noise.
        - Cyclic time shift: simulates phase offsets in breathing.

        Augmentation is applied to the RAW volume channel BEFORE
        normalization; the status channel is left untouched.
        """
        out = xi.copy()
        if self.aug_volume_scale_range[0] != self.aug_volume_scale_range[1]:
            lo, hi = self.aug_volume_scale_range
            scale = np.random.uniform(lo, hi)
            out[:, 0] = out[:, 0] * scale
        if self.aug_volume_jitter_std > 0:
            out[:, 0] = out[:, 0] + np.random.normal(0.0, self.aug_volume_jitter_std, size=out.shape[0])
        if self.aug_time_shift_frac > 0 and out.shape[0] > 8:
            max_shift = max(1, int(out.shape[0] * self.aug_time_shift_frac))
            shift = np.random.randint(-max_shift, max_shift + 1)
            if shift != 0:
                out = np.roll(out, shift=shift, axis=0)
        return out

    def __getitem__(self, idx: int) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        xi = self.X[idx]
        if self.augment:
            xi = self._augment(xi)

        vol = (xi[:, 0] - self.volume_mean) / (self.volume_std + 1e-12)
        st = xi[:, 1]
        x = np.stack([vol, st], axis=-1).astype(np.float32)
        x_t = torch.from_numpy(x).permute(1, 0)

        aux = np.asarray([log_duration_feature(self.ctx_duration_sec[idx])], dtype=np.float32)
        aux_t = torch.from_numpy(aux)

        y_t = torch.tensor(self.y[idx], dtype=torch.float32)
        dev_t = torch.tensor(self.dev[idx], dtype=torch.float32)
        return x_t, aux_t, y_t, dev_t
