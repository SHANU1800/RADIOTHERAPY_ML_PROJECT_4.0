import React, { useMemo } from 'react'
import {
  Chart as ChartJS, LineElement, PointElement, LinearScale, CategoryScale,
  BarElement, ScatterController, Tooltip, Legend,
} from 'chart.js'
import { Line, Bar, Scatter } from 'react-chartjs-2'
import { useAnalysis } from '../context/AnalysisContext'
import StatCard from './StatCard'
import ExportButton from './ExportButton'
import AnalysisDefinitions from './AnalysisDefinitions'
import DataAvailability from './DataAvailability'
import { histogram, summarize } from '../utils/stats'

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, BarElement, ScatterController, Tooltip, Legend)

function safeNum(n) {
  if (n === null || n === undefined) return null
  const x = Number(n)
  return Number.isFinite(x) ? x : null
}
function fmt(n, d = 3) {
  const v = safeNum(n)
  return v === null ? '—' : v.toFixed(d)
}

const darkChartDefaults = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { labels: { color: '#9ca3af', font: { size: 11 } } },
    tooltip: {
      backgroundColor: 'rgba(2, 6, 23, 0.92)',
      titleColor: '#fff',
      bodyColor: '#e5e7eb',
      borderColor: 'rgba(96,165,250,0.25)',
      borderWidth: 1,
    },
  },
  scales: {
    x: { ticks: { color: '#6b7280' }, grid: { color: 'rgba(148,163,184,0.08)' } },
    y: { ticks: { color: '#6b7280' }, grid: { color: 'rgba(148,163,184,0.08)' } },
  },
}

