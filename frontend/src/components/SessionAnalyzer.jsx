import React, { useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import {
  Chart as ChartJS, LineElement, PointElement, LinearScale, CategoryScale,
  BarElement, ScatterController, Tooltip, Legend, Filler,
} from 'chart.js'
import { Line, Bar, Scatter } from 'react-chartjs-2'
import { useAnalysis } from '../context/AnalysisContext'
import ExportButton from './ExportButton'
import ExpandableChart from './ExpandableChart'
import AnalysisDefinitions from './AnalysisDefinitions'

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, BarElement, ScatterController, Tooltip, Legend, Filler)

function safeNum(n) {
  if (n === null || n === undefined) return null
  const x = Number(n)
  return Number.isFinite(x) ? x : null
}
function fmt(n, d = 2) {
  const v = safeNum(n)
  return v === null ? '—' : v.toFixed(d)
}

const MIN_TREND_HOLD_DURATION_SEC = 1.0

function holdDurationSec(p) {
  const t0 = safeNum(p?.t_start)
  const t1 = safeNum(p?.t_end)
  if (t0 === null || t1 === null) return null
  return t1 - t0
}

const darkOpts = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { labels: { color: '#9ca3af', font: { size: 11 } }, position: 'top' },
    tooltip: {
      mode: 'index', intersect: false,
      backgroundColor: 'rgba(2,6,23,0.95)',
      titleColor: '#fff', bodyColor: '#e5e7eb',
      borderColor: 'rgba(96,165,250,0.25)', borderWidth: 1,
    },
  },
  scales: {
    x: { ticks: { color: '#6b7280', maxTicksLimit: 12, font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.08)' } },
    y: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.08)' } },
  },
}

function summarize(values) {
  const arr = values.filter(v => Number.isFinite(v))
  if (!arr.length) return null
  const sorted = [...arr].sort((a, b) => a - b)
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length
  const variance = arr.length > 1 ? arr.reduce((s, v) => s + (v - mean) ** 2, 0) / (arr.length - 1) : 0
  const mid = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  return {
    n: arr.length,
    mean,
    std: Math.sqrt(variance),
    median,
    min: sorted[0],
    max: sorted[sorted.length - 1],
  }
}

function medianStep(times) {
  if (!times || times.length < 3) return null
  const diffs = []
  for (let i = 1; i < times.length; i++) {
    const d = Number(times[i]) - Number(times[i - 1])
    if (Number.isFinite(d) && d > 0) diffs.push(d)
  }
  if (!diffs.length) return null
  diffs.sort((a, b) => a - b)
  const m = Math.floor(diffs.length / 2)
  return diffs.length % 2 ? diffs[m] : (diffs[m - 1] + diffs[m]) / 2
}

function computeFFT(times, volumes) {
  const nRaw = Math.min(volumes.length, 512)
  if (nRaw < 8) return { freqs: [], mags: [] }
  const y = volumes.slice(volumes.length - nRaw).map(v => Number(v))
  const dt = medianStep(times) || 0.1
  const centered = y.map(v => v - y.reduce((a, b) => a + b, 0) / y.length)

  const half = Math.floor(nRaw / 2)
  const freqs = []
  const mags = []
  for (let k = 1; k < half; k++) {
    let re = 0
    let im = 0
    for (let n = 0; n < nRaw; n++) {
      const phi = (2 * Math.PI * k * n) / nRaw
      re += centered[n] * Math.cos(phi)
      im -= centered[n] * Math.sin(phi)
    }
    const mag = Math.sqrt(re * re + im * im) / nRaw
    const fHz = k / (nRaw * dt)
    if (fHz > 0 && Number.isFinite(mag)) {
      freqs.push(fHz)
      mags.push(mag)
    }
  }
  return { freqs, mags }
}

// ─── Advanced analysis helpers ────────────────────────────────────────────────

function computeMA(data, win) {
  const half = Math.floor(win / 2)
  return data.map((_, i) => {
    const start = Math.max(0, i - half)
    const end = Math.min(data.length - 1, i + half)
    const slice = data.slice(start, end + 1).filter(v => v != null && Number.isFinite(v))
    return slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : null
  })
}

function computeAutocorrelation(values, maxLag = 20) {
  const n = values.length
  if (n < 4) return []
  const mean = values.reduce((a, b) => a + b, 0) / n
  const demeaned = values.map(v => v - mean)
  const variance = demeaned.reduce((a, v) => a + v * v, 0) / n
  if (variance === 0) return []
  const results = []
  for (let lag = 1; lag <= Math.min(maxLag, Math.floor(n / 2)); lag++) {
    let cov = 0
    for (let i = 0; i < n - lag; i++) cov += demeaned[i] * demeaned[i + lag]
    results.push({ lag, acf: cov / (n * variance) })
  }
  return results
}

function linearRegression(xs, ys) {
  const n = xs.length
  if (n < 2) return null
  const meanX = xs.reduce((a, b) => a + b, 0) / n
  const meanY = ys.reduce((a, b) => a + b, 0) / n
  let num = 0, den = 0
  for (let i = 0; i < n; i++) { num += (xs[i] - meanX) * (ys[i] - meanY); den += (xs[i] - meanX) ** 2 }
  if (den === 0) return null
  const slope = num / den
  const intercept = meanY - slope * meanX
  const r2 = (() => {
    const ssTot = ys.reduce((a, y) => a + (y - meanY) ** 2, 0)
    if (ssTot === 0) return 1
    const ssRes = ys.reduce((a, y, i) => a + (y - (slope * xs[i] + intercept)) ** 2, 0)
    return 1 - ssRes / ssTot
  })()
  return { slope, intercept, r2 }
}

