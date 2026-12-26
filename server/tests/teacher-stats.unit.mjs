import test from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import statsRouter from '../src/routes/stats.js'
import pool from '../src/config/database.js'
import { getTeacherStats, getOverallStats } from '../src/services/statsService.js'

const teachers = [
  { id: 'owner', name: '原老师', status: 'active' },
  { id: 'substitute', name: '代课老师', status: 'active' }
]
const attendance = (hours, studentIds, extra = {}) => ({
  course_id: 'class', date: '2026-10-10', original_date: '2026-10-10',
  student_ids: JSON.stringify(studentIds), hours_deducted: hours,
  recorded_by: 'substitute', teaching_teacher_id: 'substitute', ...extra
})

function fixture(t, records) {
  t.mock.method(pool, 'execute', async (sql, params = []) => {
    if (/FROM attendance WHERE/.test(sql)) {
      assert.match(sql, /voided_at IS NULL/)
      return [records.filter(row => !row.voided_at)]
    }
    if (/COUNT\(\*\) AS totalTeachers FROM teachers/.test(sql)) {
      return [[{ totalTeachers: params.length ? 1 : teachers.length }]]
    }
    if (/COUNT\(DISTINCT id\) AS totalCourses/.test(sql)) return [[{ totalCourses: 1 }]]
    if (/SELECT id, name, phone, subject, status FROM teachers/.test(sql)) {
      return [params.length ? teachers.filter(row => row.id === params[0]) : teachers]
    }
    if (/COUNT\(DISTINCT c.id\) AS course_count/.test(sql)) return [[]]
    if (/^SELECT \* FROM (courses|course_)/.test(sql)) return [[]]
    if (/^SELECT id, name FROM teachers/.test(sql)) return [teachers]
    if (/FROM trial_bookings/.test(sql)) return [[]]
    throw new Error(`unexpected query: ${sql}`)
  })
}

test('only administrators receive teaching hours in summary and details', async t => {
  fixture(t, [attendance('4.0', ['s1'])])
  const app = express()
  app.use((req, res, next) => {
    req.user = { role: req.get('x-role'), teacherId: 'substitute' }
    next()
  }, statsRouter)
  const server = app.listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => server.close(resolve)))
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject))
  for (const [role, scope] of [['teacher', 'all'], ['teacher', 'mine'], ['admin', 'all']]) {
    async function query(path) {
      const url = `http://127.0.0.1:${server.address().port}/${path}?start=2026-10-10&end=2026-10-10&scope=${scope}`
      const response = await fetch(url, { headers: { 'x-role': role } })
      assert.equal(response.status, 200)
      return response.json()
    }
    const overall = await query('overall')
    const rows = await query('teachers')
    assert.equal(overall.totalAttendance, 1)
    assert.equal(rows.find(row => row.id === 'substitute').attendanceCount, 1)
    if (role === 'admin') {
      assert.equal(overall.totalConsumedHours, 2)
      assert.equal(rows.find(row => row.id === 'substitute').consumedHours, 2)
    } else {
      assert.ok(!('totalConsumedHours' in overall))
      assert.ok(rows.every(row => !('consumedHours' in row)))
    }
  }
})

test('ten students in a two-hour class count as two teacher hours', async t => {
  fixture(t, [attendance('2.0', Array.from({ length: 10 }, (_, i) => `student-${i}`))])
  const rows = await getTeacherStats('2026-10-10', '2026-10-10')
  assert.equal(rows.find(row => row.id === 'substitute').attendanceCount, 1)
  assert.equal(rows.find(row => row.id === 'substitute').consumedHours, 2)
  assert.equal(rows.find(row => row.id === 'owner').consumedHours, 0)
  const overall = await getOverallStats('2026-10-10', '2026-10-10')
  assert.equal(overall.totalAttendance, 1)
  assert.equal(overall.totalConsumedHours, 2)
})

