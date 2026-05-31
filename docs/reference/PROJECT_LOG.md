# Project Log: Breath-Volume Prediction (Patient-Wise)

## What we are building (high level)
- Dataset: patient-wise breathing traces stored as `.dat` files (baseline CT sessions are `_ct.dat`, treatment sessions are `_tx*.dat`).
- Goal: deep learning model (PyTorch) that predicts whether the **next breath-hold event** will have a held volume within an acceptance band around a baseline volume `V` derived from CT.
- Acceptable error: up to **5%** (label defined using `V ± 5%`).
- Runtime: real-time FastAPI inference (React frontend for UX).

## Key observation from the data
`.dat` files share a consistent schema:
- A text header ending at the marker `HeaderEnd`
- A time-series table with columns:
  - `Session Time`
  - `Volume (liters)`
  - `Balloon Valve Status`
  - `Patient Switch`
  - `Gating Mode`
  - `Gating Status`
  - `Relay State`

The breath-hold plateau is encoded by `Balloon Valve Status == 4` (i.e., “Inflated” state).

## Breath-hold / plateau segmentation used in notebooks
In the `dataset/Benny Martis/Untitled.ipynb` notebook, breath-hold duration is derived by:
- `breath_hold_duration = max(Session Time | Balloon Valve Status == 4) - min(Session Time | Balloon Valve Status == 4)`

In the same notebook, breathing event counting during active participation uses:
- `active_df = df[df["Patient Switch"] == 1]`
- transitions counted with:
  - breaths = count of `Balloon Valve Status` where previous value is `1` and current is in `{2, 4}`

Notes:
- This repo’s notebook logic treats breath-hold plateau samples as the contiguous time span where `Balloon Valve Status == 4`.
- Different patients/sessions can have different numbers/timing of breath-holds (we keep everything patient-wise; no combining across patients).

## Target / safety rule (one-ahead)
For breath-hold event `(i+1)`:
- Held volume `H(i+1)` is estimated from `Volume (liters)` during `Balloon Valve Status == 4`
- Baseline accepted volume `V` is taken from CT as documented below
- Continuous error (deviation) is:
  - `error(i+1) = abs(H(i+1) - V) / abs(V)`
- Safety decision (“operate” rule):
  - `operate(i+1) = (error(i+1) <= 0.05)`

We still generate the binary `y(i+1)` from the same threshold for reporting/classification metrics, but the deployed model is trained to **regress** the continuous deviation (error) and then applies the `<=5%` safety rule.

### Acceptance criterion (5% band)
Let:
- `V` = baseline accepted volume computed from the patient’s CT baseline session(s)
- `H(i+1)` = held-volume estimate for breath-hold `(i+1)` (computed from `Volume (liters)` during `Balloon Valve Status == 4`)

Then:
- success if `H(i+1) in [V * 0.95, V * 1.05]`

## Input representation intent (for one-ahead)
We confirmed that the input window should include:
- the free-breathing interval **after hold `i` ends** until just before hold `(i+1)` starts
- i.e., we should avoid sampling directly from the hold `(i+1)` plateau itself for the label prediction.

In practice, this implies:
- identify breath-hold boundaries in the time series using `Balloon Valve Status == 4`
- extract features over the gap between holds

## Baseline `V` computation (final)
From scanning the `.dat` files, the most consistent baseline is:
- `V` = mean of the breath-hold plateau held-volumes (`Volume (liters)` where `Balloon Valve Status == 4`) across **all CT baseline breath-hold plateaus** for that patient.

For comparison during dataset analysis, using only the first CT breath-hold as `V` made the acceptance-band labels extremely sparse for most patients (suggesting the “mean CT plateau” is the right baseline to model).

## Patient-wise separation requirement
For training/validation/test splitting and for any batching:
- Keep patient samples strictly separated.
- Do not combine breath holds across different patients for the same training example.

## Frontend implementation status (updated Mar 2026)
All planned roadmap items from `FUTURE_PLANS.md` and `LIVE_ANALYSIS_PLAN.md` have been implemented:

### New / updated files
- `frontend/src/context/AnalysisContext.jsx` — added `safetyThresholdPct` (default 5%) to global state, `SET_THRESHOLD` action, and threshold-aware success recomputation in `crossPatientStats`.
- `frontend/src/components/AnalysisDefinitions.jsx` — new shared collapsible callout explaining baseline V, hold detection, safety rule, one-ahead prediction. Includes inline threshold editor (UI-only, does not retrain model).
- `frontend/src/components/DataAvailability.jsx` — new shared indicator showing CT baseline V, TX pairs, ML predictions availability.
- `frontend/src/components/UploadView.jsx` — help card ("What files do I need?"), pre-flight validation warnings per patient, file type classification flags, quick "Open first CT/TX" buttons, usability badge on patient cards, acceptance band column in file table.
- `frontend/src/components/PatientExplorer.jsx` — `AnalysisDefinitions` + `DataAvailability` integrated, session health summary row, edge case error banners (no CT baseline, no TX plateaus, no ML predictions), interpretation callout under baseline cards, calibration plot (when `prob_success` available), threshold-aware success counting, units in CSV export headers.
- `frontend/src/components/SessionAnalyzer.jsx` — `AnalysisDefinitions` integrated, Acceptance Logic mini panel (shows V, V±threshold%, counts in-band plateaus), Analysis Legend for TX sessions, context window column in one-ahead pairs table, units in CSV export headers, threshold-aware band lines.
- `frontend/src/components/ComparativeView.jsx` — Comparison scope callout, per-patient usability warnings, click-to-navigate rows (table + quick stat cards), ranking explainability text, predicted vs actual callout, usability badge on each card.
- `frontend/src/components/RealtimePrediction.jsx` — Operation model explanation panel, `safetyThresholdPct`-aware band labels, Play button disabled guard (no holds in session), mismatch summary in scoreboard (over-optimistic/over-conservative), Export CSV button for predictions, MISMATCH row highlighting in prediction table, empty state guidance messages.

## Dataset-analysis status (this repo)
Completed:
- `.dat` parsing with `HeaderEnd` marker
- breath-hold plateau segmentation as contiguous runs where `Balloon Valve Status == 4`
- held-volume estimate per plateau as `mean(Volume (liters))` over the run
- one-ahead labels for the next plateau using CT-derived `V` and the `V ± 5%` acceptance rule
- patient-wise supervised sample generation and preprocessing pipeline

Constraint:
- Patients/sessions without any CT baseline `.dat` files are excluded from the supervised training set under the “CT -> V” rule.

