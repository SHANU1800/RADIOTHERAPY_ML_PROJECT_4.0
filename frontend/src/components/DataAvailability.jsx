import React from 'react'
import { useAnalysis } from '../context/AnalysisContext'

/**
 * Shows at a glance: CT baseline V, TX one-ahead pairs, model predictions availability.
 * Rendered in Patient Explorer and Session Analyzer.
 */
export default function DataAvailability({ modelLoaded = null }) {
  const { derived, state } = useAnalysis()
  const { selectedPatient } = derived

  const hasCtBaseline = selectedPatient?.baseline_V != null && isFinite(selectedPatient.baseline_V)
  const hasTxPairs = (selectedPatient?.sessions?.tx ?? []).some(s => (s.pairs_one_ahead?.length ?? 0) > 0)
  const hasPredictions = hasTxPairs && (selectedPatient?.sessions?.tx ?? []).some(s =>
    (s.pairs_one_ahead ?? []).some(p => p.predicted_error_pct != null)
  )

  const indicators = [
    {
      label: 'CT Baseline V',
      ok: hasCtBaseline,
      okText: `${selectedPatient?.baseline_V?.toFixed(3)} L`,
      failText: 'Missing — upload CT file for this patient',
    },
    {
      label: 'TX One-Ahead Pairs',
      ok: hasTxPairs,
      okText: `${(selectedPatient?.sessions?.tx ?? []).reduce((a, s) => a + (s.pairs_one_ahead?.length ?? 0), 0)} pairs`,
      failText: 'No pairs — TX session needs ≥2 breath-hold plateaus',
    },
    {
      label: 'ML Predictions',
      ok: modelLoaded === null ? hasPredictions : modelLoaded,
      okText: 'Available',
      failText: modelLoaded === false ? 'Model not loaded on backend' : 'Not present in analysis',
    },
  ]

  return (
    <div className="flex flex-wrap gap-2">
      {indicators.map(({ label, ok, okText, failText }) => (
        <div
          key={label}
          className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs ${ok ? 'border-emerald-700/40 bg-emerald-900/20' : 'border-red-700/40 bg-red-900/20'}`}
          title={ok ? okText : failText}
        >
          <span className={`w-1.5 h-1.5 rounded-full ${ok ? 'bg-emerald-400' : 'bg-red-400'}`} />
          <span className={ok ? 'text-emerald-300' : 'text-red-300'}>{label}</span>
          <span className="text-gray-400 font-mono">{ok ? okText : '✗'}</span>
        </div>
      ))}
    </div>
  )
}
