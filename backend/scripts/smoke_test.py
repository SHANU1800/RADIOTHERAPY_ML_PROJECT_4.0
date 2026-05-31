"""
End-to-end smoke test for the analyze + predict + analytics pipeline.

Loads the breath-hold predictor, parses one patient's directory, and runs
the full analysis. Used by humans to confirm the backend works after model
or schema changes; not part of the runtime path.

Run from the repository root:
    py -3 -m backend.scripts.smoke_test
"""
from __future__ import annotations

import os
import sys

from backend.app.analyze import analyze_sessions
from backend.app.analytics import compute_patient_calibration, compute_session_analytics
from backend.app.inference import load_predictor


def main() -> int:
    predictor = load_predictor(
        os.path.join("backend", "models", "model.pt"),
        os.path.join("backend", "models", "config.json"),
    )

    patient_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join("dataset", "DIVAKAR SHETTY_._9602024")
    files = []
    for fn in sorted(os.listdir(patient_dir)):
        if fn.lower().endswith(".dat"):
            with open(os.path.join(patient_dir, fn), "r", encoding="utf-8", errors="ignore") as f:
                files.append((fn, f.read()))

    result = analyze_sessions(files, predictor=predictor)
    patient_id = next(iter(result["patients"].keys()))
    patient = result["patients"][patient_id]
    summary = patient["summary"]

    print(f"Patient: {patient_id}")
    print(f"  Baseline V: {patient['baseline_V']:.4f}")
    print(f"  Baseline meta: {patient['baseline_meta']}")
    print(f"  CT sessions: {summary['n_ct_sessions']}")
    print(f"  TX sessions: {summary['n_tx_sessions']}")
    print(f"  Pairs: {summary['n_pairs']}  Predicted: {summary['n_predicted_pairs']}")
    if summary.get("mean_actual_error") is not None:
        print(f"  Mean actual error:    {summary['mean_actual_error']:.2f}%")
    if summary.get("median_actual_error") is not None:
        print(f"  Median actual error:  {summary['median_actual_error']:.2f}%")
    if summary.get("mean_predicted_error") is not None:
        print(f"  Mean predicted error: {summary['mean_predicted_error']:.2f}%")
    if summary.get("mean_abs_prediction_error") is not None:
        print(f"  Mean abs pred error:  {summary['mean_abs_prediction_error']:.2f}%")
    if summary.get("prediction_bias") is not None:
        print(f"  Prediction bias:      {summary['prediction_bias']:+.2f}%")
    if summary.get("unsafe_predicted_operation_rate") is not None:
        print(f"  Unsafe op rate:       {summary['unsafe_predicted_operation_rate']:.3f}")

    tx_sessions = patient["sessions"]["tx"]
    if tx_sessions:
        tx0 = tx_sessions[0]
        print()
        print(f"First 5 pairs of TX session 0 ({tx0['filename']}):")
        for pair in tx0["pairs_one_ahead"][:5]:
            pred = pair.get("predicted_error_pct")
            prob = pair.get("prob_success")
            gap = pair.get("gap_duration_sec")
            actual_succ = pair.get("actual_success")
            pred_succ = pair.get("predicted_success")
            print(
                f"  i+1={pair['hold_next_index']:>2}: "
                f"actual={pair['actual_error_pct']:6.2f}% (succ={actual_succ}) | "
                f"pred={(f'{pred:.2f}' if pred is not None else '—'):>6}% (succ={pred_succ}, "
                f"prob={(f'{prob:.3f}' if prob is not None else '—'):>5}) | gap={gap:.1f}s"
            )

        calib = compute_patient_calibration(patient)
        print()
        print(
            f"Calibration: n={calib['n']} bins={len(calib['bins'])} "
            f"brier={calib['brier_score']:.4f} ece={calib['expected_calibration_error']:.4f}"
        )
        nonempty_bins = [b for b in calib["bins"] if b["n"] > 0]
        for b in nonempty_bins:
            print(
                f"  [{b['bin_low']:.2f},{b['bin_high']:.2f}]  n={b['n']:>3}  "
                f"mean_p={b['mean_predicted_prob']:.3f}  empirical_safe={b['empirical_success_rate']:.3f}"
            )

        analytics_tx = compute_session_analytics(tx0)
        print()
        print(f"Session analytics ({tx0['filename']}):")
        for k, v in analytics_tx.items():
            print(f"  {k}: {v}")

    return 0


if __name__ == "__main__":
    sys.exit(main())
