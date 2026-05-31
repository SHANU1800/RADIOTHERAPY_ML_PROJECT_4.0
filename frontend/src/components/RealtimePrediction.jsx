import React, { useEffect, useMemo, useRef, useState } from 'react'
import axios from 'axios'
import {
  Chart as ChartJS,
  LineElement, PointElement, LinearScale, CategoryScale,
  Tooltip, Legend, Filler,
} from 'chart.js'
import { Line, Scatter } from 'react-chartjs-2'
import { useAnalysis } from '../context/AnalysisContext'
import ExpandableChart from './ExpandableChart'
import { exportToCSV } from '../utils/csvExport'

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, Tooltip, Legend, Filler)

function safeNum(n) {
  if (n === null || n === undefined) return null
  const x = Number(n)
  return Number.isFinite(x) ? x : null
}

function medianStep(times) {
  if (!times || times.length < 3) return 0.1
  const diffs = []
  for (let i = 1; i < times.length; i++) {
    const d = Number(times[i]) - Number(times[i - 1])
    if (Number.isFinite(d) && d > 0) diffs.push(d)
  }
  if (!diffs.length) return 0.1
  diffs.sort((a, b) => a - b)
  const m = Math.floor(diffs.length / 2)
  return diffs.length % 2 ? diffs[m] : (diffs[m - 1] + diffs[m]) / 2
}

const darkOpts = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'nearest', intersect: false },
  plugins: {
    legend: { labels: { color: '#9ca3af', font: { size: 11 } }, position: 'top' },
    tooltip: {
      backgroundColor: 'rgba(2,6,23,0.95)',
      titleColor: '#fff',
      bodyColor: '#e5e7eb',
      borderColor: 'rgba(96,165,250,0.25)',
      borderWidth: 1,
    },
  },
  scales: {
    x: { ticks: { color: '#6b7280', maxTicksLimit: 12, font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.08)' } },
    y: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.08)' } },
  },
}

