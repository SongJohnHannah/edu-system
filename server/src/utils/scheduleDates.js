export const iso = value => value instanceof Date
  ? `${String(value.getFullYear()).padStart(4, '0')}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
  : String(value).slice(0, 10)

export const sqlDateTime = value => value instanceof Date
  ? `${iso(value)} ${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}:${String(value.getSeconds()).padStart(2, '0')}`
  : String(value).replace('T', ' ').slice(0, 19)

export const day = value => new Date(`${iso(value)}T12:00:00`)

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = day(value)
  return Number.isFinite(parsed.getTime()) && iso(parsed) === value
}

export function addDays(value, count) {
  const d = day(value)
  d.setDate(d.getDate() + count)
  return iso(d)
}

export function weekStartOf(value) {
  const d = day(value)
  d.setDate(d.getDate() - d.getDay())
  return iso(d)
}

export const weekdayOn = (weekStart, weekday) => addDays(weekStart, weekday === 7 ? 0 : weekday)
