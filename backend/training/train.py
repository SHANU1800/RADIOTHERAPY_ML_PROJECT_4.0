from __future__ import annotations

import argparse
import json
import os
import random
from typing import Dict, List, Tuple

import numpy as np
import torch
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    brier_score_loss,
    f1_score,
    precision_score,
    recall_score,
    roc_auc_score,
)
from torch import nn
from torch.utils.data import DataLoader
from tqdm import tqdm

from ..app.constants import DEFAULT_SAFETY_THRESHOLD
from ..app.model import BreathHoldPredictor
from .dataset import BreathHoldTrainingDataset


def load_index(index_path: str) -> dict:
    with open(index_path, "r", encoding="utf-8") as f:
        return json.load(f)


def load_patient_npz(processed_dir: str, pid: str) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    path = os.path.join(processed_dir, f"patient_{pid}.npz")
    z = np.load(path)
    X = z["X"]
    y = z["y"]
    dev = z["dev"]
    if "ctx_duration_sec" in z.files:
        dur = z["ctx_duration_sec"]
    else:
        dur = np.zeros((X.shape[0],), dtype=np.float32)
    return X, y, dev, dur


def split_patients(
    pids: List[str],
    train_frac: float,
    val_frac: float,
    seed: int = 42,
) -> Tuple[List[str], List[str], List[str]]:
    rng = random.Random(seed)
    pids_shuf = list(pids)
    rng.shuffle(pids_shuf)

    n = len(pids_shuf)
    n_train = max(1, int(round(n * train_frac)))
    n_val = max(0, int(round(n * val_frac)))

    # With very small cohorts (n<=5) ensure val and test each get >=1 patient
    # if possible. Otherwise the saved metrics are misleading.
    if n >= 3 and n_val == 0:
        n_val = 1
    if n_train + n_val >= n and n >= 3:
        n_train = max(1, n - n_val - 1)

    n_test = max(0, n - n_train - n_val)

    train_ids = pids_shuf[:n_train]
    val_ids = pids_shuf[n_train : n_train + n_val]
    test_ids = pids_shuf[n_train + n_val : n_train + n_val + n_test]
    return train_ids, val_ids, test_ids


class WeightedHuberLoss(nn.Module):
    """
    Smooth-L1 with sample weights that emphasize the safety-critical region
    near the decision threshold. Without weighting the model converges to the
    bulk mean of `dev` (~15%) and over-predicts the truly safe holds.

    Weight curve: w(dev) = 1 + alpha * exp(-((dev - threshold) / sigma)^2)
    so weight peaks at dev == threshold and falls off smoothly.
    """

    def __init__(
        self,
        beta: float = 0.05,
        threshold: float = DEFAULT_SAFETY_THRESHOLD,
        alpha: float = 3.0,
        sigma: float = 0.03,
        low_dev_weight: float = 2.5,
    ) -> None:
        super().__init__()
        self.beta = float(beta)
        self.threshold = float(threshold)
        self.alpha = float(alpha)
        self.sigma = float(sigma)
        self.low_dev_weight = float(low_dev_weight)

    def forward(self, pred_dev: torch.Tensor, true_dev: torch.Tensor) -> torch.Tensor:
        if pred_dev.shape != true_dev.shape:
            pred_dev = pred_dev.reshape(true_dev.shape)
        diff = pred_dev - true_dev
        abs_diff = diff.abs()
        smooth_l1 = torch.where(
            abs_diff < self.beta,
            0.5 * diff.pow(2) / self.beta,
            abs_diff - 0.5 * self.beta,
        )

        near_thresh = self.alpha * torch.exp(-((true_dev - self.threshold) / max(self.sigma, 1e-6)).pow(2))
        below = (true_dev < self.threshold).to(true_dev.dtype)
        w = 1.0 + near_thresh + below * (self.low_dev_weight - 1.0)

        return (smooth_l1 * w).mean()


