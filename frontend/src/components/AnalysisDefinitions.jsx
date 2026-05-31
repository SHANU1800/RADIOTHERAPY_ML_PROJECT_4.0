import React, { useState } from 'react'
import { useAnalysis } from '../context/AnalysisContext'

/**
 * Collapsible "Analysis Definitions" callout.
 * Explains baseline V, breath-hold detection, safety rule, and one-ahead prediction.
 * Also shows the current safety threshold and lets the user change it.
 */
export default function AnalysisDefinitions({ compact = false }) {
  const { state, dispatch } = useAnalysis()
  const { safetyThresholdPct } = state
  const [open, setOpen] = useState(!compact)
  const [editThreshold, setEditThreshold] = useState(false)
  const [draft, setDraft] = useState(String(safetyThresholdPct))

  function applyThreshold() {
    const v = parseFloat(draft)
    if (isFinite(v) && v > 0 && v <= 50) {
      dispatch({ type: 'SET_THRESHOLD', payload: v })
    } else {
      setDraft(String(safetyThresholdPct))
    }
    setEditThreshold(false)
  }

  return (
    <div className="glass rounded-2xl border border-blue-800/30 overflow-hidden">
      <button
        className="w-full flex items-center justify-between px-5 py-3 text-left hover:bg-white/5 transition-colors"
        onClick={() => setOpen(o => !o)}
      >
        <span className="flex items-center gap-2 text-sm font-semibold text-blue-300">
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <circle cx="12" cy="12" r="10" />
            <path strokeLinecap="round" d="M12 8h.01M12 12v4" />
          </svg>
          Analysis Definitions
        </span>
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-400 font-mono bg-blue-900/40 px-2 py-0.5 rounded-lg border border-blue-700/40">
            Safety ≤ {safetyThresholdPct}%
          </span>
          <svg
            className={`w-4 h-4 text-gray-400 transition-transform ${open ? 'rotate-180' : ''}`}
            viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </div>
      </button>

      {open && (
        <div className="px-5 pb-5 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 border-t border-white/5 pt-4">
          <DefBlock
            color="blue"
            icon="V"
            title="Baseline Volume (V)"
            body="The accepted reference breath-hold volume for a patient. Computed as the mean of held volumes across all CT breath-hold plateaus. Unique per patient — never shared across patients."
          />
          <DefBlock
            color="emerald"
            icon="4"
            title="Breath-Hold Detection"
            body="A plateau is detected when Balloon Valve Status = 4. Mean held volume is averaged across all samples in the plateau window. Plateaus with fewer than 3 samples are discarded."
          />
          <DefBlock
            color="amber"
            icon={`≤${safetyThresholdPct}%`}
            title="Safety Rule"
            body={`The operation is considered safe when the relative deviation from V is within ${safetyThresholdPct}%. Formula: |held_volume − V| / |V| × 100. Below ${safetyThresholdPct}% = OK (green), above = Fail (red).`}
          />
          <DefBlock
            color="purple"
            icon="i+1"
            title="One-Ahead Prediction"
            body="The model predicts whether the next breath-hold (i+1) will be within the safety band. Context window: the free-breathing interval after hold i ends and before hold i+1 begins. Output: predicted_deviation_percent + predicted_success."
          />
        </div>
      )}

      {open && (
        <div className="px-5 pb-4 flex items-center gap-3 border-t border-white/5 pt-3">
          <span className="text-xs text-gray-400">Safety threshold (for UI display only, does not retrain model):</span>
          {editThreshold ? (
            <div className="flex items-center gap-2">
              <input
                className="w-16 bg-surface-800 border border-white/20 rounded-lg px-2 py-1 text-xs text-gray-100 focus:outline-none focus:border-blue-500"
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') applyThreshold(); if (e.key === 'Escape') { setEditThreshold(false); setDraft(String(safetyThresholdPct)) } }}
                autoFocus
              />
              <span className="text-xs text-gray-400">%</span>
              <button onClick={applyThreshold} className="text-xs px-2 py-1 bg-blue-600 hover:bg-blue-500 rounded-lg text-white">Apply</button>
              <button onClick={() => { setEditThreshold(false); setDraft(String(safetyThresholdPct)) }} className="text-xs px-2 py-1 bg-surface-700 hover:bg-surface-600 rounded-lg text-gray-300">Cancel</button>
            </div>
          ) : (
            <button
              onClick={() => setEditThreshold(true)}
              className="text-xs text-blue-400 hover:text-blue-200 underline underline-offset-2"
            >
              Change ({safetyThresholdPct}%)
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function DefBlock({ color, icon, title, body }) {
  const colorMap = {
    blue: 'border-blue-700/40 bg-blue-900/20 text-blue-300',
    emerald: 'border-emerald-700/40 bg-emerald-900/20 text-emerald-300',
    amber: 'border-amber-700/40 bg-amber-900/20 text-amber-300',
    purple: 'border-purple-700/40 bg-purple-900/20 text-purple-300',
  }
  return (
    <div className={`rounded-xl border p-3 ${colorMap[color]}`}>
      <div className="flex items-center gap-2 mb-2">
        <span className="font-mono font-bold text-xs px-1.5 py-0.5 rounded bg-black/30">{icon}</span>
        <span className="text-xs font-semibold">{title}</span>
      </div>
      <p className="text-[11px] text-gray-300 leading-relaxed">{body}</p>
    </div>
  )
}
