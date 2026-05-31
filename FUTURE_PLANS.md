# FUTURE_PLANS.md — RDT Dashboard Roadmap (Per Page)

## Purpose
This roadmap documents the next improvements per UI page/view. It is aligned with the structure of the app today:
`Upload & Overview`, `Patient Explorer`, `Session Analyzer`, `Comparative Analytics`, `Live Prediction`.

## Guiding principles
- Keep patient separation strict (no cross-patient mixing in metrics or prediction windows).
- Ground “success” in the safety rule: held volume must be within `V ± 5%`.
- Use consistent terminology everywhere: baseline volume `V`, breath-hold plateaus (`Balloon Valve Status == 4`), one-ahead prediction.

---

## Cross-cutting roadmap items (apply to all pages)
- Create a single, consistent “Analysis Definitions” callout component that explains:
  - what baseline `V` means
  - how breath-hold plateaus are detected (`Balloon Valve Status == 4`)
  - the safety rule (`<= 5%` deviation)
  - the meaning of “one-ahead” (predicting the next breath-hold event)
- Add a unified “Data availability” indicator:
  - show whether CT baseline `V` is present
  - show whether TX one-ahead pairs are present
  - show whether ML predictions are present (model loaded vs not loaded)
- Reduce “empty states” confusion:
  - when results are empty, show the most likely reason and how to fix it (naming, missing CT, insufficient plateaus, model unavailable)
- Add a global “Safety threshold” setting for experimentation:
  - keep default at `5%`
  - allow running the UI with other thresholds without changing training logic
- Improve exports:
  - always include patient id and session filename in exports
  - include units (liters, seconds, percent) in CSV headers
  - ensure export buttons work even when some series are null (model not loaded)
- Improve performance for long sessions:
  - chart downsampling controls
  - “freeze chart” rendering mode for very large traces
  - make sure charts don’t block interaction while computing derived arrays
- Add basic interaction consistency:
  - clicking a row/point should select and highlight the same underlying plateau/pair across all related components
  - make keyboard navigation possible for key selection elements (dropdowns, tables)

## 1) Upload & Overview (`upload`)

### Goal
Reduce friction to get usable analyses quickly and correctly.

### Roadmap
- Add a “What files do I need?” help card showing CT/TX naming expectations and examples (e.g. `_ct.dat`, `_tx*.dat`).
- Add explicit “Upload mode” explanation (backend vs offline parsing) and what changes when the backend is unavailable.
- Add pre-flight validation messages with actionable next steps:
  - “No patient detected” explanation (missing `Medical ID` header or wrong file format)
  - “CT baseline missing for patient” explanation (no CT file matched, or no hold plateaus detected in CT)
  - “No TX pairs available” explanation (not enough breath-hold plateaus in TX)
- Improve navigation cues after successful upload (what you’ll see next in `Patient Explorer`).
- Add expected runtime/performance notes for large `.dat` uploads and what “processing…” means.
- Improve file classification feedback:
  - show detected file type (CT/TX) clearly in the “Uploaded Files” table
  - flag filenames that match both patterns or match neither pattern
- Add selection-based workflow:
  - after upload, let the user pick which patient/session to open first
  - support “Open first CT” and “Open first TX” quick buttons
- Add audit/debug controls (visible to advanced users):
  - show backend error category when falling back to offline parsing
  - optionally log the filenames and predicted patient ids used for analysis

### Definition of done
A new user can upload the right inputs and understand why results may be missing without reading code.

---

## 2) Patient Explorer (`patient`)

### Goal
Make baseline quality and per-patient performance understandable at a glance.

### Roadmap
- Add a short interpretation section under baseline cards:
  - meaning of `Baseline V`
  - meaning of the `±5%` acceptance band
- Add “Where these numbers come from” callouts for:
  - success rate
  - mean actual error
  - counts of plateaus/pairs (as shown in the UI)
- Add chart-level microcopy next to key visuals:
  - which series is actual vs predicted
  - how to read the deviation scatter
- Add an “Export what?” clarification for any export actions (what CSV includes, indexing meaning, units).
- Improve targeted UX for edge cases:
  - patient selected but no CT baseline
  - patient selected but no TX plateaus
  - model not loaded (predicted series missing/disabled)
