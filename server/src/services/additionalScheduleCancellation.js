import { iso, sqlDateTime } from '../utils/scheduleDates.js'
import { ensureCourseCanChange, listOccurrences } from './scheduleService.js'

const conflict = message => Object.assign(new Error(message), { status: 409 })

export async function assertAdditionalScheduleCanCancel(conn, courseId, scheduleSlot, now) {
  const today = iso(now)
  const cutoff = sqlDateTime(now)
  await ensureCourseCanChange(conn, courseId, today, scheduleSlot, now)
  const [attendance] = await conn.execute(`SELECT id FROM attendance WHERE course_id = ? AND additional_schedule_id = ?
    AND voided_at IS NULL AND (date > ? OR (date = ? AND start_time_snapshot > ?)) LIMIT 1`,
  [courseId, scheduleSlot, today, today, cutoff.slice(11, 16)])
  if (attendance.length) throw conflict('该上课时间有未开始的课次已点名，请先撤销对应点名')
  const [substitutions] = await conn.execute(`SELECT DISTINCT COALESCE(change_row.target_date, s.original_date) AS date
    FROM course_substitutions s LEFT JOIN course_occurrence_changes change_row ON change_row.course_id = s.course_id
      AND change_row.original_date = s.original_date AND change_row.additional_schedule_id = s.additional_schedule_id
    WHERE s.course_id = ? AND s.additional_schedule_id = ? AND s.status = 'active'
      AND COALESCE(change_row.target_date, s.original_date) >= ?`, [courseId, scheduleSlot, today])
  for (const row of substitutions) {
    const date = iso(row.date)
    const occurrences = await listOccurrences(date, date, conn)
    if (occurrences.some(item => item.courseId === courseId && item.scheduleSlot === scheduleSlot &&
      item.substitution && `${item.date} ${item.startTime}:00` > cutoff)) throw conflict('请先取消该上课时间的临时代课')
  }
}
