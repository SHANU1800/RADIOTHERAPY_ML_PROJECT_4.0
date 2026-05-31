import React, { useMemo, useState } from 'react'
import {
  Chart as ChartJS, LineElement, PointElement, LinearScale, CategoryScale,
  BarElement, Tooltip, Legend,
} from 'chart.js'
import { Bar } from 'react-chartjs-2'
import { useAnalysis } from '../context/AnalysisContext'
import ExportButton from './ExportButton'

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, BarElement, Tooltip, Legend)

function safeNum(n) {
  if (n === null || n === undefined) return null
  const x = Number(n)
  return Number.isFinite(x) ? x : null
}
function fmt(n, d = 2) {
  const v = safeNum(n)
  return v === null ? '—' : v.toFixed(d)
}

const COLORS = ['#60a5fa', '#a78bfa', '#34d399', '#fbbf24', '#f87171', '#38bdf8']

const darkOpts = (title) => ({
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: false },
    tooltip: {
      backgroundColor: 'rgba(2,6,23,0.95)',
      titleColor: '#fff', bodyColor: '#e5e7eb',
      borderColor: 'rgba(96,165,250,0.25)', borderWidth: 1,
    },
  },
  scales: {
    x: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.06)' } },
    y: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.06)' }, title: title ? { display: true, text: title, color: '#6b7280', font: { size: 10 } } : undefined },
  },
})

