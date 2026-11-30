import pool from '../config/database.js'
import { generateId } from '../utils/helpers.js'
import { formatDateTime } from '../utils/dateFormat.js'
import {
  acquireScheduleLock, closeScheduleConnection, assertRecurringAvailable, assertCourseFutureAvailable,
  ensureCourseCanChange, firstFutureCourseDate, futureTrialWindow, weekStartOf, weekdayOn, iso, addDays,
  editRecurringTime, assertAdditionalHoursChangeAllowed
} from './scheduleService.js'
import { retainedAdditionalScheduleTimes } from './courseOccurrenceService.js'
import { assertAdditionalScheduleCanCancel } from './additionalScheduleCancellation.js'
import { sqlDateTime } from '../utils/scheduleDates.js'
import { readScheduleSlot } from '../utils/scheduleSlot.js'
import { courseDetailAt, readCourseDetailVersions } from './courseDetailHistory.js'
import { courseEndTime } from '../../../shared/courseTime.js'
import { MAX_SCHEDULE_SLOT, PRIMARY_SLOT } from '../../../shared/occurrenceKey.js'

function courseDetails(data, previous = {}) {
  const name = String(data.name ?? previous.name ?? '').trim()
  const classroom = String(data.classroom ?? previous.classroom ?? '').trim()
  const hours = Number(data.hoursPerClass ?? previous.hours_per_class ?? 1)
  if (!name || [...name].length > 200) throw Object.assign(new Error('课程名称须填写且不能超过200个字符'), { status: 400 })
  if ([...classroom].length > 100) throw Object.assign(new Error('教室不能超过100个字符'), { status: 400 })
  if (!Number.isFinite(hours) || hours < 0.5 || hours > 999.5 || !Number.isInteger(hours * 2)) {
    throw Object.assign(new Error('每次课时须为0.5至999.5之间的半课时倍数'), { status: 400 })
  }
  return { name, classroom, hours }
}

function formatCourse(row) {
  return {
    ...row,
    teacherId: row.teacher_id,
    startTime: row.start_time,
    endTime: row.end_time,
    hoursPerClass: Number(row.hours_per_class),
    studentIds: typeof row.student_ids === 'string' ? JSON.parse(row.student_ids) : (row.student_ids || []),
    isTest: !!row.is_test,
    archivedAt: row.archived_at ? formatDateTime(row.archived_at) : null,
    teacherName: row.teacher_name || '',
    effectiveStartDate: row.effective_start_date ? iso(row.effective_start_date) : null,
    createdAt: formatDateTime(row.created_at),
    updatedAt: formatDateTime(row.updated_at)
  }
}

async function buildTeacherNameMap(teacherIds, db = pool) {
  const ids = [...new Set(teacherIds.filter(Boolean))]
  if (ids.length === 0) return new Map()
  const placeholders = ids.map(() => '?').join(',')
  const [rows] = await db.execute(
    `SELECT id, name FROM teachers WHERE id IN (${placeholders})`,
    ids
  )
  return new Map(rows.map(r => [r.id, r.name]))
}

function attachTeacherNames(courses, nameMap) {
  return courses.map(c => ({ ...c, teacherName: nameMap.get(c.teacherId) || c.teacherName || '' }))
}

export async function getAll(teacherScope, includeArchived = false) {
  const [rows] = await pool.execute(`SELECT * FROM courses ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY created_at DESC`)
  const formatted = await overlayCurrentSchedules(rows.map(formatCourse))
  const nameMap = await buildTeacherNameMap(formatted.map(c => c.teacherId))
  return attachTeacherNames(formatted, nameMap)
}

