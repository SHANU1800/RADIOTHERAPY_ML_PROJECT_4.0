"""
Shared constants for the breath-hold analysis pipeline.

These values define the contract between training and runtime so that the
model is trained on the same target distribution as it is evaluated against.
Changing them without retraining will silently produce miscalibrated outputs.
"""
from __future__ import annotations

# Plateau detection
HOLD_STATUS: int = 4
STATUS_SCALE_DIV: float = 5.0

# CT baseline filter:
# Short status==4 segments are typically control noise (verification pulses,
# trigger glitches) rather than clinically meaningful CT acquisition holds.
# A minimum duration filter ensures the baseline is computed from real holds.
#
# Set this value once here and use it everywhere: preprocess.py (training),
# analyze.py (runtime), and any diagnostic script. If you change the value
# you MUST re-run training so the model is consistent with the new baseline.
MIN_CT_BASELINE_HOLD_DURATION_SEC: float = 14.0

# Trend chart filter (frontend visual cleanup only; not used by training):
# Holds shorter than this are kept in raw data but hidden from per-plateau
# trend charts where they would visually dominate. This is independent of
# the baseline filter above.
MIN_TREND_HOLD_DURATION_SEC: float = 1.0

# Model input
DEFAULT_SEQ_LEN: int = 256

# Safety threshold (relative deviation fraction)
DEFAULT_SAFETY_THRESHOLD: float = 0.05