export default function ComparativeView({ onNavigate }) {
  const { derived, state, dispatch } = useAnalysis()
  const { crossPatientStats } = derived
  const { analysis, safetyThresholdPct } = state

  const [sortField, setSortField] = useState('nPairs')
  const [sortDir, setSortDir] = useState('desc')

  const pids = crossPatientStats.map(p => p.pid)
  const colorFor = (i) => COLORS[i % COLORS.length]

  const handleSort = (field) => {
    if (sortField === field) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortField(field); setSortDir('desc') }
  }

  const SortTh = ({ field, children }) => {
    const active = sortField === field
    return (
      <th
        className={`cursor-pointer select-none ${active ? 'text-blue-300' : 'text-gray-400 hover:text-gray-200'}`}
        onClick={() => handleSort(field)}
        title={`Sort by ${field}`}
      >
        <span className="flex items-center gap-1">
          {children}
          <span className="text-[9px] opacity-60">{active ? (sortDir === 'asc' ? '▲' : '▼') : '⇅'}</span>
        </span>
      </th>
    )
  }

  // "Usable" = has CT baseline AND at least one TX pair
  const isUsable = (p) => p.baselineV !== null && isFinite(p.baselineV) && p.nPairs > 0
  const usableCount = crossPatientStats.filter(isUsable).length

  const baselineChart = useMemo(() => ({
    labels: pids,
    datasets: [{
      label: 'Baseline V (L)',
      data: crossPatientStats.map(p => safeNum(p.baselineV)),
      backgroundColor: pids.map((_, i) => colorFor(i) + '55'),
      borderColor: pids.map((_, i) => colorFor(i)),
      borderWidth: 2,
      borderRadius: 6,
    }],
  }), [crossPatientStats])

  const successChart = useMemo(() => ({
    labels: pids,
    datasets: [{
      label: `Success Rate (≤${safetyThresholdPct}%)`,
      data: crossPatientStats.map(p => safeNum(p.successRate)),
      backgroundColor: crossPatientStats.map(p => {
        const r = safeNum(p.successRate)
        if (r === null) return 'rgba(100,100,100,0.4)'
        return r >= 50 ? 'rgba(34,197,94,0.5)' : 'rgba(239,68,68,0.5)'
      }),
      borderColor: crossPatientStats.map(p => {
        const r = safeNum(p.successRate)
        if (r === null) return 'rgba(100,100,100,0.7)'
        return r >= 50 ? 'rgba(34,197,94,0.9)' : 'rgba(239,68,68,0.9)'
      }),
      borderWidth: 2,
      borderRadius: 6,
    }],
  }), [crossPatientStats, safetyThresholdPct])

  const errorChart = useMemo(() => ({
    labels: pids,
    datasets: [
      {
        label: 'Mean Actual Error (%)',
        data: crossPatientStats.map(p => safeNum(p.meanActualError)),
        backgroundColor: 'rgba(251,191,36,0.45)',
        borderColor: 'rgba(251,191,36,0.9)',
        borderWidth: 2,
        borderRadius: 6,
      },
      {
        label: 'Mean Predicted Error (%)',
        data: crossPatientStats.map(p => safeNum(p.meanPredictedError)),
        backgroundColor: 'rgba(96,165,250,0.40)',
        borderColor: 'rgba(96,165,250,0.9)',
        borderWidth: 2,
        borderRadius: 6,
      },
    ],
  }), [crossPatientStats])

  const plateauChart = useMemo(() => ({
    labels: pids,
    datasets: [
      {
        label: 'CT Plateaus',
        data: crossPatientStats.map(p => p.totalPlateausCT),
        backgroundColor: 'rgba(56,189,248,0.50)',
        borderColor: 'rgba(56,189,248,0.9)',
        borderWidth: 1.5,
        borderRadius: 4,
      },
      {
        label: 'TX Plateaus',
        data: crossPatientStats.map(p => p.totalPlateausTX),
        backgroundColor: 'rgba(139,92,246,0.50)',
        borderColor: 'rgba(139,92,246,0.9)',
        borderWidth: 1.5,
        borderRadius: 4,
      },
    ],
  }), [crossPatientStats])

  const tableHeaders = [
    'Patient ID', 'Usable (CT+TX)', 'Baseline V (L)', 'CT Sessions', 'TX Sessions',
    'One-ahead Pairs (n)', 'Successes (n)', `Success Rate (%, ≤${safetyThresholdPct}% rule)`,
    'Mean Actual Error (%)', 'Mean Pred Error (%)', 'Rank by Success Rate',
  ]
  const sortedStats = useMemo(() => {
    const clone = [...crossPatientStats]
    return clone.sort((a, b) => {
      let av = a[sortField], bv = b[sortField]
      if (typeof av === 'string') av = av.toLowerCase()
      if (typeof bv === 'string') bv = bv.toLowerCase()
      av = av ?? (sortDir === 'asc' ? Infinity : -Infinity)
      bv = bv ?? (sortDir === 'asc' ? Infinity : -Infinity)
      if (av < bv) return sortDir === 'asc' ? -1 : 1
      if (av > bv) return sortDir === 'asc' ? 1 : -1
      return 0
    })
  }, [crossPatientStats, sortField, sortDir])
  const tableRows = sortedStats.map((p, rank) => [
    p.pid, isUsable(p) ? 'Yes' : 'No', fmt(p.baselineV, 4), p.nCtSessions, p.nTxSessions,
    p.nPairs, p.nActualSuccess, fmt(p.successRate, 1), fmt(p.meanActualError, 2),
    p.meanPredictedError !== null ? fmt(p.meanPredictedError, 2) : 'N/A', rank + 1,
  ])

  function navigateToPatient(pid) {
    dispatch({ type: 'SELECT_PATIENT', payload: pid })
    if (onNavigate) onNavigate('patient')
  }

  if (!analysis) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-500 page-enter">
        Upload .dat files first to view comparative analytics.
      </div>
    )
  }

  const multipleOpts = { ...darkOpts(), plugins: { ...darkOpts().plugins, legend: { display: true, labels: { color: '#9ca3af', font: { size: 10 } } } } }

  return (
    <div className="flex flex-col gap-6 page-enter">
      {/* Header */}
      <div className="flex items-start gap-4">
        <div className="flex-1">
          <h2 className="text-2xl font-bold gradient-text">Comparative Analytics</h2>
          <p className="text-sm text-gray-400 mt-1">Side-by-side comparison across all {pids.length} patient(s). Click any patient row to open Patient Explorer for that patient.</p>
        </div>
        <div className="text-right text-xs text-gray-500">
          <div className="text-emerald-400 font-semibold">{usableCount} / {pids.length} usable</div>
          <div>have CT baseline + TX pairs</div>
        </div>
      </div>

      {/* Comparison scope callout */}
      <div className="glass rounded-2xl px-5 py-4 border border-blue-900/30 text-xs text-gray-400 space-y-2">
        <div className="font-semibold text-blue-300 mb-1">Comparison Scope</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <span className="text-white">Baseline V</span> — computed per patient from CT plateaus. Each patient has their own V. A higher or lower V is not better/worse on its own — what matters is how consistently TX holds land within ±{safetyThresholdPct}% of that patient's V.
          </div>
          <div>
            <span className="text-white">Success rate</span> — fraction of TX one-ahead pairs where actual held volume was within ±{safetyThresholdPct}% of Baseline V. Ranked highest → lowest in the table. Ranking metric = success rate; ties are broken by pair count.
          </div>
          <div>
            <span className="text-white">Predicted vs Actual error</span> — Predicted values are only available when the backend is running and the model is loaded. Patients without predictions show "No model" in the predicted columns. Actual values are always computed from the data.
          </div>
          <div>
            <span className="text-emerald-400">Usable patients</span> — a patient is "usable" for full analysis when they have both a CT baseline file (for V) and at least one TX one-ahead pair. Patients without CT baseline cannot contribute to deviation analysis.
          </div>
        </div>
      </div>

      {/* Non-usable patient warnings */}
      {crossPatientStats.filter(p => !isUsable(p)).length > 0 && (
        <div className="space-y-1.5">
          {crossPatientStats.filter(p => !isUsable(p)).map(p => (
            <div key={p.pid} className="flex items-center gap-3 rounded-xl border border-yellow-700/40 bg-yellow-950/20 px-4 py-2.5 text-xs text-yellow-300">
              <svg className="w-3.5 h-3.5 flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
              <span>
                Patient <strong>{p.pid}</strong> is incomplete —
                {p.baselineV === null ? ' no CT baseline (V missing)' : ''}
                {p.baselineV === null && p.nPairs === 0 ? ' and' : ''}
                {p.nPairs === 0 ? ' no TX one-ahead pairs' : ''}.
                Charts for this patient may be empty or missing.
              </span>
              <button
                onClick={() => navigateToPatient(p.pid)}
                className="ml-auto text-yellow-400 hover:text-yellow-200 underline underline-offset-2"
              >
                View →
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Charts 2×2 grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Baseline V */}
        <div className="glass rounded-2xl p-5">
          <h3 className="font-semibold text-gray-200 mb-1 text-sm">Baseline Volume V per Patient (L)</h3>
          <p className="text-xs text-gray-500 mb-3">CT-derived reference volume for each patient. Defines each patient's ±{safetyThresholdPct}% acceptance band. Higher/lower is not better — uniqueness is expected per patient.</p>
          <div className="h-48">
            <Bar data={baselineChart} options={darkOpts('Volume (L)')} />
          </div>
        </div>

        {/* Success rate */}
        <div className="glass rounded-2xl p-5">
          <h3 className="font-semibold text-gray-200 mb-1 text-sm">One-Ahead Success Rate (%) — ≤{safetyThresholdPct}% rule</h3>
          <p className="text-xs text-gray-500 mb-3">Fraction of TX one-ahead pairs where the actual held volume was within ±{safetyThresholdPct}% of Baseline V. Green ≥50%, red &lt;50%.</p>
          <div className="h-48">
            <Bar data={successChart} options={darkOpts('Success Rate %')} />
          </div>
        </div>

        {/* Mean error */}
        <div className="glass rounded-2xl p-5">
          <h3 className="font-semibold text-gray-200 mb-1 text-sm">Mean Error % — Actual vs Predicted</h3>
          <p className="text-xs text-gray-500 mb-3">
            <span className="text-yellow-400">Yellow</span> = actual mean error % (always available).
            <span className="text-blue-400"> Blue</span> = ML predicted mean error % (requires backend model).
            If predicted bars are missing, model was not loaded when files were analyzed.
          </p>
          <div className="h-48">
            <Bar data={errorChart} options={multipleOpts} />
          </div>
        </div>

        {/* Plateau counts */}
        <div className="glass rounded-2xl p-5">
          <h3 className="font-semibold text-gray-200 mb-1 text-sm">Plateau Counts (CT vs TX)</h3>
          <p className="text-xs text-gray-500 mb-3">
            <span className="text-sky-400">Teal</span> = CT plateaus (used to compute Baseline V).
            <span className="text-purple-400"> Purple</span> = TX plateaus (scored against V). More TX plateaus = more one-ahead pair data available.
          </p>
          <div className="h-48">
            <Bar data={plateauChart} options={multipleOpts} />
          </div>
        </div>
      </div>

      {/* Ranking explanation */}
      <div className="glass rounded-2xl px-5 py-3 border border-white/5 text-xs text-gray-500">
        <span className="text-gray-300 font-semibold">Ranking metric:</span> Patients in the table below are sorted by success rate (highest first).
        Success rate = (pairs where actual_error ≤ {safetyThresholdPct}%) / total_pairs × 100.
        Sample counts (pairs column) are shown next to rates so you can judge statistical reliability.
        Patients with 0 pairs have null success rates and appear at the bottom.
      </div>

      {/* Success ranking table — click row to navigate */}
      <div className="glass rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="font-semibold text-gray-200 text-sm">Patient Summary Table (Ranked by Success Rate)</h3>
            <p className="text-xs text-gray-500 mt-0.5">Click any row to open Patient Explorer for that patient.</p>
          </div>
          <ExportButton headers={tableHeaders} rows={tableRows} filename="comparative_summary.csv" />
        </div>
        <div className="overflow-auto rounded-xl">
          <table className="data-table">
            <thead>
              <tr>
                <th className="text-gray-500 text-[10px]">Rank</th>
                <SortTh field="pid">Patient ID</SortTh>
                <th>Usable</th>
                <SortTh field="baselineV">Baseline V (L)</SortTh>
                <th>CT / TX</th>
                <SortTh field="nPairs">Pairs (n)</SortTh>
                <SortTh field="nActualSuccess">Successes</SortTh>
                <SortTh field="successRate">Success Rate</SortTh>
                <SortTh field="meanActualError">Mean Actual Err</SortTh>
                <SortTh field="meanPredictedError">Mean Pred Err</SortTh>
              </tr>
            </thead>
            <tbody>
              {sortedStats.map((p, rank) => {
                const sr = safeNum(p.successRate)
                const bv = safeNum(p.baselineV)
                const usable = isUsable(p)
                return (
                  <tr
                    key={p.pid}
                    onClick={() => navigateToPatient(p.pid)}
                    className="cursor-pointer hover:bg-blue-900/20 transition-colors"
                    title={`Click to open Patient Explorer for ${p.pid}`}
                  >
                    <td className="text-gray-500 font-medium">#{rank + 1}</td>
                    <td className="font-semibold text-blue-300">{p.pid}</td>
                    <td>
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${usable ? 'bg-emerald-900/60 text-emerald-400' : 'bg-yellow-900/60 text-yellow-400'}`}>
                        {usable ? '✓' : '⚠'}
                      </span>
                    </td>
                    <td>{bv !== null ? `${bv.toFixed(4)} L` : <span className="text-red-400">Missing</span>}</td>
                    <td className="text-gray-400">{p.nCtSessions} / {p.nTxSessions}</td>
                    <td>{p.nPairs}</td>
                    <td>{p.nActualSuccess}</td>
                    <td>
                      <span className={`font-bold ${sr !== null ? (sr >= 50 ? 'text-emerald-400' : 'text-amber-400') : 'text-gray-500'}`}>
                        {sr !== null ? `${sr.toFixed(1)}%` : '—'}
                      </span>
                      {p.nPairs > 0 && <span className="text-gray-600 text-[10px] ml-1">n={p.nPairs}</span>}
                    </td>
                    <td className={safeNum(p.meanActualError) !== null ? (p.meanActualError <= safetyThresholdPct ? 'text-emerald-400' : 'text-red-400') : ''}>
                      {fmt(p.meanActualError, 2)}%
                    </td>
                    <td className="text-blue-400">
                      {p.meanPredictedError !== null
                        ? `${fmt(p.meanPredictedError, 2)}%`
                        : <span className="text-gray-600 text-xs">No model</span>
                      }
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Per-patient quick stats */}
      <div>
        <h3 className="font-semibold text-gray-300 mb-3 text-sm uppercase tracking-wide">Per-Patient Quick Stats</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {crossPatientStats.map((p, i) => {
            const sr = safeNum(p.successRate)
            const bv = safeNum(p.baselineV)
            const usable = isUsable(p)
            return (
              <button
                key={p.pid}
                onClick={() => navigateToPatient(p.pid)}
                className="glass glass-hover rounded-2xl p-4 text-left transition-all duration-200 group"
                style={{ borderColor: colorFor(i) + '44' }}
              >
                <div className="flex items-center gap-2 mb-3">
                  <div className="w-2.5 h-2.5 rounded-full" style={{ background: colorFor(i) }} />
                  <span className="font-semibold text-white text-sm">Patient {p.pid}</span>
                  <span className={`ml-auto text-[9px] font-bold px-1.5 py-0.5 rounded ${usable ? 'bg-emerald-900/60 text-emerald-400 border border-emerald-700/40' : 'bg-yellow-900/60 text-yellow-400 border border-yellow-700/40'}`}>
                    {usable ? '✓ Usable' : 'Incomplete'}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-y-1.5 text-xs">
                  <span className="text-gray-500">Baseline V</span>
                  <span className={`font-medium ${bv !== null ? 'text-gray-200' : 'text-red-400'}`}>{bv !== null ? `${bv.toFixed(4)} L` : 'Missing'}</span>
                  <span className="text-gray-500">Band ±{safetyThresholdPct}%</span>
                  <span className="text-gray-200 font-medium text-[11px]">
                    {bv !== null ? `${(bv * (1 - safetyThresholdPct / 100)).toFixed(3)} – ${(bv * (1 + safetyThresholdPct / 100)).toFixed(3)} L` : '—'}
                  </span>
                  <span className="text-gray-500">CT / TX sessions</span>
                  <span className="text-gray-200 font-medium">{p.nCtSessions} / {p.nTxSessions}</span>
                  <span className="text-gray-500">One-ahead pairs</span>
                  <span className="text-gray-200 font-medium">{p.nPairs}</span>
                  <span className="text-gray-500">Success rate</span>
                  <span className={`font-bold ${sr !== null ? (sr >= 50 ? 'text-emerald-400' : 'text-amber-400') : 'text-gray-500'}`}>
                    {sr !== null ? `${sr.toFixed(1)}%` : '—'}
                  </span>
                  <span className="text-gray-500">Mean error</span>
                  <span className="text-gray-200 font-medium">{fmt(p.meanActualError, 2)}%</span>
                  {p.meanPredictedError !== null && (
                    <>
                      <span className="text-gray-500">Pred. error</span>
                      <span className="text-blue-400 font-medium">{fmt(p.meanPredictedError, 2)}%</span>
                    </>
                  )}
                </div>
                <div className="mt-3 flex items-center gap-1 text-xs text-blue-400 group-hover:text-blue-200 transition-colors">
                  Open in Patient Explorer
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-3 h-3"><path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" /></svg>
                </div>
              </button>
            )
          })}
        </div>

        {/* Inter-patient variability summary */}
        {(() => {
          const usableStats = crossPatientStats.filter(p => p.nPairs > 0 && p.successRate !== null)
          if (usableStats.length < 2) return null
          const srs = usableStats.map(p => p.successRate)
          const errs = usableStats.map(p => p.meanActualError).filter(v => v !== null && isFinite(v))
          const mean = arr => arr.reduce((a, b) => a + b, 0) / arr.length
          const std = arr => Math.sqrt(arr.reduce((a, v) => a + (v - mean(arr)) ** 2, 0) / arr.length)
          const srMean = mean(srs), srStd = std(srs)
          const errMean = mean(errs), errStd = std(errs)
          return (
            <div className="glass rounded-2xl p-5 border border-blue-900/30">
              <h3 className="font-semibold text-blue-300 text-sm mb-3">Inter-Patient Variability Summary</h3>
              <p className="text-xs text-gray-500 mb-3">
                Statistics computed across all {usableStats.length} usable patients (those with ≥1 one-ahead pair). High CV (std/mean) = inconsistent outcomes across the patient cohort.
              </p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
                {[
                  { label: 'Mean success rate', value: `${srMean.toFixed(1)}%`, sub: `± ${srStd.toFixed(1)}% std` },
                  { label: 'Success rate CV', value: `${srMean !== 0 ? ((srStd / srMean) * 100).toFixed(1) : '—'}%`, sub: 'lower = more consistent' },
                  { label: 'Mean actual error', value: `${errMean.toFixed(2)}%`, sub: `± ${errStd.toFixed(2)}% std` },
                  { label: 'Error CV', value: `${errMean !== 0 ? ((errStd / errMean) * 100).toFixed(1) : '—'}%`, sub: 'across patients' },
                ].map(({ label, value, sub }) => (
                  <div key={label} className="glass rounded-xl p-3">
                    <div className="text-gray-500 text-[10px] mb-1">{label}</div>
                    <div className="text-white font-bold text-base">{value}</div>
                    <div className="text-gray-600 text-[10px] mt-0.5">{sub}</div>
                  </div>
                ))}
              </div>
              <div className="mt-3 text-[10px] text-gray-600">
                Best: {usableStats.reduce((a, b) => a.successRate > b.successRate ? a : b).pid} ({usableStats.reduce((a, b) => a.successRate > b.successRate ? a : b).successRate?.toFixed(1)}%) |
                Worst: {usableStats.reduce((a, b) => a.successRate < b.successRate ? a : b).pid} ({usableStats.reduce((a, b) => a.successRate < b.successRate ? a : b).successRate?.toFixed(1)}%)
              </div>
            </div>
          )
        })()}
      </div>
    </div>
  )
}
