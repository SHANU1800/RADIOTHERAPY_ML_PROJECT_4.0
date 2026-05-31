import React, { useState } from 'react'
import { exportToCSV } from '../utils/csvExport'

/**
 * CSV export button.
 * Props: headers (string[]), rows (any[][]), filename (string), label (string)
 */
export default function ExportButton({ headers, rows, filename = 'export.csv', label = 'Export CSV', disabled = false }) {
  const [done, setDone] = useState(false)

  function handleClick() {
    if (!rows?.length) return
    exportToCSV(headers, rows, filename)
    setDone(true)
    setTimeout(() => setDone(false), 2000)
  }

  return (
    <button
      id={`export-btn-${filename}`}
      onClick={handleClick}
      disabled={disabled || !rows?.length}
      className={`
        inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all duration-200
        ${done
          ? 'bg-emerald-700/30 text-emerald-300 border border-emerald-600/40'
          : 'bg-blue-900/30 hover:bg-blue-800/40 text-blue-300 border border-blue-700/40 hover:border-blue-500/60'
        }
        disabled:opacity-40 disabled:cursor-not-allowed
      `}
    >
      {done ? (
        <>
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" />
          </svg>
          Exported!
        </>
      ) : (
        <>
          <svg viewBox="0 0 24 24" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" />
          </svg>
          {label}
        </>
      )}
    </button>
  )
}
