/**
 * Client-side .dat file parser — mirrors the backend logic exactly.
 * Parses breath-hold plateau segmentation, computes CT baseline V,
 * and generates one-ahead pairs with actual error & success metrics.
 */

// ─── Core parser ─────────────────────────────────────────────────────────────

/**
 * Parses a raw .dat file text.
 * @param {string} text
 * @returns {{ patientId: string|null, times: number[], volumes: number[], statuses: number[] }}
 */
export function parseDatFile(text) {
  let patientId = null
  const times = []
  const volumes = []
  const statuses = []

  let started = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!started) {
      if (line.startsWith('Medical ID:')) {
        patientId = line.split(':', 2)[1].trim()
      }
      if (line === 'HeaderEnd') {
        started = true
      }
      continue
    }
    if (!line) continue
    const parts = line.split(';')
    if (parts.length < 3) continue
    try {
      const t = parseFloat(parts[0])
      const vol = parseFloat(parts[1])
      const st = parseInt(parseFloat(parts[2].trim()), 10)
      if (!isFinite(t) || !isFinite(vol)) continue
      times.push(t)
      volumes.push(vol)
      statuses.push(st)
    } catch {
      // skip bad row
    }
  }

  return { patientId, times, volumes, statuses }
}

// ─── Plateau segmentation ─────────────────────────────────────────────────────

/**
 * Segments contiguous runs where status === holdStatus (default 4).
 * @param {number[]} times
 * @param {number[]} volumes
 * @param {number[]} statuses
 * @param {number} holdStatus
 * @returns {Array<{startIdx,endIdx,tStart,tEnd,heldVolume,nSamples}>}
 */
export function segmentHolds(times, volumes, statuses, holdStatus = 4) {
  const holds = []
  let inHold = false
  let startIdx = -1

  for (let i = 0; i < statuses.length; i++) {
    if (statuses[i] === holdStatus && !inHold) {
      inHold = true
      startIdx = i
    } else if (statuses[i] !== holdStatus && inHold) {
      const endIdx = i - 1
      const seg = volumes.slice(startIdx, endIdx + 1)
      const mean = seg.length ? seg.reduce((a, b) => a + b, 0) / seg.length : NaN
      holds.push({
        startIdx,
        endIdx,
        tStart: times[startIdx],
        tEnd: times[endIdx],
        heldVolume: mean,
        nSamples: seg.length,
      })
      inHold = false
      startIdx = -1
    }
  }

  if (inHold) {
    const endIdx = statuses.length - 1
    const seg = volumes.slice(startIdx, endIdx + 1)
    const mean = seg.length ? seg.reduce((a, b) => a + b, 0) / seg.length : NaN
    holds.push({
      startIdx,
      endIdx,
      tStart: times[startIdx],
      tEnd: times[endIdx],
      heldVolume: mean,
      nSamples: seg.length,
    })
  }

  return holds
}

// ─── CT Baseline V ───────────────────────────────────────────────────────────

const MIN_CT_BASELINE_HOLD_DURATION_SEC = 14

/**
 * Computes baseline volume V as mean held volume across all CT plateaus.
 * @param {Array} ctPlateaus
 * @returns {number|null}
 */
export function computeBaselineV(ctPlateaus) {
  const vals = ctPlateaus
    .filter(h => isFinite(h?.tStart) && isFinite(h?.tEnd) && (h.tEnd - h.tStart) >= MIN_CT_BASELINE_HOLD_DURATION_SEC)
    .map(h => h.heldVolume)
    .filter(v => isFinite(v))
  if (!vals.length) return null
  return vals.reduce((a, b) => a + b, 0) / vals.length
}

// ─── One-ahead pairs ──────────────────────────────────────────────────────────

/**
 * Generates one-ahead pairs from sorted list of plateaus and baseline V.
 * @param {Array} plateaus
 * @param {number|null} V
 * @returns {Array}
 */
export function computeOneAheadPairs(plateaus, V) {
  if (V === null || V === 0 || plateaus.length < 2) return []
  const denom = Math.abs(V)
  const pairs = []

  for (let j = 0; j < plateaus.length - 1; j++) {
    const hNext = plateaus[j + 1]
    if (!isFinite(hNext.heldVolume)) continue

    const actualErrFrac = Math.abs(hNext.heldVolume - V) / denom
    const actualErrPct = actualErrFrac * 100
    const actualSuccess = actualErrFrac <= 0.05

    pairs.push({
      holdIIndex: j,
      holdNextIndex: j + 1,
      holdNextTStart: hNext.tStart,
      holdNextHeldVolume: hNext.heldVolume,
      actualErrorPct: actualErrPct,
      actualSuccess,
    })
  }

  return pairs
}

// ─── Session classification ───────────────────────────────────────────────────

/**
 * Classifies filename → 'ct' | 'tx' | null
 * @param {string} filename
 * @returns {'ct'|'tx'|null}
 */
export function classifyFilename(filename) {
  const lower = filename.toLowerCase()
  const isTx = lower.includes('tx') || lower.includes('trt')
  const isSbrt = lower.includes('sbrt')
  const isCt = lower.includes('ct') && !isTx && !isSbrt
  if (isCt) return 'ct'
  if (isTx) return 'tx'
  return null
}

