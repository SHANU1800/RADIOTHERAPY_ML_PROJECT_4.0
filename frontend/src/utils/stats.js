// Statistical helper functions

/** @param {number[]} arr */
export function mean(arr) {
  if (!arr.length) return NaN
  return arr.reduce((a, b) => a + b, 0) / arr.length
}

/** @param {number[]} arr */
export function sum(arr) {
  return arr.reduce((a, b) => a + b, 0)
}

/** @param {number[]} arr */
export function stdDev(arr) {
  if (arr.length < 2) return 0
  const m = mean(arr)
  const variance = arr.reduce((s, v) => s + (v - m) ** 2, 0) / (arr.length - 1)
  return Math.sqrt(variance)
}

/** @param {number[]} arr */
export function median(arr) {
  if (!arr.length) return NaN
  const sorted = [...arr].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** @param {number[]} arr */
export function minVal(arr) {
  if (!arr.length) return NaN
  return Math.min(...arr)
}

/** @param {number[]} arr */
export function maxVal(arr) {
  if (!arr.length) return NaN
  return Math.max(...arr)
}

/**
 * Compute percentile (0–100).
 * @param {number[]} arr
 * @param {number} p — percentile 0–100
 */
export function percentile(arr, p) {
  if (!arr.length) return NaN
  const sorted = [...arr].sort((a, b) => a - b)
  const idx = (p / 100) * (sorted.length - 1)
  const lower = Math.floor(idx)
  const upper = Math.ceil(idx)
  if (lower === upper) return sorted[lower]
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (idx - lower)
}

/**
 * Bin data into a histogram.
 * @param {number[]} arr
 * @param {number} bins
 * @returns {{ labels: string[], counts: number[] }}
 */
export function histogram(arr, bins = 10) {
  if (!arr.length) return { labels: [], counts: [] }
  const lo = Math.min(...arr)
  const hi = Math.max(...arr)
  if (lo === hi) return { labels: [lo.toFixed(2)], counts: [arr.length] }
  const width = (hi - lo) / bins
  const counts = new Array(bins).fill(0)
  for (const v of arr) {
    const idx = Math.min(Math.floor((v - lo) / width), bins - 1)
    counts[idx]++
  }
  const labels = counts.map((_, i) => `${(lo + i * width).toFixed(2)}`)
  return { labels, counts }
}

/**
 * Returns summary statistics object.
 * @param {number[]} arr
 */
export function summarize(arr) {
  return {
    n: arr.length,
    mean: mean(arr),
    median: median(arr),
    std: stdDev(arr),
    min: minVal(arr),
    max: maxVal(arr),
    p25: percentile(arr, 25),
    p75: percentile(arr, 75),
  }
}