def calibrate_success_threshold(
    pred_dev_all: List[float],
    true_dev_all: List[float],
    default_threshold: float = DEFAULT_SAFETY_THRESHOLD,
    max_unsafe_operation_rate: float = 0.05,
) -> float:
    """
    Choose a decision threshold on predicted relative deviation that improves
    recall of truly-safe holds while constraining unsafe operations.
    """
    if not pred_dev_all or len(pred_dev_all) != len(true_dev_all):
        return float(default_threshold)

    candidates = sorted(set([float(default_threshold)] + [float(x) for x in pred_dev_all]))
    true_success = [t <= default_threshold for t in true_dev_all]

    best_threshold = float(default_threshold)
    best_recall = -1.0
    best_unsafe = 1.0

    for thr in candidates:
        pred_success = [p <= thr for p in pred_dev_all]
        unsafe_rate = float(np.mean([(pred_success[i] and (not true_success[i])) for i in range(len(pred_success))]))
        recall_safe = float(recall_score(true_success, pred_success, zero_division=0))

        if unsafe_rate <= max_unsafe_operation_rate:
            if (recall_safe > best_recall) or (
                recall_safe == best_recall and unsafe_rate < best_unsafe
            ):
                best_threshold = float(thr)
                best_recall = recall_safe
                best_unsafe = unsafe_rate

    if best_recall < 0:
        # Fallback: minimum unsafe rate then highest recall
        best_unsafe = 1.0
        best_recall = -1.0
        for thr in candidates:
            pred_success = [p <= thr for p in pred_dev_all]
            unsafe_rate = float(np.mean([(pred_success[i] and (not true_success[i])) for i in range(len(pred_success))]))
            recall_safe = float(recall_score(true_success, pred_success, zero_division=0))
            if (unsafe_rate < best_unsafe) or (
                unsafe_rate == best_unsafe and recall_safe > best_recall
            ):
                best_threshold = float(thr)
                best_unsafe = unsafe_rate
                best_recall = recall_safe

    return float(np.clip(best_threshold, 0.01, 0.20))


def calibrate_probability_temperature(
    safe_logits: List[float],
    true_safe: List[int],
    n_steps: int = 41,
) -> float:
    """
    1-parameter Platt-style temperature scaling to calibrate the classifier
    probabilities. Picks T in [0.25, 4.0] minimizing log loss on validation.
    Returns the chosen temperature (>0).
    """
    if not safe_logits or len(safe_logits) != len(true_safe):
        return 1.0
    if all(v == true_safe[0] for v in true_safe):
        return 1.0

    logits = np.asarray(safe_logits, dtype=np.float64)
    y = np.asarray(true_safe, dtype=np.float64)

    best_T = 1.0
    best_nll = float("inf")
    for T in np.linspace(0.25, 4.0, n_steps):
        z = logits / T
        # numerically stable log loss
        log_p = -np.logaddexp(0.0, -z)
        log_1mp = -np.logaddexp(0.0, z)
        nll = float(-(y * log_p + (1.0 - y) * log_1mp).mean())
        if nll < best_nll:
            best_nll = nll
            best_T = float(T)
    return best_T


