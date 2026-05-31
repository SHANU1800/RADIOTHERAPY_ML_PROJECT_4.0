from __future__ import annotations

from typing import NamedTuple

import torch
from torch import nn
import torch.nn.functional as F


class BreathHoldPrediction(NamedTuple):
    """Structured output of `BreathHoldPredictor.forward`."""
    dev: torch.Tensor          # (B, 1) non-negative relative deviation fraction
    safe_logit: torch.Tensor   # (B, 1) raw logit for "safe" class (sigmoid -> prob)


class _SEBlock(nn.Module):
    """Squeeze-and-Excitation over the channel dim of a 1D feature map."""

    def __init__(self, channels: int, reduction: int = 4) -> None:
        super().__init__()
        hidden = max(channels // reduction, 4)
        self.fc1 = nn.Linear(channels, hidden)
        self.fc2 = nn.Linear(hidden, channels)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        # x: (B, C, L)
        s = x.mean(dim=-1)              # (B, C)
        s = F.relu(self.fc1(s), inplace=True)
        s = torch.sigmoid(self.fc2(s))  # (B, C)
        return x * s.unsqueeze(-1)


class _ResBlock1D(nn.Module):
    """Two-conv residual block with batch norm, dropout and SE attention."""

    def __init__(self, in_ch: int, out_ch: int, kernel_size: int = 5, dropout_p: float = 0.2) -> None:
        super().__init__()
        pad = kernel_size // 2
        self.conv1 = nn.Conv1d(in_ch, out_ch, kernel_size=kernel_size, padding=pad)
        self.bn1 = nn.BatchNorm1d(out_ch)
        self.conv2 = nn.Conv1d(out_ch, out_ch, kernel_size=kernel_size, padding=pad)
        self.bn2 = nn.BatchNorm1d(out_ch)
        self.dropout = nn.Dropout(dropout_p)
        self.se = _SEBlock(out_ch)
        self.skip = (
            nn.Identity() if in_ch == out_ch else nn.Conv1d(in_ch, out_ch, kernel_size=1)
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        identity = self.skip(x)
        out = F.relu(self.bn1(self.conv1(x)), inplace=True)
        out = self.dropout(out)
        out = self.bn2(self.conv2(out))
        out = self.se(out)
        out = F.relu(out + identity, inplace=True)
        return out


class BreathHoldPredictor(nn.Module):
    """
    1D-CNN regressor + auxiliary safety classifier.

    Inputs:
      x_seq:   (B, in_channels, seq_len)     resampled context window
      x_aux:   (B, n_aux_features) or None    scalar global features
                                              (default: log(ctx_duration_sec))

    Outputs (returned as a NamedTuple):
      dev:        (B, 1)  non-negative relative deviation fraction
      safe_logit: (B, 1)  raw logit; sigmoid gives P(true_dev <= threshold)
    """

    AUX_FEATURE_NAMES = ("log_ctx_duration_sec",)

    def __init__(
        self,
        in_channels: int = 2,
        dropout_p: float = 0.2,
        n_aux_features: int = 1,
    ) -> None:
        super().__init__()
        self.n_aux_features = int(n_aux_features)

        self.stem = nn.Sequential(
            nn.Conv1d(in_channels, 32, kernel_size=7, padding=3),
            nn.BatchNorm1d(32),
            nn.ReLU(inplace=True),
        )
        self.block1 = _ResBlock1D(32, 64, kernel_size=5, dropout_p=dropout_p)
        self.pool1 = nn.MaxPool1d(kernel_size=2)
        self.block2 = _ResBlock1D(64, 96, kernel_size=5, dropout_p=dropout_p)
        self.pool2 = nn.MaxPool1d(kernel_size=2)
        self.block3 = _ResBlock1D(96, 128, kernel_size=3, dropout_p=dropout_p)

        feat_dim = 128 + max(self.n_aux_features, 0)
        self.head_shared = nn.Sequential(
            nn.Linear(feat_dim, 64),
            nn.ReLU(inplace=True),
            nn.Dropout(dropout_p),
        )
        self.head_reg = nn.Linear(64, 1)
        self.head_cls = nn.Linear(64, 1)
        self.softplus = nn.Softplus()

    def forward(
        self,
        x_seq: torch.Tensor,
        x_aux: torch.Tensor | None = None,
    ) -> BreathHoldPrediction:
        z = self.stem(x_seq)
        z = self.block1(z)
        z = self.pool1(z)
        z = self.block2(z)
        z = self.pool2(z)
        z = self.block3(z)
        z = z.mean(dim=-1)  # (B, 128)

        if self.n_aux_features > 0:
            if x_aux is None:
                # Compatibility path: zero-fill aux features so the model
                # still produces an output if the caller did not pass them.
                x_aux = torch.zeros(z.shape[0], self.n_aux_features, device=z.device, dtype=z.dtype)
            else:
                x_aux = x_aux.to(device=z.device, dtype=z.dtype)
                if x_aux.dim() == 1:
                    x_aux = x_aux.unsqueeze(0) if z.shape[0] > 1 else x_aux.unsqueeze(0)
                if x_aux.shape[-1] != self.n_aux_features:
                    raise ValueError(
                        f"x_aux has {x_aux.shape[-1]} features, expected {self.n_aux_features}"
                    )
            z = torch.cat([z, x_aux], dim=-1)

        h = self.head_shared(z)
        raw_dev = self.head_reg(h)
        safe_logit = self.head_cls(h)
        dev = self.softplus(raw_dev)
        return BreathHoldPrediction(dev=dev, safe_logit=safe_logit)