async function overlayCurrentSchedules(courses, db = pool) {
  const week = weekStartOf(iso(new Date()))
  const [versions] = await db.execute('SELECT * FROM course_schedule_versions ORDER BY effective_week_start')
  const [schedules] = await db.execute('SELECT * FROM course_additional_schedules WHERE cancelled_at IS NULL ORDER BY weekday, start_time, id')
  const [detailVersions] = schedules.length
    ? await db.execute('SELECT * FROM course_detail_versions ORDER BY effective_at, id')
    : [[]]
  return courses.map(course => {
    const own = versions.filter(v => v.course_id === course.id && (v.additional_schedule_id ?? PRIMARY_SLOT) === PRIMARY_SLOT)
    const version = own.filter(v => iso(v.effective_week_start) <= week).at(-1)
    const upcoming = own.find(v => iso(v.effective_week_start) > week)
    const additionalSchedules = schedules.filter(schedule => schedule.course_id === course.id).map(schedule => {
      const effectiveWeek = iso(schedule.effective_week_start)
      const scheduledWeek = effectiveWeek > week ? effectiveWeek : week
      const current = versions.findLast(v => v.course_id === course.id && v.additional_schedule_id === schedule.id &&
        iso(v.effective_week_start) <= scheduledWeek) ?? schedule
      const startsAt = `${weekdayOn(scheduledWeek, current.weekday)} ${current.start_time}:00`
      const detail = courseDetailAt(course, detailVersions, startsAt, schedule.created_at)
      return { scheduleSlot: schedule.id, weekday: current.weekday, startTime: current.start_time,
        ...(effectiveWeek > week && { effectiveWeekStart: effectiveWeek }),
        endTime: courseEndTime(current.start_time, detail.hours_per_class) || current.end_time }
    }).sort((a, b) => a.weekday - b.weekday || a.startTime.localeCompare(b.startTime))
    return { ...course, ...(version ? { weekday: version.weekday, startTime: version.start_time, endTime: version.end_time } : {}),
      additionalSchedules,
      upcomingSchedule: upcoming ? { effectiveWeekStart: iso(upcoming.effective_week_start), startTime: upcoming.start_time, endTime: upcoming.end_time } : null }
  })
}

export async function getById(id, db = pool) {
  const [rows] = await db.execute('SELECT * FROM courses WHERE id = ?', [id])
  if (!rows[0]) return null
  const formatted = (await overlayCurrentSchedules([formatCourse(rows[0])], db))[0]
  const nameMap = await buildTeacherNameMap([formatted.teacherId], db)
  return { ...formatted, teacherName: nameMap.get(formatted.teacherId) || '' }
}

export async function verifyAccess(id, teacherScope) {
  const [rows] = await pool.execute('SELECT teacher_id, archived_at FROM courses WHERE id = ?', [id])
  if (!rows.length || rows[0].archived_at) throw Object.assign(new Error('课程不存在'), { status: 404 })
  if (teacherScope && rows[0].teacher_id !== teacherScope) throw Object.assign(new Error('只能修改自己的课程'), { status: 403 })
  return true
}