def evaluate(
    model: BreathHoldPredictor,
    loader: DataLoader,
    device: str,
) -> Tuple[List[float], List[float], List[float], List[int]]:
    """Returns (pred_dev, true_dev, safe_logits, true_safe_labels)."""
    model.eval()
    pred_devs: List[float] = []
    true_devs: List[float] = []
    safe_logits: List[float] = []
    true_safes: List[int] = []
    with torch.inference_mode():
        for x_t, aux_t, y_t, dev_t in loader:
            x_t = x_t.to(device)
            aux_t = aux_t.to(device)
            out = model(x_t, aux_t)
            pd = out.dev.squeeze(1).cpu().numpy().astype(float)
            sl = out.safe_logit.squeeze(1).cpu().numpy().astype(float)
            td = dev_t.cpu().numpy().astype(float)
            ys = y_t.cpu().numpy().astype(int)
            pred_devs.extend(pd.tolist())
            true_devs.extend(td.tolist())
            safe_logits.extend(sl.tolist())
            true_safes.extend(ys.tolist())
    return pred_devs, true_devs, safe_logits, true_safes


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--processed_dir", type=str, default="./backend/data/processed")
    ap.add_argument("--index_path", type=str, default="./backend/data/index.json")
    ap.add_argument("--out_model", type=str, default="./backend/models/model.pt")
    ap.add_argument("--out_cfg", type=str, default="./backend/models/config.json")
    ap.add_argument("--epochs", type=int, default=80)
    ap.add_argument("--batch_size", type=int, default=64)
    ap.add_argument("--lr", type=float, default=1e-3)
    ap.add_argument("--weight_decay", type=float, default=1e-4)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--train_frac", type=float, default=0.7)
    ap.add_argument("--val_frac", type=float, default=0.15)
    ap.add_argument("--patience", type=int, default=15,
                    help="Early-stopping patience in epochs (val MAE).")
    ap.add_argument("--cls_loss_weight", type=float, default=0.3,
                    help="Aux classification loss weight (BCE on safe label).")
    ap.add_argument("--no_augment", action="store_true")
    ap.add_argument("--warmup_epochs", type=int, default=15,
                    help="Require at least this many epochs before allowing early stopping.")
    ap.add_argument("--select_by", type=str, default="val_combined",
                    choices=["val_mae", "val_combined", "train_only"],
                    help="Model selection criterion. 'val_combined' = lowest val_mae among "
                         "models with val_unsafe_rate==best_unsafe, after warmup.")
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    random.seed(args.seed)

    index = load_index(args.index_path)
    seq_len = int(index["seq_len"])

    patients = index["patients"]
    pids = [p["pid"] for p in patients if int(p["n_examples"]) > 0]
    if len(pids) < 2:
        raise RuntimeError("Need at least 2 patients with data to train.")

    train_ids, val_ids, test_ids = split_patients(pids, args.train_frac, args.val_frac, seed=args.seed)
    print(f"Patient split: train={train_ids} val={val_ids} test={test_ids}")

    def load_many(ids: List[str]) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        if not ids:
            return (
                np.zeros((0, seq_len, 2), dtype=np.float32),
                np.zeros((0,), dtype=np.int64),
                np.zeros((0,), dtype=np.float32),
                np.zeros((0,), dtype=np.float32),
            )
        xs: List[np.ndarray] = []
        ys: List[np.ndarray] = []
        devs: List[np.ndarray] = []
        durs: List[np.ndarray] = []
        for pid in tqdm(ids, desc="Loading patients"):
            X, y, dev, dur = load_patient_npz(args.processed_dir, pid)
            xs.append(X)
            ys.append(y)
            devs.append(dev)
            durs.append(dur)
        return (
            np.concatenate(xs, axis=0),
            np.concatenate(ys, axis=0),
            np.concatenate(devs, axis=0),
            np.concatenate(durs, axis=0),
        )

    X_train, y_train, dev_train, dur_train = load_many(train_ids)
    X_val, y_val, dev_val, dur_val = load_many(val_ids)
    X_test, y_test, dev_test, dur_test = load_many(test_ids)

    if X_train.shape[0] == 0:
        raise RuntimeError("Training set is empty.")

    vol_vals = X_train[:, :, 0].reshape(-1)
    volume_mean = float(vol_vals.mean())
    volume_std = float(vol_vals.std()) + 1e-12
    print(f"Volume normalization: mean={volume_mean:.6f} std={volume_std:.6f}")
    print(f"Training set size: {X_train.shape[0]} (positives: {int(y_train.sum())})")
    print(f"Training dev distribution: mean={dev_train.mean():.4f} median={np.median(dev_train):.4f} "
          f"<=5%: {(dev_train <= 0.05).mean():.3f}  <=3%: {(dev_train <= 0.03).mean():.3f}")

    ds_train = BreathHoldTrainingDataset(
        X_train, y_train, dev_train, volume_mean=volume_mean, volume_std=volume_std,
        ctx_duration_sec=dur_train, augment=not args.no_augment,
    )
    ds_val = BreathHoldTrainingDataset(
        X_val, y_val, dev_val, volume_mean=volume_mean, volume_std=volume_std,
        ctx_duration_sec=dur_val, augment=False,
    ) if X_val.shape[0] else None
    ds_test = BreathHoldTrainingDataset(
        X_test, y_test, dev_test, volume_mean=volume_mean, volume_std=volume_std,
        ctx_duration_sec=dur_test, augment=False,
    ) if X_test.shape[0] else None

    dl_train = DataLoader(ds_train, batch_size=args.batch_size, shuffle=True, num_workers=0)
    dl_val = DataLoader(ds_val, batch_size=args.batch_size, shuffle=False, num_workers=0) if ds_val else None
    dl_test = DataLoader(ds_test, batch_size=args.batch_size, shuffle=False, num_workers=0) if ds_test else None

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = BreathHoldPredictor(in_channels=2, n_aux_features=1).to(device)

    reg_criterion = WeightedHuberLoss(beta=0.05, threshold=DEFAULT_SAFETY_THRESHOLD)
    if y_train.sum() > 0 and (len(y_train) - int(y_train.sum())) > 0:
        pos = float(y_train.sum())
        neg = float(len(y_train) - pos)
        pos_weight = torch.tensor([neg / pos], device=device)
    else:
        pos_weight = torch.tensor([1.0], device=device)
    cls_criterion = nn.BCEWithLogitsLoss(pos_weight=pos_weight)

    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.epochs, eta_min=args.lr * 0.05)

    best_score = float("inf")
    best_state = None
    best_temperature = 1.0
    best_threshold = DEFAULT_SAFETY_THRESHOLD
    best_epoch = 0
    epochs_since_best = 0
    history: List[Dict[str, float]] = []
    final_state = None
    final_pred_devs: List[float] = []
    final_true_devs: List[float] = []
    final_safe_logits: List[float] = []
    final_true_safes: List[int] = []

    def score_fn(mae: float, unsafe: float) -> float:
        # Lower is better. With val_combined we strongly penalize unsafe
        # operations (false-safe predictions) since this is safety-critical.
        if args.select_by == "val_mae":
            return float(mae)
        if args.select_by == "train_only":
            return float("inf")  # never selects via val
        return float(unsafe) * 1.0 + 0.05 * float(mae)

    for epoch in range(1, args.epochs + 1):
        model.train()
        running = 0.0
        for x_t, aux_t, y_t, dev_t in dl_train:
            x_t = x_t.to(device)
            aux_t = aux_t.to(device)
            y_t = y_t.to(device).unsqueeze(1)
            dev_t = dev_t.to(device).unsqueeze(1)

            optimizer.zero_grad(set_to_none=True)
            out = model(x_t, aux_t)
            loss_reg = reg_criterion(out.dev, dev_t)
            loss_cls = cls_criterion(out.safe_logit, y_t)
            loss = loss_reg + float(args.cls_loss_weight) * loss_cls
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=5.0)
            optimizer.step()
            running += loss.item() * x_t.shape[0]
        scheduler.step()
        avg_loss = running / max(len(ds_train), 1)
        final_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}

        if dl_val is None:
            print(f"Epoch {epoch}/{args.epochs} | train_loss={avg_loss:.4f} | (no val)")
            continue

        pred_devs, true_devs, safe_logits, true_safes = evaluate(model, dl_val, device)
        final_pred_devs, final_true_devs = pred_devs, true_devs
        final_safe_logits, final_true_safes = safe_logits, true_safes
        mae = float(np.mean([abs(p - t) for p, t in zip(pred_devs, true_devs)])) if pred_devs else float("inf")

        pred_success_default = [p <= DEFAULT_SAFETY_THRESHOLD for p in pred_devs]
        true_success = [t <= DEFAULT_SAFETY_THRESHOLD for t in true_devs]
        unsafe_rate = float(np.mean([
            (pred_success_default[i] and (not true_success[i])) for i in range(len(pred_success_default))
        ])) if pred_success_default else 0.0

        score = score_fn(mae, unsafe_rate)
        history.append({"epoch": epoch, "train_loss": avg_loss, "val_mae": mae, "unsafe_rate": unsafe_rate})

        print(
            f"Epoch {epoch}/{args.epochs} | train_loss={avg_loss:.4f} | val_mae={mae:.4f} | "
            f"val_unsafe_rate={unsafe_rate:.3f} | score={score:.4f} | lr={scheduler.get_last_lr()[0]:.5f}"
        )

        eligible_for_selection = epoch >= args.warmup_epochs
        if eligible_for_selection and score < best_score - 1e-5:
            best_score = score
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
            best_threshold = calibrate_success_threshold(pred_devs, true_devs, DEFAULT_SAFETY_THRESHOLD)
            best_temperature = calibrate_probability_temperature(safe_logits, true_safes)
            best_epoch = epoch
            epochs_since_best = 0
        elif eligible_for_selection:
            epochs_since_best += 1
            if epochs_since_best >= args.patience:
                print(f"Early stopping at epoch {epoch} (no improvement for {args.patience} epochs since e{best_epoch}).")
                break

    # Selection fallbacks:
    # - If val never produced a viable model (e.g. validation set is fully
    #   out-of-distribution), fall back to the final-epoch state and run a
    #   final calibration pass on it so the saved threshold is at least
    #   based on the trained model, not on a one-epoch warmup.
    if best_state is None:
        if final_state is not None:
            print("[warn] No best checkpoint selected; using final-epoch state.")
            best_state = final_state
            best_epoch = epoch
            if final_pred_devs:
                best_threshold = calibrate_success_threshold(
                    final_pred_devs, final_true_devs, DEFAULT_SAFETY_THRESHOLD
                )
                best_temperature = calibrate_probability_temperature(
                    final_safe_logits, final_true_safes
                )
        else:
            best_state = {k: v.cpu().clone() for k, v in model.state_dict().items()}
    print(f"[select] best_epoch={best_epoch} best_score={best_score:.4f} "
          f"threshold={best_threshold:.4f} temperature={best_temperature:.4f}")

    os.makedirs(os.path.dirname(args.out_model), exist_ok=True)
    torch.save(best_state, args.out_model)

    cfg = {
        "seq_len": seq_len,
        "in_channels": 2,
        "n_aux_features": 1,
        "aux_feature_names": ["log_ctx_duration_sec"],
        "volume_mean": volume_mean,
        "volume_std": volume_std,
        "success_threshold": float(best_threshold),
        "default_threshold": float(DEFAULT_SAFETY_THRESHOLD),
        "calibration_temperature": float(best_temperature),
        "model_arch": "BreathHoldPredictor.v2",
    }
    os.makedirs(os.path.dirname(args.out_cfg), exist_ok=True)
    with open(args.out_cfg, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)

    # Diagnostic: reload best state and report low-dev-bin behaviour.
    model.load_state_dict(best_state)
    diag: Dict[str, float | int | None] = {}
    for split_name, loader in [("val", dl_val), ("test", dl_test)]:
        if loader is None or len(loader.dataset) == 0:
            continue
        pred_devs, true_devs, safe_logits, true_safes = evaluate(model, loader, device)
        pred_success = [p <= best_threshold for p in pred_devs]
        true_success = [t <= DEFAULT_SAFETY_THRESHOLD for t in true_devs]

        y_pred = [1 if x else 0 for x in pred_success]
        y_true = [1 if x else 0 for x in true_success]

        mae = float(np.mean([abs(p - t) for p, t in zip(pred_devs, true_devs)])) if pred_devs else None
        bias = float(np.mean([p - t for p, t in zip(pred_devs, true_devs)])) if pred_devs else None
        unsafe_rate = float(np.mean([
            (pred_success[i] and (not true_success[i])) for i in range(len(pred_success))
        ])) if pred_success else None

        probs = (1.0 / (1.0 + np.exp(-(np.asarray(safe_logits) / max(best_temperature, 1e-6))))).tolist()
        try:
            roc = float(roc_auc_score(true_safes, probs))
        except Exception:
            roc = None
        try:
            ap = float(average_precision_score(true_safes, probs))
        except Exception:
            ap = None
        try:
            brier = float(brier_score_loss(true_safes, probs))
        except Exception:
            brier = None

        # Bias on truly-safe regions
        true_devs_arr = np.asarray(true_devs)
        pred_devs_arr = np.asarray(pred_devs)
        mask_3 = true_devs_arr <= 0.03
        mask_5 = true_devs_arr <= 0.05
        bias_3 = float((pred_devs_arr[mask_3] - true_devs_arr[mask_3]).mean()) if mask_3.any() else None
        bias_5 = float((pred_devs_arr[mask_5] - true_devs_arr[mask_5]).mean()) if mask_5.any() else None

        diag[f"{split_name}_n"] = len(true_devs)
        diag[f"{split_name}_mae"] = mae
        diag[f"{split_name}_bias"] = bias
        diag[f"{split_name}_bias_in_low_3pct_bin"] = bias_3
        diag[f"{split_name}_bias_in_low_5pct_bin"] = bias_5
        diag[f"{split_name}_unsafe_rate"] = unsafe_rate
        diag[f"{split_name}_accuracy"] = float(accuracy_score(y_true, y_pred)) if y_true else None
        diag[f"{split_name}_precision_safe"] = float(precision_score(y_true, y_pred, zero_division=0)) if y_true else None
        diag[f"{split_name}_recall_safe"] = float(recall_score(y_true, y_pred, zero_division=0)) if y_true else None
        diag[f"{split_name}_f1_safe"] = float(f1_score(y_true, y_pred, zero_division=0)) if y_true else None
        diag[f"{split_name}_roc_auc"] = roc
        diag[f"{split_name}_avg_precision"] = ap
        diag[f"{split_name}_brier"] = brier

    diag["decision_threshold"] = float(best_threshold)
    diag["temperature"] = float(best_temperature)
    print("Diagnostics:", json.dumps(diag, indent=2))


if __name__ == "__main__":
    main()
