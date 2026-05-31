# RDT Dashboard: Graph Expansion + More Analysis + Real-Time Prediction

Enhance the existing RDT Research Dashboard with three major additions:
1. **Expandable / zoomable charts** across all pages
2. **Richer analysis panels** in the Session Analyzer
3. **A brand-new "Live Prediction" page** for real-time inference

---

## Proposed Changes

### Frontend Infrastructure

#### [MODIFY] [tailwind.config.js](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/tailwind.config.js)
- No changes needed (existing config is sufficient)

#### [MODIFY] [index.css](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/src/index.css)
- Add `.chart-modal-overlay`, `.chart-modal-container` CSS classes for the fullscreen chart modal
- Add animation keyframes for slide-up modal

#### [MODIFY] [App.jsx](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/src/App.jsx)
- Register the new `realtime` view and route it to `<RealtimePrediction />`
- Add the installed chartjs-plugin-zoom registration at the top

#### [MODIFY] [AnalysisContext.jsx](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/src/context/AnalysisContext.jsx)
- Add `'realtime'` as a valid view string

#### [MODIFY] [Sidebar.jsx](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/src/components/Sidebar.jsx)
- Add "Live Prediction" nav item with a pulse/radio icon

---

### Shared Chart Component

#### [NEW] [ExpandableChart.jsx](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/src/components/ExpandableChart.jsx)
A reusable wrapper component that:
- Renders any Chart.js chart in a card with an expand button (⛶)
- When expanded, opens a fullscreen modal with the same chart at full size
- Provides a built-in "height" toggle: compact (160px) / normal (280px) / expanded (480px)
- Integrated `chartjs-plugin-zoom` for pan/zoom on the modal view

---

### Session Analyzer Enhancements

#### [MODIFY] [SessionAnalyzer.jsx](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/src/components/SessionAnalyzer.jsx)
Add the following new panels (all wrapped in `<ExpandableChart>`):

1. **Volume Deviation Trend** — Scatter/line of `|(held_vol - baseline)| / baseline * 100` per plateau index
2. **Hold Duration Trend** — Line chart showing hold duration (seconds) per plateau index  
3. **Breathing Rate Estimate** — Bar chart: 60 / inter-plateau-gap in seconds → approx. breaths-per-minute
4. **Stats Summary Card** — A rich stats panel: mean ± std, median, min, max for held volumes & durations
5. **Plateau Success Heatmap** — Small colored tiles, green = in-band, red = out-of-band, per plateau
6. **FFT Spectral Panel** — FFT of the raw volume trace to reveal dominant breathing frequency

All existing panels (volume trace, balloon status, plateau table, gap table, pairs table) now use `<ExpandableChart>` for the chart portions.

---

### Real-Time Prediction Page

#### [NEW] [RealtimePrediction.jsx](file:///c:/Users/ritan/Desktop/RDT_FINAL/frontend/src/components/RealtimePrediction.jsx)
A full-feature live-inference page:

| Section | Detail |
|---|---|
| **Model Health Banner** | Polls `GET /health` on mount, shows green/red indicator |
| **Mode Toggle** | "Simulation" mode (replay a loaded session) or "Manual" mode (paste/type volume series) |
| **Simulation Controls** | Patient + session selectors from loaded analysis; playback speed (1×, 2×, 5×); play/pause/stop |
| **Live Volume Chart** | Grows in real-time, markers for detected hold events, color band for baseline ±5% |
| **Prediction Panel** | For each completed hold, calls `POST /predict` and shows deviation %, success badge, latency |
| **Running Scoreboard** | Cumulative success %, total holds tried, current streak |
| **Manual Input** | Textarea to paste comma-separated volume values with a time-step input, then click "Run Prediction" |

The simulation replays the session at `n×` real-time using `setInterval`. On each tick it advances the chart by one sample. When a hold segment (status=4) ends, it collects the preceding context window and calls the `/predict` API.

---

### Backend Enhancement

#### [MODIFY] [main.py](file:///c:/Users/ritan/Desktop/RDT_FINAL/backend/app/main.py)
- Add `GET /stats/{patient_id}/{session_type}/{session_index}` endpoint returning computed stats (mean/std/median of volumes, durations, gaps) for a specific session — enables the Stats panel without re-uploading files
- Add `prob_success` float field to [PredictResponse](file:///c:/Users/ritan/Desktop/RDT_FINAL/backend/app/schemas.py#14-19) (already in schema, just wire it up from model logits if available)

#### [MODIFY] [schemas.py](file:///c:/Users/ritan/Desktop/RDT_FINAL/backend/app/schemas.py)
- No schema changes needed; `prob_success` is already optional

---

## Verification Plan

### Manual Test Steps

1. **Start the app** — run [run_backend_and_frontend.bat](file:///c:/Users/ritan/Desktop/RDT_FINAL/run_backend_and_frontend.bat)
2. **Upload .dat files** on the Upload page
3. **Session Analyzer graphs** — open Session Analyzer:
   - Click the expand icon (⛶) on the Volume Trace card → fullscreen modal appears
   - In the modal, scroll-wheel to zoom, drag to pan
   - Toggle compact/normal/expanded heights
   - Verify all new analysis panels render without errors: Volume Deviation Trend, Duration Trend, Breathing Rate, Stats, Heatmap, FFT
4. **Live Prediction page** — click "Live Prediction" in sidebar:
   - Model health banner shows correct status
   - Select a patient + session, press Play in Simulation mode
   - Watch the volume chart grow in real time
   - Confirms prediction calls are shown in the Prediction Panel
   - Try Manual mode: paste comma-separated volumes, click "Run Prediction"
5. **Comparative View** — confirm existing views still work (no regressions)

### No automated tests exist in this project.
