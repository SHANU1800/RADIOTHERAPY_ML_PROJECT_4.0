import React, { useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import {
  Chart as ChartJS,
  LineElement,
  PointElement,
  LinearScale,
  CategoryScale,
  BarElement,
  ScatterController,
  Tooltip,
  Legend,
  Filler,
} from 'chart.js'
import { Line, Bar, Scatter } from 'react-chartjs-2'
import { useAnalysis } from '../context/AnalysisContext'
import ExpandableChart from './ExpandableChart'
import ExportButton from './ExportButton'

ChartJS.register(LineElement, PointElement, LinearScale, CategoryScale, BarElement, ScatterController, Tooltip, Legend, Filler)

function safeNum(n) {
  if (n === null || n === undefined) return null
  const x = Number(n)
  return Number.isFinite(x) ? x : null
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
  const mean = y.reduce((a, b) => a + b, 0) / y.length
  const centered = y.map(v => v - mean)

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

function computeDominantFrequencyAndEntropy(times, volumes) {
  const { freqs, mags } = computeFFT(times, volumes)
  if (!freqs.length || !mags.length) return { dominantHz: null, spectralEntropy: null }

  let bestIdx = -1
  let bestVal = -Infinity
  for (let i = 0; i < mags.length; i++) {
    const m = Number(mags[i])
    if (Number.isFinite(m) && m > bestVal) {
      bestVal = m
      bestIdx = i
    }
  }
  const dominantHz = bestIdx >= 0 ? Number(freqs[bestIdx]) : null

  const power = mags.map(m => Math.max(0, m * m))
  const sumP = power.reduce((a, b) => a + b, 0)
  if (!(sumP > 0)) return { dominantHz, spectralEntropy: null }
  const probs = power.map(p => p / sumP)
  let h = 0
  for (const p of probs) {
    if (p > 0) h += -p * Math.log(p)
  }
  const hNorm = probs.length > 1 ? h / Math.log(probs.length) : 0
  return { dominantHz, spectralEntropy: hNorm }
}

function extractFreeBreathingFromCharts(charts) {
  const times = charts?.times ?? []
  const volumes = charts?.volumes ?? []
  const status = charts?.balloon_status ?? []
  const freeTimes = []
  const freeVolumes = []
  for (let i = 0; i < times.length; i++) {
    const t = safeNum(times[i])
    const v = safeNum(volumes[i])
    if (t === null || v === null) continue
    if (status[i] === 4) continue
    freeTimes.push(t)
    freeVolumes.push(v)
  }
  return {
    totalSamples: times.length,
    freeTimes,
    freeVolumes,
  }
}

function computeFixedWindowStats(times, values, windowSec) {
  if (!times?.length || !values?.length || windowSec <= 0) return []

  const t0 = Number(times[0])
  const tN = Number(times[times.length - 1])
  if (!Number.isFinite(t0) || !Number.isFinite(tN) || tN <= t0) return []

  const out = []
  let i = 0
  let wStart = t0

  while (wStart <= tN) {
    const wEnd = wStart + windowSec
    const vals = []

    while (i < times.length && Number(times[i]) < wEnd) {
      if (Number(times[i]) >= wStart && Number.isFinite(values[i])) vals.push(Number(values[i]))
      i++
    }

    if (vals.length >= 2) {
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length
      const variance = vals.length > 1 ? vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (vals.length - 1) : 0
      out.push({
        start: wStart,
        end: wEnd,
        mid: (wStart + wEnd) / 2,
        n: vals.length,
        mean,
        std: Math.sqrt(variance),
        amp: Math.max(...vals) - Math.min(...vals),
      })
    }

    wStart = wEnd
  }

  return out
}

function computeSessionWindows(charts, windowSec) {
  const timesRaw = charts?.times ?? []
  const volumesRaw = charts?.volumes ?? []
  const statusRaw = charts?.balloon_status ?? []
  if (!timesRaw.length || windowSec <= 0) return []

  const rows = []
  for (let i = 0; i < timesRaw.length; i++) {
    const t = safeNum(timesRaw[i])
    const v = safeNum(volumesRaw[i])
    const s = Number(statusRaw[i])
    if (t === null || v === null || !Number.isFinite(s)) continue
    rows.push({ t, v, s })
  }
  if (!rows.length) return []
  rows.sort((a, b) => a.t - b.t)

  const t0 = rows[0].t
  const tN = rows[rows.length - 1].t
  const out = []
  let r = 0
  let wStart = t0
  let idx = 1

  while (wStart <= tN) {
    const wEnd = wStart + windowSec
    const allVals = []
    const allTimes = []
    let holdPresent = false

    while (r < rows.length && rows[r].t < wEnd) {
      if (rows[r].t >= wStart) {
        if (rows[r].s === 4) holdPresent = true
        allVals.push(rows[r].v)
        allTimes.push(rows[r].t)
      }
      r++
    }

    let mean = null
    let std = null
    let amp = null
    let slopeMean = null
    let dominantHz = null
    let spectralEntropy = null
    let zeroCrossingRate = null
    let energy = null
    let outliersRemoved = 0

    if (!holdPresent && allVals.length >= 2) {
      const filtered = filterOutlierPairs(allTimes, allVals)
      outliersRemoved = filtered.removed
      const vals = filtered.pairs.map(p => p.v)
      const times = filtered.pairs.map(p => p.t)

      if (vals.length >= 2) {
        mean = vals.reduce((a, b) => a + b, 0) / vals.length
        const variance = vals.length > 1
          ? vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (vals.length - 1)
          : 0
        std = Math.sqrt(Math.max(variance, 0))
        amp = Math.max(...vals) - Math.min(...vals)

        const tBase = times[0]
        const tt = times.map(t => t - tBase)
        const den = tt.reduce((s, v) => s + v * v, 0)
        slopeMean = den > 0 ? tt.reduce((s, v, i) => s + v * (vals[i] - mean), 0) / den : 0

        const spec = computeDominantFrequencyAndEntropy(times, vals)
        dominantHz = spec.dominantHz
        spectralEntropy = spec.spectralEntropy
        zeroCrossingRate = computeZeroCrossingRate(vals)
        energy = computeSignalEnergy(vals)
      }
    }

    out.push({
      idx,
      start: wStart,
      end: wEnd,
      mid: (wStart + wEnd) / 2,
      holdPresent,
      nSamples: allVals.length,
      mean,
      std,
      amp,
      slopeMean,
      slopeStd: null,
      dominantHz,
      spectralEntropy,
      zeroCrossingRate,
      energy,
      outliersRemoved,
    })

    idx += 1
    wStart = wEnd
  }

  return out
}

function runKMeans(points, k = 3, maxIter = 50) {
  if (!Array.isArray(points) || points.length === 0) return { labels: [], centroids: [] }
  const dims = points[0].length
  const unique = []
  const seen = new Set()
  for (const p of points) {
    const key = p.map(v => Number(v).toFixed(8)).join('|')
    if (!seen.has(key)) {
      seen.add(key)
      unique.push(p)
    }
  }
  const kk = Math.max(1, Math.min(k, unique.length))
  let centroids = unique.slice(0, kk).map(p => [...p])
  let labels = new Array(points.length).fill(0)

  for (let it = 0; it < maxIter; it++) {
    let changed = false

    for (let i = 0; i < points.length; i++) {
      let best = 0
      let bestDist = Infinity
      for (let c = 0; c < kk; c++) {
        let dist = 0
        for (let d = 0; d < dims; d++) {
          const diff = points[i][d] - centroids[c][d]
          dist += diff * diff
        }
        if (dist < bestDist) {
          bestDist = dist
          best = c
        }
      }
      if (labels[i] !== best) {
        labels[i] = best
        changed = true
      }
    }

    const sums = Array.from({ length: kk }, () => new Array(dims).fill(0))
    const counts = new Array(kk).fill(0)
    for (let i = 0; i < points.length; i++) {
      const l = labels[i]
      counts[l] += 1
      for (let d = 0; d < dims; d++) sums[l][d] += points[i][d]
    }

    for (let c = 0; c < kk; c++) {
      if (counts[c] === 0) continue
      for (let d = 0; d < dims; d++) centroids[c][d] = sums[c][d] / counts[c]
    }

    if (!changed) break
  }

  return { labels, centroids }
}

function zscoreNormalize(points) {
  if (!points.length) return points
  const dims = points[0].length
  const means = new Array(dims).fill(0)
  const stds = new Array(dims).fill(0)

  for (const p of points) for (let d = 0; d < dims; d++) means[d] += p[d]
  for (let d = 0; d < dims; d++) means[d] /= points.length
  for (const p of points) for (let d = 0; d < dims; d++) stds[d] += (p[d] - means[d]) ** 2
  for (let d = 0; d < dims; d++) stds[d] = Math.sqrt(stds[d] / Math.max(points.length - 1, 1))

  return points.map(p => p.map((v, d) => stds[d] > 1e-12 ? (v - means[d]) / stds[d] : 0))
}

function computeTransitionProbabilities(sequence) {
  const counts = {}
  const totals = {}
  for (let i = 0; i < sequence.length - 1; i++) {
    const a = sequence[i]
    const b = sequence[i + 1]
    const key = `${a}->${b}`
    counts[key] = (counts[key] ?? 0) + 1
    totals[a] = (totals[a] ?? 0) + 1
  }
  const p = (from, to) => {
    const den = totals[from] ?? 0
    if (!den) return null
    return (counts[`${from}->${to}`] ?? 0) / den
  }
  return {
    transitionCount: sequence.length > 1 ? sequence.slice(1).filter((s, i) => s !== sequence[i]).length : 0,
    transitionRate: sequence.length > 1 ? sequence.slice(1).filter((s, i) => s !== sequence[i]).length / sequence.length : 0,
    pSS: p('S', 'S'),
    pST: p('S', 'T'),
    pSD: p('S', 'D'),
    pTS: p('T', 'S'),
    pTD: p('T', 'D'),
    pDS: p('D', 'S'),
    pDT: p('D', 'T'),
    pHS: p('H', 'S'),
    pHD: p('H', 'D'),
  }
}

function computeMA(data, win) {
  const half = Math.floor(win / 2)
  return data.map((_, i) => {
    const start = Math.max(0, i - half)
    const end = Math.min(data.length - 1, i + half)
    const slice = data.slice(start, end + 1).filter(v => v != null && Number.isFinite(v))
    return slice.length ? slice.reduce((a, b) => a + b, 0) / slice.length : null
  })
}

function computeAutocorrelation(values, maxLag = 30) {
  const arr = values.filter(v => Number.isFinite(v))
  const n = arr.length
  if (n < 6) return []
  const mean = arr.reduce((a, b) => a + b, 0) / n
  const demeaned = arr.map(v => v - mean)
  const variance = demeaned.reduce((a, v) => a + v * v, 0) / n
  if (variance === 0) return []
  const results = []
  const lagMax = Math.min(maxLag, Math.floor(n / 2))
  for (let lag = 1; lag <= lagMax; lag++) {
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
  let num = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    num += (xs[i] - meanX) * (ys[i] - meanY)
    den += (xs[i] - meanX) ** 2
  }
  if (den === 0) return null
  const slope = num / den
  const intercept = meanY - slope * meanX
  const ssTot = ys.reduce((a, y) => a + (y - meanY) ** 2, 0)
  const ssRes = ys.reduce((a, y, i) => a + (y - (slope * xs[i] + intercept)) ** 2, 0)
  const r2 = ssTot === 0 ? 1 : 1 - (ssRes / ssTot)
  return { slope, intercept, r2 }
}

function medianOf(values) {
  const arr = values.filter(Number.isFinite).sort((a, b) => a - b)
  if (!arr.length) return null
  const mid = Math.floor(arr.length / 2)
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2
}

function filterOutlierPairs(times, values, zThresh = 3.5) {
  const pairs = []
  for (let i = 0; i < values.length; i++) {
    const t = Number(times[i])
    const v = Number(values[i])
    if (Number.isFinite(t) && Number.isFinite(v)) pairs.push({ t, v })
  }
  if (pairs.length < 3) return { pairs, removed: 0 }

  const med = medianOf(pairs.map(p => p.v))
  if (!Number.isFinite(med)) return { pairs, removed: 0 }

  const absDev = pairs.map(p => Math.abs(p.v - med))
  const mad = medianOf(absDev)
  if (!Number.isFinite(mad) || mad <= 1e-12) return { pairs, removed: 0 }

  const robustScale = 1.4826 * mad
  const filtered = pairs.filter(p => Math.abs((p.v - med) / robustScale) <= zThresh)
  if (filtered.length < 2) return { pairs, removed: 0 }

  return {
    pairs: filtered,
    removed: Math.max(0, pairs.length - filtered.length),
  }
}

function computeZeroCrossingRate(values) {
  const arr = values.filter(Number.isFinite)
  if (arr.length < 2) return null
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length
  let crossings = 0
  for (let i = 1; i < arr.length; i++) {
    const a = arr[i - 1] - mean
    const b = arr[i] - mean
    if ((a > 0 && b < 0) || (a < 0 && b > 0)) crossings += 1
  }
  return crossings / (arr.length - 1)
}

function computeSignalEnergy(values) {
  const arr = values.filter(Number.isFinite)
  if (!arr.length) return null
  return arr.reduce((s, v) => s + v * v, 0) / arr.length
}

function computeRollingStdTrend(stdValues, rollWindow = 3) {
  const arr = stdValues.filter(Number.isFinite)
  if (arr.length < Math.max(rollWindow, 3)) return null
  const rolling = []
  for (let i = 0; i < arr.length; i++) {
    const start = Math.max(0, i - rollWindow + 1)
    const slice = arr.slice(start, i + 1)
    const m = slice.reduce((a, b) => a + b, 0) / slice.length
    rolling.push(m)
  }
  const xs = rolling.map((_, i) => i + 1)
  const reg = linearRegression(xs, rolling)
  return reg ? reg.slope : null
}

const darkOpts = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { labels: { color: '#9ca3af', font: { size: 11 } }, position: 'top' },
    tooltip: {
      mode: 'index',
      intersect: false,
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

export default function FreeBreathingAnalyzer() {
  const { state, dispatch, derived } = useAnalysis()
  const { selectedPatientId, selectedSessionType, selectedSessionIndex, analysis } = state
  const { selectedSession, selectedPatient, patients, sessions } = derived
  const [showMovingAvg, setShowMovingAvg] = useState(false)
  const [maWindow, setMaWindow] = useState(21)
  const [showAdvancedPanels, setShowAdvancedPanels] = useState(false)
  const [windowSec, setWindowSec] = useState(10)
  const [predictedNextWindow, setPredictedNextWindow] = useState(null)
  const [predictionBusy, setPredictionBusy] = useState(false)
  const [predictionError, setPredictionError] = useState(null)

  const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000').replace(/\/+$/, '')

  const freeBreathing = useMemo(() => {
    if (!selectedSession?.charts) return null
    const times = selectedSession.charts.times ?? []
    const volumes = selectedSession.charts.volumes ?? []
    const status = selectedSession.charts.balloon_status ?? []

    const freeTimes = []
    const freeVolumes = []
    const maskedFreeVolumes = []
    const holdMask = []

    for (let i = 0; i < times.length; i++) {
      const t = safeNum(times[i])
      const v = safeNum(volumes[i])
      const s = status[i]
      if (t === null || v === null) {
        maskedFreeVolumes.push(null)
        holdMask.push(false)
        continue
      }
      const inHold = s === 4
      if (!inHold) {
        freeTimes.push(t)
        freeVolumes.push(v)
        maskedFreeVolumes.push(v)
      } else {
        maskedFreeVolumes.push(null)
      }
      holdMask.push(inHold)
    }

    const segments = []
    let start = null
    for (let i = 0; i < holdMask.length; i++) {
      if (!holdMask[i] && start === null) start = i
      if ((holdMask[i] || i === holdMask.length - 1) && start !== null) {
        const end = holdMask[i] ? i - 1 : i
        if (end >= start) {
          const t0 = safeNum(times[start])
          const t1 = safeNum(times[end])
          if (t0 !== null && t1 !== null && t1 >= t0) {
            const segVols = volumes
              .slice(start, end + 1)
              .map(safeNum)
              .filter(v => v !== null)
            const segMean = segVols.length ? segVols.reduce((a, b) => a + b, 0) / segVols.length : null
            const segStd = segVols.length > 1
              ? Math.sqrt(segVols.reduce((s, v) => s + (v - segMean) ** 2, 0) / (segVols.length - 1))
              : 0
            segments.push({
              startIdx: start,
              endIdx: end,
              tStart: t0,
              tEnd: t1,
              durationSec: t1 - t0,
              meanVolume: segMean,
              stdVolume: segStd,
            })
          }
        }
        start = null
      }
    }

    return {
      times,
      volumes,
      status,
      freeTimes,
      freeVolumes,
      maskedFreeVolumes,
      segments,
    }
  }, [selectedSession])

  const traceChart = useMemo(() => {
    if (!freeBreathing) return null
    const { times, volumes, maskedFreeVolumes, freeVolumes, status } = freeBreathing
    let movingAvgOverlay = null
    if (showMovingAvg && freeVolumes.length >= 3) {
      const ma = computeMA(freeVolumes, maWindow)
      const maOnFull = []
      let j = 0
      for (let i = 0; i < status.length; i++) {
        if (status[i] === 4) {
          maOnFull.push(null)
          continue
        }
        maOnFull.push(ma[j] ?? null)
        j++
      }
      movingAvgOverlay = {
        label: `Free-breathing moving avg (w=${maWindow})`,
        data: maOnFull,
        borderColor: '#fbbf24',
        backgroundColor: 'transparent',
        borderWidth: 2,
        pointRadius: 0,
        tension: 0.25,
        fill: false,
        order: 0,
      }
    }

    return {
      labels: times.map(t => t.toFixed(1)),
      datasets: [
        {
          label: 'All volume samples',
          data: volumes,
          borderColor: 'rgba(107,114,128,0.65)',
          backgroundColor: 'rgba(107,114,128,0.08)',
          borderWidth: 1,
          pointRadius: 0,
          tension: 0.2,
          fill: true,
          order: 2,
        },
        {
          label: 'Free breathing only (status ≠ 4)',
          data: maskedFreeVolumes,
          borderColor: '#22d3ee',
          backgroundColor: 'rgba(34,211,238,0.12)',
          borderWidth: 1.8,
          pointRadius: 0,
          tension: 0.2,
          fill: true,
          order: 1,
        },
        ...(movingAvgOverlay ? [movingAvgOverlay] : []),
      ],
    }
  }, [freeBreathing, showMovingAvg, maWindow])

  const volumeStats = useMemo(() => summarize(freeBreathing?.freeVolumes ?? []), [freeBreathing])

  const segmentStats = useMemo(() => {
    const vals = (freeBreathing?.segments ?? []).map(s => s.durationSec)
    return summarize(vals)
  }, [freeBreathing])

  const fftSpectrum = useMemo(() => {
    if (!freeBreathing) return null
    const { freqs, mags } = computeFFT(freeBreathing.freeTimes, freeBreathing.freeVolumes)
    if (!freqs.length) return null
    return {
      labels: freqs.map(f => f.toFixed(2)),
      datasets: [{
        label: 'Free-breathing FFT magnitude',
        data: mags,
        borderColor: '#60a5fa',
        pointRadius: 0,
        tension: 0.12,
      }],
    }
  }, [freeBreathing])

  const dominantFreq = useMemo(() => {
    if (!fftSpectrum) return null
    const mags = fftSpectrum.datasets[0].data
    if (!mags?.length) return null
    let bestIdx = -1
    let bestVal = -Infinity
    for (let i = 0; i < mags.length; i++) {
      const m = Number(mags[i])
      if (Number.isFinite(m) && m > bestVal) {
        bestVal = m
        bestIdx = i
      }
    }
    if (bestIdx < 0) return null
    const fHz = Number(fftSpectrum.labels[bestIdx])
    if (!Number.isFinite(fHz)) return null
    return {
      hz: fHz,
      bpm: fHz * 60,
    }
  }, [fftSpectrum])

  const histogramChart = useMemo(() => {
    const values = freeBreathing?.freeVolumes ?? []
    if (values.length < 3) return null
    const min = Math.min(...values)
    const max = Math.max(...values)
    const bins = 12
    const step = (max - min) / bins || 0.01
    const counts = new Array(bins).fill(0)
    const labels = []
    for (let i = 0; i < bins; i++) labels.push((min + i * step).toFixed(3))
    for (const v of values) {
      const idx = Math.min(bins - 1, Math.floor((v - min) / step))
      counts[idx]++
    }
    return {
      labels,
      datasets: [{
        label: 'Free-breathing volume count',
        data: counts,
        backgroundColor: 'rgba(59,130,246,0.5)',
        borderColor: 'rgba(96,165,250,0.9)',
        borderWidth: 1,
        borderRadius: 4,
      }],
    }
  }, [freeBreathing])

  const advancedMetrics = useMemo(() => {
    const freeN = freeBreathing?.freeVolumes?.length ?? 0
    const totalN = freeBreathing?.volumes?.length ?? 0
    const dutyCycle = totalN ? (freeN / totalN) * 100 : null
    const seg = freeBreathing?.segments ?? []
    const meanDur = seg.length ? seg.reduce((a, s) => a + s.durationSec, 0) / seg.length : null
    const stdDur = seg.length > 1
      ? Math.sqrt(seg.reduce((a, s) => a + (s.durationSec - meanDur) ** 2, 0) / (seg.length - 1))
      : null
    const cvDur = meanDur && meanDur !== 0 && stdDur !== null ? (stdDur / meanDur) * 100 : null
    return { dutyCycle, meanDur, stdDur, cvDur }
  }, [freeBreathing])

  const fixedWindows = useMemo(() => {
    if (!freeBreathing) return null
    return computeFixedWindowStats(freeBreathing.freeTimes, freeBreathing.freeVolumes, windowSec)
  }, [freeBreathing, windowSec])

  const coreWindows = useMemo(
    () => computeSessionWindows(selectedSession?.charts, windowSec),
    [selectedSession, windowSec]
  )

  const fixedWindowChart = useMemo(() => {
    if (!coreWindows?.length) return null
    const predictedPoint = predictedNextWindow
      ? [{
        x: (coreWindows[coreWindows.length - 1].mid + windowSec),
        y: predictedNextWindow.predicted_next_window_mean_volume,
      }]
      : []

    return {
      labels: coreWindows.map(w => w.mid.toFixed(1)),
      datasets: [
        {
          label: `Window mean (${windowSec}s)`,
          data: coreWindows.map(w => w.mean),
          borderColor: '#22d3ee',
          backgroundColor: 'rgba(34,211,238,0.12)',
          borderWidth: 1.8,
          pointRadius: 0,
          tension: 0.2,
          fill: true,
        },
        {
          label: `Window std (${windowSec}s)`,
          data: coreWindows.map(w => w.std),
          borderColor: '#f59e0b',
          backgroundColor: 'rgba(245,158,11,0.10)',
          borderWidth: 1.4,
          pointRadius: 0,
          tension: 0.2,
          yAxisID: 'y1',
        },
        ...(predictedPoint.length ? [{
          label: 'Predicted next-window mean',
          data: predictedPoint,
          type: 'scatter',
          pointRadius: 6,
          pointHoverRadius: 7,
          pointBackgroundColor: 'rgba(129,140,248,0.95)',
          pointBorderColor: 'rgba(199,210,254,1)',
          pointBorderWidth: 1.5,
          showLine: false,
        }] : []),
      ],
    }
  }, [coreWindows, windowSec, predictedNextWindow])

  const stateWindowRows = useMemo(() => {
    const windows = coreWindows
    if (!windows.length) return []

    const windowsWithSlopes = windows.map((w, i) => {
      const prev = i > 0 ? windows[i - 1] : null
      const slopeMean = prev && Number.isFinite(prev.mean) && Number.isFinite(w.mean)
        ? (w.mean - prev.mean) / windowSec
        : null
      const slopeStd = prev && Number.isFinite(prev.std) && Number.isFinite(w.std)
        ? (w.std - prev.std) / windowSec
        : null
      return { ...w, slopeMean, slopeStd }
    })

    const nonHoldIdx = []
    const features = []
    for (let i = 0; i < windowsWithSlopes.length; i++) {
      const w = windowsWithSlopes[i]
      if (w.holdPresent) continue
      if ([w.mean, w.std, w.amp, w.slopeMean, w.slopeStd, w.zeroCrossingRate, w.energy].every(v => Number.isFinite(v))) {
        nonHoldIdx.push(i)
        features.push([w.mean, w.std, w.amp, w.slopeMean, w.slopeStd, w.zeroCrossingRate, w.energy])
      }
    }

    const normalized = zscoreNormalize(features)
    const { labels: kLabels } = runKMeans(normalized, 3)

    const stateByWindow = new Array(windowsWithSlopes.length).fill('T')
    const clusterToState = { 0: 'S', 1: 'T', 2: 'D' }

    for (let i = 0; i < windowsWithSlopes.length; i++) {
      if (windowsWithSlopes[i].holdPresent) stateByWindow[i] = 'H'
    }
    for (let j = 0; j < nonHoldIdx.length; j++) {
      const wi = nonHoldIdx[j]
      const cl = Number(kLabels[j])
      stateByWindow[wi] = clusterToState[cl] ?? 'T'
    }

    return windowsWithSlopes.map((w, i) => ({ ...w, state: stateByWindow[i], cluster: w.holdPresent ? null : (kLabels[nonHoldIdx.indexOf(i)] ?? null) }))
  }, [coreWindows, windowSec])

  const stateTimeline = useMemo(() => stateWindowRows.map(w => w.state), [stateWindowRows])

  const transitionMatrix = useMemo(
    () => computeTransitionProbabilities(stateTimeline),
    [stateTimeline]
  )

  const completeMetrics = useMemo(() => {
    if (!stateWindowRows.length) return null

    const n = stateWindowRows.length
    const byState = { S: 0, T: 0, D: 0, H: 0 }
    for (const w of stateWindowRows) byState[w.state] = (byState[w.state] ?? 0) + 1

    const stdVals = stateWindowRows.map(w => w.std).filter(Number.isFinite)
    const meanVals = stateWindowRows.map(w => w.mean).filter(Number.isFinite)
    const meanSlopeVals = stateWindowRows.map(w => w.slopeMean).filter(Number.isFinite)
    const stdSlopeVals = stateWindowRows.map(w => w.slopeStd).filter(Number.isFinite)
    const zcrVals = stateWindowRows.map(w => w.zeroCrossingRate).filter(Number.isFinite)
    const energyVals = stateWindowRows.map(w => w.energy).filter(Number.isFinite)
    const dWindows = stateWindowRows.filter(w => w.state === 'D')

    const instabilityIndex = stdVals.length ? stdVals.reduce((a, b) => a + b, 0) / stdVals.length : null
    const variabilityOfStd = stdVals.length > 1
      ? Math.sqrt(stdVals.reduce((s, v) => s + (v - instabilityIndex) ** 2, 0) / (stdVals.length - 1))
      : null

    const runsD = []
    let run = 0
    for (const w of stateWindowRows) {
      if (w.state === 'D') run++
      else if (run > 0) { runsD.push(run); run = 0 }
    }
    if (run > 0) runsD.push(run)

    const avgDurationD = runsD.length ? (runsD.reduce((a, b) => a + b, 0) / runsD.length) * windowSec : null
    const maxDistAmp = dWindows.length
      ? Math.max(...dWindows.map(w => (Number.isFinite(w.amp) ? w.amp : -Infinity)).filter(Number.isFinite))
      : null

    const recoveryTimes = []
    for (let i = 0; i < stateTimeline.length; i++) {
      if (stateTimeline[i] !== 'H') continue
      const isEndOfH = i === stateTimeline.length - 1 || stateTimeline[i + 1] !== 'H'
      if (!isEndOfH) continue
      for (let j = i + 1; j < stateTimeline.length; j++) {
        if (stateTimeline[j] === 'S') {
          recoveryTimes.push((j - i) * windowSec)
          break
        }
      }
    }
    const recoveryTimeHS = recoveryTimes.length ? (recoveryTimes.reduce((a, b) => a + b, 0) / recoveryTimes.length) : null

    const meanSeries = stateWindowRows.map(w => w.mean).filter(Number.isFinite)
    const stdSeries = stateWindowRows.map(w => w.std).filter(Number.isFinite)
    const meanAcf = computeAutocorrelation(meanSeries, 1)
    const stdAcf = computeAutocorrelation(stdSeries, 1)
    const acfMeanLag1 = meanAcf.length ? meanAcf[0].acf : null
    const acfStdLag1 = stdAcf.length ? stdAcf[0].acf : null

    const drift = (() => {
      if (meanSeries.length < 2) return null
      const xs = meanSeries.map((_, i) => i + 1)
      const reg = linearRegression(xs, meanSeries)
      return reg ? reg.slope : null
    })()

    const rollingStdTrend = computeRollingStdTrend(stdVals, 3)

    const dominantHzVals = stateWindowRows.map(w => w.dominantHz).filter(Number.isFinite)
    const dominantBpmVals = dominantHzVals.map(f => f * 60)

    return {
      nWindows: n,
      pctS: (byState.S / n) * 100,
      pctT: (byState.T / n) * 100,
      pctD: (byState.D / n) * 100,
      pctH: (byState.H / n) * 100,
      stabilityScore: (byState.S / Math.max(byState.S + byState.T + byState.D, 1)),
      instabilityIndex,
      variabilityOfStd,
      disturbanceFrequency: byState.D,
      avgDurationD,
      maxDistAmp,
      recoveryTimeHS,
      acfMeanLag1,
      acfStdLag1,
      drift,
      rollingStdTrend,
      meanSlope: meanSlopeVals.length ? meanSlopeVals.reduce((a, b) => a + b, 0) / meanSlopeVals.length : null,
      stdSlope: stdSlopeVals.length ? stdSlopeVals.reduce((a, b) => a + b, 0) / stdSlopeVals.length : null,
      zeroCrossingRate: zcrVals.length ? zcrVals.reduce((a, b) => a + b, 0) / zcrVals.length : null,
      energy: energyVals.length ? energyVals.reduce((a, b) => a + b, 0) / energyVals.length : null,
      baselineRespRateBpm: dominantBpmVals.length ? (dominantBpmVals.reduce((a, b) => a + b, 0) / dominantBpmVals.length) : null,
      variabilityRange: stdVals.length ? { min: Math.min(...stdVals), max: Math.max(...stdVals) } : null,
      dominantRhythmRange: dominantBpmVals.length ? { min: Math.min(...dominantBpmVals), max: Math.max(...dominantBpmVals) } : null,
      stabilityDisturbanceRatio: byState.D > 0 ? (byState.S / byState.D) : null,
    }
  }, [stateWindowRows, stateTimeline, windowSec])

  const patientLevelSummary = useMemo(() => {
    const txSessions = selectedPatient?.sessions?.tx ?? []
    if (!txSessions.length) return null

    const allStd = []
    const allDomBpm = []
    const stateCounts = { S: 0, T: 0, D: 0, H: 0 }

    for (const s of txSessions) {
      const windows = computeSessionWindows(s?.charts, windowSec)
      if (!windows.length) continue

      const nonHoldIdx = []
      const feats = []
      for (let i = 0; i < windows.length; i++) {
        const w = windows[i]
        if (w.holdPresent) continue
        if ([w.mean, w.std, w.amp, w.slopeMean, w.slopeStd, w.zeroCrossingRate, w.energy].every(v => Number.isFinite(v))) {
          nonHoldIdx.push(i)
          feats.push([w.mean, w.std, w.amp, w.slopeMean, w.slopeStd, w.zeroCrossingRate, w.energy])
        }
      }
      const normalized = zscoreNormalize(feats)
      const { labels } = runKMeans(normalized, 3)
      const clusterToState = { 0: 'S', 1: 'T', 2: 'D' }
      const states = new Array(windows.length).fill('T')
      for (let i = 0; i < windows.length; i++) if (windows[i].holdPresent) states[i] = 'H'
      for (let j = 0; j < nonHoldIdx.length; j++) states[nonHoldIdx[j]] = clusterToState[Number(labels[j])] ?? 'T'

      for (let i = 0; i < windows.length; i++) {
        const w = windows[i]
        stateCounts[states[i]] += 1
        if (Number.isFinite(w.std)) allStd.push(w.std)
        if (Number.isFinite(w.dominantHz)) allDomBpm.push(w.dominantHz * 60)
      }
    }

    const totalStates = stateCounts.S + stateCounts.T + stateCounts.D + stateCounts.H
    if (!totalStates) return null

    return {
      baselineRespRateBpm: allDomBpm.length ? (allDomBpm.reduce((a, b) => a + b, 0) / allDomBpm.length) : null,
      variabilityRange: allStd.length ? { min: Math.min(...allStd), max: Math.max(...allStd) } : null,
      dominantRhythmRange: allDomBpm.length ? { min: Math.min(...allDomBpm), max: Math.max(...allDomBpm) } : null,
      stabilityDisturbanceRatio: stateCounts.D > 0 ? (stateCounts.S / stateCounts.D) : null,
      stateCounts,
      totalStates,
    }
  }, [selectedPatient, windowSec])

  const stateTimelineChart = useMemo(() => {
    if (!stateWindowRows.length) return null
    const stateNum = { S: 0, T: 1, D: 2, H: 3 }
    const stateColor = {
      S: 'rgba(34,197,94,0.75)',
      T: 'rgba(59,130,246,0.75)',
      D: 'rgba(239,68,68,0.75)',
      H: 'rgba(168,85,247,0.80)',
    }
    return {
      labels: stateWindowRows.map(w => `W${w.idx}`),
      datasets: [{
        label: 'State timeline (S=0,T=1,D=2,H=3)',
        data: stateWindowRows.map(w => stateNum[w.state]),
        backgroundColor: stateWindowRows.map(w => stateColor[w.state] ?? 'rgba(148,163,184,0.7)'),
        borderRadius: 4,
      }],
    }
  }, [stateWindowRows])

  const predictionContext = useMemo(() => {
    if (!selectedSession?.charts || !coreWindows?.length) return null

    const charts = selectedSession.charts
    const times = charts.times ?? []
    const volumes = charts.volumes ?? []
    const status = charts.balloon_status ?? []

    const lastWindow = coreWindows[coreWindows.length - 1]
    if (!lastWindow) return null

    const tOut = []
    const vOut = []
    const sOut = []

    for (let i = 0; i < times.length; i++) {
      const t = safeNum(times[i])
      const v = safeNum(volumes[i])
      const s = Number(status[i])
      if (t === null || v === null || !Number.isFinite(s)) continue
      if (t >= lastWindow.start && t < lastWindow.end) {
        tOut.push(t)
        vOut.push(v)
        sOut.push(s)
      }
    }

    if (tOut.length < 3) return null

    return {
      times: tOut,
      volumes: vOut,
      balloon_status: sOut,
      windowStart: lastWindow.start,
      windowEnd: lastWindow.end,
    }
  }, [selectedSession, coreWindows])

  useEffect(() => {
    let cancelled = false

    async function runPrediction() {
      if (!predictionContext) {
        if (!cancelled) {
          setPredictedNextWindow(null)
          setPredictionError(null)
          setPredictionBusy(false)
        }
        return
      }

      setPredictionBusy(true)
      setPredictionError(null)
      try {
        const res = await axios.post(
          `${apiBaseUrl}/predict/free-breathing`,
          {
            times: predictionContext.times,
            volumes: predictionContext.volumes,
            balloon_status: predictionContext.balloon_status,
          },
          { timeout: 8000 }
        )
        if (!cancelled) setPredictedNextWindow(res.data ?? null)
      } catch (e) {
        if (!cancelled) {
          setPredictedNextWindow(null)
          const detail = e?.response?.data?.detail
          setPredictionError(typeof detail === 'string' ? detail : 'Free-breathing model unavailable')
        }
      } finally {
        if (!cancelled) setPredictionBusy(false)
      }
    }

    runPrediction()
    return () => { cancelled = true }
  }, [apiBaseUrl, predictionContext])

  const txProgressRows = useMemo(() => {
    const txSessions = selectedPatient?.sessions?.tx ?? []
    return txSessions.map((session, idx) => {
      const extracted = extractFreeBreathingFromCharts(session?.charts)
      const stats = summarize(extracted.freeVolumes)
      const duty = extracted.totalSamples ? (extracted.freeVolumes.length / extracted.totalSamples) * 100 : null
      const fft = computeFFT(extracted.freeTimes, extracted.freeVolumes)
      let bpm = null
      if (fft.freqs?.length && fft.mags?.length) {
        let bestIdx = -1
        let bestVal = -Infinity
        for (let i = 0; i < fft.mags.length; i++) {
          if (Number.isFinite(fft.mags[i]) && fft.mags[i] > bestVal) {
            bestVal = fft.mags[i]
            bestIdx = i
          }
        }
        bpm = bestIdx >= 0 ? fft.freqs[bestIdx] * 60 : null
      }

      const windows = computeFixedWindowStats(extracted.freeTimes, extracted.freeVolumes, windowSec)
      const instability = windows.length ? (windows.reduce((a, w) => a + w.std, 0) / windows.length) : null

      return {
        idx: idx + 1,
        filename: session?.filename ?? `TX #${idx + 1}`,
        nFree: extracted.freeVolumes.length,
        nWindows: windows.length,
        meanVol: stats?.mean ?? null,
        stdVol: stats?.std ?? null,
        duty,
        dominantBpm: bpm,
        instability,
      }
    })
  }, [selectedPatient, windowSec])

  const txProgressChart = useMemo(() => {
    if (!txProgressRows.length) return null
    return {
      labels: txProgressRows.map(r => `TX${r.idx}`),
      datasets: [
        {
          label: 'Mean free volume (L)',
          data: txProgressRows.map(r => r.meanVol),
          borderColor: '#60a5fa',
          backgroundColor: 'rgba(96,165,250,0.15)',
          pointRadius: 3,
          tension: 0.2,
          showLine: true,
          yAxisID: 'y',
        },
        {
          label: `Instability index (avg std, ${windowSec}s window)`,
          data: txProgressRows.map(r => r.instability),
          borderColor: '#f59e0b',
          backgroundColor: 'rgba(245,158,11,0.12)',
          pointRadius: 3,
          tension: 0.2,
          showLine: true,
          yAxisID: 'y1',
        },
      ],
    }
  }, [txProgressRows, windowSec])

  const txRhythmChart = useMemo(() => {
    if (!txProgressRows.length) return null
    return {
      labels: txProgressRows.map(r => `TX${r.idx}`),
      datasets: [{
        label: 'Dominant rhythm (BPM)',
        data: txProgressRows.map(r => r.dominantBpm),
        backgroundColor: 'rgba(52,211,153,0.55)',
        borderColor: 'rgba(52,211,153,0.95)',
        borderWidth: 1.2,
        borderRadius: 6,
      }],
    }
  }, [txProgressRows])

  const autocorrChart = useMemo(() => {
    const acf = computeAutocorrelation(freeBreathing?.freeVolumes ?? [], 30)
    if (!acf.length) return null
    const ci = 1.96 / Math.sqrt((freeBreathing?.freeVolumes?.length ?? 1))
    return {
      labels: acf.map(a => `Lag ${a.lag}`),
      datasets: [
        {
          label: 'Free-breathing ACF',
          data: acf.map(a => a.acf),
          backgroundColor: acf.map(a => Math.abs(a.acf) > ci ? 'rgba(251,191,36,0.75)' : 'rgba(96,165,250,0.45)'),
          borderColor: acf.map(a => Math.abs(a.acf) > ci ? 'rgba(251,191,36,0.95)' : 'rgba(96,165,250,0.8)'),
          borderWidth: 1.2,
          borderRadius: 4,
        },
        {
          label: `95% CI (+${ci.toFixed(2)})`,
          data: new Array(acf.length).fill(ci),
          type: 'line',
          borderColor: '#ef4444',
          borderDash: [4, 3],
          pointRadius: 0,
          borderWidth: 1,
        },
        {
          label: `95% CI (−${ci.toFixed(2)})`,
          data: new Array(acf.length).fill(-ci),
          type: 'line',
          borderColor: '#ef4444',
          borderDash: [4, 3],
          pointRadius: 0,
          borderWidth: 1,
        },
      ],
    }
  }, [freeBreathing])

  const segmentDurationTrendChart = useMemo(() => {
    const seg = freeBreathing?.segments ?? []
    if (!seg.length) return null
    const pts = seg.map((s, i) => ({ x: i + 1, y: s.durationSec }))
    const reg = linearRegression(pts.map(p => p.x), pts.map(p => p.y))
    return {
      datasets: [
        {
          label: 'Free segment duration (s)',
          data: pts,
          borderColor: '#34d399',
          backgroundColor: 'rgba(52,211,153,0.15)',
          pointRadius: 3,
          tension: 0.2,
          showLine: true,
        },
        ...(reg ? [{
          label: `Trend (R²=${reg.r2.toFixed(2)})`,
          data: pts.map(p => ({ x: p.x, y: reg.slope * p.x + reg.intercept })),
          borderColor: 'rgba(250,204,21,0.7)',
          borderDash: [5, 3],
          pointRadius: 0,
          borderWidth: 1.5,
          showLine: true,
        }] : []),
      ],
    }
  }, [freeBreathing])

  const segmentCorrelationChart = useMemo(() => {
    const seg = (freeBreathing?.segments ?? []).filter(s => Number.isFinite(s.durationSec) && Number.isFinite(s.meanVolume))
    if (seg.length < 3) return null
    const points = seg.map(s => ({ x: s.durationSec, y: s.meanVolume }))
    const reg = linearRegression(points.map(p => p.x), points.map(p => p.y))
    const xMin = Math.min(...points.map(p => p.x))
    const xMax = Math.max(...points.map(p => p.x))

    return {
      datasets: [
        {
          label: 'Segment mean volume vs duration',
          data: points,
          backgroundColor: 'rgba(129,140,248,0.75)',
          pointRadius: 5,
        },
        ...(reg ? [{
          label: `Linear fit (R²=${reg.r2.toFixed(2)})`,
          data: [
            { x: xMin, y: reg.slope * xMin + reg.intercept },
            { x: xMax, y: reg.slope * xMax + reg.intercept },
          ],
          showLine: true,
          borderColor: 'rgba(251,191,36,0.8)',
          borderDash: [6, 4],
          pointRadius: 0,
          borderWidth: 2,
        }] : []),
      ],
    }
  }, [freeBreathing])

  const segmentDurHistogramChart = useMemo(() => {
    const vals = (freeBreathing?.segments ?? []).map(s => s.durationSec).filter(v => Number.isFinite(v) && v > 0)
    if (vals.length < 3) return null
    const min = Math.min(...vals)
    const max = Math.max(...vals)
    const bins = 10
    const step = (max - min) / bins || 0.1
    const counts = new Array(bins).fill(0)
    const labels = []
    for (let i = 0; i < bins; i++) labels.push((min + i * step).toFixed(2))
    for (const v of vals) {
      const idx = Math.min(bins - 1, Math.floor((v - min) / step))
      counts[idx]++
    }
    return {
      labels,
      datasets: [{
        label: 'Segment duration count',
        data: counts,
        backgroundColor: 'rgba(16,185,129,0.5)',
        borderColor: 'rgba(16,185,129,0.9)',
        borderWidth: 1,
        borderRadius: 4,
      }],
    }
  }, [freeBreathing])

  const segmentHeaders = ['segment_index (1-indexed)', 't_start (s)', 't_end (s)', 'duration (s)']
  const segmentRows = (freeBreathing?.segments ?? []).map((s, i) => [
    i + 1,
    s.tStart.toFixed(3),
    s.tEnd.toFixed(3),
    s.durationSec.toFixed(3),
  ])

  const windowHeaders = [
    'window_index (1-indexed)',
    't_start (s)',
    't_end (s)',
    'hold_present',
    'n_samples',
    'mean_volume (L)',
    'std_volume (L)',
    'amplitude (L)',
    'slope_mean (L/s)',
    'slope_std (L/s)',
    'zero_crossing_rate',
    'energy (L^2)',
    'dominant_frequency (Hz)',
    'spectral_entropy',
    'outliers_removed',
    'state',
  ]
  const windowRows = (stateWindowRows ?? []).map((w, i) => [
    i + 1,
    w.start.toFixed(3),
    w.end.toFixed(3),
    String(Boolean(w.holdPresent)),
    w.nSamples ?? '',
    Number.isFinite(w.mean) ? w.mean.toFixed(5) : '',
    Number.isFinite(w.std) ? w.std.toFixed(5) : '',
    Number.isFinite(w.amp) ? w.amp.toFixed(5) : '',
    Number.isFinite(w.slopeMean) ? w.slopeMean.toFixed(6) : '',
    Number.isFinite(w.slopeStd) ? w.slopeStd.toFixed(6) : '',
    Number.isFinite(w.zeroCrossingRate) ? w.zeroCrossingRate.toFixed(6) : '',
    Number.isFinite(w.energy) ? w.energy.toFixed(6) : '',
    Number.isFinite(w.dominantHz) ? w.dominantHz.toFixed(5) : '',
    Number.isFinite(w.spectralEntropy) ? w.spectralEntropy.toFixed(5) : '',
    Number.isFinite(w.outliersRemoved) ? String(w.outliersRemoved) : '',
    w.state ?? '',
  ])

  if (!analysis) {
    return (
      <div className="flex items-center justify-center h-64 text-gray-500 page-enter">
        Upload .dat files first to analyse free-breathing behaviour.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6 page-enter">
      <div className="flex items-start gap-4 flex-wrap">
        <div className="flex-1">
          <h2 className="text-2xl font-bold gradient-text">Free Breathing</h2>
          <p className="text-sm text-gray-400 mt-1">
            Analysis of free-breathing dynamics with explicit HOLD masking (state H). HOLD windows stay in timeline but feature values are masked.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <select
            id="fb-patient-selector"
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
                id={`fb-type-${t}`}
                onClick={() => dispatch({ type: 'SELECT_SESSION_TYPE', payload: t })}
                className={`px-4 py-2 text-sm font-medium transition-colors ${selectedSessionType === t ? 'bg-blue-600 text-white' : 'bg-surface-800 text-gray-400 hover:text-gray-200'}`}
              >
                {t.toUpperCase()}
              </button>
            ))}
          </div>
          <select
            id="fb-session-selector"
            value={selectedSessionIndex}
            onChange={e => dispatch({ type: 'SELECT_SESSION_INDEX', payload: Number(e.target.value) })}
            className="bg-surface-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-gray-200 focus:outline-none focus:border-blue-500"
          >
            {sessions.map((s, idx) => <option key={`${s.filename}-${idx}`} value={idx}>{s.filename}</option>)}
          </select>
        </div>
      </div>

      {selectedSession && (
        <div className="glass rounded-2xl px-5 py-3 flex items-center gap-6 flex-wrap text-sm">
          <div>
            <span className="text-gray-500">Patient: </span>
            <span className="font-semibold text-blue-300">{selectedPatient?.medical_id ?? selectedPatientId}</span>
          </div>
          <div>
            <span className="text-gray-500">File: </span>
            <span className="font-mono text-blue-300">{selectedSession.filename}</span>
          </div>
          <div>
            <span className="text-gray-500">Free samples: </span>
            <span className="font-semibold text-white">{freeBreathing?.freeVolumes.length ?? 0}</span>
          </div>
          <div>
            <span className="text-gray-500">Free segments: </span>
            <span className="font-semibold text-white">{freeBreathing?.segments.length ?? 0}</span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="glass rounded-2xl p-5">
          <h3 className="font-semibold text-gray-200 text-sm mb-3">Free-Breathing Signal Stats</h3>
          {volumeStats ? (
            <div className="grid grid-cols-2 gap-y-2 text-xs">
              <span className="text-gray-500">Samples</span><span className="text-gray-200 font-semibold">{volumeStats.n}</span>
              <span className="text-gray-500">Mean volume (L)</span><span className="text-gray-200 font-semibold">{volumeStats.mean.toFixed(4)}</span>
              <span className="text-gray-500">Std dev (L)</span><span className="text-gray-200 font-semibold">{volumeStats.std.toFixed(4)}</span>
              <span className="text-gray-500">Median (L)</span><span className="text-gray-200 font-semibold">{volumeStats.median.toFixed(4)}</span>
              <span className="text-gray-500">Min / Max (L)</span><span className="text-gray-200 font-semibold">{volumeStats.min.toFixed(4)} / {volumeStats.max.toFixed(4)}</span>
              <span className="text-gray-500">Dominant frequency</span><span className="text-gray-200 font-semibold">{dominantFreq ? `${dominantFreq.hz.toFixed(2)} Hz (${dominantFreq.bpm.toFixed(1)} BPM)` : '—'}</span>
            </div>
          ) : <p className="text-sm text-gray-500">Not enough free-breathing samples.</p>}
        </div>

        <div className="glass rounded-2xl p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-semibold text-gray-200 text-sm">Free-Breathing Segments</h3>
            <ExportButton
              headers={segmentHeaders}
              rows={segmentRows}
              filename={`${selectedSession?.filename ?? 'session'}_free_breathing_segments.csv`}
            />
          </div>
          {segmentStats ? (
            <div className="grid grid-cols-2 gap-y-2 text-xs mb-3">
              <span className="text-gray-500">Segments</span><span className="text-gray-200 font-semibold">{segmentStats.n}</span>
              <span className="text-gray-500">Mean duration (s)</span><span className="text-gray-200 font-semibold">{segmentStats.mean.toFixed(3)}</span>
              <span className="text-gray-500">Median duration (s)</span><span className="text-gray-200 font-semibold">{segmentStats.median.toFixed(3)}</span>
              <span className="text-gray-500">Min / Max (s)</span><span className="text-gray-200 font-semibold">{segmentStats.min.toFixed(3)} / {segmentStats.max.toFixed(3)}</span>
            </div>
          ) : <p className="text-sm text-gray-500 mb-3">No free-breathing segments detected.</p>}

          {freeBreathing?.segments?.length ? (
            <div className="overflow-auto max-h-48 rounded-xl">
              <table className="data-table text-xs">
                <thead>
                  <tr><th>#</th><th>t_start (s)</th><th>t_end (s)</th><th>Duration (s)</th></tr>
                </thead>
                <tbody>
                  {freeBreathing.segments.map((s, i) => (
                    <tr key={i}>
                      <td>{i + 1}</td>
                      <td>{s.tStart.toFixed(2)}</td>
                      <td>{s.tEnd.toFixed(2)}</td>
                      <td>{s.durationSec.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </div>

      <div className="glass rounded-2xl px-5 py-3 border border-white/5">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Free-Breathing Controls</span>
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <label className="flex items-center gap-1.5 text-gray-300">
              Window size (sec)
              <input
                type="number"
                min="2"
                max="120"
                step="1"
                value={windowSec}
                onChange={e => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v) && v >= 2 && v <= 120) setWindowSec(v)
                }}
                className="w-20 bg-surface-800 border border-white/10 rounded-lg px-2 py-0.5 text-gray-200 text-xs focus:outline-none focus:border-blue-500"
              />
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer text-gray-300 hover:text-white">
              <input
                type="checkbox"
                checked={showMovingAvg}
                onChange={e => setShowMovingAvg(e.target.checked)}
                className="accent-yellow-400"
              />
              Moving avg overlay
              {showMovingAvg && (
                <select
                  value={maWindow}
                  onChange={e => setMaWindow(Number(e.target.value))}
                  className="ml-1 bg-surface-800 border border-white/10 rounded-lg px-1.5 py-0.5 text-gray-200 text-xs"
                >
                  {[7, 11, 21, 31, 51].map(w => <option key={w} value={w}>w={w}</option>)}
                </select>
              )}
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

      <ExpandableChart
        title="Free-Breathing Volume Trace"
        ChartComponent={Line}
        data={traceChart}
        options={darkOpts}
        defaultHeight="normal"
        enableZoom
        emptyMessage="No chart data."
      />

      <ExpandableChart
        title={`Windowed Free-Breathing Analysis (${windowSec}s fixed windows)`}
        ChartComponent={Line}
        data={fixedWindowChart}
        options={{
          ...darkOpts,
          scales: {
            ...darkOpts.scales,
            y: { ...darkOpts.scales.y, title: { display: true, text: 'Window mean (L)', color: '#6b7280' } },
            y1: {
              position: 'right',
              ticks: { color: '#6b7280', font: { size: 10 } },
              grid: { drawOnChartArea: false },
              title: { display: true, text: 'Window std (L)', color: '#6b7280' },
            },
            x: { ...darkOpts.scales.x, title: { display: true, text: 'Time (s)', color: '#6b7280' } },
          },
        }}
        emptyMessage="Not enough data for fixed-window analysis."
      />

      <div className="glass rounded-2xl p-5 border border-indigo-900/30">
        <div className="flex items-center justify-between mb-2">
          <h3 className="font-semibold text-gray-200 text-sm">Next-Window Free-Breathing Prediction</h3>
          <span className="text-[11px] text-gray-500">Model: /predict/free-breathing</span>
        </div>
        {predictionBusy ? (
          <div className="text-sm text-gray-400">Computing prediction…</div>
        ) : predictionError ? (
          <div className="text-sm text-amber-300">Prediction unavailable: {predictionError}</div>
        ) : predictedNextWindow ? (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Predicted next-window mean</div>
              <div className="text-indigo-300 font-semibold text-base">{Number(predictedNextWindow.predicted_next_window_mean_volume).toFixed(4)} L</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Predicted next-window std</div>
              <div className="text-indigo-300 font-semibold text-base">{Number(predictedNextWindow.predicted_next_window_std_volume).toFixed(4)} L</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Input context window</div>
              <div className="text-gray-200 font-semibold text-base">
                {predictionContext ? `${predictionContext.windowStart.toFixed(1)}s → ${predictionContext.windowEnd.toFixed(1)}s` : '—'}
              </div>
            </div>
          </div>
        ) : (
          <div className="text-sm text-gray-500">No prediction context available yet.</div>
        )}
      </div>

      <div className="glass rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-gray-200 text-sm">Fixed Window Table ({windowSec}s)</h3>
          <ExportButton
            headers={windowHeaders}
            rows={windowRows}
            filename={`${selectedSession?.filename ?? 'session'}_free_breathing_${windowSec}s_windows.csv`}
          />
        </div>
        {(stateWindowRows ?? []).length ? (
          <div className="overflow-auto max-h-56 rounded-xl">
            <table className="data-table text-xs">
              <thead>
                <tr>
                  <th>#</th><th>t_start (s)</th><th>t_end (s)</th><th>HOLD</th><th>Samples</th><th>Mean (L)</th><th>Std (L)</th><th>Amp (L)</th><th>Slope μ</th><th>Slope σ</th><th>ZCR</th><th>Energy</th><th>Dom f (Hz)</th><th>Spec Entropy</th><th>Outliers</th><th>State</th>
                </tr>
              </thead>
              <tbody>
                {(stateWindowRows ?? []).map((w, i) => (
                  <tr key={i}>
                    <td>{i + 1}</td>
                    <td>{w.start.toFixed(2)}</td>
                    <td>{w.end.toFixed(2)}</td>
                    <td>{w.holdPresent ? 'H' : '—'}</td>
                    <td>{w.nSamples ?? 0}</td>
                    <td>{Number.isFinite(w.mean) ? w.mean.toFixed(4) : '—'}</td>
                    <td>{Number.isFinite(w.std) ? w.std.toFixed(4) : '—'}</td>
                    <td>{Number.isFinite(w.amp) ? w.amp.toFixed(4) : '—'}</td>
                    <td>{Number.isFinite(w.slopeMean) ? w.slopeMean.toFixed(5) : '—'}</td>
                    <td>{Number.isFinite(w.slopeStd) ? w.slopeStd.toFixed(5) : '—'}</td>
                    <td>{Number.isFinite(w.zeroCrossingRate) ? w.zeroCrossingRate.toFixed(4) : '—'}</td>
                    <td>{Number.isFinite(w.energy) ? w.energy.toFixed(4) : '—'}</td>
                    <td>{Number.isFinite(w.dominantHz) ? w.dominantHz.toFixed(3) : '—'}</td>
                    <td>{Number.isFinite(w.spectralEntropy) ? w.spectralEntropy.toFixed(3) : '—'}</td>
                    <td>{Number.isFinite(w.outliersRemoved) ? w.outliersRemoved : '—'}</td>
                    <td>{w.state}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-gray-500">No complete windows available for this file.</p>
        )}
      </div>

      <div className="glass rounded-2xl p-5 border border-cyan-900/30">
        <div className="flex items-center justify-between mb-2">
          <h3 className="font-semibold text-gray-200 text-sm">Clustering States (K-Means, k=3 on NON-HOLD windows)</h3>
          <span className="text-[11px] text-gray-500">Cluster 0→S, 1→T, 2→D, HOLD→H</span>
        </div>
        {stateWindowRows.length ? (
          <div className="overflow-auto max-h-56 rounded-xl">
            <table className="data-table text-xs">
              <thead>
                <tr>
                  <th>W#</th><th>t_start</th><th>t_end</th><th>HOLD?</th><th>Cluster</th><th>State</th><th>Mean</th><th>Std</th><th>Amp</th>
                </tr>
              </thead>
              <tbody>
                {stateWindowRows.map((w, i) => (
                  <tr key={i}>
                    <td>{w.idx}</td>
                    <td>{w.start.toFixed(1)}</td>
                    <td>{w.end.toFixed(1)}</td>
                    <td>{w.holdPresent ? 'Yes' : 'No'}</td>
                    <td>{w.holdPresent ? '—' : (w.cluster ?? '—')}</td>
                    <td>
                      <span className={`px-1.5 py-0.5 rounded-md font-semibold ${
                        w.state === 'S' ? 'bg-emerald-900/40 text-emerald-300' :
                        w.state === 'T' ? 'bg-blue-900/40 text-blue-300' :
                        w.state === 'D' ? 'bg-red-900/40 text-red-300' :
                        'bg-purple-900/40 text-purple-300'
                      }`}>{w.state}</span>
                    </td>
                    <td>{Number.isFinite(w.mean) ? w.mean.toFixed(4) : '—'}</td>
                    <td>{Number.isFinite(w.std) ? w.std.toFixed(4) : '—'}</td>
                    <td>{Number.isFinite(w.amp) ? w.amp.toFixed(4) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-gray-500">No windows available for clustering.</p>}
      </div>

      <div className="glass rounded-2xl p-5 border border-indigo-900/30">
        <h3 className="font-semibold text-gray-200 text-sm mb-2">State Timeline</h3>
        {stateTimeline.length ? (
          <div className="text-xs text-gray-300 break-all">
            {stateTimeline.join(' → ')}
          </div>
        ) : <p className="text-sm text-gray-500">No state timeline available.</p>}
        <div className="mt-3 h-40">
          <Bar
            data={stateTimelineChart}
            options={{
              ...darkOpts,
              plugins: { ...darkOpts.plugins, legend: { display: false } },
              scales: {
                ...darkOpts.scales,
                y: {
                  ...darkOpts.scales.y,
                  suggestedMin: 0,
                  suggestedMax: 3,
                  ticks: {
                    color: '#6b7280',
                    callback: (v) => ({ 0: 'S', 1: 'T', 2: 'D', 3: 'H' }[v] ?? v),
                  },
                },
              },
            }}
          />
        </div>
      </div>

      <div className="glass rounded-2xl p-5 border border-yellow-900/30">
        <h3 className="font-semibold text-gray-200 text-sm mb-3">Transition Matrix (Core Intelligence)</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          {[
            ['Transition count', transitionMatrix.transitionCount],
            ['Transition rate', transitionMatrix.transitionRate],
            ['P(S→S)', transitionMatrix.pSS],
            ['P(S→T)', transitionMatrix.pST],
            ['P(S→D)', transitionMatrix.pSD],
            ['P(T→S)', transitionMatrix.pTS],
            ['P(T→D)', transitionMatrix.pTD],
            ['P(D→S)', transitionMatrix.pDS],
            ['P(D→T)', transitionMatrix.pDT],
            ['P(H→S)', transitionMatrix.pHS],
            ['P(H→D)', transitionMatrix.pHD],
          ].map(([k, v]) => (
            <div key={k} className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">{k}</div>
              <div className="text-gray-100 font-semibold">{v === null ? '—' : Number(v).toFixed(3)}</div>
            </div>
          ))}
        </div>
      </div>

      {completeMetrics && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <div className="glass rounded-2xl p-5 border border-white/10">
            <h3 className="font-semibold text-gray-200 text-sm mb-3">State-Based + Stability Metrics</h3>
            <div className="grid grid-cols-2 gap-y-2 text-xs">
              <span className="text-gray-500">% time in S</span><span className="text-gray-200 font-semibold">{completeMetrics.pctS.toFixed(1)}%</span>
              <span className="text-gray-500">% time in T</span><span className="text-gray-200 font-semibold">{completeMetrics.pctT.toFixed(1)}%</span>
              <span className="text-gray-500">% time in D</span><span className="text-gray-200 font-semibold">{completeMetrics.pctD.toFixed(1)}%</span>
              <span className="text-gray-500">% time in H</span><span className="text-gray-200 font-semibold">{completeMetrics.pctH.toFixed(1)}%</span>
              <span className="text-gray-500">Stability score</span><span className="text-gray-200 font-semibold">{completeMetrics.stabilityScore.toFixed(3)}</span>
              <span className="text-gray-500">Instability index</span><span className="text-gray-200 font-semibold">{completeMetrics.instabilityIndex !== null ? completeMetrics.instabilityIndex.toFixed(4) : '—'}</span>
              <span className="text-gray-500">Variability of std</span><span className="text-gray-200 font-semibold">{completeMetrics.variabilityOfStd !== null ? completeMetrics.variabilityOfStd.toFixed(4) : '—'}</span>
              <span className="text-gray-500">Rolling std trend</span><span className="text-gray-200 font-semibold">{completeMetrics.rollingStdTrend !== null ? completeMetrics.rollingStdTrend.toFixed(6) : '—'}</span>
              <span className="text-gray-500">Mean slope</span><span className="text-gray-200 font-semibold">{completeMetrics.meanSlope !== null ? completeMetrics.meanSlope.toFixed(6) : '—'}</span>
              <span className="text-gray-500">Std slope</span><span className="text-gray-200 font-semibold">{completeMetrics.stdSlope !== null ? completeMetrics.stdSlope.toFixed(6) : '—'}</span>
              <span className="text-gray-500">Zero-crossing rate</span><span className="text-gray-200 font-semibold">{completeMetrics.zeroCrossingRate !== null ? completeMetrics.zeroCrossingRate.toFixed(4) : '—'}</span>
              <span className="text-gray-500">Energy (signal power)</span><span className="text-gray-200 font-semibold">{completeMetrics.energy !== null ? completeMetrics.energy.toFixed(4) : '—'}</span>
            </div>
          </div>

          <div className="glass rounded-2xl p-5 border border-white/10">
            <h3 className="font-semibold text-gray-200 text-sm mb-3">Disturbance + HOLD + Temporal Metrics</h3>
            <div className="grid grid-cols-2 gap-y-2 text-xs">
              <span className="text-gray-500">Disturbance frequency (#D)</span><span className="text-gray-200 font-semibold">{completeMetrics.disturbanceFrequency}</span>
              <span className="text-gray-500">Avg D duration</span><span className="text-gray-200 font-semibold">{completeMetrics.avgDurationD !== null ? `${completeMetrics.avgDurationD.toFixed(2)} s` : '—'}</span>
              <span className="text-gray-500">Max disturbance amplitude</span><span className="text-gray-200 font-semibold">{completeMetrics.maxDistAmp !== null ? `${completeMetrics.maxDistAmp.toFixed(4)} L` : '—'}</span>
              <span className="text-gray-500">Recovery time (H→S)</span><span className="text-gray-200 font-semibold">{completeMetrics.recoveryTimeHS !== null ? `${completeMetrics.recoveryTimeHS.toFixed(2)} s` : '—'}</span>
              <span className="text-gray-500">Autocorr mean (lag1)</span><span className="text-gray-200 font-semibold">{completeMetrics.acfMeanLag1 !== null ? completeMetrics.acfMeanLag1.toFixed(3) : '—'}</span>
              <span className="text-gray-500">Autocorr std (lag1)</span><span className="text-gray-200 font-semibold">{completeMetrics.acfStdLag1 !== null ? completeMetrics.acfStdLag1.toFixed(3) : '—'}</span>
              <span className="text-gray-500">Drift (Δmean/window)</span><span className="text-gray-200 font-semibold">{completeMetrics.drift !== null ? completeMetrics.drift.toFixed(5) : '—'}</span>
            </div>
          </div>
        </div>
      )}

      {patientLevelSummary && (
        <div className="glass rounded-2xl p-5 border border-emerald-900/30">
          <h3 className="font-semibold text-gray-200 text-sm mb-3">Patient-Level Summary</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Baseline respiratory rate</div>
              <div className="text-gray-100 font-semibold">{patientLevelSummary.baselineRespRateBpm !== null ? `${patientLevelSummary.baselineRespRateBpm.toFixed(2)} BPM` : '—'}</div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Variability range (std)</div>
              <div className="text-gray-100 font-semibold">
                {patientLevelSummary.variabilityRange ? `${patientLevelSummary.variabilityRange.min.toFixed(4)} – ${patientLevelSummary.variabilityRange.max.toFixed(4)} L` : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Dominant rhythm range</div>
              <div className="text-gray-100 font-semibold">
                {patientLevelSummary.dominantRhythmRange ? `${patientLevelSummary.dominantRhythmRange.min.toFixed(2)} – ${patientLevelSummary.dominantRhythmRange.max.toFixed(2)} BPM` : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
              <div className="text-gray-500 mb-1">Stability : Disturbance ratio</div>
              <div className="text-gray-100 font-semibold">{patientLevelSummary.stabilityDisturbanceRatio !== null ? patientLevelSummary.stabilityDisturbanceRatio.toFixed(3) : '∞'}</div>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <ExpandableChart
          title="Free-Breathing FFT Spectrum"
          ChartComponent={Line}
          data={fftSpectrum}
          options={{
            ...darkOpts,
            scales: {
              ...darkOpts.scales,
              x: { ...darkOpts.scales.x, title: { display: true, text: 'Frequency (Hz)', color: '#6b7280' } },
              y: { ...darkOpts.scales.y, title: { display: true, text: 'Magnitude', color: '#6b7280' } },
            },
          }}
          emptyMessage="Not enough free-breathing samples for FFT."
        />

        <ExpandableChart
          title="Free-Breathing Volume Histogram"
          ChartComponent={Bar}
          data={histogramChart}
          options={{
            ...darkOpts,
            plugins: { ...darkOpts.plugins, legend: { display: false } },
            scales: {
              ...darkOpts.scales,
              x: { ...darkOpts.scales.x, title: { display: true, text: 'Volume (L)', color: '#6b7280' } },
              y: { ...darkOpts.scales.y, title: { display: true, text: 'Count', color: '#6b7280' } },
            },
          }}
          emptyMessage="Not enough free-breathing samples for histogram."
        />
      </div>

      <div className="glass rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-gray-200 text-sm">Patient TX Progression (All TX Files)</h3>
          <span className="text-[11px] text-gray-500">Pattern tracking across treatment files</span>
        </div>
        {txProgressRows.length ? (
          <div className="overflow-auto max-h-56 rounded-xl">
            <table className="data-table text-xs">
              <thead>
                <tr>
                  <th>TX #</th><th>Filename</th><th>Free samples</th><th>#Windows</th><th>Mean (L)</th><th>Std (L)</th><th>Duty (%)</th><th>Dominant BPM</th><th>Instability</th>
                </tr>
              </thead>
              <tbody>
                {txProgressRows.map((r, i) => (
                  <tr key={`${r.filename}-${i}`}>
                    <td>{r.idx}</td>
                    <td className="font-mono text-gray-300">{r.filename}</td>
                    <td>{r.nFree}</td>
                    <td>{r.nWindows}</td>
                    <td>{r.meanVol !== null ? r.meanVol.toFixed(4) : '—'}</td>
                    <td>{r.stdVol !== null ? r.stdVol.toFixed(4) : '—'}</td>
                    <td>{r.duty !== null ? r.duty.toFixed(1) : '—'}</td>
                    <td>{r.dominantBpm !== null ? r.dominantBpm.toFixed(1) : '—'}</td>
                    <td>{r.instability !== null ? r.instability.toFixed(4) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-sm text-gray-500">No TX files found for this patient.</p>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <ExpandableChart
          title="TX Progress Trend (Mean + Instability)"
          ChartComponent={Line}
          data={txProgressChart}
          options={{
            ...darkOpts,
            scales: {
              ...darkOpts.scales,
              y: { ...darkOpts.scales.y, title: { display: true, text: 'Mean volume (L)', color: '#6b7280' } },
              y1: {
                position: 'right',
                ticks: { color: '#6b7280', font: { size: 10 } },
                grid: { drawOnChartArea: false },
                title: { display: true, text: 'Instability (L std)', color: '#6b7280' },
              },
              x: { ...darkOpts.scales.x, title: { display: true, text: 'TX file order', color: '#6b7280' } },
            },
          }}
          emptyMessage="Not enough TX files for progression trend."
        />

        <ExpandableChart
          title="TX Dominant Rhythm Across Files"
          ChartComponent={Bar}
          data={txRhythmChart}
          options={{
            ...darkOpts,
            scales: {
              ...darkOpts.scales,
              y: { ...darkOpts.scales.y, title: { display: true, text: 'BPM', color: '#6b7280' } },
              x: { ...darkOpts.scales.x, title: { display: true, text: 'TX file order', color: '#6b7280' } },
            },
          }}
          emptyMessage="Not enough TX files for rhythm trend."
        />
      </div>

      {showAdvancedPanels && (
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="glass rounded-2xl p-5">
              <h3 className="font-semibold text-gray-200 text-sm mb-3">Advanced Free-Breathing Metrics</h3>
              <div className="grid grid-cols-2 gap-y-2 text-xs">
                <span className="text-gray-500">Free-breathing duty cycle</span>
                <span className="text-gray-200 font-semibold">{advancedMetrics.dutyCycle !== null ? `${advancedMetrics.dutyCycle.toFixed(1)}%` : '—'}</span>
                <span className="text-gray-500">Mean segment duration</span>
                <span className="text-gray-200 font-semibold">{advancedMetrics.meanDur !== null ? `${advancedMetrics.meanDur.toFixed(3)} s` : '—'}</span>
                <span className="text-gray-500">Duration std dev</span>
                <span className="text-gray-200 font-semibold">{advancedMetrics.stdDur !== null ? `${advancedMetrics.stdDur.toFixed(3)} s` : '—'}</span>
                <span className="text-gray-500">Duration variability (CV)</span>
                <span className="text-gray-200 font-semibold">{advancedMetrics.cvDur !== null ? `${advancedMetrics.cvDur.toFixed(1)}%` : '—'}</span>
                <span className="text-gray-500">Dominant rhythm</span>
                <span className="text-gray-200 font-semibold">{dominantFreq ? `${dominantFreq.bpm.toFixed(1)} BPM` : '—'}</span>
              </div>
            </div>
            <ExpandableChart
              title="Autocorrelation (Free Breathing)"
              ChartComponent={Bar}
              data={autocorrChart}
              options={{
                ...darkOpts,
                scales: {
                  ...darkOpts.scales,
                  x: { ...darkOpts.scales.x, title: { display: true, text: 'Lag', color: '#6b7280' } },
                  y: { ...darkOpts.scales.y, min: -1, max: 1, title: { display: true, text: 'ACF', color: '#6b7280' } },
                },
              }}
              emptyMessage="Need more free-breathing samples for autocorrelation."
            />
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <ExpandableChart
              title="Free Segment Duration Trend"
              ChartComponent={Scatter}
              chartType="scatter"
              data={segmentDurationTrendChart}
              options={{
                ...darkOpts,
                scales: {
                  ...darkOpts.scales,
                  x: { ...darkOpts.scales.x, title: { display: true, text: 'Segment index', color: '#6b7280' } },
                  y: { ...darkOpts.scales.y, title: { display: true, text: 'Duration (s)', color: '#6b7280' } },
                },
              }}
              emptyMessage="No free segments available."
            />
            <ExpandableChart
              title="Free Segment Duration Distribution"
              ChartComponent={Bar}
              data={segmentDurHistogramChart}
              options={{
                ...darkOpts,
                plugins: { ...darkOpts.plugins, legend: { display: false } },
                scales: {
                  ...darkOpts.scales,
                  x: { ...darkOpts.scales.x, title: { display: true, text: 'Duration (s)', color: '#6b7280' } },
                  y: { ...darkOpts.scales.y, title: { display: true, text: 'Count', color: '#6b7280' } },
                },
              }}
              emptyMessage="Need at least 3 free segments."
            />
          </div>

          <ExpandableChart
            title="Segment Duration vs Mean Volume"
            ChartComponent={Scatter}
            chartType="scatter"
            data={segmentCorrelationChart}
            options={{
              ...darkOpts,
              scales: {
                ...darkOpts.scales,
                x: { ...darkOpts.scales.x, title: { display: true, text: 'Segment duration (s)', color: '#6b7280' } },
                y: { ...darkOpts.scales.y, title: { display: true, text: 'Segment mean volume (L)', color: '#6b7280' } },
              },
            }}
            emptyMessage="Need at least 3 free segments for correlation analysis."
          />
        </div>
      )}
    </div>
  )
}
