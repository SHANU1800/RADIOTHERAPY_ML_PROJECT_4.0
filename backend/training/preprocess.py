from __future__ import annotations

import argparse
import json
import os
from dataclasses import asdict
from typing import Dict, List, Tuple

import numpy as np
from tqdm import tqdm

from ..app.constants import (
    DEFAULT_SAFETY_THRESHOLD,
    DEFAULT_SEQ_LEN,
    HOLD_STATUS,
    MIN_CT_BASELINE_HOLD_DURATION_SEC,
    STATUS_SCALE_DIV,
)
from ..app.dat_parser import HoldPlateau, parse_dat_file, segment_holds, extract_gap_context_features


def classify_file(fname_lower: str) -> str | None:
    """
    Returns one of: 'ct', 'tx', or None.
    """
    is_tx = ("tx" in fname_lower) or ("trt" in fname_lower)
    is_sbrt = ("sbrt" in fname_lower)
    is_ct = ("ct" in fname_lower) and (not is_tx) and (not is_sbrt)

    if is_ct:
        return "ct"
    if is_tx:
        return "tx"
    return None


def build_patient_ct_baseline(
    dataset_dir: str,
    min_duration_sec: float = MIN_CT_BASELINE_HOLD_DURATION_SEC,
) -> Dict[str, float]:
    """
    Compute patient baseline V as the mean held volume across CT breath-hold
    plateaus that pass the minimum duration filter. Short status==4 segments
    are typically control noise and are excluded so the baseline reflects
    real clinically-meaningful holds.

    This MUST stay in sync with `backend/app/analyze.py::compute_ct_baseline_V`
    so the model is trained on the same target distribution it is evaluated
    against at runtime. The shared constant lives in `backend/app/constants.py`.
    """
    patient_long: Dict[str, List[float]] = {}
    patient_all: Dict[str, List[float]] = {}

    dat_paths: List[str] = []
    for root, _, files in os.walk(dataset_dir):
        for fn in files:
            if fn.lower().endswith(".dat"):
                dat_paths.append(os.path.join(root, fn))

    for path in tqdm(dat_paths, desc="CT baseline pass"):
        fname_lower = os.path.basename(path).lower()
        cls = classify_file(fname_lower)
        if cls != "ct":
            continue

        pid, times, vols, sts = parse_dat_file(path)
        if pid is None or times.size == 0:
            continue

        holds = segment_holds(times, vols, sts, hold_status=HOLD_STATUS)
        if not holds:
            continue

        patient_long.setdefault(pid, [])
        patient_all.setdefault(pid, [])
        for h in holds:
            if np.isnan(h.held_volume):
                continue
            patient_all[pid].append(float(h.held_volume))
            if (h.t_end - h.t_start) >= min_duration_sec:
                patient_long[pid].append(float(h.held_volume))

    patient_V: Dict[str, float] = {}
    for pid in patient_all.keys():
        long_vals = patient_long.get(pid, [])
        all_vals = patient_all.get(pid, [])
        if long_vals:
            patient_V[pid] = float(np.mean(long_vals))
        elif all_vals:
            # Fallback: same behaviour as runtime when no long holds exist.
            patient_V[pid] = float(np.mean(all_vals))

    return patient_V