export async function create(data) {
  const details = courseDetails(data)
  const endTime = courseEndTime(data.startTime, details.hours)
  if (!endTime) throw Object.assign(new Error('请检查开始时间和课时，课程须在07:30至22:30之间'), { status: 400 })
  data = { ...data, endTime }
  const id = generateId()
  const now = new Date()
  const firstDate = firstFutureCourseDate(data, now)
  const effectiveStartDate = data.effectiveStartDate || firstDate
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveStartDate) || iso(new Date(`${effectiveStartDate}T12:00:00`)) !== effectiveStartDate || effectiveStartDate < iso(now)) {
    throw Object.assign(new Error('课程开始生效日期须为今天或之后的有效日期'), { status: 400 })
  }
  const conn = await pool.getConnection()
  let locked = false
  try {
    await acquireScheduleLock(conn)
    locked = true
    await conn.beginTransaction()
    const [teachers] = await conn.execute("SELECT id FROM teachers WHERE id = ? AND status = 'active'", [data.teacherId])
    if (!teachers.length) throw Object.assign(new Error('授课教师不存在或已停用'), { status: 400 })
    await validateRoster(conn, data.studentIds)
    await assertRecurringAvailable(conn, data, null, effectiveStartDate)
    await conn.execute(
      `INSERT INTO courses (id, name, teacher_id, weekday, start_time, end_time, classroom, hours_per_class, student_ids, is_test, effective_start_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, details.name, data.teacherId, data.weekday, data.startTime, data.endTime,
       details.classroom, details.hours, JSON.stringify(data.studentIds || []), data.isTest ? 1 : 0, effectiveStartDate]
    )
    const [rows] = await conn.execute('SELECT * FROM courses WHERE id = ?', [id])
    const result = formatCourse(rows[0])
    await conn.commit()
    return result
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    await closeScheduleConnection(conn, locked)
  }
}

function additionalScheduleChanges({ additions = [], removals = [] }) {
  if (!Array.isArray(additions) || !Array.isArray(removals)) {
    throw Object.assign(new Error('上课时间列表无效'), { status: 400 })
  }
  if (additions.some(row => !Number.isInteger(row?.weekday) || row.weekday < 1 || row.weekday > 7)) {
    throw Object.assign(new Error('请选择上课星期'), { status: 400 })
  }
  if (additions.some(row => typeof row.startTime !== 'string')) {
    throw Object.assign(new Error('请检查开始时间，课程须在07:30至22:30之间'), { status: 400 })
  }
  const removed = new Set(removals.map(readScheduleSlot))
  if (removed.has(PRIMARY_SLOT)) throw Object.assign(new Error('只能删除后来添加的上课时间'), { status: 400 })
  return { additions, removed }
}

function assertCanEditSchedules(course, teacherScope) {
  if (!course || course.archived_at) throw Object.assign(new Error('课程不存在或已归档'), { status: 404 })
  if (teacherScope && course.teacher_id !== teacherScope) throw Object.assign(new Error('只能修改自己的课程'), { status: 403 })
}

async function planAdditionalSchedules(conn, course, additions, removed, known, now) {
  const week = weekStartOf(iso(now))
  const cutoff = sqlDateTime(now)
  const byTime = new Map(course.additionalSchedules.filter(slot => !removed.has(slot.scheduleSlot))
    .map(slot => [`${slot.weekday}:${slot.startTime}`, { ...slot, effectiveWeekStart: slot.effectiveWeekStart ?? week }]))
  const hasCancellations = known.some(slot => slot.cancelled_at || removed.has(slot.id))
  const retained = hasCancellations ? await retainedAdditionalScheduleTimes(conn, course.id, week, removed, cutoff) : new Set()
  const versions = await readCourseDetailVersions(conn, course.id)
  const rows = []
  const newSchedules = []
  for (const { weekday, startTime } of additions) {
    const key = `${weekday}:${startTime}`
    let row = byTime.get(key)
    if (!row) {
      const effectiveWeekStart = retained.has(key) ? addDays(week, 7) : week
      const date = weekdayOn(effectiveWeekStart, weekday)
      const hours = courseDetailAt(course, versions, `${date} ${startTime}:00`, cutoff).hours_per_class
      const endTime = courseEndTime(startTime, hours)
      row = { weekday, startTime, endTime, effectiveWeekStart }
      byTime.set(key, row)
      newSchedules.push(row)
    }
    rows.push(row)
  }
  return { rows, newSchedules, week }
}

export async function previewAdditionalSchedules(id, changes, teacherScope) {
  const { additions, removed } = additionalScheduleChanges(changes)
  const conn = await pool.getConnection()
  try {
    const current = await getById(id, conn)
    assertCanEditSchedules(current, teacherScope)
    if (!additions.length) return []
    const [known] = await conn.execute('SELECT id, cancelled_at FROM course_additional_schedules WHERE course_id = ? ORDER BY id', [id])
    const { rows } = await planAdditionalSchedules(conn, current, additions, removed, known, new Date())
    return rows.map(({ endTime, effectiveWeekStart }) => ({ endTime, effectiveWeekStart }))
  } finally { conn.release() }
}

export async function updateAdditionalSchedules(id, changes, teacherScope) {
  const { additions, removed } = additionalScheduleChanges(changes)
  const conn = await pool.getConnection()
  let locked = false
  try {
    await acquireScheduleLock(conn); locked = true
    await conn.beginTransaction()
    const [[course]] = await conn.execute('SELECT * FROM courses WHERE id = ? FOR UPDATE', [id])
    assertCanEditSchedules(course, teacherScope)
    const current = await getById(id, conn)
    const now = new Date()
    const dateTime = sqlDateTime(now)
    for (const schedule of current.additionalSchedules) {
      if (removed.has(schedule.scheduleSlot)) {
        await assertAdditionalScheduleCanCancel(conn, id, schedule.scheduleSlot, now)
        await conn.execute('UPDATE course_additional_schedules SET cancelled_at = ? WHERE course_id = ? AND id = ?',
          [dateTime, id, schedule.scheduleSlot])
      }
    }
    const [knownSchedules] = await conn.execute('SELECT id, cancelled_at FROM course_additional_schedules WHERE course_id = ? ORDER BY id', [id])
    let slot = knownSchedules.at(-1)?.id ?? PRIMARY_SLOT
    const scheduleSlots = []
    if (additions.length) {
      const { rows, newSchedules, week } = await planAdditionalSchedules(conn, current, additions, removed, knownSchedules, now)
      if (additions.some(({ endTime, effectiveWeekStart }, index) =>
        (endTime !== undefined && endTime !== rows[index].endTime) ||
        (effectiveWeekStart !== undefined && effectiveWeekStart !== rows[index].effectiveWeekStart))) {
        throw Object.assign(new Error('上课时间预览已变化，请重新确认'), { status: 409 })
      }
      for (const { weekday, startTime, endTime, effectiveWeekStart } of newSchedules) {
        if (!endTime) throw Object.assign(new Error('请检查开始时间，课程须在07:30至22:30之间'), { status: 400 })
        if (++slot > MAX_SCHEDULE_SLOT) throw Object.assign(new Error('无法分配新的上课时间编号'), { status: 409 })
        await conn.execute(`INSERT INTO course_additional_schedules (course_id, id, effective_week_start, weekday, start_time, end_time, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, slot, effectiveWeekStart, weekday, startTime, endTime, dateTime])
        scheduleSlots.push(slot)
      }
      if (scheduleSlots.length) await assertCourseFutureAvailable(conn, id, { from: `${week} 00:00:00`, scheduleSlots })
    }
    const result = await getById(id, conn)
    await conn.commit()
    return result
  } catch (error) { await conn.rollback(); throw error }
  finally { await closeScheduleConnection(conn, locked) }
}

