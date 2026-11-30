export const PRIMARY_SLOT = 1
export const MAX_SCHEDULE_SLOT = 4294967295

export function parseScheduleSlot(value) {
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) value = Number(value)
  return Number.isInteger(value) && value >= PRIMARY_SLOT && value <= MAX_SCHEDULE_SLOT ? value : null
}

export function occurrenceKey(courseId, originalDate, scheduleSlot = PRIMARY_SLOT) {
  const key = `${courseId}:${originalDate}`
  return scheduleSlot > PRIMARY_SLOT ? `${key}:${scheduleSlot}` : key
}
