import pool from '../config/database.js'
import { courseEndTime } from '../../../shared/courseTime.js'
import { occurrenceKey, PRIMARY_SLOT } from '../../../shared/occurrenceKey.js'
import { iso, sqlDateTime, day, validDate, addDays, weekStartOf, weekdayOn } from '../utils/scheduleDates.js'
import { courseDetailAt, detailTime, hoursTimeline } from './courseDetailHistory.js'

const parseIds = value => typeof value === 'string' ? JSON.parse(value) : (value || [])

export async function loadState(conn, start, end, pendingCancellation) {
  const [courses] = await conn.execute('SELECT * FROM courses')
  const [schedules] = await conn.execute('SELECT * FROM course_additional_schedules')
  const additionalSchedules = pendingCancellation ? schedules.map(row =>
    row.course_id === pendingCancellation.courseId && !row.cancelled_at && pendingCancellation.removed.has(row.id)
      ? { ...row, cancelled_at: pendingCancellation.cutoff } : row
  ) : schedules
  const [versions] = await conn.execute('SELECT * FROM course_schedule_versions ORDER BY effective_week_start')
  const [changes] = await conn.execute(
    'SELECT * FROM course_occurrence_changes WHERE (original_date BETWEEN ? AND ?) OR (target_date BETWEEN ? AND ?)',
    [addDays(weekStartOf(start), -7), addDays(weekStartOf(end), 6), start, end]
  )
  const [handovers] = await conn.execute('SELECT * FROM course_handovers ORDER BY created_at')
  const [rosterVersions] = await conn.execute('SELECT * FROM course_roster_versions ORDER BY effective_at')
  const [detailVersions] = await conn.execute('SELECT * FROM course_detail_versions ORDER BY effective_at, id')
  const [substitutions] = await conn.execute("SELECT * FROM course_substitutions WHERE status = 'active'")
  const [recordedOccurrences] = additionalSchedules.some(row => row.cancelled_at && row.created_at && iso(row.created_at) >= start)
    ? await conn.execute(`SELECT course_id, additional_schedule_id, COALESCE(original_date, date) AS occurrence_date FROM attendance
      WHERE additional_schedule_id > ? AND date BETWEEN ? AND ?`, [PRIMARY_SLOT, start, end])
    : [[]]
  const recordedKeys = new Set(recordedOccurrences.map(row => occurrenceKey(row.course_id, iso(row.occurrence_date), row.additional_schedule_id)))
  return { courses, additionalSchedules, versions, changes, handovers, rosterVersions, detailVersions, substitutions, recordedKeys }
}

function teacherAt(state, course, startsAt) {
  const handovers = (state.handovers || []).filter(h => h.course_id === course.id)
  if (!handovers.length) return course.teacher_id
  const prior = handovers.filter(h => sqlDateTime(h.created_at) <= startsAt)
  return prior.length ? prior.at(-1).new_teacher_id : handovers[0].old_teacher_id
}

export function isCrossWeekPair(change, version) {
  const week = iso(version.effective_week_start)
  if (weekStartOf(change.original_date) !== addDays(week, -7)) return false
  // New pairs share an ID. Older pairs can still be recognized before their first edit.
  return (change.id && change.id === version.id) ||
    (iso(change.target_date) === weekdayOn(week, version.weekday) &&
      change.start_time === version.start_time && change.end_time === version.end_time)
}

function courseOccurrence(state, course, versions, week, start, end, additional = null) {
  const scheduleSlot = additional?.id ?? PRIMARY_SLOT
  const version = versions.at(-1)
  const recurring = version ?? additional
  const weekday = recurring?.weekday ?? course.weekday
  const originalDate = weekdayOn(week, weekday)
  const changes = state.changes.filter(c => c.course_id === course.id && (c.additional_schedule_id ?? PRIMARY_SLOT) === scheduleSlot)
  const carriedClass = version && iso(version.effective_week_start) === week && changes.some(change => isCrossWeekPair(change, version))
  if (carriedClass) return
  const change = changes.find(c => iso(c.original_date) === originalDate)
  const date = change ? iso(change.target_date) : originalDate
  const startTime = change?.start_time ?? recurring?.start_time ?? course.start_time
  const startsAt = `${date} ${startTime}:00`
  if (date < start || date > end || (course.archived_at && startsAt >= sqlDateTime(course.archived_at)) ||
    (additional?.cancelled_at && startsAt > sqlDateTime(additional.cancelled_at))) return
  if (scheduleSlot === PRIMARY_SLOT && ((course.created_at && originalDate < iso(course.created_at)) ||
    (course.effective_start_date && originalDate < iso(course.effective_start_date)))) return
  const id = occurrenceKey(course.id, originalDate, scheduleSlot)
  const configuredAt = additional?.created_at
  // A class added after its start needs an attendance record to survive cancellation.
  if (additional?.cancelled_at && configuredAt && startsAt < sqlDateTime(configuredAt) && !state.recordedKeys?.has(id)) return
  // A lesson added earlier in the current week starts with the course details at setup.
  const detailsAt = detailTime(startsAt, configuredAt)
  const detail = courseDetailAt(course, state.detailVersions, detailsAt)
  const hoursPerClass = Number(detail.hours_per_class)
  const endTime = additional ? courseEndTime(startTime, hoursPerClass) : change?.end_time ?? recurring?.end_time ?? course.end_time
  const roster = (state.rosterVersions || []).filter(r => r.course_id === course.id && sqlDateTime(r.effective_at) <= detailsAt).at(-1)
  const originalTeacherId = teacherAt(state, course, detailsAt)
  const substitution = (state.substitutions || []).find(s => s.course_id === course.id &&
    (s.additional_schedule_id ?? PRIMARY_SLOT) === scheduleSlot && iso(s.original_date) === originalDate && s.status === 'active')
  return {
    id, courseId: course.id, originalDate, date,
    ...(additional && { scheduleSlot }),
    weekday: date === originalDate ? weekday : (day(date).getDay() || 7),
    name: detail.name, teacherId: substitution?.teacher_id || originalTeacherId,
    originalTeacherId, ownerTeacherId: course.teacher_id,
    substitution: substitution ? { id: substitution.id, reason: substitution.reason, arrangedBy: substitution.arranged_by } : null,
    startTime, endTime, classroom: detail.classroom, hoursPerClass,
    studentIds: parseIds(roster?.student_ids ?? course.student_ids), adjusted: !!change,
    isTest: !!course.is_test
  }
}

