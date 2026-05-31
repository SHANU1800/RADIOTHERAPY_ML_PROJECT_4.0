import React from 'react'
import 'hammerjs'
import {
  Chart as ChartJS,
  LineElement, PointElement, LinearScale, CategoryScale,
  BarElement, Filler, Tooltip, Legend,
} from 'chart.js'
import ZoomPlugin from 'chartjs-plugin-zoom'
import { useAnalysis } from './context/AnalysisContext'
import Sidebar from './components/Sidebar'
import UploadView from './components/UploadView'
import PatientExplorer from './components/PatientExplorer'
import SessionAnalyzer from './components/SessionAnalyzer'
import FreeBreathingAnalyzer from './components/FreeBreathingAnalyzer'
import ComparativeView from './components/ComparativeView'
import RealtimePrediction from './components/RealtimePrediction'

ChartJS.register(
  LineElement,
  PointElement,
  LinearScale,
  CategoryScale,
  BarElement,
  Filler,
  Tooltip,
  Legend,
  ZoomPlugin,
)

export default function App() {
  const { state, dispatch } = useAnalysis()
  const { currentView } = state
  const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000').replace(/\/+$/, '')
  const apiDocsUrl = `${apiBaseUrl}/docs`

  function navigate(view) {
    dispatch({ type: 'SET_VIEW', payload: view })
  }

  const quickViews = [
    { id: 'session', label: 'Session' },
    { id: 'free-breathing', label: 'Free Breathing' },
    { id: 'comparative', label: 'Comparative' },
  ]

  const viewMap = {
    upload:      <UploadView onNavigate={navigate} />,
    patient:     <PatientExplorer onNavigate={navigate} />,
    session:     <SessionAnalyzer />,
    'free-breathing': <FreeBreathingAnalyzer />,
    comparative: <ComparativeView onNavigate={navigate} />,
    realtime:    <RealtimePrediction />,
  }

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: '#0b1120' }}>
      {/* Sidebar */}
      <Sidebar currentView={currentView} onNavigate={navigate} />

      {/* Main content */}
      <main className="flex-1 overflow-y-auto">
        {/* Top bar */}
        <header className="sticky top-0 z-20 flex items-center justify-between px-6 py-3 border-b border-white/[0.06]"
          style={{ background: 'rgba(11,17,32,0.9)', backdropFilter: 'blur(12px)' }}>
          <div className="flex items-center gap-2 text-sm">
            <span className="text-gray-500">RDT Research Dashboard</span>
            <span className="text-gray-700">/</span>
            <span className="text-gray-200 font-medium capitalize">{currentView.replace('-', ' ')}</span>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden lg:flex items-center gap-1.5">
              {quickViews.map(v => {
                const active = currentView === v.id
                return (
                  <button
                    key={v.id}
                    onClick={() => navigate(v.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] border transition-colors ${active
                      ? 'text-blue-200 bg-blue-600/20 border-blue-500/40'
                      : 'text-gray-400 border-white/10 hover:text-gray-200 hover:bg-white/[0.04]'
                    }`}
                  >
                    {v.label}
                  </button>
                )
              })}
            </div>
            {state.analysis && (
              <div className="flex items-center gap-1.5 text-xs text-gray-500">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {Object.keys(state.analysis.patients ?? {}).length} patient(s) loaded
              </div>
            )}
            <a
              href={apiDocsUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-gray-500 hover:text-blue-300 transition-colors"
            >
              API Docs
            </a>
          </div>
        </header>

        {/* Page content */}
        <div className="p-6 max-w-screen-2xl mx-auto">
          {viewMap[currentView] ?? <div className="text-gray-500">View not found.</div>}
        </div>
      </main>
    </div>
  )
}
