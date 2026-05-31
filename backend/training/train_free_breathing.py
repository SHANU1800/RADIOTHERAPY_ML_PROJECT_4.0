from __future__ import annotations

import argparse
import json
import os
import pickle
import random
from typing import Dict, List, Tuple

import numpy as np
from sklearn.ensemble import GradientBoostingRegressor
from sklearn.metrics import mean_absolute_error
from sklearn.multioutput import MultiOutputRegressor

from ..app.constants import HOLD_STATUS
from ..app.dat_parser import parse_dat_file
from ..app.free_breathing_features import (
    FEATURE_NAMES,
    compute_window_features,
    slide_windows,
)


def classify_file(fname_lower: str) -> str | None:
    is_tx = ("tx" in fname_lower) or ("trt" in fname_lower)
    is_sbrt = "sbrt" in fname_lower
    is_ct = ("ct" in fname_lower) and (not is_tx) and (not is_sbrt)
    if is_ct:
        return "ct"
    if is_tx:
        return "tx"
    return None


def extract_free_trace(
    times: np.ndarray, vols: np.ndarray, sts: np.ndarray
) -> Tuple[np.ndarray, np.ndarray]:
    mask = sts != HOLD_STATUS
    t = times[mask]
    v = vols[mask]
    if t.size == 0:
        return np.zeros((0,), dtype=np.float64), np.zeros((0,), dtype=np.float64)
    order = np.argsort(t)
    return t[order].astype(np.float64), v[order].astype(np.float64)


