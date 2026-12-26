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

// 同一课次可有多条点名记录。旧记录没有原上课日期时沿用实际日期。
export function attendanceOccurrenceKey({ courseId, date, originalDate, scheduleSlot, teacherSessionId }) {
  const key = `${date}:${occurrenceKey(courseId, originalDate || date, scheduleSlot)}`
  return teacherSessionId ? `${key}:teacher:${teacherSessionId}` : key
}