test('partial student reversal keeps a whole class; voided attendance is excluded', async t => {
  fixture(t, [
    attendance('2.0', ['remaining-1', 'remaining-2']),
    attendance('1.5', [], { voided_at: '2026-10-10 12:00:00' })
  ])
  const overall = await getOverallStats('2026-10-10', '2026-10-10', 'substitute')
  assert.equal(overall.totalAttendance, 1)
  assert.equal(overall.totalConsumedHours, 2)
})

test('administrator attendance uses the saved teaching teacher and class hours', async t => {
  fixture(t, [attendance('1.5', ['s1', 's2'], { recorded_by: null })])
  const mine = await getTeacherStats('2026-10-10', '2026-10-10', 'substitute')
  assert.equal(mine.length, 1)
  assert.equal(mine[0].attendanceCount, 1)
  assert.equal(mine[0].consumedHours, 1.5)
  const original = await getOverallStats('2026-10-10', '2026-10-10', 'owner')
  assert.equal(original.totalConsumedHours, 0)
})

test('multiple batches count once at the minimum active hours, independently per slot and moved lesson', async t => {
  fixture(t, [
    attendance('4.0', ['d', 'e'], { recorded_by: null }),
    attendance('2.0', ['a', 'b', 'c']),
    attendance('1.0', [], { voided_at: '2026-10-10 13:00:00' }),
    attendance('3.0', ['a'], { additional_schedule_id: 2 }),
    attendance('5.0', ['b'], { additional_schedule_id: 2 }),
    attendance('1.5', ['a'], { original_date: '2026-10-03' })
  ])
  const [teacher] = await getTeacherStats('2026-10-10', '2026-10-10', 'substitute')
  assert.equal(teacher.attendanceCount, 3)
  assert.equal(teacher.consumedHours, 5.5)
  const overall = await getOverallStats('2026-10-10', '2026-10-10')
  assert.equal(overall.totalAttendance, 3)
  assert.equal(overall.totalConsumedHours, 5.5)
})

test('each teaching session is capped at 2, with merged batches taking the lowest hours', async t => {
  fixture(t, [
    attendance('2.0', ['a']),
    attendance('4.0', ['b']),
    attendance('4.0', ['a'], { teacher_session_id: 'extra' }),
    attendance('3.0', ['b'], { teacher_session_id: 'extra' }),
    attendance('1.0', [], { teacher_session_id: 'void', voided_at: '2026-10-10 13:00:00' })
  ])
  const overall = await getOverallStats('2026-10-10', '2026-10-10')
  assert.equal(overall.totalAttendance, 2)
  assert.equal(overall.totalConsumedHours, 4)
})

test('student deductions over two hours never increase the teacher duration beyond two hours', async t => {
  fixture(t, [0.5, 1, 1.5, 2, 3, 4].map((hours, i) =>
    attendance(hours, ['a'], { course_id: String(i) })))
  const overall = await getOverallStats('2026-10-10', '2026-10-10')
  assert.equal(overall.totalAttendance, 6)
  assert.equal(overall.totalConsumedHours, 9)
})

test('saved class hours accumulate exactly across fractional classes', async t => {
  fixture(t, [attendance('0.1', ['s1']), attendance('0.2', ['s1'], { additional_schedule_id: 2 })])
  const rows = await getTeacherStats('2026-10-10', '2026-10-10')
  assert.equal(rows.find(row => row.id === 'substitute').consumedHours, 0.3)
  const overall = await getOverallStats('2026-10-10', '2026-10-10')
  assert.equal(overall.totalConsumedHours, 0.3)
})

test('overall sums fractional class hours across different teachers without floating point noise', async t => {
  fixture(t, [attendance('0.1', ['s1']), attendance('0.2', ['s2'], { course_id: 'other', teaching_teacher_id: 'owner' })])
  const overall = await getOverallStats('2026-10-10', '2026-10-10')
  assert.equal(overall.totalConsumedHours, 0.3)
  assert.equal(overall.totalAttendance, 2)
})
