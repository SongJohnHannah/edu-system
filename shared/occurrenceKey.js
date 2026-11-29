export const PRIMARY_SLOT = 1
export const SECONDARY_SLOT = 2

export function occurrenceKey(courseId, originalDate, scheduleSlot = PRIMARY_SLOT) {
  const key = `${courseId}:${originalDate}`
  return scheduleSlot === SECONDARY_SLOT ? `${key}:${scheduleSlot}` : key
}