export default function RealtimePrediction() {
  const { state, dispatch, derived } = useAnalysis()
  const { analysis, selectedPatientId, selectedSessionType, selectedSessionIndex, safetyThresholdPct } = state
  const { selectedPatient } = derived
  const thresholdFrac = safetyThresholdPct / 100

  const [health, setHealth] = useState({ status: 'unknown', model_loaded: false, seq_len: null })
  const [mode, setMode] = useState('simulation') // simulation | manual
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)

  const [cursor, setCursor] = useState(0)
  const [liveTimes, setLiveTimes] = useState([])
  const [liveVolumes, setLiveVolumes] = useState([])
  const [liveStatuses, setLiveStatuses] = useState([])

  const [holdMarkers, setHoldMarkers] = useState([])
  const [predictions, setPredictions] = useState([])

  const [manualText, setManualText] = useState('')
  const [manualDt, setManualDt] = useState(0.1)
  const [manualBusy, setManualBusy] = useState(false)

  const inHoldRef = useRef(false)
  const holdStartRef = useRef(-1)
  const prevHoldEndRef = useRef(-1)
  const intervalRef = useRef(null)

  const sessions = selectedPatient?.sessions?.[selectedSessionType] ?? []
  const selectedSession = sessions[Math.min(selectedSessionIndex, Math.max(0, sessions.length - 1))] ?? null

  const baseTimes = selectedSession?.charts?.times ?? []
  const baseVolumes = selectedSession?.charts?.volumes ?? []
  const baseStatuses = selectedSession?.charts?.balloon_status ?? []
  const baselineV = safeNum(selectedPatient?.baseline_V)

  // Count plateaus in selected session for Play guard
  const sessionPlateauCount = selectedSession?.plateaus?.length ?? 0
  const hasHolds = baseStatuses.some(s => Number(s) === 4)
  const canPlay = baseTimes.length > 0 && hasHolds

  useEffect(() => {
    let cancelled = false

    async function poll() {
      try {
        const res = await axios.get('http://localhost:8000/health', { timeout: 5000 })
        if (!cancelled) setHealth(res.data ?? { status: 'ok', model_loaded: false })
      } catch {
        if (!cancelled) setHealth({ status: 'offline', model_loaded: false, seq_len: null })
      }
    }

    poll()
    const timer = setInterval(poll, 15000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current)
    }
  }, [])

  useEffect(() => {
    setPlaying(false)
    setCursor(0)
    setLiveTimes([])
    setLiveVolumes([])
    setLiveStatuses([])
    setHoldMarkers([])
    setPredictions([])
    inHoldRef.current = false
    holdStartRef.current = -1
    prevHoldEndRef.current = -1
  }, [selectedPatientId, selectedSessionType, selectedSessionIndex, mode])

  async function runPrediction(contextTimes, contextVolumes, contextStatuses, holdIndex, holdMeanVolume) {
    const t0 = performance.now()
    try {
      const res = await axios.post('http://localhost:8000/predict', {
        times: contextTimes,
        volumes: contextVolumes,
        balloon_status: contextStatuses,
      }, { timeout: 8000 })
      const latency = performance.now() - t0
      const predictedDeviation = safeNum(res.data?.predicted_deviation_percent)
      const predictedSuccess = !!res.data?.predicted_success
      const probSuccess = safeNum(res.data?.prob_success)
      const actualDeviation = baselineV && baselineV !== 0 && holdMeanVolume != null
        ? (Math.abs(holdMeanVolume - baselineV) / Math.abs(baselineV)) * 100
        : null
      const actualSuccess = actualDeviation !== null ? actualDeviation <= safetyThresholdPct : null

      setPredictions(prev => [
        ...prev,
        {
          holdIndex,
          predictedDeviation,
          predictedSuccess,
          probSuccess,
          actualDeviation,
          actualSuccess,
          latencyMs: latency,
          timestamp: new Date().toISOString(),
        },
      ])
    } catch {
      setPredictions(prev => [
        ...prev,
        {
          holdIndex,
          predictedDeviation: null,
          predictedSuccess: false,
          probSuccess: null,
          actualDeviation: null,
          actualSuccess: null,
          latencyMs: null,
          timestamp: new Date().toISOString(),
          error: 'Prediction call failed',
        },
      ])
    }
  }

  function stepSimulation(nextCursor) {
    if (!baseTimes.length || nextCursor >= baseTimes.length) {
      setPlaying(false)
      return
    }

    const t = Number(baseTimes[nextCursor])
    const v = Number(baseVolumes[nextCursor])
    const s = Number(baseStatuses[nextCursor])

    setLiveTimes(prev => [...prev, t])
    setLiveVolumes(prev => [...prev, v])
    setLiveStatuses(prev => [...prev, s])

    const currentlyHold = s === 4
    if (currentlyHold && !inHoldRef.current) {
      inHoldRef.current = true
      holdStartRef.current = nextCursor
    }

    if (!currentlyHold && inHoldRef.current) {
      const holdEnd = nextCursor - 1
      const holdStart = holdStartRef.current
      inHoldRef.current = false

      if (holdStart >= 0 && holdEnd >= holdStart) {
        const holdVols = baseVolumes.slice(holdStart, holdEnd + 1).map(Number)
        const holdMean = holdVols.length ? holdVols.reduce((a, b) => a + b, 0) / holdVols.length : null
        const holdIdx = holdMarkers.length + 1
        const holdTime = Number(baseTimes[holdEnd])

        setHoldMarkers(prev => [...prev, { x: holdTime, y: Number.isFinite(holdMean) ? holdMean : v, holdIndex: holdIdx }])

        if (prevHoldEndRef.current >= 0 && holdStart - prevHoldEndRef.current > 1) {
          const ctxStart = prevHoldEndRef.current + 1
          const ctxEnd = holdStart - 1
          const tCtx = baseTimes.slice(ctxStart, ctxEnd + 1).map(Number)
          const vCtx = baseVolumes.slice(ctxStart, ctxEnd + 1).map(Number)
          const sCtx = baseStatuses.slice(ctxStart, ctxEnd + 1).map(Number)
          if (tCtx.length >= 2) {
            runPrediction(tCtx, vCtx, sCtx, holdIdx, holdMean)
          }
        }

        prevHoldEndRef.current = holdEnd
      }

      holdStartRef.current = -1
    }

    setCursor(nextCursor + 1)
  }

  useEffect(() => {
    if (!playing || mode !== 'simulation') {
      if (intervalRef.current) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
      return
    }

    const dt = medianStep(baseTimes)
    const intervalMs = Math.max(20, (dt * 1000) / speed)

    intervalRef.current = setInterval(() => {
      setCursor(prev => {
        stepSimulation(prev)
        return prev
      })
    }, intervalMs)

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
    }
  }, [playing, mode, speed, baseTimes, baseVolumes, baseStatuses])

  const liveChartData = useMemo(() => {
    if (!liveTimes.length) return null

    const datasets = [
      {
        label: 'Live Volume (L)',
        data: liveVolumes,
        borderColor: '#60a5fa',
        backgroundColor: 'rgba(96,165,250,0.08)',
        pointRadius: 0,
        borderWidth: 1.8,
        tension: 0.18,
        fill: true,
      },
    ]

    if (baselineV !== null) {
      datasets.push({
        label: `Baseline V (${baselineV.toFixed(3)} L)`,
        data: new Array(liveVolumes.length).fill(baselineV),
        borderColor: '#60a5fa',
        borderDash: [10, 4],
        pointRadius: 0,
      })
      datasets.push({
        label: `V−${safetyThresholdPct}% (${(baselineV * (1 - thresholdFrac)).toFixed(3)} L)`,
        data: new Array(liveVolumes.length).fill(baselineV * (1 - thresholdFrac)),
        borderColor: '#f87171',
        borderDash: [6, 3],
        pointRadius: 0,
      })
      datasets.push({
        label: `V+${safetyThresholdPct}% (${(baselineV * (1 + thresholdFrac)).toFixed(3)} L)`,
        data: new Array(liveVolumes.length).fill(baselineV * (1 + thresholdFrac)),
        borderColor: '#f87171',
        borderDash: [6, 3],
        pointRadius: 0,
      })
    }

    return {
      labels: liveTimes.map(t => t.toFixed(2)),
      datasets,
    }
  }, [liveTimes, liveVolumes, baselineV, safetyThresholdPct, thresholdFrac])

  const markerChartData = useMemo(() => ({
    datasets: [{
      label: 'Detected holds',
      data: holdMarkers,
      backgroundColor: 'rgba(16,185,129,0.95)',
      pointRadius: 4,
    }],
  }), [holdMarkers])

  const scoreboard = useMemo(() => {
    const valid = predictions.filter(p => p.predictedDeviation !== null || p.error)
    const total = valid.length
    const successes = valid.filter(p => p.predictedSuccess).length

    // Mismatch: predicted success but actual fail, or predicted fail but actual success
    const withActual = valid.filter(p => p.actualSuccess !== null)
    const overOptimistic = withActual.filter(p => p.predictedSuccess && !p.actualSuccess).length
    const overConservative = withActual.filter(p => !p.predictedSuccess && p.actualSuccess).length
    const mismatchCount = overOptimistic + overConservative
    const actualSuccesses = withActual.filter(p => p.actualSuccess).length

    let best = 0
    let run = 0
    for (const p of valid) {
      if (p.predictedSuccess) {
        run += 1
        if (run > best) best = run
      } else {
        run = 0
      }
    }

    return {
      total,
      successes,
      successPct: total ? (successes / total) * 100 : 0,
      currentStreak: run,
      bestStreak: best,
      withActual: withActual.length,
      actualSuccesses,
      actualSuccessPct: withActual.length ? (actualSuccesses / withActual.length) * 100 : null,
      overOptimistic,
      overConservative,
      mismatchCount,
      mismatchPct: withActual.length ? (mismatchCount / withActual.length) * 100 : null,
    }
  }, [predictions])

  async function runManualPrediction() {
    const vals = manualText
      .split(/[,\s]+/)
      .map(s => Number(s.trim()))
      .filter(v => Number.isFinite(v))

    if (vals.length < 8) return

    const dt = Math.max(0.01, Number(manualDt) || 0.1)
    const times = vals.map((_, i) => i * dt)
    const statuses = vals.map(() => 0)

    setManualBusy(true)
    try {
      const t0 = performance.now()
      const res = await axios.post('http://localhost:8000/predict', {
        times,
        volumes: vals,
        balloon_status: statuses,
      }, { timeout: 8000 })
      const latency = performance.now() - t0
      setPredictions(prev => [
        ...prev,
        {
          holdIndex: prev.length + 1,
          predictedDeviation: safeNum(res.data?.predicted_deviation_percent),
          predictedSuccess: !!res.data?.predicted_success,
          probSuccess: safeNum(res.data?.prob_success),
          latencyMs: latency,
          actualDeviation: null,
          actualSuccess: null,
          timestamp: new Date().toISOString(),
          source: 'manual',
        },
      ])
      setLiveTimes(times)
      setLiveVolumes(vals)
      setLiveStatuses(statuses)
    } catch {
      setPredictions(prev => [
        ...prev,
        {
          holdIndex: prev.length + 1,
          predictedDeviation: null,
          predictedSuccess: false,
          probSuccess: null,
          latencyMs: null,
          actualDeviation: null,
          actualSuccess: null,
          timestamp: new Date().toISOString(),
          source: 'manual',
          error: 'Prediction call failed',
        },
      ])
    } finally {
      setManualBusy(false)
    }
  }

  function resetSimulation() {
    setPlaying(false)
    setCursor(0)
    setLiveTimes([])
    setLiveVolumes([])
    setLiveStatuses([])
    setHoldMarkers([])
    setPredictions([])
    inHoldRef.current = false
    holdStartRef.current = -1
    prevHoldEndRef.current = -1
  }

  function exportPredictions() {
    const headers = [
      'hold_index', 'timestamp', 'mode',
      `predicted_deviation (%)`, 'predicted_success',
      'prob_success', `actual_deviation (%)`, 'actual_success',
      'latency_ms', 'error',
    ]
    const rows = predictions.map(p => [
      p.holdIndex, p.timestamp, p.source ?? 'simulation',
      p.predictedDeviation?.toFixed(3) ?? '',
      p.predictedSuccess ?? '',
      p.probSuccess?.toFixed(4) ?? '',
      p.actualDeviation?.toFixed(3) ?? '',
      p.actualSuccess ?? '',
      p.latencyMs?.toFixed(1) ?? '',
      p.error ?? '',
    ])
    exportToCSV(headers, rows, `live_predictions_${selectedPatientId ?? 'unknown'}_${new Date().toISOString().slice(0, 10)}.csv`)
  }

  if (!analysis) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-500 page-enter">
        Upload .dat files first to use Live Prediction.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6 page-enter">
      <div>
        <h2 className="text-2xl font-bold gradient-text">Live Prediction</h2>
        <p className="text-sm text-gray-400 mt-1">Real-time inference in simulation or manual mode.</p>
      </div>

      {/* Operation model explanation */}
      <div className="glass rounded-2xl px-5 py-4 border border-purple-900/40 text-xs text-gray-400 space-y-2">
        <div className="font-semibold text-purple-300 mb-1">Operation Model</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <span className="text-white">Simulation mode:</span> Replays a loaded CT/TX session sample-by-sample. Detects breath-hold plateaus in real time (Balloon Valve Status = 4). After each hold, uses the free-breathing context window before the next hold to call <code className="text-blue-300">POST /predict</code>. Compares predicted vs actual using Baseline V.
          </div>
          <div>
            <span className="text-white">Manual mode:</span> Runs a single prediction from pasted volume values. No real hold detection — all balloon statuses are set to 0. Useful for testing the model with custom inputs. Actual deviation/result is unavailable.
          </div>
          <div>
            <span className="text-white">Prediction timing:</span> In simulation, <code className="text-blue-300">POST /predict</code> is called once per detected hold, using the context window between the previous hold end and current hold start. The "Hold #" in the panel corresponds to the detected hold count during the run.
          </div>
          <div>
            <span className="text-white">Safety rule:</span> Predicted success = deviation ≤ {safetyThresholdPct}%. Actual success = actual held volume within ±{safetyThresholdPct}% of Baseline V ({baselineV !== null ? `${(baselineV * (1 - thresholdFrac)).toFixed(3)} – ${(baselineV * (1 + thresholdFrac)).toFixed(3)} L` : 'no baseline loaded'}).
          </div>
        </div>
      </div>

      {/* Model health + mode toggle */}
      <div className="glass rounded-2xl px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <span className={`w-2.5 h-2.5 rounded-full ${health.model_loaded ? 'bg-emerald-400 animate-pulse' : 'bg-red-400'}`} />
          <span className="text-sm text-gray-200 font-medium">Model:</span>
          <span className={health.model_loaded ? 'badge-success' : 'badge-fail'}>
            {health.model_loaded ? 'Loaded' : 'Unavailable'}
          </span>
          {health.seq_len && <span className="text-xs text-gray-500">seq_len={health.seq_len}</span>}
          {!health.model_loaded && (
            <span className="text-xs text-red-400">— predictions will record error rows. Start backend at localhost:8000.</span>
          )}
        </div>

        <div className="flex rounded-xl overflow-hidden border border-white/10">
          {['simulation', 'manual'].map(m => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`px-4 py-2 text-sm font-medium transition-colors ${mode === m ? 'bg-blue-600 text-white' : 'bg-surface-800 text-gray-400 hover:text-gray-200'}`}
            >
              {m === 'simulation' ? 'Simulation' : 'Manual'}
            </button>
          ))}
        </div>
      </div>

      {mode === 'simulation' && (
        <div className="glass rounded-2xl p-4">
          <div className="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
            <label className="text-sm text-gray-400 md:col-span-2">
              Patient
              <select
                value={selectedPatientId ?? ''}
                onChange={e => dispatch({ type: 'SELECT_PATIENT', payload: e.target.value })}
                className="mt-1 w-full bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200"
              >
                {Object.keys(analysis.patients ?? {}).map(pid => <option key={pid} value={pid}>{pid}</option>)}
              </select>
            </label>

            <label className="text-sm text-gray-400">
              Session Type
              <select
                value={selectedSessionType}
                onChange={e => dispatch({ type: 'SELECT_SESSION_TYPE', payload: e.target.value })}
                className="mt-1 w-full bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200"
              >
                <option value="ct">CT</option>
                <option value="tx">TX</option>
              </select>
            </label>

            <label className="text-sm text-gray-400">
              Session
              <select
                value={selectedSessionIndex}
                onChange={e => dispatch({ type: 'SELECT_SESSION_INDEX', payload: Number(e.target.value) })}
                className="mt-1 w-full bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200"
              >
                {sessions.map((s, idx) => <option key={`${s.filename}-${idx}`} value={idx}>{s.filename}</option>)}
              </select>
            </label>

            <label className="text-sm text-gray-400">
              Speed
              <select
                value={speed}
                onChange={e => setSpeed(Number(e.target.value))}
                className="mt-1 w-full bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200"
              >
                {[1, 2, 5].map(v => <option key={v} value={v}>{v}×</option>)}
              </select>
            </label>
          </div>

          <div className="mt-3 flex items-center gap-2 flex-wrap">
            <button
              onClick={() => setPlaying(true)}
              disabled={!canPlay || playing}
              title={!canPlay ? (baseTimes.length === 0 ? 'No session data loaded' : 'No breath-hold plateaus (status=4) found in this session') : ''}
              className="px-3 py-1.5 rounded-xl text-sm bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Play
            </button>
            <button onClick={() => setPlaying(false)} className="px-3 py-1.5 rounded-xl text-sm bg-amber-600/20 text-amber-300 border border-amber-500/30">Pause</button>
            <button onClick={resetSimulation} className="px-3 py-1.5 rounded-xl text-sm bg-red-600/20 text-red-300 border border-red-500/30">Stop</button>
            <span className="ml-auto text-xs text-gray-500">{cursor}/{baseTimes.length} samples</span>
          </div>
          {!canPlay && baseTimes.length > 0 && (
            <div className="mt-2 text-xs text-yellow-400 rounded-lg bg-yellow-950/20 border border-yellow-700/40 px-3 py-2">
              No breath-hold plateaus (Balloon Valve Status = 4) detected in this session. Play is disabled — predictions require at least one hold event. Try a TX session with multiple plateaus.
            </div>
          )}
          {baseTimes.length === 0 && (
            <div className="mt-2 text-xs text-gray-500">No session data — select a patient and session above.</div>
          )}
        </div>
      )}

      {mode === 'manual' && (
        <div className="glass rounded-2xl p-4">
          <h3 className="font-semibold text-gray-200 text-sm mb-2">Manual Input</h3>
          <textarea
            value={manualText}
            onChange={e => setManualText(e.target.value)}
            placeholder="Paste comma-separated volume values, e.g. 1.2, 1.25, 1.21, ..."
            className="w-full h-32 bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200"
          />
          <div className="mt-3 flex items-end gap-3 flex-wrap">
            <label className="text-xs text-gray-400">
              Time step (seconds)
              <input
                value={manualDt}
                onChange={e => setManualDt(Number(e.target.value))}
                type="number"
                min="0.01"
                step="0.01"
                className="mt-1 block bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200"
              />
            </label>
            <button
              onClick={runManualPrediction}
              disabled={manualBusy}
              className="px-4 py-2 rounded-xl text-sm bg-blue-600/20 text-blue-300 border border-blue-500/30 disabled:opacity-50"
            >
              {manualBusy ? 'Running...' : 'Run Prediction'}
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2">
          <ExpandableChart
            title="Live Volume Chart"
            ChartComponent={Line}
            data={liveChartData}
            options={darkOpts}
            enableZoom
            emptyMessage="Start simulation or run manual prediction to populate the chart."
          />
        </div>

        <div className="glass rounded-2xl p-4 flex flex-col gap-3">
          <h3 className="font-semibold text-gray-200 text-sm">Running Scoreboard</h3>
          <div className="space-y-1.5 text-sm">
            <div className="flex items-center justify-between"><span className="text-gray-500">Total holds</span><span className="text-white font-semibold">{scoreboard.total}</span></div>
            <div className="flex items-center justify-between"><span className="text-gray-500">Pred. success rate</span><span className="text-emerald-400 font-semibold">{scoreboard.successPct.toFixed(1)}%</span></div>
            <div className="flex items-center justify-between"><span className="text-gray-500">Current streak</span><span className="text-blue-300 font-semibold">{scoreboard.currentStreak}</span></div>
            <div className="flex items-center justify-between"><span className="text-gray-500">Best streak</span><span className="text-violet-300 font-semibold">{scoreboard.bestStreak}</span></div>
          </div>

          {/* Mismatch summary — simulation only */}
          {scoreboard.withActual > 0 && (
            <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3 text-xs space-y-1">
              <div className="font-semibold text-gray-300 mb-1">Simulation accuracy</div>
              <div className="flex justify-between"><span className="text-gray-500">Actual success rate</span><span className="text-emerald-400">{scoreboard.actualSuccessPct?.toFixed(1)}%</span></div>
              <div className="flex justify-between"><span className="text-gray-500">Mismatch rate</span><span className={scoreboard.mismatchPct > 20 ? 'text-red-400' : 'text-amber-300'}>{scoreboard.mismatchPct?.toFixed(1)}%</span></div>
              <div className="flex justify-between"><span className="text-gray-500 text-[10px]">Over-optimistic (pred OK, act fail)</span><span className="text-red-400">{scoreboard.overOptimistic}</span></div>
              <div className="flex justify-between"><span className="text-gray-500 text-[10px]">Over-conservative (pred fail, act OK)</span><span className="text-yellow-400">{scoreboard.overConservative}</span></div>
              <div className="text-gray-600 text-[10px] mt-1">n={scoreboard.withActual} holds with ground truth</div>
            </div>
          )}

          <div className="h-32">
            <Scatter
              data={markerChartData}
              options={{
                ...darkOpts,
                plugins: { ...darkOpts.plugins, legend: { display: false } },
                scales: {
                  x: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.08)' }, title: { display: true, text: 't (s)', color: '#6b7280', font: { size: 9 } } },
                  y: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.08)' }, title: { display: true, text: 'Vol (L)', color: '#6b7280', font: { size: 9 } } },
                },
              }}
            />
          </div>
          <p className="text-[10px] text-gray-600">Detected holds scatter (t, mean held volume)</p>
        </div>
      </div>

      <div className="glass rounded-2xl p-5">
        <div className="flex items-start justify-between mb-1 gap-3">
          <div>
            <h3 className="font-semibold text-gray-200 text-sm">Prediction Panel</h3>
            <p className="text-xs text-gray-500 mt-0.5">
              Each row = one prediction triggered after a detected breath-hold.
              Actual deviation/result is available in simulation mode only (requires Baseline V).
              Mode column distinguishes simulation from manual runs.
            </p>
          </div>
          {predictions.length > 0 && (
            <button
              onClick={exportPredictions}
              className="flex-shrink-0 flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-xl border border-white/10 text-gray-300 hover:text-white hover:bg-white/5 transition-colors"
            >
              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
              </svg>
              Export CSV
            </button>
          )}
        </div>
        {predictions.length ? (
          <div className="overflow-auto max-h-80 rounded-xl">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Hold #</th>
                  <th>Mode</th>
                  <th>Pred. deviation (%)</th>
                  <th>Pred. result</th>
                  <th>Prob. success</th>
                  <th>Actual deviation (%)</th>
                  <th>Actual result</th>
                  <th>Latency (ms)</th>
                </tr>
              </thead>
              <tbody>
                {predictions.map((p, idx) => {
                  const isMismatch = p.actualSuccess !== null && p.predictedSuccess !== p.actualSuccess
                  return (
                    <tr key={`${p.timestamp}-${idx}`} className={isMismatch ? 'bg-yellow-900/10' : ''}>
                      <td>#{p.holdIndex}</td>
                      <td className="text-xs text-gray-500">{p.source ?? 'sim'}</td>
                      <td>{p.predictedDeviation != null ? `${p.predictedDeviation.toFixed(3)}%` : '—'}</td>
                      <td>{p.error ? <span className="badge-fail text-xs">Error</span> : p.predictedSuccess ? <span className="badge-success">✓ OK</span> : <span className="badge-fail">✗ Fail</span>}</td>
                      <td>{p.probSuccess != null ? `${(p.probSuccess * 100).toFixed(1)}%` : '—'}</td>
                      <td className={p.actualDeviation != null ? (p.actualDeviation <= safetyThresholdPct ? 'text-emerald-400' : 'text-red-400') : ''}>
                        {p.actualDeviation != null ? `${p.actualDeviation.toFixed(3)}%` : '—'}
                      </td>
                      <td>
                        {p.actualSuccess == null ? <span className="text-gray-600 text-xs">—</span>
                          : p.actualSuccess ? <span className="badge-success">✓ In-band</span>
                          : <span className="badge-fail">✗ Out</span>}
                        {isMismatch && <span className="ml-1 text-[9px] text-yellow-400 font-bold">MISMATCH</span>}
                      </td>
                      <td>{p.latencyMs != null ? `${p.latencyMs.toFixed(1)}` : '—'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-sm text-gray-500 space-y-1">
            <p>No predictions yet.</p>
            {mode === 'simulation' && !playing && <p className="text-xs">Press <strong>Play</strong> to start the simulation. Predictions appear after breath-hold plateaus are detected.</p>}
            {mode === 'manual' && <p className="text-xs">Paste volume values above and click <strong>Run Prediction</strong>.</p>}
            {!health.model_loaded && <p className="text-xs text-red-400">Model is not loaded — predictions will fail even when triggered. Start the backend server.</p>}
          </div>
        )}
      </div>
    </div>
  )
}
