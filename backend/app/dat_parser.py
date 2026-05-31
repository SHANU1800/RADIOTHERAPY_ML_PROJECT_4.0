from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np

from .constants import HOLD_STATUS, STATUS_SCALE_DIV


@dataclass(frozen=True)
class HoldPlateau:
    start_idx: int
    end_idx: int
    t_start: float
    t_end: float
    held_volume: float
    n_samples: int


def parse_dat_file(path: str) -> tuple[str | None, np.ndarray, np.ndarray, np.ndarray]:
    """
    Parses a dataset `.dat` breathing trace.

    Returns:
      patient_id, times, volumes, balloon_status
    """
    patient_id: str | None = None
    times: list[float] = []
    volumes: list[float] = []
    statuses: list[int] = []

    started = False
    with open(path, "r", encoding="utf-8", errors="ignore") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not started:
                if line.startswith("Medical ID:"):
                    patient_id = line.split(":", 1)[1].strip()
                if line == "HeaderEnd":
                    started = True
                continue

            if not line:
                continue

            parts = line.split(";")
            if len(parts) < 3:
                continue

            try:
                t = float(parts[0])
                vol = float(parts[1])
                st = int(float(parts[2].strip()))
            except Exception:
                continue

            times.append(t)
            volumes.append(vol)
            statuses.append(st)

    if not times:
        return patient_id, np.zeros((0,), dtype=np.float32), np.zeros((0,), dtype=np.float32), np.zeros((0,), dtype=np.int32)

    return (
        patient_id,
        np.asarray(times, dtype=np.float32),
        np.asarray(volumes, dtype=np.float32),
        np.asarray(statuses, dtype=np.int32),
    )


def parse_dat_text(text: str) -> tuple[str | None, np.ndarray, np.ndarray, np.ndarray]:
    """
    Parses a `.dat` breathing trace from raw text content.

    This is useful for handling uploaded files without writing them to disk.
    """
    patient_id: str | None = None
    times: list[float] = []
    volumes: list[float] = []
    statuses: list[int] = []

    started = False
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not started:
            if line.startswith("Medical ID:"):
                patient_id = line.split(":", 1)[1].strip()
            if line == "HeaderEnd":
                started = True
            continue

        if not line:
            continue

        parts = line.split(";")
        if len(parts) < 3:
            continue

        try:
            t = float(parts[0])
            vol = float(parts[1])
            st = int(float(parts[2].strip()))
        except Exception:
            continue

        times.append(t)
        volumes.append(vol)
        statuses.append(st)

    if not times:
        return (
            patient_id,
            np.zeros((0,), dtype=np.float32),
            np.zeros((0,), dtype=np.float32),
            np.zeros((0,), dtype=np.int32),
        )

    return (
        patient_id,
        np.asarray(times, dtype=np.float32),
        np.asarray(volumes, dtype=np.float32),
        np.asarray(statuses, dtype=np.int32),
    )


def segment_holds(
    times: np.ndarray,
    volumes: np.ndarray,
    statuses: np.ndarray,
    hold_status: int = HOLD_STATUS,
) -> list[HoldPlateau]:
    """
    Segments breath-hold plateaus as contiguous runs of `Balloon Valve Status == 4`.
    """
    if len(statuses) == 0:
        return []

    holds: list[HoldPlateau] = []
    in_hold = False
    start_idx = -1

    for i, st in enumerate(statuses):
        if (st == hold_status) and not in_hold:
            in_hold = True
            start_idx = i
        elif (st != hold_status) and in_hold:
            end_idx = i - 1
            seg_vols = volumes[start_idx : end_idx + 1]
            seg_times = times[start_idx : end_idx + 1]
            held_vol = float(np.mean(seg_vols)) if seg_vols.size else float("nan")
            holds.append(
                HoldPlateau(
                    start_idx=start_idx,
                    end_idx=end_idx,
                    t_start=float(seg_times[0]),
                    t_end=float(seg_times[-1]),
                    held_volume=held_vol,
                    n_samples=int(seg_vols.size),
                )
            )
            in_hold = False
            start_idx = -1

    if in_hold:
        end_idx = len(statuses) - 1
        seg_vols = volumes[start_idx : end_idx + 1]
        seg_times = times[start_idx : end_idx + 1]
        held_vol = float(np.mean(seg_vols)) if seg_vols.size else float("nan")
        holds.append(
            HoldPlateau(
                start_idx=start_idx,
                end_idx=end_idx,
                t_start=float(seg_times[0]),
                t_end=float(seg_times[-1]),
                held_volume=held_vol,
                n_samples=int(seg_vols.size),
            )
        )

    return holds


def extract_gap_context_features(
    times: np.ndarray,
    volumes: np.ndarray,
    statuses: np.ndarray,
    hold_i: HoldPlateau,
    hold_next: HoldPlateau,
    seq_len: int,
    hold_status: int = HOLD_STATUS,
    status_scale_div: float = STATUS_SCALE_DIV,
) -> np.ndarray | None:
    """
    Extracts the feature context window between two consecutive breath-hold plateaus.

    Context definition (matches `TARGET_DEFINITION.md` intent):
      - starts right after the plateau `i` ends
      - stops just before plateau `i+1` begins
    """
    context_start = hold_i.end_idx + 1
    context_end = hold_next.start_idx - 1  # exclusive of next plateau

    if context_end < context_start:
        return None

    t_ctx = times[context_start : context_end + 1]
    v_ctx = volumes[context_start : context_end + 1]
    s_ctx = statuses[context_start : context_end + 1]

    if t_ctx.size < 2:
        # Not enough points to interpolate reliably.
        return None

    target_t = np.linspace(float(t_ctx[0]), float(t_ctx[-1]), seq_len, dtype=np.float32)

    v_resampled = np.interp(target_t, t_ctx, v_ctx).astype(np.float32)
    # Balloon status is categorical; we interpolate numeric values and round back.
    s_resampled = np.interp(target_t, t_ctx, s_ctx.astype(np.float32)).astype(np.float32)
    s_resampled = np.rint(s_resampled).astype(np.int32)
    s_resampled = np.clip(s_resampled, 0, int(status_scale_div))
    s_scaled = (s_resampled.astype(np.float32) / float(status_scale_div)).astype(np.float32)

    # (seq_len, 2)
    return np.stack([v_resampled, s_scaled], axis=-1)