export function occurrencesFromState(state, start, end) {
  const result = []
  const startWeek = weekStartOf(start)
  const lastWeek = weekStartOf(end)
  const weeks = new Set()
  for (let week = startWeek; week <= lastWeek; week = addDays(week, 7)) weeks.add(week)
  for (const change of state.changes) {
    const targetDate = iso(change.target_date)
    if (targetDate >= start && targetDate <= end) weeks.add(weekStartOf(change.original_date))
  }
  for (const week of [...weeks].sort()) {
    for (const course of state.courses) {
      const versions = state.versions.filter(v => v.course_id === course.id && iso(v.effective_week_start) <= week)
      const primary = versions.filter(v => (v.additional_schedule_id ?? PRIMARY_SLOT) === PRIMARY_SLOT)
      const first = courseOccurrence(state, course, primary, week, start, end)
      if (first) result.push(first)
      for (const additional of state.additionalSchedules || []) {
        if (additional.course_id !== course.id || iso(additional.effective_week_start) > week) continue
        const revisions = versions.filter(v => v.additional_schedule_id === additional.id)
        const occurrence = courseOccurrence(state, course, revisions, week, start, end, additional)
        if (occurrence) result.push(occurrence)
      }
    }
  }
  return result.sort((a, b) => `${a.date}${a.startTime}`.localeCompare(`${b.date}${b.startTime}`))
}

export async function retainedAdditionalScheduleTimes(conn, courseId, week, removed, cutoff) {
  const last = addDays(week, 6)
  const state = await loadState(conn, week, last, { courseId, removed, cutoff })
  const cancelled = new Set(state.additionalSchedules.filter(row => row.course_id === courseId && row.cancelled_at).map(row => row.id))
  return new Set(occurrencesFromState(state, week, last)
    .filter(row => row.courseId === courseId && cancelled.has(row.scheduleSlot))
    .map(row => `${row.weekday}:${row.startTime}`))
}

export async function listOccurrences(start, end, conn = pool) {
  if (!validDate(start) || !validDate(end) || end < start || (day(end) - day(start)) / 86400000 > 62) throw Object.assign(new Error('日期范围无效或超过62天'), { status: 400 })
  const state = await loadState(conn, start, end)
  const rows = occurrencesFromState(state, start, end)
  const [teachers] = await conn.execute('SELECT id, name FROM teachers')
  const names = new Map(teachers.map(t => [t.id, t.name]))
  const [bookings] = await conn.execute(
    "SELECT course_id, occurrence_date, additional_schedule_id FROM trial_bookings WHERE status = 'active' AND booking_date BETWEEN ? AND ? AND course_id IS NOT NULL",
    [start, end]
  )
  const counts = new Map()
  for (const booking of bookings) {
    const key = occurrenceKey(booking.course_id, iso(booking.occurrence_date), booking.additional_schedule_id)
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  const courseIds = new Set(rows.map(row => row.courseId))
  const timelines = new Map(state.courses.filter(course => courseIds.has(course.id))
    .map(course => [course.id, hoursTimeline(course, state.detailVersions, start, end)]))
  return rows.map(row => ({ ...row, teacherName: names.get(row.teacherId) || '',
    originalTeacherName: names.get(row.originalTeacherId) || '', trialCount: counts.get(row.id) || 0,
    ...(timelines.get(row.courseId) && { hoursTimeline: timelines.get(row.courseId) }) }))
}
