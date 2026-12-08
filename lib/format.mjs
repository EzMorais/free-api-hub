export function bytes(value) {
  let n = Number(value) || 0
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${Number(n.toFixed(1))} ${units[i]}`
}

export function date(value) {
  if (!value) return '—'
  const parsed = new Date(value)
  return Number.isNaN(parsed.valueOf()) ? String(value) : parsed.toLocaleString()
}

export function table(rows, columns) {
  const widths = columns.map((column) => Math.max(column.label.length, ...rows.map((row) => String(row[column.key] ?? '—').length)))
  const line = (values) => values.map((value, i) => String(value ?? '—').padEnd(widths[i])).join('  ').trimEnd()
  return [line(columns.map((column) => column.label)), line(widths.map((width) => '-'.repeat(width))), ...rows.map((row) => line(columns.map((column) => row[column.key] ?? '—')))].join('\n')
}

export function toCsv(rows, columns) {
  const quote = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`
  return [columns.map((column) => quote(column.label)).join(','), ...rows.map((row) => columns.map((column) => quote(row[column.key])).join(','))].join('\r\n')
}

export function toMarkdown(rows, columns) {
  const cell = (value) => String(value ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ')
  return [
    `| ${columns.map((column) => column.label).join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${columns.map((column) => cell(row[column.key])).join(' | ')} |`)
  ].join('\n')
}