export function addSecondarySchedule(id, schedule, teacherScope) {
  return updateAdditionalSchedules(id, { additions: [schedule] }, teacherScope)
}

export async function update(id, data, teacherScope = null) {
  const conn = await pool.getConnection()
  let locked = false
  try {
    await acquireScheduleLock(conn); locked = true
    await conn.beginTransaction()
    const [rows] = await conn.execute('SELECT * FROM courses WHERE id = ? FOR UPDATE', [id])
    const c = rows[0]
    if (!c || c.archived_at) throw Object.assign(new Error('课程不存在或已归档'), { status: 404 })
    if (teacherScope && c.teacher_id !== teacherScope) throw Object.assign(new Error('只能修改自己的课程'), { status: 403 })
    if (data.teacherId && data.teacherId !== c.teacher_id) throw Object.assign(new Error('请使用课程交接功能更换教师'), { status: 400 })
    const current = await getById(id, conn)
    if (data.weekday !== undefined && Number(data.weekday) !== Number(current.weekday)) throw Object.assign(new Error('请在周排课中选择调课范围后修改星期'), { status: 400 })
    const { name, classroom, hours } = courseDetails(data, c)
    const startTime = data.startTime ?? current.upcomingSchedule?.startTime ?? current.startTime
    const endTime = courseEndTime(startTime, hours)
    if (!endTime) throw Object.assign(new Error('请检查开始时间和课时，课程须在07:30至22:30之间'), { status: 400 })
    const timeChange = startTime !== current.startTime || endTime !== current.endTime || current.upcomingSchedule
      ? await editRecurringTime(conn, current, startTime, hours, teacherScope) : null
    const oldIds = typeof c.student_ids === 'string' ? JSON.parse(c.student_ids) : c.student_ids || []
    const nextIds = data.studentIds ?? oldIds
    if (JSON.stringify(oldIds) !== JSON.stringify(nextIds)) {
      await validateRoster(conn, nextIds)
      const future = futureTrialWindow()
      const [trials] = await conn.execute(
        `SELECT student_id FROM trial_bookings WHERE course_id = ? AND status = 'active' AND ${future.clause}`,
        [id, ...future.params]
      )
      if (trials.some(t => nextIds.includes(t.student_id))) throw Object.assign(new Error('请先处理转为正式学生的试听预约'), { status: 409 })
      const [history] = await conn.execute('SELECT id FROM course_roster_versions WHERE course_id = ? LIMIT 1', [id])
      if (!history.length) await conn.execute('INSERT INTO course_roster_versions (id, course_id, effective_at, student_ids) VALUES (?, ?, ?, ?)', [generateId(), id, '1000-01-01', JSON.stringify(oldIds)])
      await conn.execute('INSERT INTO course_roster_versions (id, course_id, effective_at, student_ids) VALUES (?, ?, CURRENT_TIMESTAMP, ?)', [generateId(), id, JSON.stringify(nextIds)])
      await conn.execute('UPDATE courses SET student_ids = ? WHERE id = ?', [JSON.stringify(nextIds), id])
      await assertCourseFutureAvailable(conn, id)
    }
    if (timeChange || name !== c.name || classroom !== c.classroom || hours !== Number(c.hours_per_class)) {
      const before = current.additionalSchedules.length ? await readCourseDetailVersions(conn, id) : null
      const [history] = await conn.execute('SELECT id FROM course_detail_versions WHERE course_id = ? LIMIT 1', [id])
      if (!history.length) await conn.execute('INSERT INTO course_detail_versions (id, course_id, effective_at, name, classroom, hours_per_class) VALUES (?, ?, ?, ?, ?, ?)', [generateId(), id, '1000-01-01', c.name, c.classroom || '', c.hours_per_class])
      const effectiveAt = timeChange ? `${timeChange.effectiveDate} ${startTime}:00` : null
      // Replacing a pending time also replaces its future hours snapshot, even if hours are unchanged.
      if (effectiveAt) await conn.execute('DELETE FROM course_detail_versions WHERE course_id = ? AND effective_at >= ?', [id, effectiveAt])
      await conn.execute('INSERT INTO course_detail_versions (id, course_id, effective_at, name, classroom, hours_per_class) VALUES (?, ?, COALESCE(?, CURRENT_TIMESTAMP(3)), ?, ?, ?)', [generateId(), id,
        effectiveAt, name, classroom || '', hours])
      await conn.execute('UPDATE courses SET name = ?, classroom = ?, hours_per_class = ? WHERE id = ?', [name, classroom, hours, id])
      if (before && await assertAdditionalHoursChangeAllowed(conn, c, before, await readCourseDetailVersions(conn, id))) {
        await assertCourseFutureAvailable(conn, id, { scheduleSlots: current.additionalSchedules.map(schedule => schedule.scheduleSlot) })
      }
    }
    const result = await getById(id, conn)
    await conn.commit()
    return { ...result, timeChange }
  } catch (error) { await conn.rollback(); throw error }
  finally { await closeScheduleConnection(conn, locked) }
}

