import test from 'node:test'
import assert from 'node:assert/strict'
import { ensureCourseCanChange } from '../src/services/scheduleService.js'
import { assertAdditionalScheduleCanCancel } from '../src/services/additionalScheduleCancellation.js'

test('course changes only block affected trials that have not started', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2030, 8, 28, 15, 0) })
  t.after(() => t.mock.timers.reset())
  let bookings = []
  let lastQuery
  const conn = {
    execute: async (sql, params) => {
      lastQuery = { sql, params }
      const [, fromDate, afterDate, onDate, afterTime] = params
      return [bookings.filter(b => b.date >= fromDate && (b.date > afterDate || (b.date === onDate && b.time > afterTime)))
        .map(b => ({ id: b.id, booking_date: b.date, start_time: b.time, student_name_snapshot: '试听学生', teacher_name_snapshot: '林老师' }))]
    }
  }

  bookings = [{ id: 'past', date: '2030-09-28', time: '09:00' }]
  await ensureCourseCanChange(conn, 'course-1')
  assert.match(lastQuery.sql, /booking_date > \? OR \(booking_date = \? AND start_time > \?\)/)
  assert.deepEqual(lastQuery.params, ['course-1', '2030-09-28', '2030-09-28', '2030-09-28', '15:00'])

  bookings = [{ id: 'future', date: '2030-09-28', time: '16:00' }]
  await assert.rejects(ensureCourseCanChange(conn, 'course-1'), error =>
    error.status === 409 && error.details?.[0]?.id === 'future')

  await ensureCourseCanChange(conn, 'course-1', '2030-09-29')
  bookings = [{ id: 'tomorrow', date: '2030-09-29', time: '09:00' }]
  await assert.rejects(ensureCourseCanChange(conn, 'course-1', '2030-09-29'), error =>
    error.status === 409 && error.details?.[0]?.id === 'tomorrow')
})

test('cancelling an additional time protects trials that had not started at the recorded cutoff', async t => {
  const date = '2030-09-28'
  const cutoff = new Date(2030, 8, 28, 7, 59, 59)
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2030, 8, 28, 8, 0) })
  t.after(() => t.mock.timers.reset())
  const booking = { id: 'trial-1', booking_date: date, start_time: '08:00' }
  const conn = {
    async execute(sql, params) {
      if (!sql.includes('FROM trial_bookings')) return [[]]
      const [, fromDate, afterDate, onDate, afterTime, slot] = params
      const future = booking.booking_date > afterDate || (booking.booking_date === onDate && booking.start_time > afterTime)
      return [slot === 3 && booking.booking_date >= fromDate && future ? [booking] : []]
    }
  }

  await assert.rejects(assertAdditionalScheduleCanCancel(conn, 'course-1', 3, cutoff), error =>
    error.status === 409 && error.details?.[0]?.id === booking.id)
  await assertAdditionalScheduleCanCancel(conn, 'course-1', 4, cutoff)
})