- Add a compact “Session health summary” per patient:
  - CT sessions count
  - TX sessions count
  - total detected breath-hold plateaus
  - total one-ahead pairs generated
- Add calibration-style views (for research users):
  - plot predicted success frequency vs actual success (bin by predicted probability when available)
  - if `prob_success` is missing, hide calibration sections automatically
- Add drill-down from charts:
  - click a scatter point to focus the corresponding hold/pair details in a table section

### Definition of done
User can explain “what success means” and “how to interpret the plots” for a single patient in under a minute.

---

## 3) Session Analyzer (`session`)

### Goal
Help users analyze a single CT/TX session deeply with consistent, explainable chart panels.

### Roadmap
- Standardize chart headers/tooltips across all panels:
  - axis units
  - units/definition for each derived metric
- Add an “analysis legend” section near the top that reuses the same meanings as the charts:
  - breath-hold plateaus (`Balloon Valve Status == 4`)
  - how one-ahead pairs map to the displayed table rows
- Expand the explanation of “detected holds” into plain language (short but concrete).
- Add troubleshooting callouts for sparse outputs:
  - why a trend/FFT chart may be empty
  - why no predictions may occur for that session window
- Add “context window” transparency:
  - show which time range was used as context to predict the next hold
  - show the indices that define the window (before/after breath-hold boundaries)
- Add an explicit “Acceptance logic” mini panel:
  - show `V - 5%`, `V`, `V + 5%`
  - show whether each plateau/pair falls inside/outside the band
- Add performance options:
  - allow switching between full-resolution vs downsampled display
  - allow toggling expensive derived panels (FFT, heatmaps) for large sessions

### Definition of done
Every new derived panel has a human-readable explanation and the user knows when outputs will be empty.

---

## 4) Comparative Analytics (`comparative`)

### Goal
Let users compare patients quickly and identify which patients deserve deeper review.

### Roadmap
- Add a “comparison scope” clarification:
  - which metrics are computed across patients
  - how patient-level baseline `V` impacts error/deviation interpretation
- Add tooltip explanations for each chart:
  - baseline distribution
  - success rate
  - mean actual vs mean predicted error availability
  - CT vs TX plateau counts
- Improve navigation flow:
  - clicking a patient in the comparative table should navigate with that patient preselected
- Improve predicted-vs-actual clarity:
  - add a callout explaining that predicted metrics may be null/unavailable depending on model load
- Add filtering guidance:
  - highlight “usable” patients (those with CT baseline and TX pairs)
  - optional focus on patients with model predictions available
- Add ranking explainability:
  - show the ranking metric name and how it is computed
  - show the sample counts behind ranking values

### Definition of done
Users can interpret each comparative chart without confusing predicted vs actual fields.

---

## 5) Live Prediction (`realtime`)

### Goal
Turn real-time inference into something users can operate, debug, and interpret reliably.

### Roadmap
- Add an “operation model” explanation:
  - simulation mode replays a loaded session (and can compute “actual” using baseline `V`)
  - manual mode uses pasted values (prediction-only)
- Add a “prediction timing” explanation:
  - when the UI triggers `POST /predict` during simulation
  - what the “hold index” represents in the prediction panel
- Add a “what the UI shows” mapping:
  - model health banner meaning
  - baseline `V` band behavior in the live chart
  - how to interpret prediction panel fields and failures
- Add failure-mode notes:
  - backend offline / model unavailable
  - prediction timeouts / request failures
  - missing baseline `V` => actual deviation unavailable (where applicable)
- Add usability improvements for live runs:
  - disable “Play” when no breath-hold plateaus are detected
  - show “reason for no prediction calls” in a dedicated panel
- Add run history and export:
  - export the Prediction Panel table as CSV including timestamp, latency, and mode
  - add a simple “Run ID” so multiple replays can be compared
- Add context window visualization:
  - overlay context window boundaries on the live chart
  - show how much time/context is used for each `POST /predict`
- Add interpretation aids:
  - add a small summary under the scoreboard:
    - predicted success rate
    - actual success rate (simulation only)
    - mismatch rate (predicted success != actual success)

### Definition of done
A user can run both simulation and manual modes and explain at least two key UI signals for interpretation.

