import assert from 'node:assert/strict'
import { mock } from 'node:test'

export async function verifyCrossWeekAdditionalSchedule({ course, schedule, attendance, pool, permanent, sourceSaturday, nextTuesday }) {
  const extra = (await course.updateAdditionalSchedules(permanent.id, { additions: [{ weekday: 6, startTime: '19:00' }] })).additionalSchedules[0]
  const crossWeekMove = { originalDate: sourceSaturday, targetDate: nextTuesday, scheduleSlot: extra.scheduleSlot }
  await schedule.reschedule(permanent.id, { ...crossWeekMove, startTime: '09:00', scope: 'future' }, 't2')
  const firstLesson = (await schedule.getAdjustments(permanent.id, extra.scheduleSlot)).once[0]
  assert.equal(firstLesson.originalStartTime, '19:00')
  assert.ok(firstLesson.linkedFutureId)
  // Existing cross-week rows used different IDs before a first-lesson edit.
  await pool.execute('UPDATE course_schedule_versions SET id = ? WHERE id = ?', ['legacy-cross-week-version', firstLesson.linkedFutureId])
  await schedule.reschedule(permanent.id, { ...crossWeekMove, startTime: '10:30', scope: 'once' }, 't2')
  const firstWeekLessons = (await schedule.listOccurrences(nextTuesday, nextTuesday))
    .filter(row => row.courseId === permanent.id && row.scheduleSlot === extra.scheduleSlot)
  assert.deepEqual(firstWeekLessons.map(row => [row.originalDate, row.startTime]), [[sourceSaturday, '10:30']])
  const call = { courseId: permanent.id, date: nextTuesday, scheduleSlot: extra.scheduleSlot, studentIds: ['s2'] }
  const deduct = originalDate => attendance.create({ ...call, originalDate }, 't2', { username: 'teacher2' })
  await assert.rejects(() => deduct(nextTuesday), /所选日期没有该正式课程/)
  const [[beforeDeduction]] = await pool.execute("SELECT used_hours FROM students WHERE id = 's2'")
  const charged = await deduct(sourceSaturday)
  await assert.rejects(() => deduct(sourceSaturday), /该课次已经点名/)
  const [[afterDeduction]] = await pool.execute("SELECT used_hours FROM students WHERE id = 's2'")
  assert.equal(Number(afterDeduction.used_hours) - Number(beforeDeduction.used_hours), 1)
  await attendance.remove(charged.id, 't2', { username: 'teacher2' })

  const nextWednesday = schedule.addDays(nextTuesday, 1)
  await schedule.reschedule(permanent.id, { ...crossWeekMove, targetDate: nextWednesday, startTime: '10:30', scope: 'once' }, 't2')
  assert.equal((await schedule.listOccurrences(nextTuesday, nextTuesday)).some(row => row.courseId === permanent.id && row.scheduleSlot === extra.scheduleSlot), false)
  const { once: [edited], future: [revision] } = await schedule.getAdjustments(permanent.id, extra.scheduleSlot)
  assert.deepEqual([edited.id, edited.linkedFutureId, edited.originalStartTime], [firstLesson.id, revision.id, '19:00'])
  mock.timers.enable({ apis: ['Date'], now: new Date(`${sourceSaturday}T12:00:00`) })
  try {
    await schedule.removeAdjustment(permanent.id, 'once', edited.id, 't2')
    const restored = (await schedule.listOccurrences(sourceSaturday, sourceSaturday))
      .find(row => row.courseId === permanent.id && row.scheduleSlot === extra.scheduleSlot)
    assert.equal(restored?.startTime, '19:00')
  } finally { mock.timers.reset() }
}