// ─── Downsampling for charts ──────────────────────────────────────────────────

/**
 * Downsamples an array to at most maxPoints values.
 * @param {number[]} arr
 * @param {number} maxPoints
 * @returns {number[]}
 */
export function downsample(arr, maxPoints = 600) {
  if (arr.length <= maxPoints) return arr
  const step = Math.max(1, Math.floor(arr.length / maxPoints))
  const out = []
  for (let i = 0; i < arr.length; i += step) out.push(arr[i])
  if (out[out.length - 1] !== arr[arr.length - 1]) out.push(arr[arr.length - 1])
  return out
}

// ─── Full pipeline: files → analysis response ─────────────────────────────────

/**
 * Runs the full offline analysis pipeline on an array of File objects.
 * Returns the same shape as the backend /analyze response (minus ML predictions).
 * @param {File[]} files
 * @returns {Promise<{patients: Object}>}
 */
export async function analyzeFilesOffline(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('No files provided for analysis')
  }

  const parsed = []
  for (const file of files) {
    if (!file || typeof file.text !== 'function') {
      console.warn('Skipping invalid file:', file)
      continue
    }
    try {
      const text = await file.text()
      const { patientId, times, volumes, statuses } = parseDatFile(text)
      if (!patientId || !times.length) {
        console.warn(`[datParser] Skipped file ${file.name}: no valid data`)
        continue
      }
      const type = classifyFilename(file.name)
      if (!type) {
        console.warn(`[datParser] Skipped file ${file.name}: unknown session type (expected CT/TX naming)`)
        continue
      }
      parsed.push({ filename: file.name, type, pid: patientId, times, volumes, statuses })
    } catch (e) {
      console.error(`[datParser] Error parsing file ${file.name}:`, e)
      // Continue with other files
    }
  }

  if (parsed.length === 0) {
    throw new Error('No valid .dat files found in upload')
  }

  // Compute CT baseline V per patient
  const ctPlateausMap = {}
  for (const p of parsed) {
    if (p.type !== 'ct') continue
    const plateaus = segmentHolds(p.times, p.volumes, p.statuses)
    if (!plateaus.length) continue
    if (!ctPlateausMap[p.pid]) ctPlateausMap[p.pid] = []
    ctPlateausMap[p.pid].push(...plateaus)
  }

  const patientV = {}
  for (const [pid, plateaus] of Object.entries(ctPlateausMap)) {
    patientV[pid] = computeBaselineV(plateaus)
  }

  const patients = {}

  for (const p of parsed) {
    const { pid, filename, type, times, volumes, statuses } = p
    const V = patientV[pid] ?? null

    const n = times.length
    const step = Math.max(1, Math.floor(n / 700))
    const idxs = []
    for (let i = 0; i < n; i += step) idxs.push(i)
    if (idxs[idxs.length - 1] !== n - 1) idxs.push(n - 1)

    const tSampled = idxs.map(i => times[i])
    const vSampled = idxs.map(i => volumes[i])
    const sSampled = idxs.map(i => statuses[i])

    const plateaus = segmentHolds(times, volumes, statuses)
    const plateausSorted = [...plateaus].sort((a, b) => a.tStart - b.tStart)

    const sessionBlock = {
      filename,
      plateaus: plateausSorted.map(h => ({
        start_idx: h.startIdx,
        end_idx: h.endIdx,
        t_start: h.tStart,
        t_end: h.tEnd,
        held_volume_mean: h.heldVolume,
        n_samples: h.nSamples,
      })),
      charts: {
        times: tSampled,
        volumes: vSampled,
        balloon_status: sSampled,
      },
    }

    if (!patients[pid]) {
      patients[pid] = {
        medical_id: pid,
        baseline_V: V,
        sessions: { ct: [], tx: [] },
        summary: {
          n_ct_sessions: 0,
          n_tx_sessions: 0,
          n_pairs: 0,
          n_actual_success: 0,
          mean_actual_error: null,
          mean_predicted_error: null,
          unsafe_predicted_operation_rate: null,
        },
      }
    }

    if (type === 'ct') {
      patients[pid].sessions.ct.push(sessionBlock)
      patients[pid].summary.n_ct_sessions++
    } else if (type === 'tx') {
      const pairs = computeOneAheadPairs(plateausSorted, V)
      sessionBlock.pairs_one_ahead = pairs.map(pr => ({
        hold_i_index: pr.holdIIndex,
        hold_next_index: pr.holdNextIndex,
        hold_next_t_start: pr.holdNextTStart,
        hold_next_held_volume_mean: pr.holdNextHeldVolume,
        actual_error_pct: pr.actualErrorPct,
        actual_success: pr.actualSuccess,
        predicted_error_pct: null,
        predicted_success: null,
      }))
      patients[pid].sessions.tx.push(sessionBlock)
      patients[pid].summary.n_tx_sessions++
      patients[pid].summary.n_pairs += pairs.length
      patients[pid].summary.n_actual_success += pairs.filter(r => r.actualSuccess).length
      if (pairs.length) {
        const mean = pairs.reduce((s, r) => s + r.actualErrorPct, 0) / pairs.length
        patients[pid].summary.mean_actual_error = mean
      }
    }
  }

  return { patients }
}
