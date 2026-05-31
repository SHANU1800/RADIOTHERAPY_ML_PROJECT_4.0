import React from 'react'

/**
 * Reusable glassmorphism stat card.
 * Props: icon (ReactNode), label (string), value (string|number), sub (string), trend ('up'|'down'|null), color ('blue'|'green'|'red'|'amber'|'violet')
 */
export default function StatCard({ icon, label, value, sub, trend, color = 'blue' }) {
  const colorMap = {
    blue:   { bg: 'from-blue-900/25 to-blue-950/10',   icon: 'text-blue-400',   border: 'border-blue-800/30' },
    green:  { bg: 'from-emerald-900/25 to-emerald-950/10', icon: 'text-emerald-400', border: 'border-emerald-800/30' },
    red:    { bg: 'from-red-900/25 to-red-950/10',     icon: 'text-red-400',    border: 'border-red-800/30' },
    amber:  { bg: 'from-amber-900/25 to-amber-950/10', icon: 'text-amber-400',  border: 'border-amber-800/30' },
    violet: { bg: 'from-violet-900/25 to-violet-950/10', icon: 'text-violet-400', border: 'border-violet-800/30' },
    indigo: { bg: 'from-indigo-900/25 to-indigo-950/10', icon: 'text-indigo-400', border: 'border-indigo-800/30' },
    cyan:   { bg: 'from-cyan-900/25 to-cyan-950/10',   icon: 'text-cyan-400',   border: 'border-cyan-800/30' },
  }
  const c = colorMap[color] ?? colorMap.blue

  return (
    <div className={`rounded-2xl border ${c.border} bg-gradient-to-br ${c.bg} p-4 flex items-start gap-4 backdrop-blur-sm`}>
      {icon && (
        <div className={`flex-shrink-0 w-10 h-10 rounded-xl bg-white/[0.05] flex items-center justify-center ${c.icon}`}>
          {icon}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="text-xs text-gray-400 font-medium uppercase tracking-wide truncate">{label}</div>
        <div className="text-xl font-bold text-white mt-0.5 leading-tight">
          {value ?? '—'}
        </div>
        {(sub || trend) && (
          <div className="flex items-center gap-1.5 mt-1">
            {trend === 'up' && (
              <svg viewBox="0 0 24 24" className="w-3 h-3 text-emerald-400" fill="none" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 19.5l15-15m0 0H8.25m11.25 0v11.25" />
              </svg>
            )}
            {trend === 'down' && (
              <svg viewBox="0 0 24 24" className="w-3 h-3 text-red-400" fill="none" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 4.5l-15 15m0 0h11.25m-11.25 0V8.25" />
              </svg>
            )}
            {sub && <span className="text-xs text-gray-500">{sub}</span>}
          </div>
        )}
      </div>
    </div>
  )
}
