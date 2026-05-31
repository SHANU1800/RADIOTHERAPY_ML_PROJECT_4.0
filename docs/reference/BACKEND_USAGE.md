# Backend Usage (FastAPI + PyTorch)

## 1) Preprocess dataset into patient-wise samples
Creates:
- `backend/data/index.json`
- `backend/data/processed/patient_<MedicalID>.npz`

Command:
```sh
python -m backend.training.preprocess --dataset_dir ./dataset --output_dir ./backend/data --seq_len 256
```

## 2) Train the model
Trains a small 1D-CNN model that regresses the **relative deviation error** for the next breath-hold, and then applies the safety rule `error <= 5%`.
Saves:
- `backend/models/model.pt`
- `backend/models/config.json` (includes `volume_mean`/`volume_std` for inference normalization)

Command:
```sh
python -m backend.training.train --processed_dir ./backend/data/processed --index_path ./backend/data/index.json --epochs 25
```

## 3) Run FastAPI for real-time inference
Command:
```sh
uvicorn backend.app.main:app --reload --host 0.0.0.0 --port 8000
```

## 4) Prediction API
`POST /predict`

Request JSON:
```json
{
  "times": [0.0, 0.02, ...],
  "volumes": [0.82, 0.81, ...],
  "balloon_status": [1, 1, 2, 2, ...]
}
```

Response JSON:
```json
{
  "predicted_deviation_percent": 3.2,
  "predicted_success": true,
  "prob_success": null
}
```

## Notes / current constraints
- Samples are created using breath-hold plateaus defined by `Balloon Valve Status == 4`.
- For one-ahead labeling, success is computed for plateau `i+1` relative to CT baseline `V ± 5%`.
- Patients without CT baseline are excluded under the current CT->`V` rule.

## File upload analysis
`POST /analyze`

Use a `multipart/form-data` request with field name `files` (multiple files allowed).

The response groups parsed sessions by `Medical ID`, computes CT baseline `V`, segments breath-hold plateaus (`Balloon Valve Status == 4`), and for each TX session generates one-ahead pairs with:
- `actual_error_pct` / `actual_success`
- `predicted_error_pct` / `predicted_success` (if the model is loaded)

