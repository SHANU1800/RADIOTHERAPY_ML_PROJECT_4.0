import React, { useRef, useState } from 'react'
import axios from 'axios'
import { useAnalysis } from '../context/AnalysisContext'
import { analyzeFilesOffline } from '../utils/datParser'
import StatCard from './StatCard'
import AnalysisDefinitions from './AnalysisDefinitions'

function safeNum(n) {
  if (n === null || n === undefined) return null
  const x = Number(n)
  return Number.isFinite(x) ? x : null
}

function fmt(n, decimals = 2) {
  const v = safeNum(n)
  if (v === null) return '—'
  return v.toFixed(decimals)
}

/** Classify a filename as CT, TX, or unknown based on common naming patterns */
function classifyFile(name) {
  const lower = name.toLowerCase()
  const isCt = lower.includes('_ct')
  const isTx = lower.includes('_tx') || lower.includes('treat')
  if (isCt && isTx) return 'BOTH'
  if (isCt) return 'CT'
  if (isTx) return 'TX'
  return 'UNKNOWN'
}

export default function UploadView({ onNavigate }) {
  const { state, dispatch, derived } = useAnalysis()
  const { busy, error, analysis, safetyThresholdPct } = state
  const { patients, crossPatientStats } = derived

  const inputRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const [backendMode, setBackendMode] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [pendingFiles, setPendingFiles] = useState([]) // preview before analysis

  async function handleFiles(files) {
    if (!files.length) return
    setPendingFiles(files.map(f => ({ name: f.name, size: f.size, type: classifyFile(f.name) })))
    dispatch({ type: 'SET_BUSY', payload: true })

    let backendError = null
    try {
      const form = new FormData()
      for (const f of files) form.append('files', f)
      const res = await axios.post('http://localhost:8000/analyze', form, { timeout: 60000 })
      if (!res.data) throw new Error('Backend returned empty response')
      dispatch({ type: 'SET_ANALYSIS', payload: res.data })
      setBackendMode(true)
      const patientCount = Object.keys(res.data?.patients ?? {}).length
      if (patientCount > 0) onNavigate('patient')
      return
    } catch (backendErr) {
      backendError = backendErr?.message ?? 'Unknown backend error'
      console.warn('[UploadView] Backend /analyze failed; falling back to offline parsing.', backendErr)
    }

    try {
      const result = await analyzeFilesOffline(Array.from(files))
      if (!result || !result.patients) throw new Error('Offline analysis returned invalid result')
      dispatch({ type: 'SET_ANALYSIS', payload: result })
      setBackendMode(false)
      const patientCount = Object.keys(result?.patients ?? {}).length
      if (patientCount > 0) onNavigate('patient')
    } catch (offlineErr) {
      const offlineMsg = offlineErr?.message ?? 'Unknown offline error'
      dispatch({
        type: 'SET_ERROR',
        payload: `Analysis failed. Backend: ${backendError}. Offline: ${offlineMsg}.`,
      })
    }
  }

  function onDrop(e) {
    e.preventDefault()
    setDragging(false)
    const files = Array.from(e.dataTransfer.files).filter(f => f.name.toLowerCase().endsWith('.dat'))
    handleFiles(files)
  }

  function onInputChange(e) {
    const files = Array.from(e.target.files ?? [])
    handleFiles(files)
    e.target.value = ''
  }

  const allSessions = analysis
    ? Object.entries(analysis.patients).flatMap(([pid, p]) =>
        [...(p.sessions?.ct ?? []).map((s, idx) => ({ pid, type: 'CT', sessionIdx: idx, ...s })),
         ...(p.sessions?.tx ?? []).map((s, idx) => ({ pid, type: 'TX', sessionIdx: idx, ...s }))]
      )
    : []

  function openSession(s) {
    dispatch({ type: 'SELECT_PATIENT', payload: s.pid })
    dispatch({ type: 'SELECT_SESSION_TYPE', payload: s.type.toLowerCase() })
    dispatch({ type: 'SELECT_SESSION_INDEX', payload: s.sessionIdx })
    onNavigate('session')
  }

  // Compute validation warnings per patient
  const patientWarnings = analysis
    ? Object.entries(analysis.patients).flatMap(([pid, p]) => {
        const warns = []
        if (!p.baseline_V || !isFinite(p.baseline_V)) {
          warns.push({ pid, level: 'error', msg: `Patient ${pid}: No CT baseline V — upload a "_ct.dat" file for this patient to enable deviation analysis.` })
        }
        const txPairs = (p.sessions?.tx ?? []).reduce((a, s) => a + (s.pairs_one_ahead?.length ?? 0), 0)
        if (txPairs === 0 && (p.sessions?.tx ?? []).length > 0) {
          warns.push({ pid, level: 'warn', msg: `Patient ${pid}: TX files found but 0 one-ahead pairs generated — TX session may have fewer than 2 breath-hold plateaus.` })
        }
        if ((p.sessions?.tx ?? []).length === 0) {
          warns.push({ pid, level: 'info', msg: `Patient ${pid}: No TX sessions detected — upload "_tx*.dat" files for treatment-day analysis.` })
        }
        return warns
      })
    : []

  // Count file type issues from pending files
  const unknownFiles = pendingFiles.filter(f => f.type === 'UNKNOWN')
  const bothFiles = pendingFiles.filter(f => f.type === 'BOTH')

  // Quick open first CT/TX helpers
  function openFirstOfType(type) {
    const s = allSessions.find(x => x.type === type)
    if (s) openSession(s)
  }

  return (
    <div className="flex flex-col gap-6 page-enter">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold gradient-text">Upload & Overview</h2>
          <p className="text-sm text-gray-400 mt-1">
            Upload one or more <code className="text-blue-400">.dat</code> breathing trace files.
            Analysis runs via backend API (with ML predictions) or falls back to client-side offline parsing.
          </p>
        </div>
        <button
          onClick={() => setShowHelp(h => !h)}
          className="flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-200 border border-blue-800/40 rounded-xl px-3 py-1.5 transition-colors"
        >
          <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
            <circle cx="12" cy="12" r="10" />
            <path strokeLinecap="round" d="M12 8h.01M12 12v4" />
          </svg>
          What files do I need?
        </button>
      </div>

      {/* Help card */}
      {showHelp && (
        <div className="glass rounded-2xl p-5 border border-blue-800/40 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-blue-300 text-sm">File Naming & Format Guide</h3>
            <button onClick={() => setShowHelp(false)} className="text-gray-500 hover:text-gray-300 text-xs">✕ Close</button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-gray-300">
            <div className="space-y-2">
              <div className="font-semibold text-emerald-400">CT Baseline files (required first)</div>
              <ul className="space-y-1 text-gray-400 list-disc list-inside">
                <li>Filename must contain <code className="text-blue-300">_ct</code> (e.g. <code className="text-blue-300">patient1_ct.dat</code>)</li>
                <li>Used to compute Baseline V for the patient</li>
                <li>Must have at least 1 breath-hold plateau (Balloon Valve Status = 4)</li>
                <li>Patient Medical ID comes from the file header</li>
              </ul>
            </div>
            <div className="space-y-2">
              <div className="font-semibold text-amber-400">TX Treatment files (for prediction analysis)</div>
              <ul className="space-y-1 text-gray-400 list-disc list-inside">
                <li>Filename must contain <code className="text-amber-300">_tx</code> or <code className="text-amber-300">treat</code></li>
                <li>Used to generate one-ahead pairs (hold i → hold i+1)</li>
                <li>Must have at least 2 breath-hold plateaus to produce any pairs</li>
                <li>Patient Medical ID must match a loaded CT file's ID</li>
              </ul>
            </div>
            <div className="space-y-2 md:col-span-2">
              <div className="font-semibold text-purple-400">Upload mode</div>
              <div className="text-gray-400">
                <span className="text-emerald-300 font-mono">Backend API mode</span> — connects to <code>localhost:8000/analyze</code>. Enables ML model predictions alongside static analysis. Requires backend to be running.<br />
                <span className="text-blue-300 font-mono mt-1 block">Offline mode</span> — runs entirely in the browser. Provides plateau detection, gap analysis, and deviation computation but no ML predictions.
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Drop Zone */}
      <div
        id="upload-dropzone"
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={e => { if (e.key === 'Enter') inputRef.current?.click() }}
        onDragOver={e => { e.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`
          relative rounded-2xl border-2 border-dashed transition-all duration-300 cursor-pointer
          flex flex-col items-center justify-center gap-4 py-14 px-6 text-center select-none
          ${dragging
            ? 'border-blue-400 bg-blue-900/20 scale-[1.01]'
            : 'border-gray-700 bg-white/[0.02] hover:border-blue-600/60 hover:bg-blue-950/10'
          }
          ${busy ? 'pointer-events-none opacity-50' : ''}
        `}
      >
        <input
          ref={inputRef}
          id="upload-input"
          type="file"
          accept=".dat"
          multiple
          className="hidden"
          onChange={onInputChange}
          disabled={busy}
        />
        <div className={`w-16 h-16 rounded-2xl flex items-center justify-center transition-colors duration-300 ${dragging ? 'bg-blue-600/30' : 'bg-white/[0.05]'}`}>
          {busy ? (
            <svg className="w-8 h-8 text-blue-400 animate-spin" viewBox="0 0 24 24" fill="none">
              <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" strokeDasharray="60" strokeDashoffset="30" strokeLinecap="round"/>
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} className={`w-8 h-8 ${dragging ? 'text-blue-300' : 'text-gray-500'}`}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5m-13.5-9L12 3m0 0l4.5 4.5M12 3v13.5" />
            </svg>
          )}
        </div>
        <div>
          <p className="font-semibold text-gray-200">
            {busy ? 'Analysing files…' : dragging ? 'Drop files here' : 'Drag & drop .dat files'}
          </p>
          {!busy && (
            <p className="text-sm text-gray-500 mt-1">or <span className="text-blue-400 underline underline-offset-2">browse to select</span></p>
          )}
        </div>
        {!busy && (
          <div className="flex flex-wrap gap-2 justify-center">
            {['patient_ct.dat', 'patient_tx1.dat', 'patient_tx2.dat'].map(tag => (
              <span key={tag} className="badge-info">{tag}</span>
            ))}
          </div>
        )}
      </div>

      {/* File classification warnings (pre-analysis preview) */}
      {!busy && !analysis && pendingFiles.length > 0 && (unknownFiles.length > 0 || bothFiles.length > 0) && (
        <div className="space-y-2">
          {unknownFiles.map(f => (
            <div key={f.name} className="flex items-start gap-2 rounded-xl border border-yellow-700/50 bg-yellow-950/20 px-4 py-3 text-xs text-yellow-300">
              <svg className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
              <span><code className="text-yellow-200">{f.name}</code> — filename has no <code>_ct</code> or <code>_tx</code> pattern. It will be analyzed but may not be classified as CT or TX correctly.</span>
            </div>
          ))}
          {bothFiles.map(f => (
            <div key={f.name} className="flex items-start gap-2 rounded-xl border border-orange-700/50 bg-orange-950/20 px-4 py-3 text-xs text-orange-300">
              <svg className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><circle cx="12" cy="12" r="10" /><path strokeLinecap="round" d="M12 8h.01M12 12v4" /></svg>
              <span><code className="text-orange-200">{f.name}</code> — filename matches both CT and TX patterns. Backend will decide classification.</span>
            </div>
          ))}
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="rounded-xl border border-red-800/50 bg-red-950/20 px-4 py-3 text-sm text-red-300 flex items-start gap-2">
          <svg viewBox="0 0 24 24" className="w-4 h-4 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
          <div>
            <div className="font-semibold mb-0.5">Analysis failed</div>
            <div className="text-xs text-red-400">{error}</div>
            <div className="text-xs text-gray-400 mt-1">Check that the backend is running (<code>localhost:8000</code>) and that your files have valid Medical ID headers.</div>
          </div>
        </div>
      )}

      {/* Results */}
      {analysis && (
        <>
          {/* Mode badge + quick navigation */}
          <div className="flex items-center gap-3 flex-wrap">
            <span className={backendMode ? 'badge-success' : 'badge-info'}>
              {backendMode ? '⚡ Backend API (ML predictions enabled)' : '🖥️ Offline mode (client-side parsing)'}
            </span>
            <span className="text-xs text-gray-500">{patients.length} patient(s) loaded</span>
            {allSessions.some(s => s.type === 'CT') && (
              <button
                onClick={() => openFirstOfType('CT')}
                className="text-xs px-3 py-1 rounded-xl border border-blue-700/40 text-blue-300 hover:bg-blue-900/30 transition-colors"
              >
                Open first CT →
              </button>
            )}
            {allSessions.some(s => s.type === 'TX') && (
              <button
                onClick={() => openFirstOfType('TX')}
                className="text-xs px-3 py-1 rounded-xl border border-amber-700/40 text-amber-300 hover:bg-amber-900/30 transition-colors"
              >
                Open first TX →
              </button>
            )}
          </div>

          {/* Analysis Definitions callout */}
          <AnalysisDefinitions compact />

          {/* Per-patient validation warnings */}
          {patientWarnings.length > 0 && (
            <div className="space-y-1.5">
              {patientWarnings.map((w, i) => {
                const colors = {
                  error: 'border-red-700/50 bg-red-950/20 text-red-300',
                  warn: 'border-yellow-700/50 bg-yellow-950/20 text-yellow-300',
                  info: 'border-blue-700/50 bg-blue-950/20 text-blue-300',
                }
                return (
                  <div key={i} className={`rounded-xl border px-4 py-2.5 text-xs flex items-start gap-2 ${colors[w.level]}`}>
                    <svg className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                    </svg>
                    {w.msg}
                  </div>
                )
              })}
            </div>
          )}

          {/* Key stats */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <StatCard
              color="blue"
              label="Patients"
              value={patients.length}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.501 20.118a7.5 7.5 0 0114.998 0"/></svg>}
            />
            <StatCard
              color="violet"
              label="Total Files"
              value={allSessions.length}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"/></svg>}
            />
            <StatCard
              color="green"
              label="One-Ahead Pairs"
              value={crossPatientStats.reduce((s, p) => s + p.nPairs, 0)}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5"/></svg>}
            />
            <StatCard
              color="amber"
              label={`Success ≤${safetyThresholdPct}%`}
              value={(() => {
                const total = crossPatientStats.reduce((s, p) => s + p.nPairs, 0)
                const succ = crossPatientStats.reduce((s, p) => s + p.nActualSuccess, 0)
                return total ? `${((succ / total) * 100).toFixed(1)}%` : '—'
              })()}
              icon={<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="w-5 h-5"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75L11.25 15 15 9.75M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>}
            />
          </div>

          {/* Patient Cards */}
          <div>
            <h3 className="font-semibold text-gray-300 mb-3 text-sm uppercase tracking-wide">Patient Summary</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {crossPatientStats.map(p => {
                const hasBaseline = p.baselineV !== null && isFinite(p.baselineV)
                const isUsable = hasBaseline && p.nPairs > 0
                return (
                  <button
                    key={p.pid}
                    id={`patient-card-${p.pid}`}
                    onClick={() => {
                      dispatch({ type: 'SELECT_PATIENT', payload: p.pid })
                      onNavigate('patient')
                    }}
                    className={`glass glass-hover rounded-2xl p-4 text-left transition-all duration-200 group relative ${!hasBaseline ? 'border border-red-800/30' : ''}`}
                  >
                    {/* Usability badge */}
                    <span className={`absolute top-3 right-3 text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${isUsable ? 'bg-emerald-900/60 text-emerald-400 border border-emerald-700/40' : 'bg-yellow-900/60 text-yellow-400 border border-yellow-700/40'}`}>
                      {isUsable ? '✓ Usable' : 'Incomplete'}
                    </span>
                    <div>
                      <div className="font-semibold text-white">Medical ID: {p.pid}</div>
                      <div className="text-xs text-gray-400 mt-0.5">
                        {p.nCtSessions} CT · {p.nTxSessions} TX sessions
                      </div>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-y-1.5 text-xs">
                      <span className="text-gray-500">Baseline V</span>
                      <span className={`font-medium ${hasBaseline ? 'text-gray-200' : 'text-red-400'}`}>
                        {hasBaseline ? `${fmt(p.baselineV, 4)} L` : 'Missing CT'}
                      </span>
                      <span className="text-gray-500">Band ±{safetyThresholdPct}%</span>
                      <span className="text-gray-200 font-medium">
                        {hasBaseline
                          ? `${fmt(p.baselineV * (1 - safetyThresholdPct / 100), 3)} – ${fmt(p.baselineV * (1 + safetyThresholdPct / 100), 3)} L`
                          : '—'}
                      </span>
                      <span className="text-gray-500">One-ahead pairs</span>
                      <span className="text-gray-200 font-medium">{p.nPairs}</span>
                      <span className="text-gray-500">Success rate</span>
                      <span className={`font-semibold ${p.successRate !== null ? (p.successRate >= 50 ? 'text-emerald-400' : 'text-amber-400') : 'text-gray-400'}`}>
                        {p.successRate !== null ? `${p.successRate.toFixed(1)}%` : '—'}
                      </span>
                      <span className="text-gray-500">Mean error</span>
                      <span className="text-gray-200 font-medium">{fmt(p.meanActualError, 2)}%</span>
                      {p.meanPredictedError !== null && (
                        <>
                          <span className="text-gray-500">Mean pred. error</span>
                          <span className="text-blue-300 font-medium">{fmt(p.meanPredictedError, 2)}%</span>
                        </>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          {/* File list */}
          <div>
            <h3 className="font-semibold text-gray-300 mb-1 text-sm uppercase tracking-wide">Uploaded Files</h3>
            <p className="text-xs text-gray-500 mb-3">Click any row to open that file's full analysis. Rows flagged <span className="text-yellow-400">UNKNOWN</span> may not be classified correctly.</p>
            <div className="glass rounded-2xl overflow-hidden">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Filename</th>
                    <th>Patient ID</th>
                    <th>Type</th>
                    <th>Plateaus</th>
                    <th>Pairs</th>
                    <th>Band</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {allSessions.map((s, idx) => {
                    const fileType = classifyFile(s.filename)
                    return (
                      <tr
                        key={`${s.filename}-${idx}`}
                        onClick={() => openSession(s)}
                        className="cursor-pointer hover:bg-blue-900/20 transition-colors"
                      >
                        <td className="font-mono text-xs text-blue-300">{s.filename}</td>
                        <td className="text-gray-300">{s.pid}</td>
                        <td>
                          <span className={s.type === 'CT' ? 'badge-info' : 'badge-warn'}>{s.type}</span>
                          {fileType === 'UNKNOWN' && <span className="ml-1 text-[9px] text-yellow-400 font-bold">UNKNOWN</span>}
                          {fileType === 'BOTH' && <span className="ml-1 text-[9px] text-orange-400 font-bold">AMBIGUOUS</span>}
                        </td>
                        <td className="text-gray-300">{s.plateaus?.length ?? 0}</td>
                        <td className="text-gray-300">{s.type === 'TX' ? (s.pairs_one_ahead?.length ?? 0) : '—'}</td>
                        <td className="text-gray-400 text-xs">
                          {s.type === 'CT' && analysis.patients[s.pid]?.baseline_V
                            ? `${fmt(analysis.patients[s.pid].baseline_V * 0.95, 3)}–${fmt(analysis.patients[s.pid].baseline_V * 1.05, 3)} L`
                            : '—'}
                        </td>
                        <td>
                          <span className="text-xs text-blue-400 hover:text-blue-200 flex items-center gap-1">
                            Analyse
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-3 h-3">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
                            </svg>
                          </span>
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

      {/* Empty state */}
      {!analysis && !busy && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2">
          {[
            { title: 'Patient-wise', body: 'Grouped by Medical ID from the .dat header — no mixing across patients. Each patient gets their own Baseline V computed from CT files only.' },
            { title: 'CT Baseline V', body: 'V = mean held volume across all CT breath-hold plateaus (Balloon Valve Status = 4). Used to define the acceptance band ±5%.' },
            { title: 'Operate Rule', body: 'Hold accepted when |H – V| / |V| ≤ 5%. You can adjust the threshold in Analysis Definitions (UI-only, does not retrain the model).' },
          ].map(card => (
            <div key={card.title} className="glass rounded-2xl p-5">
              <div className="font-semibold text-white">{card.title}</div>
              <div className="text-sm text-gray-400 mt-2">{card.body}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
