import { parseScheduleSlot, PRIMARY_SLOT } from '../../../shared/occurrenceKey.js'

export function readScheduleSlot(value = PRIMARY_SLOT) {
  const slot = parseScheduleSlot(value)
  if (slot !== null) return slot
  throw Object.assign(new Error('上课时段无效'), { status: 400 })
}
