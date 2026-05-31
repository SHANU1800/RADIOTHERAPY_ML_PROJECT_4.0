# Dataset Analysis (Patient-Wise Breath-Hold Volume)

## What was parsed
For every `.dat` file under `dataset/`, we:
1. Located the start of the numeric time-series by the `HeaderEnd` marker.
2. Parsed only the first 3 time-series columns:
   - `Session Time` (float)
   - `Volume (liters)` (float)
   - `Balloon Valve Status` (int)
3. Segmented breath-hold plateaus as **contiguous runs** where `Balloon Valve Status == 4`.

Within each plateau, we compute:
- `held_volume` = mean(`Volume (liters)`) over samples in the run

## Patient identity (important)
Instead of using folder names (which can be duplicates), patient identity should come from:
- `Medical ID:` field in the `.dat` header

This ensures “divide patient wise, don’t combine” means:
- every training/validation/test split is by `Medical ID`
- every sample is built from a single `Medical ID`

## CT baseline `V`
CT baseline is derived only from CT `.dat` sessions (filename classification by substring; details below):
- Segment CT plateaus using `Balloon Valve Status == 4`
- `V` = mean(held_volume across **all CT breath-hold plateaus** for that patient)

Empirical note: Using `V` from the *first* CT breath-hold only produced extremely sparse acceptance-band labels for most patients; using the mean across all CT plateaus produced much more consistent acceptance labeling.

## Treatment sessions (tx/TRT)
For one-ahead labeling, we consider breath-hold events inside treatment-like `.dat` sessions:
- Treatment filename classification:
  - Tx sessions: filenames containing `tx` (case-insensitive)
  - TRT sessions: filenames containing `trt` (case-insensitive)

## One-ahead label success (±5%)
For consecutive breath-hold plateaus within a treatment `.dat` file:
- plateau `i` is used only to define the time gap / context window for prediction
- plateau `i+1` defines the label

Label for breath-hold `(i+1)`:
- `y(i+1) = 1` if `held_volume(i+1)` is within `V ± 5%`
- equivalently: `abs(held_volume(i+1) - V) / abs(V) <= 0.05`

Why `abs(V)`:
- some patients have negative baseline volumes in the raw sensor scale, so the denominator must be absolute to keep the error band symmetric.

## Patient-wise dataset coverage (from scan)
Patients with CT baseline available (CT->`V` possible):
- `7132024`: overall one-ahead success rate ~ `5.26%`
- `2582024`: overall one-ahead success rate ~ `53.85%`
- `5482024`: overall one-ahead success rate ~ `54.05%`
- `9602024`: overall one-ahead success rate ~ `35.95%`
- `7612024`: overall one-ahead success rate ~ `8.57%`

Patient missing CT baseline:
- `1332024`: no CT `.dat` found (only `sbrt...` sessions), so it cannot be labeled under the “CT baseline `V`” rule. This patient should be excluded from the initial supervised training unless you explicitly redefine baseline computation.

## Breathing cadence / durations (segmentation sanity)
Across patients with CT baseline:
- median breath-hold plateau duration is ~ `14.98s` (matches the dataset’s `session.ini` breath-hold duration of ~15s)
- gap duration between plateaus varies widely; median gap is typically in the range of tens of seconds, with mean gaps increasing when sessions include long baseline breathing intervals.

## Next implementation implication
Because the dataset produces variable-length gaps and (sometimes) variable plateau counts per session:
- a PyTorch dataset should build samples per `(Medical ID, treatment file, hold i -> i+1)` pair
- standardize the input window length via resampling or fixed number of samples (to support real-time inference with a constant input size)

