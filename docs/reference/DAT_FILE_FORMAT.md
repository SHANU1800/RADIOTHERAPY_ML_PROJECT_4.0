# Dataset Artifact Format: `.dat` Breathing Traces

## Where this appears in your repo
- Under each patient/session folder inside `dataset/`.
- Common baseline naming:
  - baseline CT: `*_ct.dat` (sometimes `*_ct1.dat`, `*_ct...dat`)
  - treatment traces: `*_tx*.dat` (e.g. `*_tx1.dat`, `*_tx-2..dat`, etc.)

## File structure
Each `.dat` file has:
1. A plain-text header
2. A marker line: `HeaderEnd`
3. A semicolon-separated table with time-series samples until EOF

### Header marker
- In the code seen in notebooks, the data start index is computed by finding the line `HeaderEnd\n` and reading everything after it.

### Data table columns
Notebook parsing consistently assigns these columns:
- `Session Time`
- `Volume (liters)`
- `Balloon Valve Status`
- `Patient Switch`
- `Gating Mode`
- `Gating Status`
- `Relay State`

The sampling is time-series: each row is one sample at that `Session Time`.

## `Balloon Valve Status` legend (breath-hold plateau)
From the notebook markdown in `dataset/Benny Martis/Untitled.ipynb`, `Balloon Valve Status` has 5 discrete states:
- `1` = Deflated
- `2` = Ready to inflate at inhale threshold
- `3` = Ready to inflate at exhale threshold
- `4` = Inflated (breath-hold plateau)
- `5` = Fault

### How notebooks detect breath-hold plateau
- Breath-hold samples are those where `Balloon Valve Status == 4`.
- Breath-hold held-volume value is taken from `Volume (liters)` during that plateau.

### How breath holds are counted (active participation)
In the same notebook, the “active patient participation” filter is:
- `active_df = df[df["Patient Switch"] == 1]`

Breathing event counting uses a simple transition heuristic:
- `breaths = ((active_df["Balloon Valve Status"].shift(1) == 1) & (active_df["Balloon Valve Status"].isin([2, 4]))).sum()`

## Value parsing notes
- The raw `.dat` samples are semicolon-delimited.
- Notebook logic converts:
  - `Session Time` and `Volume (liters)` to floats
  - `Balloon Valve Status` to int
  - `Patient Switch` to int
- Missing gating/realy fields appear as `-` and can be ignored or handled via string-to-int encoding.