def build_training_rows(
    dataset_dir: str,
    window_sec: float,
    stride_sec: float | None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Builds (X, y, pid) where:
      X[i]: features of window w_i
      y[i]: [mean(w_{i+1}), std(w_{i+1})]
      pid[i]: patient id (for patient-aware split)

    Each (w_i, w_{i+1}) pair must come from contiguous windows in the same
    file so the target is a real next-window prediction.
    """
    rows_x: List[np.ndarray] = []
    rows_y: List[np.ndarray] = []
    rows_pid: List[str] = []

    dat_paths: List[str] = []
    for root, _, files in os.walk(dataset_dir):
        for fn in files:
            if fn.lower().endswith(".dat"):
                dat_paths.append(os.path.join(root, fn))

    for path in dat_paths:
        fname_lower = os.path.basename(path).lower()
        cls = classify_file(fname_lower)
        if cls is None:
            continue

        pid, times, vols, sts = parse_dat_file(path)
        if pid is None or times.size == 0:
            continue

        ft, fv = extract_free_trace(times, vols, sts)
        windows = slide_windows(ft, fv, window_sec=window_sec, stride_sec=stride_sec)
        if len(windows) < 2:
            continue

        for i in range(len(windows) - 1):
            cur = windows[i]
            nxt = windows[i + 1]
            # Target: mean and std of the NEXT window, recomputed from raw
            # samples to make sure it matches the feature definition.
            nxt_mask = (ft >= nxt.start) & (ft < nxt.end)
            nxt_vals = fv[nxt_mask]
            if nxt_vals.size < 3:
                continue
            y = np.asarray(
                [float(nxt_vals.mean()), float(np.std(nxt_vals, ddof=1)) if nxt_vals.size > 1 else 0.0],
                dtype=np.float32,
            )
            rows_x.append(cur.features)
            rows_y.append(y)
            rows_pid.append(str(pid))

    if not rows_x:
        return (
            np.zeros((0, len(FEATURE_NAMES)), dtype=np.float32),
            np.zeros((0, 2), dtype=np.float32),
            np.zeros((0,), dtype=object),
        )

    return (
        np.stack(rows_x, axis=0).astype(np.float32),
        np.stack(rows_y, axis=0).astype(np.float32),
        np.asarray(rows_pid, dtype=object),
    )


def split_by_patient(pids: List[str], train_frac: float, seed: int) -> Tuple[set[str], set[str]]:
    uniq = sorted(set(pids))
    rng = random.Random(seed)
    rng.shuffle(uniq)
    n_train = max(1, int(round(len(uniq) * train_frac)))
    train_ids = set(uniq[:n_train])
    test_ids = set(uniq[n_train:])
    return train_ids, test_ids


def _fit_quantile_model(
    X: np.ndarray,
    y: np.ndarray,
    alpha: float,
    n_estimators: int,
    seed: int,
) -> MultiOutputRegressor:
    """Wraps quantile gradient boosting into a multi-output regressor for [mean, std]."""
    base = GradientBoostingRegressor(
        loss="quantile",
        alpha=float(alpha),
        n_estimators=int(n_estimators),
        max_depth=3,
        learning_rate=0.05,
        random_state=int(seed),
    )
    model = MultiOutputRegressor(base, n_jobs=-1)
    model.fit(X, y)
    return model


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset_dir", type=str, default="./dataset")
    ap.add_argument("--window_sec", type=float, default=10.0)
    ap.add_argument("--stride_sec", type=float, default=5.0,
                    help="Stride for sliding windows (default: 5s -> 50%% overlap).")
    ap.add_argument("--train_frac", type=float, default=0.8)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--n_estimators", type=int, default=200)
    ap.add_argument("--out_model", type=str, default="./backend/models/free_breathing_model.pkl")
    args = ap.parse_args()

    X, y, pid_arr = build_training_rows(
        args.dataset_dir,
        window_sec=float(args.window_sec),
        stride_sec=float(args.stride_sec),
    )
    if X.shape[0] == 0:
        raise RuntimeError("No free-breathing training rows were generated.")

    train_ids, test_ids = split_by_patient(
        pid_arr.tolist(), train_frac=float(args.train_frac), seed=int(args.seed)
    )

    train_mask = np.asarray([p in train_ids for p in pid_arr], dtype=bool)
    test_mask = np.asarray([p in test_ids for p in pid_arr], dtype=bool)

    X_train, y_train = X[train_mask], y[train_mask]
    X_test, y_test = X[test_mask], y[test_mask]

    if X_train.shape[0] < 10:
        raise RuntimeError(
            f"Too few training rows ({X_train.shape[0]}) for free-breathing model."
        )

    # Median + quantile models
    print(f"Fitting free-breathing models on {X_train.shape[0]} rows ...")
    model_q50 = _fit_quantile_model(X_train, y_train, alpha=0.5, n_estimators=args.n_estimators, seed=args.seed)
    model_q10 = _fit_quantile_model(X_train, y_train, alpha=0.1, n_estimators=args.n_estimators, seed=args.seed + 1)
    model_q90 = _fit_quantile_model(X_train, y_train, alpha=0.9, n_estimators=args.n_estimators, seed=args.seed + 2)

    metrics: Dict[str, float | int] = {
        "n_rows": int(X.shape[0]),
        "n_train_rows": int(X_train.shape[0]),
        "n_test_rows": int(X_test.shape[0]),
        "n_train_patients": int(len(train_ids)),
        "n_test_patients": int(len(test_ids)),
    }

    if X_test.shape[0] > 0:
        pred = model_q50.predict(X_test)
        metrics["test_mae_mean_volume"] = float(mean_absolute_error(y_test[:, 0], pred[:, 0]))
        metrics["test_mae_std_volume"] = float(mean_absolute_error(y_test[:, 1], pred[:, 1]))

        lo = model_q10.predict(X_test)
        hi = model_q90.predict(X_test)
        in_band = (
            (y_test[:, 0] >= lo[:, 0]) & (y_test[:, 0] <= hi[:, 0])
        ).astype(float)
        metrics["test_p10_p90_coverage_mean"] = float(in_band.mean())
        metrics["test_p10_p90_width_mean_volume"] = float(np.mean(hi[:, 0] - lo[:, 0]))

    payload = {
        "model_q50": model_q50,
        "model_q10": model_q10,
        "model_q90": model_q90,
        # Backwards compatibility key, in case older loader was deployed.
        "model": model_q50,
        "window_sec": float(args.window_sec),
        "stride_sec": float(args.stride_sec),
        "feature_names": list(FEATURE_NAMES),
        "metrics": metrics,
    }

    os.makedirs(os.path.dirname(args.out_model), exist_ok=True)
    with open(args.out_model, "wb") as f:
        pickle.dump(payload, f)

    print("Saved free-breathing model to", args.out_model)
    print(json.dumps(metrics, indent=2))


if __name__ == "__main__":
    main()
