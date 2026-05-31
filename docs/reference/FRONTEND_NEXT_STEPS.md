# Frontend Audit & Next Steps

## What we already wanted (checklist)
- JavaScript-only React frontend (no TypeScript) using Tailwind + dark theme
- Upload one or more `.dat` files
- Keep patients separated by `Medical ID` (no cross-patient mixing)
- Compute/display:
  - CT baseline `V` (from CT breath-hold plateaus)
  - Acceptance band `V ± 5%`
  - Breath-hold plateaus (`Balloon Valve Status == 4`)
  - One-ahead prediction output per TX pair:
    - predicted deviation (percent) when backend model is available
    - predicted success/fail from the 5% safety rule

Current frontend files that implement this:
- `[frontend/src/context/AnalysisContext.jsx]` (stores analysis + selection state)
- `[frontend/src/components/UploadView.jsx]` (uploads files, calls backend `/analyze` with `multipart/form-data`, falls back to offline parsing, then navigates)
- `[frontend/src/components/PatientExplorer.jsx]` (patient-level baseline + charts/tables)
- `[frontend/src/components/SessionAnalyzer.jsx]` (per-file volume trace + plateau + one-ahead pairs tables)

## Port check (must match)
- Frontend dev server: `http://localhost:7575/`
- Backend API: `http://localhost:8000/`

## End-to-end verification (do this first)
1. Start servers:
   - Run `run_backend_and_frontend.bat`
2. Open:
   - `http://localhost:7575/`
3. Upload exactly one CT file + one TX file for the same patient.
4. Confirm:
   - The app navigates to **Patient Explorer**
   - You see `Baseline V` and the acceptance band
   - You see TX plateaus and one-ahead pairs
   - If the backend model is loaded, `predicted_error_pct` / `predicted_success` should be present (triangle markers + predicted columns not blank)

## Debugging “frontend stays empty after uploading” (targeted steps)
When the upload completes but nothing appears, debug in this order:

### 1) Confirm the upload request actually returns patients
- Open DevTools → **Network**
- Filter by `analyze`
- You should see `POST http://localhost:8000/analyze`
  - Status should be `200`
  - Response JSON must include a non-empty `patients` object

If the status is not `200`, fix that first (CORS, port mismatch, timeout, or parsing error).

### 2) Confirm React state is updated
- Open DevTools → **Console**
- Look for your app’s red error box text (if any)
- If no red box exists, your request may be failing and falling back without producing patients

### 3) Validate filename classification (CT vs TX)
Backend + offline parser decide CT/TX by filename substring:
- CT: filenames containing `ct` but not `tx`/`sbrt`
- TX: filenames containing `tx` or `trt`

If your files don’t include those substrings (or naming is unusual), the UI may show `0 patient(s) loaded` even though parsing succeeded.

## If you need to patch code (most likely place)
Most upload-related issues should be fixed in:
- `[frontend/src/components/UploadView.jsx]`

Common failure modes to look for:
- CORS/origin mismatch after changing frontend port
- axios multipart request formatting (multipart boundary)
- timeout too short for large `.dat` files
- drag/drop or file filter accidentally removing `.dat` files

