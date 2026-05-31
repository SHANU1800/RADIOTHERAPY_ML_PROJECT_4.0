# Frontend (React) - Tailwind UI (Dark) + Patient Analysis

JavaScript-only React frontend (no TypeScript). Dark-mode UI with Tailwind and charts.

Main workflow:
1. Upload one or more `.dat` files.
2. The frontend calls backend `POST /analyze`.
3. It renders per-patient summaries and per-session graphs + tables (plateaus + one-ahead pairs).

## Run frontend
1. Install dependencies:
```sh
cd frontend
npm install
```
2. Start dev server:
```sh
npm run dev
```
The UI runs on `http://localhost:7575/` and uploads files to the backend at `http://localhost:8000/analyze`.

## Prediction input format
The frontend now primarily uses file upload + analysis:
- backend `POST /analyze` with `multipart/form-data` field name `files`

Note: if the model loads successfully on the backend, the one-ahead pairs will include:
- `predicted_error_pct`
- `predicted_success`

