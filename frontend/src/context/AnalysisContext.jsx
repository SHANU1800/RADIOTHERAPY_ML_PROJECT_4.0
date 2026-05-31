import React, { createContext, useContext, useReducer, useMemo } from 'react'

// ─── State shape ──────────────────────────────────────────────────────────────

const initialState = {
  analysis: null,           // raw backend/offline analysis response
  busy: false,
  error: null,
  currentView: 'upload',    // 'upload' | 'patient' | 'session' | 'comparative' | 'realtime'
  selectedPatientId: null,
  selectedSessionType: 'ct', // 'ct' | 'tx'
  selectedSessionIndex: 0,
  safetyThresholdPct: 5,    // global safety threshold %, default 5
  customBaselineByPatient: {}, // { [patientId]: number }
}

// ─── Reducer ──────────────────────────────────────────────────────────────────

function reducer(state, action) {
  // Guard against invalid actions
  if (!action || typeof action.type !== 'string') {
    console.error('[AnalysisContext] Invalid action:', action)
    return state
  }

  switch (action.type) {
    case 'SET_BUSY':
      return { ...state, busy: action.payload === true, error: null }
    case 'SET_ERROR':
      return { ...state, busy: false, error: action.payload || 'Unknown error' }
    case 'SET_ANALYSIS': {
      const analysisData = action.payload
      if (!analysisData || typeof analysisData !== 'object') {
        return { ...state, error: 'Invalid analysis data received', busy: false }
      }
      const patients = analysisData.patients ?? {}
      const firstPid = Object.keys(patients)[0] ?? null
      return {
        ...state,
        analysis: analysisData,
        busy: false,
        error: null,
        customBaselineByPatient: {},
        selectedPatientId: firstPid,
        selectedSessionType: 'ct',
        selectedSessionIndex: 0,
        // After analysis loads, default to patient view so results are visible.
        currentView: firstPid ? 'patient' : 'upload',
      }
    }
    case 'SELECT_PATIENT':
      return {
        ...state,
        selectedPatientId: action.payload,
        selectedSessionType: 'ct',
        selectedSessionIndex: 0,
      }
    case 'SELECT_SESSION_TYPE':
      return { ...state, selectedSessionType: action.payload, selectedSessionIndex: 0 }
    case 'SELECT_SESSION_INDEX':
      return { ...state, selectedSessionIndex: action.payload }
    case 'SET_VIEW':
      return { ...state, currentView: action.payload }
    case 'SET_THRESHOLD': {
      const t = Number(action.payload)
      if (!isFinite(t) || t <= 0 || t > 50) return state
      return { ...state, safetyThresholdPct: t }
    }
    case 'SET_CUSTOM_BASELINE': {
      const pid = action.payload?.patientId
      const v = Number(action.payload?.value)
      if (!pid || !isFinite(v) || v <= 0) return state
      return {
        ...state,
        customBaselineByPatient: {
          ...(state.customBaselineByPatient ?? {}),
          [pid]: v,
        },
      }
    }
    case 'CLEAR_CUSTOM_BASELINE': {
      const pid = action.payload
      if (!pid || !(state.customBaselineByPatient?.[pid] !== undefined)) return state
      const next = { ...(state.customBaselineByPatient ?? {}) }
      delete next[pid]
      return {
        ...state,
        customBaselineByPatient: next,
      }
    }
    case 'RESET':
      return initialState
    default:
      console.warn('[AnalysisContext] Unknown action type:', action.type)
      return state
  }
}

// ─── Context ──────────────────────────────────────────────────────────────────

const AnalysisContext = createContext(null)

export function AnalysisProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, initialState)

  const derived = useMemo(() => {
    const { analysis, selectedPatientId, selectedSessionType, selectedSessionIndex, safetyThresholdPct } = state
    if (!analysis) {
      return { patients: [], selectedPatient: null, sessions: [], selectedSession: null, crossPatientStats: [] }
    }

    const patients = Object.keys(analysis.patients ?? {})
    const selectedPatient = selectedPatientId ? analysis.patients[selectedPatientId] : null
    const sessions = selectedPatient?.sessions?.[selectedSessionType] ?? []
    const selectedSession = sessions.length
      ? sessions[Math.min(selectedSessionIndex, sessions.length - 1)]
      : null

    // Cross-patient stats for comparative view
    const crossPatientStats = patients.map(pid => {
      const p = analysis.patients[pid]
      const allPairs = (p.sessions?.tx ?? []).flatMap(s => s.pairs_one_ahead ?? [])
      const actualErrors = allPairs.map(pr => pr.actual_error_pct).filter(v => isFinite(v))
      const predErrors = allPairs.map(pr => pr.predicted_error_pct).filter(v => v !== null && isFinite(v))
      // Recompute success with current threshold (actual_success from backend may use 5%, but re-derive here for UI)
      const nSuccess = allPairs.filter(pr => {
        const e = pr.actual_error_pct
        return isFinite(e) ? e <= safetyThresholdPct : pr.actual_success
      }).length
      const successRate = allPairs.length ? (nSuccess / allPairs.length) * 100 : null
      const meanErr = actualErrors.length ? actualErrors.reduce((a, b) => a + b, 0) / actualErrors.length : null
      const meanPredErr = predErrors.length ? predErrors.reduce((a, b) => a + b, 0) / predErrors.length : null
      const totalPlateausCT = (p.sessions?.ct ?? []).flatMap(s => s.plateaus ?? []).length
      const totalPlateausTX = (p.sessions?.tx ?? []).flatMap(s => s.plateaus ?? []).length
      return {
        pid,
        baselineV: p.baseline_V,
        nCtSessions: p.summary?.n_ct_sessions ?? 0,
        nTxSessions: p.summary?.n_tx_sessions ?? 0,
        nPairs: p.summary?.n_pairs ?? 0,
        nActualSuccess: p.summary?.n_actual_success ?? 0,
        successRate,
        meanActualError: meanErr,
        meanPredictedError: meanPredErr,
        totalPlateausCT,
        totalPlateausTX,
      }
    })

    return { patients, selectedPatient, sessions, selectedSession, crossPatientStats }
  }, [state])

  return (
    <AnalysisContext.Provider value={{ state, dispatch, derived }}>
      {children}
    </AnalysisContext.Provider>
  )
}

export function useAnalysis() {
  const ctx = useContext(AnalysisContext)
  if (!ctx) throw new Error('useAnalysis must be used inside AnalysisProvider')
  return ctx
}