def extract_examples_for_tx_file(
    times: np.ndarray,
    vols: np.ndarray,
    sts: np.ndarray,
    holds: List[HoldPlateau],
    V: float,
    seq_len: int,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Builds (X, y, dev, ctx_duration_sec) for a single treatment file.

    `ctx_duration_sec` is the wall-clock duration of the free-breathing
    context window between consecutive holds. Storing it lets the trainer
    use it as an auxiliary feature so the model can condition on how much
    breathing time it actually observed (information lost by resampling
    to a fixed seq_len).
    """
    xs: List[np.ndarray] = []
    ys: List[int] = []
    devs: List[float] = []
    durations: List[float] = []

    denom = abs(V) + 1e-12
    for j in range(len(holds) - 1):
        hold_i = holds[j]
        hold_next = holds[j + 1]

        if np.isnan(hold_next.held_volume):
            continue

        features = extract_gap_context_features(
            times=times,
            volumes=vols,
            statuses=sts,
            hold_i=hold_i,
            hold_next=hold_next,
            seq_len=seq_len,
            hold_status=HOLD_STATUS,
            status_scale_div=STATUS_SCALE_DIV,
        )
        if features is None:
            continue

        ctx_start_idx = hold_i.end_idx + 1
        ctx_end_idx = hold_next.start_idx - 1
        if ctx_end_idx < ctx_start_idx:
            continue
        t0 = float(times[ctx_start_idx])
        t1 = float(times[ctx_end_idx])
        duration_sec = max(0.0, t1 - t0)

        dev = abs(float(hold_next.held_volume) - float(V)) / denom
        y = 1 if dev <= DEFAULT_SAFETY_THRESHOLD else 0

        xs.append(features)
        ys.append(y)
        devs.append(float(dev))
        durations.append(duration_sec)

    if not xs:
        return (
            np.zeros((0, seq_len, 2), dtype=np.float32),
            np.zeros((0,), dtype=np.int64),
            np.zeros((0,), dtype=np.float32),
            np.zeros((0,), dtype=np.float32),
        )

    X = np.stack(xs, axis=0).astype(np.float32)
    y_arr = np.asarray(ys, dtype=np.int64)
    dev_arr = np.asarray(devs, dtype=np.float32)
    dur_arr = np.asarray(durations, dtype=np.float32)
    return X, y_arr, dev_arr, dur_arr


def preprocess_dataset(
    dataset_dir: str,
    output_dir: str,
    seq_len: int = DEFAULT_SEQ_LEN,
    min_ct_hold_duration_sec: float = MIN_CT_BASELINE_HOLD_DURATION_SEC,
) -> None:
    os.makedirs(output_dir, exist_ok=True)
    processed_dir = os.path.join(output_dir, "processed")
    os.makedirs(processed_dir, exist_ok=True)

    patient_V = build_patient_ct_baseline(dataset_dir, min_duration_sec=min_ct_hold_duration_sec)

    dat_paths: List[str] = []
    for root, _, files in os.walk(dataset_dir):
        for fn in files:
            if fn.lower().endswith(".dat"):
                dat_paths.append(os.path.join(root, fn))

    patient_examples: Dict[str, List[Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]]] = {}

    for path in tqdm(dat_paths, desc="TX example pass"):
        fname_lower = os.path.basename(path).lower()
        cls = classify_file(fname_lower)
        if cls != "tx":
            continue

        pid, times, vols, sts = parse_dat_file(path)
        if pid is None or times.size == 0:
            continue

        if pid not in patient_V:
            continue

        V = float(patient_V[pid])
        if V == 0:
            continue

        holds = segment_holds(times, vols, sts, hold_status=HOLD_STATUS)
        if len(holds) < 2:
            continue

        X, y, dev, dur = extract_examples_for_tx_file(times, vols, sts, holds, V=V, seq_len=seq_len)
        if X.shape[0] == 0:
            continue

        patient_examples.setdefault(pid, []).append((X, y, dev, dur))

    index = {
        "seq_len": seq_len,
        "min_ct_hold_duration_sec": float(min_ct_hold_duration_sec),
        "patient_baseline_V": {pid: float(v) for pid, v in patient_V.items()},
        "patients": [],
    }
    for pid, parts in patient_examples.items():
        X = np.concatenate([p[0] for p in parts], axis=0)
        y = np.concatenate([p[1] for p in parts], axis=0)
        dev = np.concatenate([p[2] for p in parts], axis=0)
        dur = np.concatenate([p[3] for p in parts], axis=0)

        out_path = os.path.join(processed_dir, f"patient_{pid}.npz")
        np.savez_compressed(out_path, X=X, y=y, dev=dev, ctx_duration_sec=dur)

        index["patients"].append({
            "pid": pid,
            "n_examples": int(X.shape[0]),
            "n_pos": int(y.sum()),
            "baseline_V": float(patient_V[pid]),
        })

    with open(os.path.join(output_dir, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, indent=2)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset_dir", type=str, default="./dataset")
    ap.add_argument("--output_dir", type=str, default="./backend/data")
    ap.add_argument("--seq_len", type=int, default=DEFAULT_SEQ_LEN)
    ap.add_argument("--min_ct_hold_duration_sec", type=float,
                    default=MIN_CT_BASELINE_HOLD_DURATION_SEC)
    args = ap.parse_args()

    preprocess_dataset(
        dataset_dir=args.dataset_dir,
        output_dir=args.output_dir,
        seq_len=args.seq_len,
        min_ct_hold_duration_sec=args.min_ct_hold_duration_sec,
    )


if __name__ == "__main__":
    main()