export default function PatientExplorer({ onNavigate }) {
  const { state, dispatch, derived } = useAnalysis()
  const { selectedPatient, sessions, selectedSession, patients } = derived
  const { selectedPatientId, selectedSessionType, selectedSessionIndex, analysis, safetyThresholdPct } = state

  const thresholdFrac = safetyThresholdPct / 100
  const baselineV = safeNum(selectedPatient?.baseline_V)
  const lowBand = baselineV !== null ? baselineV * (1 - thresholdFrac) : null
  const highBand = baselineV !== null ? baselineV * (1 + thresholdFrac) : null

  const hasCtBaseline = baselineV !== null
  const ctSessions = selectedPatient?.sessions?.ct ?? []
  const txSessions = selectedPatient?.sessions?.tx ?? []

  const allPairs = useMemo(() => {
    if (!selectedPatient) return []
    return txSessions.flatMap(s => s.pairs_one_ahead ?? [])
  }, [selectedPatient, txSessions])

  const allPlateaus = useMemo(() => {
    if (!selectedPatient) return []
    const ct = ctSessions.flatMap(s =>
      (s.plateaus ?? []).map(p => ({ ...p, sessionType: 'CT', filename: s.filename }))
    )
    const tx = txSessions.flatMap(s =>
      (s.plateaus ?? []).map(p => ({ ...p, sessionType: 'TX', filename: s.filename }))
    )
    return [...ct, ...tx]
  }, [selectedPatient, ctSessions, txSessions])

  const txPlateaus = useMemo(() => {
    if (!selectedPatient) return []
    return txSessions.flatMap(s => s.plateaus ?? [])
  }, [selectedPatient, txSessions])

  // Check if any pair has predicted data / prob_success
  const hasPredictions = allPairs.some(p => p.predicted_error_pct !== null && p.predicted_error_pct !== undefined)
  const hasProbSuccess = allPairs.some(p => p.prob_success !== null && p.prob_success !== undefined)

  const plateauBarData = useMemo(() => {
    if (!txPlateaus.length) return null
    const labels = txPlateaus.map((_, i) => `H${i + 1}`)
    const data = txPlateaus.map(p => safeNum(p.held_volume_mean))
    const datasets = [
      {
        label: 'Held Volume (L)',
        data,
        backgroundColor: data.map(v =>
          v !== null && baselineV !== null && Math.abs(v - baselineV) / Math.abs(baselineV) <= thresholdFrac
            ? 'rgba(34,197,94,0.55)'
            : 'rgba(239,68,68,0.55)'
        ),
        borderColor: data.map(v =>
          v !== null && baselineV !== null && Math.abs(v - baselineV) / Math.abs(baselineV) <= thresholdFrac
            ? 'rgba(34,197,94,0.9)'
            : 'rgba(239,68,68,0.9)'
        ),
        borderWidth: 1,
        borderRadius: 4,
      },
    ]
    if (lowBand !== null) {
      datasets.push({ label: `V−${safetyThresholdPct}%`, data: new Array(labels.length).fill(lowBand), type: 'line', borderColor: '#facc15', borderDash: [5, 3], pointRadius: 0, borderWidth: 1.5 })
      datasets.push({ label: `V+${safetyThresholdPct}%`, data: new Array(labels.length).fill(highBand), type: 'line', borderColor: '#facc15', borderDash: [5, 3], pointRadius: 0, borderWidth: 1.5 })
      datasets.push({ label: 'Baseline V', data: new Array(labels.length).fill(baselineV), type: 'line', borderColor: '#60a5fa', borderDash: [8, 4], pointRadius: 0, borderWidth: 2 })
    }
    return { labels, datasets }
  }, [txPlateaus, baselineV, lowBand, highBand, safetyThresholdPct, thresholdFrac])

  const scatterData = useMemo(() => {
    if (!allPairs.length) return null
    const actual = allPairs.map((r, i) => ({ x: i + 1, y: safeNum(r.actual_error_pct) ?? 0 }))
    const pred = allPairs.filter(r => r.predicted_error_pct !== null).map((r, i) => ({ x: i + 1, y: safeNum(r.predicted_error_pct) ?? 0 }))
    const datasets = [
      {
        label: 'Actual Error % (circle)',
        data: actual,
        backgroundColor: actual.map(p => p.y <= safetyThresholdPct ? 'rgba(34,197,94,0.8)' : 'rgba(239,68,68,0.8)'),
        pointRadius: 5,
      },
    ]
    if (pred.length) {
      datasets.push({ label: 'Predicted Error % (triangle)', data: pred, backgroundColor: 'rgba(96,165,250,0.7)', pointStyle: 'triangle', pointRadius: 6 })
    }
    return { datasets }
  }, [allPairs, safetyThresholdPct])

  const histData = useMemo(() => {
    const errors = allPairs.map(r => safeNum(r.actual_error_pct)).filter(v => v !== null)
    if (!errors.length) return null
    const { labels, counts } = histogram(errors, 10)
    return {
      labels,
      datasets: [{ label: 'Count', data: counts, backgroundColor: 'rgba(139,92,246,0.55)', borderColor: 'rgba(139,92,246,0.9)', borderWidth: 1, borderRadius: 4 }],
    }
  }, [allPairs])

  const pairStats = useMemo(() => {
    const errors = allPairs.map(r => safeNum(r.actual_error_pct)).filter(v => v !== null)
    return summarize(errors)
  }, [allPairs])

  // Calibration data — bins of predicted prob_success vs actual success rate
  const calibrationData = useMemo(() => {
    if (!hasProbSuccess) return null
    const bins = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.01]
    const binLabels = bins.slice(0, -1).map((b, i) => `${(b * 100).toFixed(0)}–${(bins[i + 1] * 100).toFixed(0)}%`)
    const binActual = new Array(bins.length - 1).fill(null).map(() => ({ success: 0, total: 0 }))
    for (const pair of allPairs) {
      const prob = safeNum(pair.prob_success)
      if (prob === null) continue
      const binIdx = bins.slice(0, -1).findIndex((b, i) => prob >= b && prob < bins[i + 1])
      if (binIdx < 0) continue
      binActual[binIdx].total++
      if (pair.actual_success) binActual[binIdx].success++
    }
    const actualRates = binActual.map(b => b.total > 0 ? (b.success / b.total) * 100 : null)
    return {
      labels: binLabels,
      datasets: [
        { label: 'Actual success rate in bin (%)', data: actualRates, backgroundColor: 'rgba(34,197,94,0.6)', borderColor: 'rgba(34,197,94,0.9)', borderWidth: 1, borderRadius: 4 },
      ],
    }
  }, [allPairs, hasProbSuccess])

  const allSessionsTimeline = useMemo(() => {
    if (!selectedPatient) return []
    return [
      ...ctSessions.map(s => ({ ...s, type: 'CT' })),
      ...txSessions.map(s => ({ ...s, type: 'TX' })),
    ]
  }, [selectedPatient, ctSessions, txSessions])

  const exportHeaders = ['Patient (ID)', 'Filename', 'Type', 'Hold # (1-indexed)', 't_start (s)', 't_end (s)', 'held_volume_mean (L)', 'n_samples']
  const exportRows = allPlateaus.map((p, i) => [
    selectedPatientId, p.filename, p.sessionType, i + 1,
    p.t_start?.toFixed(3), p.t_end?.toFixed(3), p.held_volume_mean?.toFixed(4), p.n_samples,
  ])

  // ── Advanced analysis data ──────────────────────────────────────────────────

  // Per-TX-session success breakdown
  const perSessionSuccessChart = useMemo(() => {
    if (!txSessions.length) return null
    const labels = txSessions.map(s => s.filename?.split('/').pop() ?? s.filename)
    const successRates = txSessions.map(s => {
      const p = s.pairs_one_ahead ?? []
      if (!p.length) return null
      const nOk = p.filter(r => {
        const e = Number(r.actual_error_pct)
        return isFinite(e) ? e <= safetyThresholdPct : r.actual_success
      }).length
      return (nOk / p.length) * 100
    })
    const pairCounts = txSessions.map(s => (s.pairs_one_ahead ?? []).length)
    return {
      labels,
      successRates,
      pairCounts,
      chartData: {
        labels,
        datasets: [
          {
            label: `Success rate (%, ≤${safetyThresholdPct}%)`,
            data: successRates,
            backgroundColor: successRates.map(r => r === null ? 'rgba(100,100,100,0.4)' : r >= 50 ? 'rgba(34,197,94,0.55)' : 'rgba(239,68,68,0.55)'),
            borderColor: successRates.map(r => r === null ? 'rgba(100,100,100,0.7)' : r >= 50 ? 'rgba(34,197,94,0.9)' : 'rgba(239,68,68,0.9)'),
            borderWidth: 1.5,
            borderRadius: 5,
          },
        ],
      },
    }
  }, [txSessions, safetyThresholdPct])

  // Duration vs Error for all TX plateaus
  const durationVsErrorPE = useMemo(() => {
    if (!hasCtBaseline || txPlateaus.length < 3) return null
    const points = txPlateaus.map(p => {
      const vol = Number(p.held_volume_mean)
      const dur = Number(p.t_end) - Number(p.t_start)
      if (!isFinite(vol) || !isFinite(dur) || dur <= 0) return null
      const err = (Math.abs(vol - baselineV) / Math.abs(baselineV)) * 100
      return { x: dur, y: err, inBand: err <= safetyThresholdPct }
    }).filter(Boolean)
    if (points.length < 2) return null
    const xs = points.map(p => p.x), ys = points.map(p => p.y)
    const n = xs.length
    const meanX = xs.reduce((a, b) => a + b, 0) / n, meanY = ys.reduce((a, b) => a + b, 0) / n
    let num = 0, den = 0
    for (let i = 0; i < n; i++) { num += (xs[i] - meanX) * (ys[i] - meanY); den += (xs[i] - meanX) ** 2 }
    const slope = den !== 0 ? num / den : 0
    const intercept = meanY - slope * meanX
    const ssTot = ys.reduce((a, y) => a + (y - meanY) ** 2, 0)
    const ssRes = ys.reduce((a, y, i) => a + (y - (slope * xs[i] + intercept)) ** 2, 0)
    const r2 = ssTot !== 0 ? 1 - ssRes / ssTot : 1
    const xMin = Math.min(...xs), xMax = Math.max(...xs)
    return {
      datasets: [
        {
          label: 'TX plateau',
          data: points,
          backgroundColor: points.map(p => p.inBand ? 'rgba(34,197,94,0.75)' : 'rgba(239,68,68,0.75)'),
          pointRadius: 4,
        },
        {
          label: `Trend R²=${r2.toFixed(2)}, slope=${slope.toFixed(3)}`,
          data: [{ x: xMin, y: slope * xMin + intercept }, { x: xMax, y: slope * xMax + intercept }],
          showLine: true,
          borderColor: 'rgba(251,191,36,0.7)',
          borderDash: [5, 3],
          pointRadius: 0,
          borderWidth: 2,
        },
      ],
    }
  }, [txPlateaus, baselineV, hasCtBaseline, safetyThresholdPct])

  // Cross-session hold timeline — all TX plateaus colored by band status
  const holdTimeline = useMemo(() => {
    if (!txSessions.length) return null
    return txSessions.map(s => ({
      filename: s.filename?.split('/').pop() ?? s.filename,
      holds: (s.plateaus ?? []).map(p => {
        const vol = Number(p.held_volume_mean)
        if (!isFinite(vol) || !hasCtBaseline) return 'unknown'
        return (Math.abs(vol - baselineV) / Math.abs(baselineV)) <= thresholdFrac ? 'ok' : 'fail'
      }),
    }))
  }, [txSessions, baselineV, hasCtBaseline, thresholdFrac])

  // Predicted vs Actual error comparison (paired bar / line)
  const predVsActualChart = useMemo(() => {
    const pairs = allPairs.filter(r => r.predicted_error_pct !== null && r.predicted_error_pct !== undefined)
    if (pairs.length < 2) return null
    const labels = pairs.map((_, i) => `P${i + 1}`)
    return {
      labels,
      datasets: [
        { label: 'Actual error (%)', data: pairs.map(r => Number(r.actual_error_pct)), backgroundColor: 'rgba(245,158,11,0.55)', borderColor: 'rgba(245,158,11,0.9)', borderWidth: 1, borderRadius: 3 },
        { label: 'Predicted error (%)', data: pairs.map(r => Number(r.predicted_error_pct)), backgroundColor: 'rgba(96,165,250,0.45)', borderColor: 'rgba(96,165,250,0.9)', borderWidth: 1, borderRadius: 3 },
      ],
    }
  }, [allPairs])

  if (!analysis) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-500 page-enter">
        Upload .dat files first to explore patients.
      </div>
    )
  }

  // Session health summary numbers
  const totalCtPlateaus = ctSessions.reduce((a, s) => a + (s.plateaus?.length ?? 0), 0)
  const totalTxPlateaus = txSessions.reduce((a, s) => a + (s.plateaus?.length ?? 0), 0)
  const totalPairs = allPairs.length
  const nSuccess = allPairs.filter(r => {
    const e = safeNum(r.actual_error_pct)
    return e !== null ? e <= safetyThresholdPct : r.actual_success
  }).length

  return (
    <div className="flex flex-col gap-6 page-enter">
      {/* Header + Patient selector */}
      <div className="flex items-start gap-4 flex-wrap">
        <div className="flex-1">
          <h2 className="text-2xl font-bold gradient-text">Patient Explorer</h2>
          <p className="text-sm text-gray-400 mt-1">Deep-dive into CT baseline and TX session analysis for a single patient.</p>
        </div>
        <select
          id="patient-selector"
          value={selectedPatientId ?? ''}
          onChange={e => dispatch({ type: 'SELECT_PATIENT', payload: e.target.value })}
          className="bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-blue-500"
        >
          {patients.map(pid => (
            <option key={pid} value={pid}>Medical ID: {pid}</option>
          ))}
        </select>
      </div>

      {!selectedPatient && (
        <div className="rounded-xl border border-amber-800/40 bg-amber-950/20 px-4 py-3 text-amber-300 text-sm">
          No patient selected.
        </div>
      )}

      {selectedPatient && (
        <>
          {/* Analysis Definitions */}
          <AnalysisDefinitions compact />

          {/* Data availability */}
          <DataAvailability />

          {/* Session health summary */}
          <div className="glass rounded-2xl p-4">
            <h3 className="font-semibold text-gray-300 text-xs uppercase tracking-wide mb-3">Session Health Summary — Patient {selectedPatientId}</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 text-xs">
              {[
                { label: 'CT Sessions', val: ctSessions.length, color: 'text-blue-400' },
                { label: 'TX Sessions', val: txSessions.length, color: 'text-amber-400' },
                { label: 'CT Plateaus', val: totalCtPlateaus, color: 'text-blue-300' },
                { label: 'TX Plateaus', val: totalTxPlateaus, color: 'text-amber-300' },
                { label: 'One-Ahead Pairs', val: totalPairs, color: 'text-purple-300' },
                {
                  label: `Successes ≤${safetyThresholdPct}%`,
                  val: totalPairs > 0 ? `${nSuccess}/${totalPairs} (${((nSuccess / totalPairs) * 100).toFixed(0)}%)` : '—',
                  color: nSuccess === totalPairs ? 'text-emerald-400' : 'text-amber-400',
                },
              ].map(({ label, val, color }) => (
                <div key={label} className="rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2 text-center">
                  <div className={`font-bold text-sm ${color}`}>{val}</div>
                  <div className="text-gray-500 mt-0.5">{label}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Edge case warnings */}
          {!hasCtBaseline && (
            <div className="rounded-xl border border-red-700/50 bg-red-950/20 px-4 py-3 text-sm text-red-300 flex items-start gap-2">
              <svg className="w-4 h-4 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
              <span>No CT Baseline V for this patient — deviation and in-band calculations are unavailable. Upload a file with <code className="text-red-200">_ct</code> in the name for this Medical ID.</span>
            </div>
          )}
          {hasCtBaseline && txSessions.length === 0 && (
            <div className="rounded-xl border border-yellow-700/50 bg-yellow-950/20 px-4 py-3 text-sm text-yellow-300 flex items-start gap-2">
              <svg className="w-4 h-4 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10"/><path strokeLinecap="round" d="M12 8h.01M12 12v4"/></svg>
              <span>Baseline V is available but no TX sessions found. Upload TX treatment files to generate one-ahead pairs and deviation analysis.</span>
            </div>
          )}
          {hasCtBaseline && txSessions.length > 0 && totalPairs === 0 && (
            <div className="rounded-xl border border-yellow-700/50 bg-yellow-950/20 px-4 py-3 text-sm text-yellow-300 flex items-start gap-2">
              <svg className="w-4 h-4 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10"/><path strokeLinecap="round" d="M12 8h.01M12 12v4"/></svg>
              <span>TX sessions found but no one-ahead pairs generated. Each TX session needs at least 2 breath-hold plateaus (Balloon Valve Status = 4) to form pairs.</span>
            </div>
          )}
          {hasPredictions === false && totalPairs > 0 && (
            <div className="rounded-xl border border-blue-700/50 bg-blue-950/20 px-4 py-3 text-sm text-blue-300 flex items-start gap-2">
              <svg className="w-4 h-4 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10"/><path strokeLinecap="round" d="M12 8h.01M12 12v4"/></svg>
              <span>ML predictions not available for this patient. Ensure the backend is running and the model is loaded (<code className="text-blue-200">localhost:8000/health</code>). One-ahead pairs show actual deviations only.</span>
            </div>
          )}

          {/* Baseline info cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard color="blue" label="Baseline V"
              value={baselineV !== null ? `${baselineV.toFixed(4)} L` : '—'}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3v11.25A2.25 2.25 0 006 16.5h2.25M3.75 3h-1.5m1.5 0h16.5m0 0h1.5m-1.5 0v11.25A2.25 2.25 0 0118 16.5h-2.25m-7.5 0h7.5m-7.5 0l-1 3m8.5-3l1 3m0 0l.5 1.5m-.5-1.5h-9.5m0 0l-.5 1.5"/></svg>}
            />
            <StatCard color="violet" label={`Band ±${safetyThresholdPct}%`}
              value={lowBand !== null ? `±${safetyThresholdPct}%` : '—'}
              sub={lowBand !== null ? `${lowBand.toFixed(3)} – ${highBand.toFixed(3)} L` : undefined}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75m-3-7.036A11.959 11.959 0 013.598 6 11.99 11.99 0 003 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285z"/></svg>}
            />
            <StatCard color="green" label="Success Rate"
              value={totalPairs ? `${((nSuccess / totalPairs) * 100).toFixed(1)}%` : '—'}
              sub={totalPairs ? `${nSuccess} / ${totalPairs} pairs (≤${safetyThresholdPct}%)` : undefined}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>}
            />
            <StatCard color="amber" label="Mean Actual Error"
              value={pairStats.n ? `${pairStats.mean.toFixed(2)}%` : '—'}
              sub={pairStats.n ? `σ = ${pairStats.std.toFixed(2)}%` : undefined}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M2.25 18L9 11.25l4.306 4.307a11.95 11.95 0 015.814-5.519l2.74-1.22m0 0l-5.94-2.28m5.94 2.28l-2.28 5.941"/></svg>}
            />
          </div>

          {/* Prediction quality cards (only when ML predictions are present) */}
          {hasPredictions && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard color="indigo" label="Mean Predicted Error"
                value={selectedPatient?.summary?.mean_predicted_error != null
                  ? `${Number(selectedPatient.summary.mean_predicted_error).toFixed(2)}%`
                  : '—'}
                sub={selectedPatient?.summary?.median_predicted_error != null
                  ? `median ${Number(selectedPatient.summary.median_predicted_error).toFixed(2)}%`
                  : undefined}
              />
              <StatCard color="violet" label="Mean Abs Pred. Error"
                value={selectedPatient?.summary?.mean_abs_prediction_error != null
                  ? `${Number(selectedPatient.summary.mean_abs_prediction_error).toFixed(2)}%`
                  : '—'}
                sub="|predicted − actual|"
              />
              <StatCard color={(selectedPatient?.summary?.prediction_bias ?? 0) >= 0 ? 'amber' : 'cyan'}
                label="Prediction Bias"
                value={selectedPatient?.summary?.prediction_bias != null
                  ? `${selectedPatient.summary.prediction_bias >= 0 ? '+' : ''}${Number(selectedPatient.summary.prediction_bias).toFixed(2)}%`
                  : '—'}
                sub="mean(predicted − actual)"
              />
              <StatCard color={(selectedPatient?.summary?.unsafe_predicted_operation_rate ?? 0) <= 0.01 ? 'green' : 'red'}
                label="Unsafe Op Rate"
                value={selectedPatient?.summary?.unsafe_predicted_operation_rate != null
                  ? `${(Number(selectedPatient.summary.unsafe_predicted_operation_rate) * 100).toFixed(1)}%`
                  : '—'}
                sub="pred safe, actually not"
              />
            </div>
          )}

          {/* Baseline source/data quality callout */}
          {selectedPatient?.baseline_meta && (
            <div className="glass rounded-2xl px-5 py-3 border border-white/[0.06] text-xs text-gray-400 flex flex-wrap items-center gap-4">
              <span className="font-semibold text-gray-300">Baseline V source:</span>
              <span>
                <span className="text-gray-200 font-semibold">{selectedPatient.baseline_meta.n_plateaus_used}</span>
                {' / '}
                <span className="text-gray-300">{selectedPatient.baseline_meta.n_plateaus_total}</span>
                {' CT plateaus used'}
              </span>
              <span>filter ≥ {Number(selectedPatient.baseline_meta.min_duration_filter_sec).toFixed(0)}s</span>
              {selectedPatient.baseline_meta.fallback_used && (
                <span className="text-amber-300">
                  ⚠ No plateaus passed the duration filter — fell back to mean over all CT plateaus.
                </span>
              )}
            </div>
          )}

          {/* Interpretation callout for baseline */}
          {hasCtBaseline && (
            <div className="glass rounded-2xl px-5 py-4 border border-blue-900/40 text-xs text-gray-400 space-y-1">
              <div className="font-semibold text-blue-300 mb-1">How to read these numbers</div>
              <div><span className="text-blue-200">Baseline V = {baselineV.toFixed(4)} L</span> — mean held volume across {totalCtPlateaus} CT plateau{totalCtPlateaus !== 1 ? 's' : ''} for this patient. Anchors all deviation calculations.</div>
              <div><span className="text-yellow-300">Acceptance band [{lowBand?.toFixed(3)} – {highBand?.toFixed(3)} L]</span> — any TX breath-hold whose mean volume falls within this range is classified as "in-band" (success). Outside = fail.</div>
              <div><span className="text-emerald-300">Success rate</span> — fraction of TX one-ahead pairs where the actual held volume was within the band. Higher is better. Predicted success (from ML) is shown in the deviation scatter as triangles.</div>
            </div>
          )}

          {/* Session navigation */}
          <div className="glass rounded-2xl p-5">
            <h3 className="font-semibold text-gray-200 mb-3">Sessions — click to open full analysis</h3>
            <div className="flex flex-col gap-3">
              {/* CT */}
              <div>
                <div className="text-xs text-gray-500 uppercase tracking-wide mb-2">CT Baseline Sessions</div>
                {ctSessions.length ? (
                  <div className="flex flex-wrap gap-2">
                    {ctSessions.map((s, i) => (
                      <button
                        key={`ct-${i}`}
                        onClick={() => { dispatch({ type: 'SELECT_SESSION_TYPE', payload: 'ct' }); dispatch({ type: 'SELECT_SESSION_INDEX', payload: i }); onNavigate('session') }}
                        className="glass-hover rounded-xl px-3 py-2 text-xs border border-blue-800/30 hover:border-blue-500/50 text-gray-300 transition-all flex items-center gap-1.5"
                      >
                        <span className="badge-info">CT</span>
                        <span className="font-mono">{s.filename}</span>
                        <span className="text-gray-500">· {s.plateaus?.length ?? 0} plateaus</span>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-3 h-3 text-blue-400">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                        </svg>
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-red-400">No CT sessions — Baseline V cannot be computed.</p>
                )}
              </div>

              {/* TX */}
              <div>
                <div className="text-xs text-gray-500 uppercase tracking-wide mb-2">TX Treatment Sessions</div>
                {txSessions.length ? (
                  <div className="flex flex-wrap gap-2">
                    {txSessions.map((s, i) => {
                      const nPairs = s.pairs_one_ahead?.length ?? 0
                      const nSuc = s.pairs_one_ahead?.filter(r => {
                        const e = safeNum(r.actual_error_pct)
                        return e !== null ? e <= safetyThresholdPct : r.actual_success
                      }).length ?? 0
                      return (
                        <button
                          key={`tx-${i}`}
                          onClick={() => { dispatch({ type: 'SELECT_SESSION_TYPE', payload: 'tx' }); dispatch({ type: 'SELECT_SESSION_INDEX', payload: i }); onNavigate('session') }}
                          className="glass-hover rounded-xl px-3 py-2 text-xs border border-amber-800/30 hover:border-amber-500/50 text-gray-300 transition-all flex items-center gap-1.5"
                        >
                          <span className="badge-warn">TX</span>
                          <span className="font-mono">{s.filename}</span>
                          <span className="text-gray-500">· {s.plateaus?.length ?? 0} plateaus</span>
                          {nPairs > 0 && (
                            <span className={nSuc === nPairs ? 'text-emerald-400' : 'text-amber-400'}>
                              {nSuc}/{nPairs} ok
                            </span>
                          )}
                          {nPairs === 0 && <span className="text-gray-600">0 pairs</span>}
                          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-3 h-3 text-amber-400">
                            <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                          </svg>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500">No TX sessions for this patient.</p>
                )}
              </div>
            </div>
          </div>

          {/* Charts row */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Held volume bar chart */}
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 mb-1 text-sm">TX Plateau Held Volumes vs Baseline Band</h3>
              <p className="text-xs text-gray-500 mb-3">
                Each bar = mean held volume during one breath-hold plateau. <span className="text-emerald-400">Green</span> = within ±{safetyThresholdPct}% of Baseline V. <span className="text-red-400">Red</span> = outside band.
                Dashed yellow lines = acceptance limits. Blue dashed = Baseline V.
              </p>
              <div className="h-56">
                {plateauBarData ? (
                  <Bar data={plateauBarData} options={{ ...darkChartDefaults, plugins: { ...darkChartDefaults.plugins, legend: { display: true, labels: { color: '#9ca3af', font: { size: 10 } } } } }} />
                ) : (
                  <div className="flex flex-col items-center justify-center h-full gap-1 text-gray-500 text-sm">
                    <span>No TX plateaus data.</span>
                    {txSessions.length === 0 && <span className="text-xs">Upload TX files to see this chart.</span>}
                  </div>
                )}
              </div>
            </div>

            {/* Deviation scatter */}
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 mb-1 text-sm">One-Ahead Deviation per Pair</h3>
              <p className="text-xs text-gray-500 mb-3">
                Horizontal axis = pair index. Vertical axis = error % relative to Baseline V.
                <span className="text-emerald-400"> Circle</span> = actual (green ≤{safetyThresholdPct}%, red &gt;{safetyThresholdPct}%).
                {hasPredictions && <span className="text-blue-300"> Triangle</span>} {hasPredictions ? '= ML predicted.' : ''}
                {!hasPredictions && ' (No ML predictions available.)'}
              </p>
              <div className="h-56">
                {scatterData ? (
                  <Scatter data={scatterData} options={{
                    ...darkChartDefaults,
                    scales: {
                      ...darkChartDefaults.scales,
                      y: { ...darkChartDefaults.scales.y, title: { display: true, text: 'Error (%)', color: '#6b7280', font: { size: 10 } } },
                      x: { ...darkChartDefaults.scales.x, title: { display: true, text: 'Pair #', color: '#6b7280', font: { size: 10 } } },
                    },
                  }} />
                ) : (
                  <div className="flex flex-col items-center justify-center h-full gap-1 text-gray-500 text-sm">
                    <span>No TX pair data.</span>
                    {!hasCtBaseline && <span className="text-xs text-red-400">Requires CT Baseline V.</span>}
                  </div>
                )}
              </div>
            </div>

            {/* Error histogram */}
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 mb-1 text-sm">Error Distribution (Actual)</h3>
              <p className="text-xs text-gray-500 mb-3">Histogram of actual error % across all TX one-ahead pairs. Bins left of {safetyThresholdPct}% represent safe operations.</p>
              <div className="h-48">
                {histData ? (
                  <Bar data={histData} options={{ ...darkChartDefaults, plugins: { ...darkChartDefaults.plugins, legend: { display: false } }, scales: { ...darkChartDefaults.scales, x: { ...darkChartDefaults.scales.x, title: { display: true, text: 'Error (%)', color: '#6b7280', font: { size: 10 } } }, y: { ...darkChartDefaults.scales.y, title: { display: true, text: 'Count', color: '#6b7280', font: { size: 10 } } } } }} />
                ) : (
                  <div className="flex items-center justify-center h-full text-gray-500 text-sm">No data.</div>
                )}
              </div>
            </div>

            {/* Summary stats table */}
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 mb-3 text-sm">One-Ahead Error Statistics</h3>
              <p className="text-xs text-gray-500 mb-3">All values in % relative to Baseline V. Computed from actual held volumes across all TX sessions.</p>
              <table className="data-table text-sm">
                <thead><tr><th>Metric</th><th>Value</th></tr></thead>
                <tbody>
                  {[
                    ['Pairs (n)', pairStats.n],
                    [`Successes (≤${safetyThresholdPct}%)`, `${nSuccess} / ${totalPairs}`],
                    ['Mean error (%)', `${fmt(pairStats.mean)}%`],
                    ['Median error (%)', `${fmt(pairStats.median)}%`],
                    ['Std dev (%)', `${fmt(pairStats.std)}%`],
                    ['Min error (%)', `${fmt(pairStats.min)}%`],
                    ['Max error (%)', `${fmt(pairStats.max)}%`],
                    ['P25 (%)', `${fmt(pairStats.p25)}%`],
                    ['P75 (%)', `${fmt(pairStats.p75)}%`],
                  ].map(([k, v]) => (
                    <tr key={k}><td className="text-gray-400">{k}</td><td className="font-semibold text-gray-200">{v}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Calibration plot (only if prob_success is available) */}
          {hasProbSuccess && calibrationData && (
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 mb-1 text-sm">Calibration Plot — Predicted Probability vs Actual Success Rate</h3>
              <p className="text-xs text-gray-500 mb-3">
                Pairs are grouped by predicted probability bin. Bar height = actual success rate within that bin.
                A well-calibrated model has bars near 100% for high-probability bins and near 0% for low ones.
                Available only when the backend returns <code className="text-blue-300">prob_success</code>.
              </p>
              <div className="h-52">
                <Bar data={calibrationData} options={{
                  ...darkChartDefaults,
                  plugins: { ...darkChartDefaults.plugins, legend: { display: false } },
                  scales: {
                    ...darkChartDefaults.scales,
                    x: { ...darkChartDefaults.scales.x, title: { display: true, text: 'Predicted probability bin', color: '#6b7280', font: { size: 10 } } },
                    y: { ...darkChartDefaults.scales.y, min: 0, max: 100, title: { display: true, text: 'Actual success rate (%)', color: '#6b7280', font: { size: 10 } } },
                  },
                }} />
              </div>
            </div>
          )}

          {/* ── Advanced Analysis Section ─────────────────────────────────── */}
          <div className="flex items-center gap-2 mt-2">
            <div className="h-px flex-1 bg-white/10" />
            <span className="text-xs text-gray-500 uppercase tracking-widest font-semibold px-2">Advanced Analysis</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          {/* Cross-session hold timeline */}
          {holdTimeline && holdTimeline.length > 0 && (
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 text-sm mb-1">Cross-Session Hold Timeline</h3>
              <p className="text-xs text-gray-500 mb-3">
                Each cell = one breath-hold plateau within a TX session.
                <span className="text-emerald-400"> Green</span> = within ±{safetyThresholdPct}% of Baseline V.
                <span className="text-red-400"> Red</span> = out-of-band.
                <span className="text-gray-500"> Gray</span> = no baseline available.
                Rows are TX sessions; left→right are holds in chronological order.
              </p>
              <div className="space-y-2">
                {holdTimeline.map((row, ri) => (
                  <div key={ri} className="flex items-center gap-2 flex-wrap">
                    <span className="text-[10px] text-gray-500 w-36 truncate flex-shrink-0 font-mono" title={row.filename}>{row.filename}</span>
                    <div className="flex gap-1 flex-wrap">
                      {row.holds.length === 0 && <span className="text-xs text-gray-600 italic">no holds</span>}
                      {row.holds.map((status, hi) => (
                        <div
                          key={hi}
                          className={`w-5 h-5 rounded text-[9px] font-bold flex items-center justify-center border ${
                            status === 'ok'
                              ? 'bg-emerald-500/30 border-emerald-500/60 text-emerald-300'
                              : status === 'fail'
                                ? 'bg-red-500/30 border-red-500/60 text-red-300'
                                : 'bg-gray-700/50 border-gray-600/50 text-gray-500'
                          }`}
                          title={`Session ${ri + 1}, Hold #${hi + 1}: ${status}`}
                        >
                          {hi + 1}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-3 text-[10px] text-gray-600">
                Total TX holds: {holdTimeline.reduce((a, r) => a + r.holds.length, 0)} |
                In-band: {holdTimeline.reduce((a, r) => a + r.holds.filter(h => h === 'ok').length, 0)} |
                Out-of-band: {holdTimeline.reduce((a, r) => a + r.holds.filter(h => h === 'fail').length, 0)}
              </div>
            </div>
          )}

          {/* Per-session success rate breakdown */}
          {perSessionSuccessChart && (
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 text-sm mb-1">Per-TX-Session Success Rate</h3>
              <p className="text-xs text-gray-500 mb-3">
                Success rate (%) of one-ahead pairs per TX session. <span className="text-emerald-400">Green</span> ≥ 50%, <span className="text-red-400">Red</span> &lt; 50%. Sessions with no pairs show as missing.
                Useful to identify sessions where the patient struggled.
              </p>
              <div className="h-52">
                <Bar
                  data={perSessionSuccessChart.chartData}
                  options={{
                    ...darkChartDefaults,
                    plugins: { ...darkChartDefaults.plugins, legend: { display: false } },
                    scales: {
                      ...darkChartDefaults.scales,
                      y: { ...darkChartDefaults.scales.y, min: 0, max: 100, title: { display: true, text: 'Success rate (%)', color: '#6b7280', font: { size: 10 } } },
                      x: { ...darkChartDefaults.scales.x, ticks: { color: '#6b7280', font: { size: 9 }, maxRotation: 45 } },
                    },
                  }}
                />
              </div>
            </div>
          )}

          {/* Duration vs Error correlation */}
          {durationVsErrorPE && (
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 text-sm mb-1">Hold Duration vs Deviation — All TX Sessions</h3>
              <p className="text-xs text-gray-500 mb-3">
                Does longer breath-hold duration correlate with lower deviation?
                Slope &lt; 0 = longer holds tend to be more accurate.
                Slope &gt; 0 = longer holds show more deviation (fatigue effect).
                R² measures linear fit quality. <span className="text-emerald-400">Green</span> = in-band, <span className="text-red-400">Red</span> = out-of-band.
              </p>
              <div className="h-52">
                <Scatter
                  data={durationVsErrorPE}
                  options={{
                    ...darkChartDefaults,
                    scales: {
                      ...darkChartDefaults.scales,
                      x: { ...darkChartDefaults.scales.x, title: { display: true, text: 'Hold duration (s)', color: '#6b7280', font: { size: 10 } } },
                      y: { ...darkChartDefaults.scales.y, title: { display: true, text: 'Deviation (%)', color: '#6b7280', font: { size: 10 } } },
                    },
                  }}
                />
              </div>
            </div>
          )}

          {/* Predicted vs Actual error comparison */}
          {predVsActualChart && (
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 text-sm mb-1">Predicted vs Actual Error — All One-Ahead Pairs</h3>
              <p className="text-xs text-gray-500 mb-3">
                Side-by-side comparison of ML-predicted error % vs ground-truth actual error % for each one-ahead pair.
                Bars of similar height = accurate prediction. Model over-predicts when blue &gt; amber. Under-predicts when blue &lt; amber.
              </p>
              <div className="h-52">
                <Bar
                  data={predVsActualChart}
                  options={{
                    ...darkChartDefaults,
                    scales: {
                      ...darkChartDefaults.scales,
                      y: { ...darkChartDefaults.scales.y, title: { display: true, text: 'Error (%)', color: '#6b7280', font: { size: 10 } } },
                      x: { ...darkChartDefaults.scales.x, title: { display: true, text: 'Pair index', color: '#6b7280', font: { size: 10 } } },
                    },
                  }}
                />
              </div>
            </div>
          )}

          {/* All plateaus table */}
          <div className="glass rounded-2xl p-5">
            <div className="flex items-center justify-between mb-3">
              <div>
                <h3 className="font-semibold text-gray-200 text-sm">All Plateaus (CT + TX)</h3>
                <p className="text-xs text-gray-500 mt-0.5">Each row = one breath-hold plateau. CT plateaus define Baseline V. TX plateaus are scored against it.</p>
              </div>
              <ExportButton headers={exportHeaders} rows={exportRows} filename={`patient_${selectedPatientId}_plateaus.csv`} />
            </div>
            <div className="overflow-auto max-h-72 rounded-xl">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>#</th><th>File</th><th>Type</th><th>t_start (s)</th><th>t_end (s)</th><th>Duration (s)</th><th>Held Vol (L)</th><th>Samples</th><th>Band</th>
                  </tr>
                </thead>
                <tbody>
                  {allPlateaus.map((p, i) => {
                    const vol = safeNum(p.held_volume_mean)
                    const inBand = vol !== null && baselineV !== null
                      ? Math.abs(vol - baselineV) / Math.abs(baselineV) <= thresholdFrac
                      : null
                    return (
                      <tr key={i}>
                        <td className="text-gray-500">{i + 1}</td>
                        <td className="font-mono text-xs text-blue-300 max-w-[140px] truncate">{p.filename}</td>
                        <td><span className={p.sessionType === 'CT' ? 'badge-info' : 'badge-warn'}>{p.sessionType}</span></td>
                        <td>{fmt(p.t_start, 2)}</td>
                        <td>{fmt(p.t_end, 2)}</td>
                        <td>{fmt(safeNum(p.t_end) - safeNum(p.t_start), 2)}</td>
                        <td className={vol !== null && baselineV !== null ? (inBand ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold') : ''}>{fmt(vol, 4)}</td>
                        <td>{p.n_samples}</td>
                        <td>
                          {inBand === null ? <span className="text-gray-600 text-xs">No V</span>
                            : inBand ? <span className="badge-success">✓ In</span>
                            : <span className="badge-fail">✗ Out</span>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
