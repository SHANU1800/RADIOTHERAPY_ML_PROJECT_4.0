/**
 * CSV export utility.
 */

/**
 * Export data to a downloadable CSV file.
 * @param {string[]} headers — column names
 * @param {(string|number|boolean|null)[]} rows — array of arrays
 * @param {string} filename — e.g. "plateau_data.csv"
 */
export function exportToCSV(headers, rows, filename = 'export.csv') {
  const escape = (val) => {
    if (val === null || val === undefined) return ''
    const str = String(val)
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`
    }
    return str
  }

  const lines = [
    headers.map(escape).join(','),
    ...rows.map(row => row.map(escape).join(',')),
  ]

  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
