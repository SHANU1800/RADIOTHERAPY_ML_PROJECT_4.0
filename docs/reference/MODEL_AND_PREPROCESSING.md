# Model + Preprocessing Decisions (Current Implementation)

## Breath-hold segmentation (data → plateaus)
In every `.dat` time series:
- A breath-hold plateau is a contiguous run where `Balloon Valve Status == 4`.
- For each plateau, held volume `H` is computed as `mean(Volume (liters))` over samples in the run.

## Baseline accepted volume `V` (CT → baseline)
- CT baseline `V` is computed per `Medical ID` by taking the mean of `H` over **all CT breath-hold plateaus** available for that patient.
- Acceptance band uses the relative deviation:
  - `abs(H_next - V) / abs(V) <= 0.05`

## One-ahead training samples (plateau i → predict plateau i+1)
Within a treatment-like `.dat` session (tx/TRT):
- plateaus are sorted by time
- each consecutive pair `(i, i+1)` creates one training sample
- the time-series context window is:
  - from right after the end of plateau `i`
  - until right before the start of plateau `i+1`

## Fixed-length context resampling
Because real gaps are variable-length, the context window is resampled to a fixed length:
- `seq_len = 256`
- context features are resampled using linear interpolation over time

## Model input channels
The current model consumes 2 channels per time step:
- channel 0: volume (liters), normalized during training (mean/std computed on training patients only)
- channel 1: balloon status scaled to `[0,1]` via `status / 5`

## Target (error) and safety rule
The training target is the **continuous deviation (error)** for the next breath-hold:
- `error(i+1) = abs(H(i+1) - V) / abs(V)`  (a relative error fraction, where `0.05 == 5%`)

At inference time we apply the safety decision:
- `predicted_success = (predicted_error <= 0.05)`

We still keep a binary `y` derived from the same rule for reporting classification-style metrics.

## Dataset exclusion rule (for now)
- Patients with no CT baseline (no CT `.dat` files) are excluded from supervised training under the CT->`V` rule.