async function validateRoster(conn, ids) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw Object.assign(new Error('请选择有效的正式学生名单'), { status: 400 })
  const [students] = await conn.query("SELECT id FROM students WHERE id IN (?) AND status = 'active' AND enrollment_stage = 'enrolled'", [ids])
  if (students.length !== ids.length) throw Object.assign(new Error('正式名单只能选择已报名且在读的学生，请先在学生页办理报名'), { status: 400 })
}

export async function remove(id, teacherScope = null) {
  const conn = await pool.getConnection()
  let locked = false
  try {
    await acquireScheduleLock(conn)
    locked = true
    await conn.beginTransaction()
    const [rows] = await conn.execute('SELECT teacher_id, archived_at FROM courses WHERE id = ? FOR UPDATE', [id])
    if (!rows[0] || rows[0].archived_at) throw Object.assign(new Error('课程不存在'), { status: 404 })
    if (teacherScope && rows[0].teacher_id !== teacherScope) throw Object.assign(new Error('只能归档自己的课程'), { status: 403 })
    await ensureCourseCanChange(conn, id)
    await conn.execute('UPDATE courses SET archived_at = CURRENT_TIMESTAMP WHERE id = ?', [id])
    await conn.commit()
  } catch (err) {
    await conn.rollback()
    throw err
  } finally {
    await closeScheduleConnection(conn, locked)
  }
}
