import { PRIMARY_SLOT, SECONDARY_SLOT } from '../../../shared/occurrenceKey.js'

export function readScheduleSlot(value = PRIMARY_SLOT) {
  if (value === PRIMARY_SLOT || value === String(PRIMARY_SLOT)) return PRIMARY_SLOT
  if (value === SECONDARY_SLOT || value === String(SECONDARY_SLOT)) return SECONDARY_SLOT
  throw Object.assign(new Error('上课时段无效'), { status: 400 })
}
