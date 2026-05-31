import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react'

// Height presets
const HEIGHTS = {
  compact:  160,
  normal:   280,
  expanded: 480,
}

function ExpandIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-4 h-4">
      <path strokeLinecap="round" strokeLinejoin="round"
        d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5" />
    </svg>
  )
}
function CollapseIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-4 h-4">
      <path strokeLinecap="round" strokeLinejoin="round"
        d="M9 9L4 4m0 0h4M4 4v4m15-4l-5 5m5-5h-4m4 0v4M9 15l-5 5m5-5H5m4 0v4m10-4l5 5m-5-5h4m-4 0v4" />
    </svg>
  )
}

/**
 * ExpandableChart
 * ─────────────────────────────────────────────────────────────
 * Props:
 *   title         string
 *   ChartComponent  react-chartjs-2 component (Line, Bar, Scatter, ...)
 *   data          chart data object
 *   options       chart options object
 *   defaultHeight 'compact'|'normal'|'expanded' (default 'normal')
 *   enableZoom    bool — enable wheel zoom + pan in modal
 *   chartType     'line'|'bar'|'scatter' etc. (used for reset/zoom handling)
 */
export default function ExpandableChart({
  title,
  ChartComponent,
  data,
  options,
  defaultHeight = 'normal',
  enableZoom = false,
  chartType = 'line',
  className = '',
  headerExtra = null,
  emptyMessage = 'No chart data.',
}) {
  const [heightKey, setHeightKey] = useState(defaultHeight)
  const [modal, setModal]         = useState(false)
  const height = HEIGHTS[heightKey]
  const inlineChartRef = useRef(null)
  const modalChartRef = useRef(null)

  // Cycle heights
  const cycleHeight = useCallback(() => {
    setHeightKey(h => h === 'compact' ? 'normal' : h === 'normal' ? 'expanded' : 'compact')
  }, [])

  const resetZoom = useCallback(() => {
    modalChartRef.current?.resetZoom?.()
    inlineChartRef.current?.resetZoom?.()
  }, [])

  const modalOptions = useMemo(() => {
    if (!options) return options
    if (!enableZoom) return options

    const prevPlugins = options.plugins ?? {}
    const prevZoom = prevPlugins.zoom ?? {}
    return {
      ...options,
      plugins: {
        ...prevPlugins,
        zoom: {
          ...prevZoom,
          limits: prevZoom.limits ?? { x: { minRange: 5 } },
          pan: { enabled: true, mode: 'xy', ...(prevZoom.pan ?? {}) },
          zoom: {
            wheel: { enabled: true, speed: 0.08, ...(prevZoom.zoom?.wheel ?? {}) },
            pinch: { enabled: true, ...(prevZoom.zoom?.pinch ?? {}) },
            drag: { enabled: true, borderColor: 'rgba(96,165,250,0.65)', borderWidth: 1, backgroundColor: 'rgba(96,165,250,0.12)', ...(prevZoom.zoom?.drag ?? {}) },
            mode: 'xy',
            ...(prevZoom.zoom ?? {}),
          },
        },
      },
    }
  }, [enableZoom, options])

  // Close modal on Escape
  useEffect(() => {
    if (!modal) return
    const handler = e => { if (e.key === 'Escape') setModal(false) }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [modal])

  return (
    <>
      <div className={`glass rounded-2xl p-5 ${className}`}>
        {/* Header */}
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-gray-200 text-sm">{title}</h3>
          <div className="flex items-center gap-1.5">
            {headerExtra}
            {enableZoom && (
              <button
                onClick={resetZoom}
                title="Reset zoom"
                className="p-1.5 rounded-lg text-gray-500 hover:text-blue-300 hover:bg-white/5 transition-colors text-xs font-medium"
              >
                Reset
              </button>
            )}
            <button
              onClick={cycleHeight}
              title={`Height: ${heightKey}`}
              className="p-1.5 rounded-lg text-gray-500 hover:text-blue-300 hover:bg-white/5 transition-colors"
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} className="w-4 h-4">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </button>
            <button
              onClick={() => setModal(true)}
              title="Open fullscreen"
              className="p-1.5 rounded-lg text-gray-500 hover:text-blue-300 hover:bg-white/5 transition-colors"
            >
              <ExpandIcon />
            </button>
          </div>
        </div>

        {/* Chart area */}
        <div style={{ height }} className="transition-all duration-300">
          {ChartComponent && data ? (
            <ChartComponent ref={inlineChartRef} type={chartType} data={data} options={options} />
          ) : (
            <div className="flex items-center justify-center h-full text-gray-500 text-sm">{emptyMessage}</div>
          )}
        </div>
      </div>

      {/* Modal overlay */}
      {modal && (
        <div
          className="chart-modal-overlay"
          onClick={e => { if (e.target === e.currentTarget) setModal(false) }}
        >
          <div
            className="chart-modal-container relative glass rounded-3xl p-6 flex flex-col"
          >
            {/* Modal header */}
            <div className="flex items-center justify-between mb-4 flex-shrink-0">
              <h2 className="text-lg font-bold gradient-text">{title}</h2>
              <div className="flex items-center gap-2">
                {enableZoom && (
                  <button
                    onClick={resetZoom}
                    className="px-3 py-1.5 text-xs font-medium rounded-xl bg-blue-600/20 text-blue-300 border border-blue-500/30 hover:bg-blue-600/30 transition-colors"
                  >
                    Reset Zoom
                  </button>
                )}
                <button
                  onClick={() => setModal(false)}
                  className="p-2 rounded-xl text-gray-400 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <CollapseIcon />
                </button>
              </div>
            </div>
            {enableZoom && (
              <p className="text-xs text-gray-500 mb-3 flex-shrink-0">
                Scroll wheel to zoom · Click &amp; drag to pan · Right-click drag to zoom region
              </p>
            )}
            {/* Chart fills remaining space */}
            <div className="flex-1 min-h-0">
              {ChartComponent && data ? (
                <ChartComponent ref={modalChartRef} type={chartType} data={data} options={modalOptions} />
              ) : (
                <div className="flex items-center justify-center h-full text-gray-500 text-sm">{emptyMessage}</div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
