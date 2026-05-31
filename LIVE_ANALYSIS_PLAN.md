# LIVE_ANALYSIS_PLAN.md — Live Prediction How-To (Simulation + Manual)

## Purpose
This document explains how to operate the Live Prediction page and interpret its outputs. It also documents the backend contract used by the UI.

## Where in the app
Frontend component: `[frontend/src/components/RealtimePrediction.jsx]`

## Scope
This page supports two modes:
- Simulation mode: replays an already-loaded CT/TX session and compares predicted vs actual in-band outcomes (when baseline `V` is available).
- Manual mode: runs prediction from pasted volume values (prediction-only).

---

## Prerequisites
### Data prerequisites
- You must upload `.dat` files so the app has an `analysis` state to select a patient/session.

### Backend prerequisites
- Backend server reachable at: `http://localhost:8000`
- Endpoints must work:
  - `GET /health` (used to determine whether the model is loaded)
  - `POST /predict` (used to request deviation and success/fail)

### Frontend port
- Frontend dev server runs on: `http://localhost:7575/`

---

## Backend contract used by the UI
### Health
- Request: `GET /health`
- UI expectations:
  - `model_loaded` indicates inference availability
  - optional `seq_len` may be shown in the banner

### Prediction
- Request: `POST /predict`
- Expected request JSON:
  - `times: number[]`
  - `volumes: number[]`
  - `balloon_status: number[]`
- Expected response JSON fields:
  - `predicted_deviation_percent: number`
  - `predicted_success: boolean`
  - `prob_success` may be null (depends on backend/model behavior)

---

## Live Prediction page walkthrough
### Model health banner
- The UI polls `GET /health` on an interval and shows `Loaded` vs `Unavailable`.
- If the model is unavailable, prediction calls will fail; the UI will record error rows in the Prediction Panel.
- The banner may also show `seq_len` when available. If `seq_len` is shown, it indicates the fixed window length the backend model uses.

### Mode switch
- `Simulation`
- `Manual`

### Common meaning of the safety rule
- The safety rule is based on whether the deviation is within `<= 5%` relative to baseline `V`.

### Key terms
- Baseline volume `V`: CT-derived reference accepted volume used to define in-band/out-of-band.
- Breath-hold plateau: detected when `balloon_status === 4`.
- One-ahead prediction: the UI asks the model to predict the next breath-hold outcome based on the “context” between breath-holds.

---

## How-To: Simulation mode (step-by-step)

### Step-by-step
1. Navigate to the `Live Prediction` page.
2. Select mode: `Simulation`.
3. Choose the input:
   - Patient dropdown (Medical ID)
   - Session Type (`CT` or `TX`)
   - Session dropdown (by session index)
4. Choose playback speed (`1×`, `2×`, `5×`).
5. Click `Play`.

### What the simulation is doing
- The page streams samples in timeline order from the selected session:
  - uses `selectedSession.charts.times`
  - uses `selectedSession.charts.volumes`
  - uses `selectedSession.charts.balloon_status`
- Breath-hold detection relies on:
  - `balloon_status === 4` as the hold/plateau indicator.
- When a hold ends:
  - it computes the mean held volume across the plateau window
  - it records a marker in the “Detected holds” scatter
- Prediction triggering:
  - after a hold ends, the UI determines the “gap/context” that occurs after the previous hold end and before the next hold start
  - once the next hold boundary is known and there is enough context, it calls `POST /predict` using that context window

### Cursor semantics (helps debugging)
- The simulation advances a `cursor` through the selected session’s sample arrays.
- `cursor` is shown as `cursor/baseTimes.length` in the controls.
- If the replay reaches the end of the session, the page will stop streaming updates and no new predictions will be created.

### How “actual” values are computed in simulation
- The page uses the selected patient’s baseline `V` and the detected hold mean volume to compute:
  - actual deviation (relative to baseline)
  - actual in-band/out-of-band outcome using the `<= 5%` rule

### How to interpret results
- Live Volume Chart:
  - shows live replayed volume
  - shows baseline `V` and the `V ± 5%` band when `V` exists
- Prediction Panel:
  - each row corresponds to a predicted hold decision
  - key columns:
    - predicted deviation and predicted success
    - probability (if returned)
    - actual deviation and actual result (computed from detected hold mean and baseline)
    - request latency
- Detected holds scatter:
  - each marker shows a detected hold’s (time, mean held volume)
  - the hold index in the prediction panel corresponds to the ordering of detected holds during the run

### Controls
- `Pause`: stops playback progression.
- `Stop`: resets and clears live charts, hold markers, and predictions.

### If nothing appears in simulation
- Confirm:
  - analysis is loaded (page is not showing the “Upload .dat files first…” message)
  - a patient/session is selected
  - breath-hold segments exist (`balloon_status === 4`) in the selected session
  - `Play` was pressed

## Common simulation failure modes
- Model health is `Unavailable`
  - Prediction calls will fail and you’ll see “Error” rows in the Prediction Panel.
- No breath-hold plateaus detected
  - “Detected holds” will remain empty, and predictions will never be triggered.
- Predictions start appearing but stop early
  - the UI typically needs a context window between two holds; sparse holds can reduce prediction frequency.

---

## How-To: Manual mode (step-by-step)

### Step-by-step
1. Navigate to `Live Prediction`.
2. Select mode: `Manual`.
3. Paste comma-separated volume values into the textarea.
4. Set `Time step (seconds)` (`dt`).
5. Click `Run Prediction`.

### Manual input requirements
- The UI requires at least 8 numeric volume values to trigger a run.
- The UI generates the `times` array internally:
  - `times[i] = i * dt`
- Manual mode provides a constant balloon status array:
  - `balloon_status` is set to all zeros (so manual runs represent a prediction-only scenario, not true hold/gating detection).

### What the UI updates in manual mode
- The live chart is populated from the pasted input values.
- The Prediction Panel is populated from backend predictions.
- “Actual deviation/result” is intentionally empty because there is no detected breath-hold ground truth in manual mode.

### If manual run does nothing
- Ensure your pasted input contains at least 8 valid numbers.
- Ensure `dt` is >= 0.01.

## Common manual failure modes
- Prediction rows show “Error”
  - backend may be offline or model may not be loaded.
- Predicted values are not meaningful
  - because manual mode uses `balloon_status = 0` everywhere, the context does not represent real breath-hold/gating structure.

---

## Interpreting predicted deviation vs success
Remember:
- `predicted_deviation_percent` represents the model’s relative deviation magnitude (percent).
- The “operate” decision uses the safety rule:
  - predicted success is when deviation is `<= 5%`.

When you compare simulation “Pred. result” vs “Actual result”:
- predicted success but actual failure means the model is over-optimistic for that context
- predicted failure but actual success means the model may be overly conservative


## Recommended quick “good run” checklist
- Simulation mode:
  - model health shows Loaded
  - you see breath-hold markers
  - Prediction Panel rows appear during playback
  - Predicted success aligns reasonably with actual in-band outcomes
- Manual mode:
  - you see at least one prediction row
  - predicted deviation/success are rendered
  - latency is non-empty and stable enough for your use case

## Recommended run scenario (typical research flow)
1. Upload a patient’s CT and TX `.dat` files.
2. Open Live Prediction and switch to `Simulation`.
3. Select `Session Type = TX`.
4. Pick a TX session index where you can clearly observe multiple breath-hold plateaus (`balloon_status === 4`).
5. Press `Play` and watch:
   - detected holds first
   - then one-ahead prediction rows and their actual comparisons
6. If predictions never appear, try switching to a different TX session index or verify that breath-hold plateaus exist in the selected session.