export default function SessionAnalyzer() {
  const { state, dispatch, derived } = useAnalysis()
  const { selectedPatient, sessions, selectedSession, patients } = derived
  const { selectedPatientId, selectedSessionType, selectedSessionIndex, analysis, safetyThresholdPct, customBaselineByPatient } = state
  const thresholdFrac = safetyThresholdPct / 100
  const [serverStats, setServerStats] = useState(null)
  const [serverAnalytics, setServerAnalytics] = useState(null)
  const [customBaselineInput, setCustomBaselineInput] = useState('')

  // ── Chart options state ──────────────────────────────────────────────────────
  const [showMovingAvg, setShowMovingAvg] = useState(false)
  const [maWindow, setMaWindow] = useState(15)
  const [showHoldShading, setShowHoldShading] = useState(false)
  const [showPredOverlay, setShowPredOverlay] = useState(true)
  const [showAdvancedPanels, setShowAdvancedPanels] = useState(false)

  const computedBaselineV = safeNum(selectedPatient?.baseline_V)
  const customBaselineV = safeNum(selectedPatientId ? customBaselineByPatient?.[selectedPatientId] : null)
  const baselineV = customBaselineV ?? computedBaselineV
  const usingCustomBaseline = customBaselineV !== null
  const lowBand = baselineV !== null ? baselineV * (1 - thresholdFrac) : null
  const highBand = baselineV !== null ? baselineV * (1 + thresholdFrac) : null

  useEffect(() => {
    if (!selectedPatientId) {
      setCustomBaselineInput('')
      return
    }
    if (customBaselineV !== null) {
      setCustomBaselineInput(customBaselineV.toFixed(4))
      return
    }
    setCustomBaselineInput('')
  }, [selectedPatientId, customBaselineV])

  // Build volume trace chart
  const volumeChart = useMemo(() => {
    if (!selectedSession?.charts) return null
    const { times, volumes, balloon_status } = selectedSession.charts
    const datasets = [
      {
        label: 'Volume (L)',
        data: volumes,
        borderColor: '#60a5fa',
        backgroundColor: 'rgba(96,165,250,0.05)',
        pointRadius: 0,
        tension: 0.15,
        borderWidth: 1.5,
        fill: true,
        order: 2,
      },
    ]

    // Optional: hold-window shading overlay
    if (showHoldShading && balloon_status) {
      const maxVol = Math.max(...volumes.filter(Number.isFinite))
      datasets.push({
        label: 'Hold windows (status=4)',
        data: balloon_status.map(s => s === 4 ? maxVol * 1.08 : 0),
        backgroundColor: 'rgba(34,197,94,0.10)',
        borderColor: 'transparent',
        pointRadius: 0,
        fill: 'origin',
        tension: 0,
        borderWidth: 0,
        order: 10,
      })
    }

    // Optional: moving average overlay
    if (showMovingAvg) {
      const ma = computeMA(volumes.map(Number), maWindow)
      datasets.push({
        label: `Moving avg (w=${maWindow})`,
        data: ma,
        borderColor: '#fbbf24',
        borderWidth: 2,
        pointRadius: 0,
        tension: 0.3,
        borderDash: [],
        order: 1,
      })
    }

    if (lowBand !== null) {
      datasets.push({ label: `V−${safetyThresholdPct}% (${lowBand.toFixed(3)} L)`, data: new Array(volumes.length).fill(lowBand), borderColor: '#f87171', borderDash: [6, 3], pointRadius: 0, borderWidth: 1.5, order: 3 })
      datasets.push({ label: `V+${safetyThresholdPct}% (${highBand.toFixed(3)} L)`, data: new Array(volumes.length).fill(highBand), borderColor: '#f87171', borderDash: [6, 3], pointRadius: 0, borderWidth: 1.5, order: 3 })
      datasets.push({ label: `Baseline V (${baselineV.toFixed(3)} L)`, data: new Array(volumes.length).fill(baselineV), borderColor: '#60a5fa', borderDash: [10, 4], pointRadius: 0, borderWidth: 2, order: 3 })
    }
    return { labels: times.map(t => t.toFixed(1)), datasets }
  }, [selectedSession, baselineV, lowBand, highBand, safetyThresholdPct, showMovingAvg, maWindow, showHoldShading])

  // Balloon status chart (colored bar)
  const statusChart = useMemo(() => {
    if (!selectedSession?.charts) return null
    const { times, balloon_status } = selectedSession.charts
    const STATUS_COLORS = {
      1: 'rgba(156,163,175,0.6)',
      2: 'rgba(251,191,36,0.6)',
      3: 'rgba(249,115,22,0.6)',
      4: 'rgba(34,197,94,0.7)',
      5: 'rgba(239,68,68,0.7)',
    }
    return {
      labels: times.map(t => t.toFixed(1)),
      datasets: [{
        label: 'Balloon Valve Status',
        data: balloon_status,
        backgroundColor: balloon_status.map(s => STATUS_COLORS[s] ?? 'rgba(100,100,100,0.5)'),
        borderWidth: 0,
        borderRadius: 0,
        barPercentage: 1,
        categoryPercentage: 1,
      }],
    }
  }, [selectedSession])

  const plateaus = selectedSession?.plateaus ?? []
  const pairs = selectedSessionType === 'tx' ? selectedSession?.pairs_one_ahead ?? [] : []

  // Trend charts should ignore very short status=4 blips that are typically control noise
  // (these appear as extra "holds" visually but are not clinically meaningful holds).
  const trendPlateaus = useMemo(() => {
    return plateaus.filter(p => {
      const d = holdDurationSec(p)
      return d !== null && Number.isFinite(d) && d >= MIN_TREND_HOLD_DURATION_SEC
    })
  }, [plateaus])

  useEffect(() => {
    let cancelled = false
    async function loadStats() {
      if (!selectedPatientId || !selectedSessionType || selectedSessionIndex == null) {
        if (!cancelled) {
          setServerStats(null)
          setServerAnalytics(null)
        }
        return
      }
      try {
        const [statsRes, analyticsRes] = await Promise.allSettled([
          axios.get(
            `http://localhost:8000/stats/${selectedPatientId}/${selectedSessionType}/${selectedSessionIndex}`,
            { timeout: 8000 },
          ),
          axios.get(
            `http://localhost:8000/analytics/session/${selectedPatientId}/${selectedSessionType}/${selectedSessionIndex}`,
            { timeout: 8000 },
          ),
        ])
        if (!cancelled) {
          setServerStats(statsRes.status === 'fulfilled' ? (statsRes.value.data ?? null) : null)
          setServerAnalytics(analyticsRes.status === 'fulfilled' ? (analyticsRes.value.data ?? null) : null)
        }
      } catch {
        if (!cancelled) {
          setServerStats(null)
          setServerAnalytics(null)
        }
      }
    }
    loadStats()
    return () => { cancelled = true }
  }, [selectedPatientId, selectedSessionType, selectedSessionIndex])

  // Plateau export with units
  const plateauHeaders = ['plateau_index (1-indexed)', 't_start (s)', 't_end (s)', 'duration (s)', 'held_volume_mean (L)', 'n_samples', `in_band (≤${safetyThresholdPct}%)`]
  const plateauRows = plateaus.map((p, i) => {
    const vol = safeNum(p.held_volume_mean)
    const inBand = vol !== null && baselineV !== null && Math.abs(vol - baselineV) / Math.abs(baselineV) <= thresholdFrac
    return [i + 1, p.t_start?.toFixed(3), p.t_end?.toFixed(3), ((p.t_end - p.t_start) || 0).toFixed(2), vol?.toFixed(4) ?? '', p.n_samples, baselineV !== null ? String(inBand) : '']
  })

  // Pairs export with units
  const pairHeaders = ['i+1_hold_index', 't_start (s)', 'held_volume (L)', `actual_error_pct (%)`, 'actual_success', `pred_error_pct (%)`, 'pred_success', 'context_t_start (s)', 'context_t_end (s)']
  const pairRows = pairs.map(r => [
    r.hold_next_index,
    r.hold_next_t_start?.toFixed(2),
    r.hold_next_held_volume_mean?.toFixed(4),
    r.actual_error_pct?.toFixed(3),
    r.actual_success,
    r.predicted_error_pct?.toFixed(3) ?? '',
    r.predicted_success ?? '',
    r.context_t_start?.toFixed(2) ?? '',
    r.context_t_end?.toFixed(2) ?? '',
  ])

  // Gap analysis between holds
  const gapStats = useMemo(() => {
    if (plateaus.length < 2) return []
    const gaps = []
    for (let i = 0; i < plateaus.length - 1; i++) {
      const gap = (plateaus[i + 1].t_start ?? 0) - (plateaus[i].t_end ?? 0)
      gaps.push({ from: i + 1, to: i + 2, gapSec: gap })
    }
    return gaps
  }, [plateaus])

  const deviationTrend = useMemo(() => {
    if (baselineV === null || baselineV === 0 || !trendPlateaus.length) return null
    const vals = trendPlateaus.map((p, i) => ({ x: i + 1, y: (Math.abs((safeNum(p.held_volume_mean) ?? baselineV) - baselineV) / Math.abs(baselineV)) * 100 }))
    const datasets = [
      {
        label: 'Actual deviation (%)',
        data: vals,
        borderColor: '#f59e0b',
        backgroundColor: 'rgba(245,158,11,0.25)',
        showLine: true,
        pointRadius: 4,
        pointBackgroundColor: vals.map(v => v.y <= safetyThresholdPct ? 'rgba(34,197,94,0.9)' : 'rgba(239,68,68,0.9)'),
        tension: 0.2,
      },
      {
        label: `Safety threshold (${safetyThresholdPct}%)`,
        data: vals.map(p => ({ x: p.x, y: safetyThresholdPct })),
        borderColor: '#ef4444',
        borderDash: [6, 4],
        pointRadius: 0,
        showLine: true,
      },
    ]

    // Optional: predicted deviation overlay for TX sessions
    if (showPredOverlay && selectedSessionType === 'tx' && pairs.length) {
      const predVals = pairs
        .filter(r => r.predicted_error_pct !== null && r.predicted_error_pct !== undefined)
        .map(r => ({
          x: (r.hold_next_index ?? 0),
          y: safeNum(r.predicted_error_pct) ?? 0,
        }))
      if (predVals.length) {
        datasets.push({
          label: 'Predicted deviation (%)',
          data: predVals,
          borderColor: '#818cf8',
          backgroundColor: 'rgba(129,140,248,0.7)',
          showLine: false,
          pointRadius: 5,
          pointStyle: 'triangle',
        })
      }
    }

    // Add linear trend line on actual deviation
    if (vals.length >= 3) {
      const xs = vals.map(v => v.x)
      const ys = vals.map(v => v.y)
      const reg = linearRegression(xs, ys)
      if (reg) {
        datasets.push({
          label: `Trend (R²=${reg.r2.toFixed(2)})`,
          data: vals.map(v => ({ x: v.x, y: reg.slope * v.x + reg.intercept })),
          borderColor: 'rgba(251,191,36,0.5)',
          borderDash: [4, 2],
          pointRadius: 0,
          showLine: true,
          borderWidth: 1.5,
        })
      }
    }

    return { datasets }
  }, [baselineV, trendPlateaus, safetyThresholdPct, showPredOverlay, selectedSessionType, pairs])

  const durationTrend = useMemo(() => {
    const labels = trendPlateaus.map((_, i) => `${i + 1}`)
    const vals = trendPlateaus.map(p => {
      const d = holdDurationSec(p)
      return Math.max(0, d ?? 0)
    })
    return {
      labels,
      datasets: [{
        label: 'Hold duration (s)',
        data: vals,
        borderColor: '#34d399',
        backgroundColor: 'rgba(52,211,153,0.15)',
        showLine: true,
        pointRadius: 3,
        tension: 0.2,
      }],
    }
  }, [trendPlateaus])

  const breathingRateChart = useMemo(() => {
    if (!gapStats.length) return null
    const labels = gapStats.map(g => `#${g.from}→#${g.to}`)
    const bpm = gapStats.map(g => g.gapSec > 0 ? 60 / g.gapSec : null)
    return {
      labels,
      datasets: [{
        label: 'Estimated breathing rate (BPM)',
        data: bpm,
        backgroundColor: 'rgba(168,85,247,0.45)',
        borderColor: 'rgba(168,85,247,0.95)',
        borderWidth: 1.5,
        borderRadius: 6,
      }],
    }
  }, [gapStats])

  const fftSpectrum = useMemo(() => {
    const times = selectedSession?.charts?.times ?? []
    const volumes = selectedSession?.charts?.volumes ?? []
    if (!times.length || !volumes.length) return null
    const { freqs, mags } = computeFFT(times, volumes)
    return {
      labels: freqs.map(f => f.toFixed(2)),
      datasets: [{
        label: 'FFT magnitude',
        data: mags,
        borderColor: '#38bdf8',
        pointRadius: 0,
        tension: 0.15,
      }],
    }
  }, [selectedSession])

  const localStats = useMemo(() => {
    const heldVolumes = plateaus.map(p => safeNum(p.held_volume_mean)).filter(v => v !== null)
    const durations = plateaus.map(p => (safeNum(p.t_end) ?? 0) - (safeNum(p.t_start) ?? 0)).filter(v => Number.isFinite(v))
    const gaps = gapStats.map(g => g.gapSec).filter(v => Number.isFinite(v))
    return {
      held_volume: summarize(heldVolumes),
      duration: summarize(durations),
      gap: summarize(gaps),
    }
  }, [plateaus, gapStats])

  const statsCard = serverStats ?? localStats

  // ── Advanced analysis charts ─────────────────────────────────────────────────

  // Autocorrelation of held volumes
  const autocorrChart = useMemo(() => {
    const vols = plateaus.map(p => safeNum(p.held_volume_mean)).filter(v => v !== null)
    if (vols.length < 4) return null
    const acf = computeAutocorrelation(vols, 20)
    const ciVal = 1.96 / Math.sqrt(vols.length)
    return {
      labels: acf.map(a => `Lag ${a.lag}`),
      datasets: [
        {
          label: 'ACF (autocorrelation)',
          data: acf.map(a => a.acf),
          backgroundColor: acf.map(a => Math.abs(a.acf) > ciVal ? 'rgba(251,191,36,0.75)' : 'rgba(96,165,250,0.45)'),
          borderColor: acf.map(a => Math.abs(a.acf) > ciVal ? 'rgba(251,191,36,0.95)' : 'rgba(96,165,250,0.8)'),
          borderWidth: 1.5,
          borderRadius: 4,
        },
        { label: `95% CI (+${ciVal.toFixed(2)})`, data: new Array(acf.length).fill(ciVal), type: 'line', borderColor: '#ef4444', borderDash: [4, 3], pointRadius: 0, borderWidth: 1 },
        { label: `95% CI (−${ciVal.toFixed(2)})`, data: new Array(acf.length).fill(-ciVal), type: 'line', borderColor: '#ef4444', borderDash: [4, 3], pointRadius: 0, borderWidth: 1 },
      ],
    }
  }, [plateaus])

  // Duration vs Error scatter (does longer duration correlate with lower error?)
  const durationVsError = useMemo(() => {
    if (baselineV === null || baselineV === 0 || plateaus.length < 3) return null
    const points = plateaus.map(p => {
      const vol = safeNum(p.held_volume_mean)
      const dur = (safeNum(p.t_end) ?? 0) - (safeNum(p.t_start) ?? 0)
      if (vol === null || !Number.isFinite(dur) || dur <= 0) return null
      const err = (Math.abs(vol - baselineV) / Math.abs(baselineV)) * 100
      return { x: dur, y: err, inBand: err <= safetyThresholdPct }
    }).filter(Boolean)
    if (points.length < 2) return null

    const reg = linearRegression(points.map(p => p.x), points.map(p => p.y))
    const xMin = Math.min(...points.map(p => p.x))
    const xMax = Math.max(...points.map(p => p.x))

    const datasets = [
      {
        label: 'Hold (circle)',
        data: points,
        backgroundColor: points.map(p => p.inBand ? 'rgba(34,197,94,0.75)' : 'rgba(239,68,68,0.75)'),
        pointRadius: 5,
      },
    ]
    if (reg) {
      datasets.push({
        label: `Trend (R²=${reg.r2.toFixed(2)}, slope=${reg.slope.toFixed(3)})`,
        data: [{ x: xMin, y: reg.slope * xMin + reg.intercept }, { x: xMax, y: reg.slope * xMax + reg.intercept }],
        showLine: true,
        borderColor: 'rgba(251,191,36,0.7)',
        borderDash: [5, 3],
        pointRadius: 0,
        borderWidth: 2,
      })
    }
    return { datasets }
  }, [plateaus, baselineV, safetyThresholdPct])

  // Cumulative success rate over plateau index
  const cumulativeSuccessChart = useMemo(() => {
    if (baselineV === null || baselineV === 0 || plateaus.length < 2) return null
    let cumSuccess = 0
    const data = plateaus.map((p, i) => {
      const vol = safeNum(p.held_volume_mean)
      const ok = vol !== null && (Math.abs(vol - baselineV) / Math.abs(baselineV)) <= thresholdFrac
      if (ok) cumSuccess++
      return { x: i + 1, y: ((cumSuccess / (i + 1)) * 100) }
    })
    return {
      datasets: [
        {
          label: 'Cumulative success rate (%)',
          data,
          borderColor: '#34d399',
          backgroundColor: 'rgba(52,211,153,0.12)',
          pointRadius: 2,
          tension: 0.3,
          showLine: true,
          fill: true,
        },
        {
          label: 'Target (100%)',
          data: data.map(d => ({ x: d.x, y: 100 })),
          borderColor: 'rgba(34,197,94,0.25)',
          borderDash: [6, 4],
          pointRadius: 0,
          showLine: true,
          borderWidth: 1,
        },
      ],
    }
  }, [plateaus, baselineV, thresholdFrac])

  // Hold volume distribution per session (box-plot style using bar with error bars)
  const holdVolumeSpread = useMemo(() => {
    const vols = plateaus.map(p => safeNum(p.held_volume_mean)).filter(v => v !== null)
    if (!vols.length) return null
    const sorted = [...vols].sort((a, b) => a - b)
    const q1 = sorted[Math.floor(sorted.length * 0.25)]
    const q3 = sorted[Math.floor(sorted.length * 0.75)]
    const iqr = q3 - q1
    return {
      vols, sorted,
      mean: vols.reduce((a, b) => a + b, 0) / vols.length,
      std: Math.sqrt(vols.reduce((a, v) => a + (v - vols.reduce((x, y) => x + y, 0) / vols.length) ** 2, 0) / vols.length),
      min: sorted[0], max: sorted[sorted.length - 1],
      q1, q3, median: sorted[Math.floor(sorted.length / 2)], iqr,
    }
  }, [plateaus])

  // Volume histogram for held volumes in this session
  const holdVolumeHistChart = useMemo(() => {
    if (!holdVolumeSpread || holdVolumeSpread.vols.length < 3) return null
    const { vols } = holdVolumeSpread
    const min = holdVolumeSpread.min, max = holdVolumeSpread.max
    const bins = 10
    const step = (max - min) / bins || 0.01
    const counts = new Array(bins).fill(0)
    const labels = []
    for (let i = 0; i < bins; i++) labels.push(`${(min + i * step).toFixed(3)}`)
    for (const v of vols) {
      const idx = Math.min(bins - 1, Math.floor((v - min) / step))
      counts[idx]++
    }
    return {
      labels,
      datasets: [{
        label: 'Count of holds',
        data: counts,
        backgroundColor: labels.map(l => {
          const v = parseFloat(l)
          if (baselineV !== null && Math.abs(v - baselineV) / Math.abs(baselineV) <= thresholdFrac)
            return 'rgba(34,197,94,0.60)'
          return 'rgba(239,68,68,0.50)'
        }),
        borderColor: 'transparent',
        borderRadius: 4,
      }],
    }
  }, [holdVolumeSpread, baselineV, thresholdFrac])

  // Gap duration histogram
  const gapHistChart = useMemo(() => {
    const gaps = gapStats.map(g => g.gapSec).filter(v => Number.isFinite(v) && v > 0)
    if (gaps.length < 3) return null
    const min = Math.min(...gaps), max = Math.max(...gaps)
    const bins = 8, step = (max - min) / bins || 1
    const counts = new Array(bins).fill(0)
    const labels = []
    for (let i = 0; i < bins; i++) labels.push(`${(min + i * step).toFixed(1)}s`)
    for (const g of gaps) { const idx = Math.min(bins - 1, Math.floor((g - min) / step)); counts[idx]++ }
    return {
      labels,
      datasets: [{ label: 'Gap frequency', data: counts, backgroundColor: 'rgba(168,85,247,0.55)', borderColor: 'rgba(168,85,247,0.9)', borderRadius: 4 }],
    }
  }, [gapStats])

  if (!analysis) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-500 page-enter">
        Upload .dat files first to analyse sessions.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6 page-enter">
      {/* Header + selectors */}
      <div className="flex items-start gap-4 flex-wrap">
        <div className="flex-1">
          <h2 className="text-2xl font-bold gradient-text">Session Analyzer</h2>
          <p className="text-sm text-gray-400 mt-1">Full session view — volume trace, valve status, plateau table, and one-ahead pairs.</p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <select
            id="sa-patient-selector"
            value={selectedPatientId ?? ''}
            onChange={e => dispatch({ type: 'SELECT_PATIENT', payload: e.target.value })}
            className="bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-blue-500"
          >
            {patients.map(pid => <option key={pid} value={pid}>ID: {pid}</option>)}
          </select>
          <div className="flex rounded-xl overflow-hidden border border-white/10">
            {['ct', 'tx'].map(t => (
              <button
                key={t}
                id={`sa-type-${t}`}
                onClick={() => dispatch({ type: 'SELECT_SESSION_TYPE', payload: t })}
                className={`px-4 py-2 text-sm font-medium transition-colors ${selectedSessionType === t ? 'bg-blue-600 text-white' : 'bg-surface-800 text-gray-400 hover:text-gray-200'}`}
              >
                {t.toUpperCase()}
              </button>
            ))}
          </div>
          <select
            id="sa-session-selector"
            value={selectedSessionIndex}
            onChange={e => dispatch({ type: 'SELECT_SESSION_INDEX', payload: Number(e.target.value) })}
            className="bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-blue-500"
          >
            {sessions.map((s, idx) => <option key={`${s.filename}-${idx}`} value={idx}>{s.filename}</option>)}
          </select>
        </div>
      </div>

      <div className="glass rounded-2xl px-5 py-4 border border-blue-900/30">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
          <div className="text-xs text-gray-400">
            CT baseline rule: baseline V uses only CT breath-hold plateaus with duration <span className="text-blue-300 font-semibold">≥ 14.0 s</span>.
          </div>
          <div className="flex items-center gap-2 text-xs">
            <label className="text-gray-400">Custom baseline V (L)</label>
            <input
              id="sa-custom-baseline"
              type="number"
              min="0"
              step="0.0001"
              value={customBaselineInput}
              onChange={e => setCustomBaselineInput(e.target.value)}
              className="w-32 bg-surface-800 border border-white/10 rounded-lg px-2 py-1 text-gray-100 focus:outline-none focus:border-blue-500"
              placeholder={computedBaselineV !== null ? computedBaselineV.toFixed(4) : 'e.g. 1.2345'}
            />
            <button
              onClick={() => {
                const v = Number(customBaselineInput)
                if (!selectedPatientId || !Number.isFinite(v) || v <= 0) return
                dispatch({ type: 'SET_CUSTOM_BASELINE', payload: { patientId: selectedPatientId, value: v } })
              }}
              className="px-2.5 py-1 rounded-lg border border-blue-500/40 text-blue-300 hover:bg-blue-500/10 transition-colors"
            >
              Apply
            </button>
            <button
              onClick={() => {
                if (!selectedPatientId) return
                dispatch({ type: 'CLEAR_CUSTOM_BASELINE', payload: selectedPatientId })
              }}
              className="px-2.5 py-1 rounded-lg border border-white/15 text-gray-300 hover:bg-white/5 transition-colors"
            >
              Reset
            </button>
          </div>
        </div>
        <div className="text-[11px] text-gray-500">
          {usingCustomBaseline
            ? `Using custom baseline V = ${baselineV?.toFixed(4)} L for acceptance-band and deviation calculations.`
            : `Using computed baseline V${computedBaselineV !== null ? ` = ${computedBaselineV.toFixed(4)} L` : ''}.`}
        </div>
      </div>

      {/* Analysis Definitions (collapsible) */}
      <AnalysisDefinitions compact />

      {/* Chart Options Panel */}
      <div className="glass rounded-2xl px-5 py-3 border border-white/5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Chart Options</span>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer text-gray-300 hover:text-white">
              <input type="checkbox" checked={showHoldShading} onChange={e => setShowHoldShading(e.target.checked)} className="accent-emerald-500" />
              Hold shading (status=4)
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-gray-300 hover:text-white">
              <input type="checkbox" checked={showMovingAvg} onChange={e => setShowMovingAvg(e.target.checked)} className="accent-yellow-400" />
              Moving avg
              {showMovingAvg && (
                <select value={maWindow} onChange={e => setMaWindow(Number(e.target.value))} className="ml-1 bg-surface-800 border border-white/10 rounded-lg px-1.5 py-0.5 text-gray-200 text-xs">
                  {[5, 10, 15, 30, 50].map(w => <option key={w} value={w}>w={w}</option>)}
                </select>
              )}
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-gray-300 hover:text-white">
              <input type="checkbox" checked={showPredOverlay} onChange={e => setShowPredOverlay(e.target.checked)} className="accent-indigo-400" />
              Predicted overlay (deviation chart)
            </label>
            <button
              onClick={() => setShowAdvancedPanels(v => !v)}
              className={`px-3 py-1 rounded-xl border text-xs transition-colors ${showAdvancedPanels ? 'bg-blue-600/30 border-blue-500/40 text-blue-200' : 'border-white/10 text-gray-400 hover:text-white'}`}
            >
              {showAdvancedPanels ? '▲ Hide' : '▼ Show'} advanced analysis
            </button>
          </div>
        </div>
      </div>

      {/* Session info bar */}
      {selectedSession && (
        <div className="glass rounded-2xl px-5 py-3 flex items-center gap-6 flex-wrap text-sm">
          <div>
            <span className="text-gray-500">File: </span>
            <span className="font-mono text-blue-300">{selectedSession.filename}</span>
          </div>
          <div><span className="text-gray-500">Plateaus: </span><span className="font-semibold text-white">{plateaus.length}</span></div>
          {selectedSessionType === 'tx' && (
            <>
              <div><span className="text-gray-500">One-ahead pairs: </span><span className="font-semibold text-white">{pairs.length}</span></div>
              <div>
                <span className="text-gray-500">Success: </span>
                <span className="font-semibold text-emerald-400">{pairs.filter(r => {
                  const e = safeNum(r.actual_error_pct)
                  return e !== null ? e <= safetyThresholdPct : r.actual_success
                }).length}</span>
                <span className="text-gray-500"> / {pairs.length}</span>
              </div>
            </>
          )}
          {baselineV !== null && (
            <div>
              <span className="text-gray-500">Baseline V: </span>
              <span className="font-semibold text-blue-300">{baselineV.toFixed(4)} L{usingCustomBaseline ? ' (custom)' : ''}</span>
            </div>
          )}
        </div>
      )}

      {/* Acceptance Logic Mini Panel */}
      {baselineV !== null && (
        <div className="glass rounded-2xl px-5 py-4 border border-yellow-800/30">
          <div className="text-xs font-semibold text-yellow-300 mb-3">Acceptance Band — {selectedPatientId}</div>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm bg-red-500/50 border border-red-500/80 flex-shrink-0"></span>
              <span className="text-gray-400">V−{safetyThresholdPct}% = </span>
              <span className="font-mono text-red-300 font-semibold">{lowBand.toFixed(4)} L</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm bg-blue-500/50 border border-blue-500/80 flex-shrink-0"></span>
              <span className="text-gray-400">Baseline V = </span>
              <span className="font-mono text-blue-300 font-semibold">{baselineV.toFixed(4)} L</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-3 h-3 rounded-sm bg-red-500/50 border border-red-500/80 flex-shrink-0"></span>
              <span className="text-gray-400">V+{safetyThresholdPct}% = </span>
              <span className="font-mono text-red-300 font-semibold">{highBand.toFixed(4)} L</span>
            </div>
            <div className="text-gray-500">|</div>
            <div className="text-gray-400">
              A plateau is <span className="text-emerald-400 font-semibold">In-band (OK)</span> when held volume is between {lowBand.toFixed(3)} L and {highBand.toFixed(3)} L.
              Outside = <span className="text-red-400 font-semibold">Out-of-band (Fail)</span>.
            </div>
          </div>
          {plateaus.length > 0 && (
            <div className="mt-3 text-xs text-gray-500">
              This session: {plateaus.filter(p => {
                const v = safeNum(p.held_volume_mean)
                return v !== null && baselineV !== null && Math.abs(v - baselineV) / Math.abs(baselineV) <= thresholdFrac
              }).length}/{plateaus.length} plateaus in band.
            </div>
          )}
        </div>
      )}

      {/* Analysis legend for TX sessions */}
      {selectedSessionType === 'tx' && (
        <div className="glass rounded-2xl px-5 py-4 border border-purple-800/30 text-xs text-gray-400 space-y-2">
          <div className="font-semibold text-purple-300 text-sm mb-2">Analysis Legend — TX Session</div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div><span className="text-white">Breath-hold plateau:</span> A continuous period where Balloon Valve Status = 4. The mean volume during this window is the "held volume". Shown as rows in the plateau table.</div>
            <div><span className="text-white">One-ahead pair (i → i+1):</span> After hold i ends, the free-breathing interval before hold i+1 is used as context to predict hold i+1's outcome. Each pair row tests "can we predict if hold i+1 will be in-band?"</div>
            <div><span className="text-white">Context window:</span> Time interval between the end of hold i and the start of hold i+1. This is the raw breathing signal fed to the ML model. Shown as <code>context_t_start → context_t_end</code> in the CSV export.</div>
            <div><span className="text-white">Actual vs Predicted:</span> "Actual error" = ground truth deviation after the hold. "Predicted error" = model output. Comparison shows over/under-prediction.</div>
          </div>
          {pairs.length === 0 && <div className="text-yellow-400 mt-1">No one-ahead pairs for this session — at least 2 consecutive breath-hold plateaus are needed.</div>}
        </div>
      )}

      {/* Charts */}
      <div className="grid grid-cols-1 gap-4">
        {/* Volume trace */}
        <ExpandableChart
          title="Volume Trace with Acceptance Band"
          ChartComponent={Line}
          data={volumeChart}
          options={darkOpts}
          defaultHeight="normal"
          enableZoom
          emptyMessage="No chart data."
        />

        {/* Balloon valve status */}
        <ExpandableChart
          title="Balloon Valve Status Timeline"
          ChartComponent={Bar}
          data={statusChart}
          options={{ ...darkOpts, plugins: { ...darkOpts.plugins, legend: { display: false } }, scales: { ...darkOpts.scales, y: { ...darkOpts.scales.y, suggestedMin: 0, suggestedMax: 5 } } }}
          defaultHeight="compact"
          emptyMessage="No data."
          headerExtra={
            <div className="hidden md:flex gap-2 flex-wrap text-[10px]">
              {[
                { s: 1, label: 'Deflated', c: 'bg-gray-500' },
                { s: 2, label: 'Ready I', c: 'bg-yellow-400' },
                { s: 3, label: 'Ready E', c: 'bg-orange-400' },
                { s: 4, label: 'Hold', c: 'bg-emerald-500' },
                { s: 5, label: 'Fault', c: 'bg-red-500' },
              ].map(({ s, label, c }) => (
                <div key={s} className="flex items-center gap-1 text-gray-400">
                  <span className={`w-2 h-2 rounded-sm ${c} opacity-80`} />{s}:{label}
                </div>
              ))}
            </div>
          }
        />

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ExpandableChart
            title="Volume Deviation Trend"
            ChartComponent={Scatter}
            chartType="scatter"
            data={deviationTrend}
            options={{ ...darkOpts, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Plateau Index', color: '#6b7280' } }, y: { ...darkOpts.scales.y, title: { display: true, text: 'Deviation (%)', color: '#6b7280' } } } }}
            enableZoom
          />
          <ExpandableChart
            title="Hold Duration Trend"
            ChartComponent={Line}
            data={durationTrend}
            options={{ ...darkOpts, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Plateau Index', color: '#6b7280' } }, y: { ...darkOpts.scales.y, title: { display: true, text: 'Duration (s)', color: '#6b7280' } } } }}
          />
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <ExpandableChart
            title="Breathing Rate Estimate"
            ChartComponent={Bar}
            data={breathingRateChart}
            options={{ ...darkOpts, scales: { ...darkOpts.scales, y: { ...darkOpts.scales.y, title: { display: true, text: 'BPM', color: '#6b7280' } } } }}
            emptyMessage="Not enough holds to estimate breathing rate."
          />
          <ExpandableChart
            title="FFT Spectral Panel"
            ChartComponent={Line}
            data={fftSpectrum}
            options={{ ...darkOpts, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Frequency (Hz)', color: '#6b7280' } }, y: { ...darkOpts.scales.y, title: { display: true, text: 'Magnitude', color: '#6b7280' } } } }}
            enableZoom
            emptyMessage="No FFT data available."
          />
        </div>
      </div>

      {/* Backend-derived session analytics (true respiratory BPM, CV, percentiles) */}
      {serverAnalytics && (
        <div className="glass rounded-2xl p-5 border border-indigo-900/30">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-gray-200 text-sm">Session Analytics</h3>
            <span className="text-[11px] text-gray-500">from backend /analytics/session</span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 text-xs">
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Respiratory BPM (FFT)</div>
              <div className="text-indigo-300 font-semibold text-base">
                {serverAnalytics.respiratory_bpm_fft != null
                  ? `${Number(serverAnalytics.respiratory_bpm_fft).toFixed(1)}`
                  : '—'}
              </div>
              <div className="text-[10px] text-gray-500 mt-1">free-breathing waveform</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Hold-gap cadence (mean)</div>
              <div className="text-gray-200 font-semibold text-base">
                {serverAnalytics.hold_gap_cadence_bpm_mean != null
                  ? `${Number(serverAnalytics.hold_gap_cadence_bpm_mean).toFixed(1)}`
                  : '—'}
              </div>
              <div className="text-[10px] text-gray-500 mt-1">60 / inter-hold gap</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Held vol. CV</div>
              <div className="text-gray-200 font-semibold text-base">
                {serverAnalytics.held_volume_cv_percent != null
                  ? `${Number(serverAnalytics.held_volume_cv_percent).toFixed(2)}%`
                  : '—'}
              </div>
              <div className="text-[10px] text-gray-500 mt-1">std/mean of held vol</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Hold dur. p50</div>
              <div className="text-gray-200 font-semibold text-base">
                {serverAnalytics.hold_duration_p50 != null
                  ? `${Number(serverAnalytics.hold_duration_p50).toFixed(1)}s`
                  : '—'}
              </div>
              <div className="text-[10px] text-gray-500 mt-1">median hold duration</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Hold dur. p25 – p75</div>
              <div className="text-gray-200 font-semibold text-base">
                {serverAnalytics.hold_duration_p25 != null && serverAnalytics.hold_duration_p75 != null
                  ? `${Number(serverAnalytics.hold_duration_p25).toFixed(1)} – ${Number(serverAnalytics.hold_duration_p75).toFixed(1)}s`
                  : '—'}
              </div>
              <div className="text-[10px] text-gray-500 mt-1">IQR</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Plateaus / Gaps</div>
              <div className="text-gray-200 font-semibold text-base">
                {serverAnalytics.n_plateaus ?? 0} / {serverAnalytics.n_gaps ?? 0}
              </div>
              <div className="text-[10px] text-gray-500 mt-1">in this session</div>
            </div>
          </div>
        </div>
      )}

      {/* Rich stats + heatmap */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="glass rounded-2xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-gray-200 text-sm">Stats Summary Card</h3>
            <span className="text-[11px] text-gray-500">{serverStats ? 'from backend /stats' : 'computed locally'}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            {[
              { key: 'held_volume', label: 'Held Volume (L)' },
              { key: 'duration', label: 'Hold Duration (s)' },
              { key: 'gap', label: 'Inter-Hold Gap (s)' },
            ].map(sec => {
              const s = statsCard?.[sec.key]
              return (
                <div key={sec.key} className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
                  <div className="text-gray-400 mb-2">{sec.label}</div>
                  {!s ? (
                    <div className="text-gray-500">No data</div>
                  ) : (
                    <div className="space-y-1">
                      <div className="text-gray-300">n: <span className="text-white font-semibold">{s.n}</span></div>
                      <div className="text-gray-300">mean ± std: <span className="text-white">{fmt(s.mean, 3)} ± {fmt(s.std, 3)}</span></div>
                      <div className="text-gray-300">median: <span className="text-white">{fmt(s.median, 3)}</span></div>
                      <div className="text-gray-300">min / max: <span className="text-white">{fmt(s.min, 3)} / {fmt(s.max, 3)}</span></div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        <div className="glass rounded-2xl p-5">
          <h3 className="font-semibold text-gray-200 text-sm mb-3">Plateau Success Heatmap</h3>
          {plateaus.length ? (
            <div className="grid grid-cols-6 sm:grid-cols-8 md:grid-cols-10 gap-2">
                {plateaus.map((p, i) => {
                  const held = safeNum(p.held_volume_mean)
                  const ok = baselineV !== null && held !== null
                    ? (Math.abs(held - baselineV) / Math.abs(baselineV)) <= thresholdFrac
                    : null
                const klass = ok === null ? 'bg-gray-700/50 border-gray-600/60 text-gray-400' : ok ? 'bg-emerald-500/30 border-emerald-500/50 text-emerald-300' : 'bg-red-500/30 border-red-500/50 text-red-300'
                return (
                  <div
                    key={i}
                    className={`rounded-lg border px-2 py-2 text-center text-[10px] font-semibold ${klass}`}
                    title={`Plateau #${i + 1} · Held=${fmt(held, 4)}L`}
                  >
                    #{i + 1}
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-sm text-gray-500">No plateaus detected.</p>
          )}
        </div>
      </div>

      {/* Plateau table */}
      <div className="glass rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-gray-200 text-sm">Breath-Hold Plateaus (status = 4)</h3>
          <ExportButton headers={plateauHeaders} rows={plateauRows} filename={`${selectedSession?.filename ?? 'session'}_plateaus.csv`} />
        </div>
        {plateaus.length ? (
          <div className="overflow-auto max-h-60 rounded-xl">
            <table className="data-table">
              <thead>
                <tr><th>#</th><th>t_start (s)</th><th>t_end (s)</th><th>Duration (s)</th><th>Held Vol (L)</th><th>Samples</th>{baselineV !== null && <th>Band</th>}</tr>
              </thead>
              <tbody>
                {plateaus.map((p, i) => {
                  const vol = safeNum(p.held_volume_mean)
                  const dur = safeNum(p.t_end) !== null && safeNum(p.t_start) !== null ? p.t_end - p.t_start : null
                  const inBand = vol !== null && baselineV !== null && Math.abs(vol - baselineV) / Math.abs(baselineV) <= thresholdFrac
                  return (
                    <tr key={i}>
                      <td className="text-gray-500">{i + 1}</td>
                      <td>{fmt(p.t_start, 2)}</td>
                      <td>{fmt(p.t_end, 2)}</td>
                      <td>{fmt(dur, 2)}</td>
                      <td className={vol !== null && baselineV !== null ? (inBand ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold') : ''}>{fmt(vol, 4)}</td>
                      <td>{p.n_samples}</td>
                      {baselineV !== null && <td>{inBand ? <span className="badge-success">✓ In</span> : <span className="badge-fail">✗ Out</span>}</td>}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-gray-500">No plateaus detected.</p>}
      </div>

      {/* Gap analysis */}
      {gapStats.length > 0 && (
        <div className="glass rounded-2xl p-5">
          <h3 className="font-semibold text-gray-200 mb-3 text-sm">Gap Analysis Between Holds</h3>
          <div className="overflow-auto max-h-48 rounded-xl">
            <table className="data-table text-xs">
              <thead><tr><th>From Hold</th><th>To Hold</th><th>Gap (s)</th></tr></thead>
              <tbody>
                {gapStats.map((g, i) => (
                  <tr key={i}>
                    <td>#{g.from}</td>
                    <td>#{g.to}</td>
                    <td>{g.gapSec.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* One-ahead pairs table */}
      {selectedSessionType === 'tx' && (
        <div className="glass rounded-2xl p-5">
          <div className="flex items-center justify-between mb-1">
            <h3 className="font-semibold text-gray-200 text-sm">One-Ahead Pairs (hold i → i+1)</h3>
            <ExportButton headers={pairHeaders} rows={pairRows} filename={`${selectedSession?.filename ?? 'session'}_pairs.csv`} />
          </div>
          <p className="text-xs text-gray-500 mb-3">
            Each row predicts hold i+1 based on the context window between hold i end and hold i+1 start.
            "Context window" column shows that time range. CSV export includes context timestamps.
          </p>
          {pairs.length ? (
            <div className="overflow-auto max-h-72 rounded-xl">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>i+1 hold</th><th>held_vol (L)</th>
                    <th>Context window (s)</th>
                    <th>Actual error (%)</th><th>Actual result</th>
                    <th>Pred. error (%)</th><th>Pred. result</th>
                  </tr>
                </thead>
                <tbody>
                  {pairs.map((r, idx) => {
                    const aErr = safeNum(r.actual_error_pct)
                    const pErr = safeNum(r.predicted_error_pct)
                    const ctxStart = safeNum(r.context_t_start)
                    const ctxEnd = safeNum(r.context_t_end)
                    return (
                      <tr key={idx}>
                        <td className="text-gray-400">#{r.hold_next_index} (t={fmt(r.hold_next_t_start, 2)}s)</td>
                        <td>{fmt(r.hold_next_held_volume_mean, 4)}</td>
                        <td className="text-xs text-gray-500 font-mono">
                          {ctxStart !== null && ctxEnd !== null ? `${ctxStart.toFixed(1)}→${ctxEnd.toFixed(1)}s` : '—'}
                        </td>
                        <td className={aErr !== null ? (aErr <= safetyThresholdPct ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold') : ''}>
                          {aErr !== null ? `${aErr.toFixed(3)}%` : '—'}
                        </td>
                        <td>{r.actual_success ? <span className="badge-success">✓ OK</span> : <span className="badge-fail">✗ Fail</span>}</td>
                        <td className={pErr !== null ? (pErr <= safetyThresholdPct ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold') : 'text-gray-500'}>
                          {pErr !== null ? `${pErr.toFixed(3)}%` : '—'}
                        </td>
                        <td>{r.predicted_success === null ? <span className="text-gray-600 text-xs">No model</span> : r.predicted_success ? <span className="badge-success">✓ OK</span> : <span className="badge-fail">✗ Fail</span>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-gray-500">No one-ahead pairs for this session. Requires ≥2 consecutive breath-hold plateaus.</p>
          )}
        </div>
      )}

      {/* ── Advanced Analysis Panels (toggled) ─────────────────────────────── */}
      {showAdvancedPanels && (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-2">
            <div className="h-px flex-1 bg-white/10" />
            <span className="text-xs text-gray-500 uppercase tracking-widest font-semibold px-2">Advanced Analysis</span>
            <div className="h-px flex-1 bg-white/10" />
          </div>

          {/* Held volume distribution + stats */}
          {holdVolumeSpread && (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <div className="glass rounded-2xl p-5">
                <h3 className="font-semibold text-gray-200 text-sm mb-1">Held Volume Distribution</h3>
                <p className="text-xs text-gray-500 mb-3">Histogram of held volumes per plateau. <span className="text-emerald-400">Green</span> bins = within ±{safetyThresholdPct}% of Baseline V. Red = outside. Concentration near baseline is ideal.</p>
                <div className="h-44">
                  {holdVolumeHistChart
                    ? <Bar data={holdVolumeHistChart} options={{ ...darkOpts, plugins: { ...darkOpts.plugins, legend: { display: false } }, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Held volume (L)', color: '#6b7280', font: { size: 10 } } }, y: { ...darkOpts.scales.y, title: { display: true, text: 'Count', color: '#6b7280', font: { size: 10 } } } } }} />
                    : <div className="flex items-center justify-center h-full text-gray-500 text-sm">Not enough data.</div>}
                </div>
              </div>
              <div className="glass rounded-2xl p-5">
                <h3 className="font-semibold text-gray-200 text-sm mb-3">Volume Distribution Stats</h3>
                <div className="grid grid-cols-2 gap-y-2 text-xs">
                  {[
                    ['n holds', holdVolumeSpread.vols.length],
                    ['Mean (L)', holdVolumeSpread.mean.toFixed(4)],
                    ['Std dev (L)', holdVolumeSpread.std.toFixed(4)],
                    ['Median (L)', holdVolumeSpread.median.toFixed(4)],
                    ['Q1 (L)', holdVolumeSpread.q1.toFixed(4)],
                    ['Q3 (L)', holdVolumeSpread.q3.toFixed(4)],
                    ['IQR (L)', holdVolumeSpread.iqr.toFixed(4)],
                    ['Min (L)', holdVolumeSpread.min.toFixed(4)],
                    ['Max (L)', holdVolumeSpread.max.toFixed(4)],
                    ['Range (L)', (holdVolumeSpread.max - holdVolumeSpread.min).toFixed(4)],
                    ['CV (%)', ((holdVolumeSpread.std / holdVolumeSpread.mean) * 100).toFixed(1)],
                    ['Baseline V (L)', baselineV !== null ? baselineV.toFixed(4) : '—'],
                  ].map(([k, v]) => (
                    <React.Fragment key={k}>
                      <span className="text-gray-500">{k}</span>
                      <span className="text-gray-200 font-semibold">{v}</span>
                    </React.Fragment>
                  ))}
                </div>
                <div className="mt-3 text-[10px] text-gray-600">CV = coefficient of variation (std/mean × 100%). Lower CV = more consistent breath-holding.</div>
              </div>
            </div>
          )}

          {/* Autocorrelation of held volumes */}
          <div className="glass rounded-2xl p-5">
            <h3 className="font-semibold text-gray-200 text-sm mb-1">Autocorrelation of Held Volumes</h3>
            <p className="text-xs text-gray-500 mb-3">
              ACF at lag k = correlation between hold i and hold i+k. <span className="text-yellow-400">Yellow bars exceed 95% CI</span> — indicating non-random temporal structure. A strong lag-1 correlation means consecutive holds are similar.
              Requires ≥4 plateaus.
            </p>
            <div className="h-44">
              {autocorrChart
                ? <Bar data={autocorrChart} options={{ ...darkOpts, plugins: { ...darkOpts.plugins, legend: { display: true, labels: { color: '#6b7280', font: { size: 9 } } } }, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Lag (hold count)', color: '#6b7280', font: { size: 10 } } }, y: { ...darkOpts.scales.y, min: -1, max: 1, title: { display: true, text: 'ACF', color: '#6b7280', font: { size: 10 } } } } }} />
                : <div className="flex items-center justify-center h-full text-gray-500 text-sm">Need ≥4 plateaus for autocorrelation.</div>}
            </div>
          </div>

          {/* Duration vs Error scatter */}
          <div className="glass rounded-2xl p-5">
            <h3 className="font-semibold text-gray-200 text-sm mb-1">Hold Duration vs Deviation — Correlation</h3>
            <p className="text-xs text-gray-500 mb-3">
              Does longer breath-hold duration correlate with smaller deviation? Slope &lt; 0 = longer holds are more accurate. Trend line R² measures linear fit strength.
              <span className="text-emerald-400"> Green</span> = in-band, <span className="text-red-400">Red</span> = out-of-band.
            </p>
            <div className="h-48">
              {durationVsError
                ? <Scatter data={durationVsError} options={{ ...darkOpts, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Hold duration (s)', color: '#6b7280', font: { size: 10 } } }, y: { ...darkOpts.scales.y, title: { display: true, text: 'Deviation (%)', color: '#6b7280', font: { size: 10 } } } } }} />
                : <div className="flex items-center justify-center h-full text-gray-500 text-sm">Need ≥3 plateaus with baseline V.</div>}
            </div>
          </div>

          {/* Cumulative success rate */}
          <div className="glass rounded-2xl p-5">
            <h3 className="font-semibold text-gray-200 text-sm mb-1">Cumulative In-Band Success Rate</h3>
            <p className="text-xs text-gray-500 mb-3">
              Running success rate as plateaus accumulate. Stable convergence toward a high value is ideal. A declining trend after early successes indicates inconsistency later in the session.
            </p>
            <div className="h-44">
              {cumulativeSuccessChart
                ? <Scatter data={cumulativeSuccessChart} options={{ ...darkOpts, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Plateau index', color: '#6b7280', font: { size: 10 } } }, y: { ...darkOpts.scales.y, min: 0, max: 100, title: { display: true, text: 'Cumulative success rate (%)', color: '#6b7280', font: { size: 10 } } } } }} />
                : <div className="flex items-center justify-center h-full text-gray-500 text-sm">Need ≥2 plateaus with baseline V.</div>}
            </div>
          </div>

          {/* Gap duration histogram */}
          {gapHistChart && (
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 text-sm mb-1">Inter-Hold Gap Distribution</h3>
              <p className="text-xs text-gray-500 mb-3">Histogram of time gaps between consecutive breath-holds. A narrow distribution = regular breathing rhythm. Wide spread or multiple peaks indicate irregular inter-hold intervals.</p>
              <div className="h-40">
                <Bar data={gapHistChart} options={{ ...darkOpts, plugins: { ...darkOpts.plugins, legend: { display: false } }, scales: { ...darkOpts.scales, x: { ...darkOpts.scales.x, title: { display: true, text: 'Gap duration', color: '#6b7280', font: { size: 10 } } }, y: { ...darkOpts.scales.y, title: { display: true, text: 'Count', color: '#6b7280', font: { size: 10 } } } } }} />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
