# Target Definition: One-Ahead Breath-Hold Success

## Task framing
We predict whether a patient will successfully complete the **next** breath-hold in the context of radiotherapy gating.

Training examples are **patient-wise** (no mixing patients in a single sample).

## Breath-hold event indexing
Let `i` index breath-hold events in temporal order within a given patient/session timeline.
- Breath-hold `i` corresponds to the time interval where `Balloon Valve Status == 4`.
- Held volume for breath-hold `i` is estimated from `Volume (liters)` samples within that interval.

## Baseline accepted volume `V` (from CT baseline)
`V` is computed from the patient’s baseline CT session(s) using breath-hold plateau values (`Balloon Valve Status == 4`) as follows:

- Segment all CT breath-hold plateaus as contiguous runs where `Balloon Valve Status == 4`.
- Compute each plateau’s held volume as the mean of `Volume (liters)` inside the plateau.
- Set `V` to the mean of those CT plateau held volumes across the patient.

## Label definition (one-ahead)
The model is trained to predict the acceptance of the **next** breath-hold `i+1`:

`y(i+1) = 1` if `held_volume(i+1)` is within `V ± 5%`, else `0`

More explicitly:
- Define held-volume plateau estimate `H(i+1)` from `Volume (liters)` during `Balloon Valve Status == 4` for breath-hold `(i+1)`.
- Define acceptance band:
  - lower = `V * 0.95`
  - upper = `V * 1.05`
- Label:
  - `y(i+1) = 1` if `lower <= H(i+1) <= upper`
  - otherwise `y(i+1) = 0`

## Input window intent (as selected)
For one-ahead prediction, the input should represent the state after breath-hold `i` ends and before breath-hold `i+1` begins:
- Include the free-breathing interval after hold `i` ends
- Stop just before hold `i+1` plateau begins
- Do not use samples from the `i+1` plateau itself for predicting its label

Implementation detail (to be standardized):
- Use `Balloon Valve Status == 4` to locate boundaries.
- Extract features over the gap interval between plateaus.

## Metrics to align with the acceptance rule
Because the target is a thresholded success event, preferred evaluation metrics include:
- classification metrics (accuracy / precision / recall / F1)
- calibration of “success probability”

Deviation is the error magnitude:
- `error(i+1) = abs(H(i+1) - V) / abs(V)`
- and the “operate” condition is `error(i+1) <= 0.05`

So continuous metrics can report mean/median `error(i+1)` in addition to classification metrics.

