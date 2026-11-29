import { sqlDateTime } from '../utils/scheduleDates.js'

export function detailTime(startsAt, configuredAt) {
  if (!configuredAt) return startsAt
  const setup = sqlDateTime(configuredAt)
  return setup > startsAt ? setup : startsAt
}

export function courseDetailAt(course, versions, startsAt, configuredAt = null) {
  const at = detailTime(startsAt, configuredAt)
  return (versions || []).findLast(row => row.course_id === course.id && sqlDateTime(row.effective_at) <= at) || course
}

export function hoursForTarget(course, details, date, startTime) {
  return Number(courseDetailAt(course, details, `${date} ${startTime}:00`).hours_per_class)
}

export function hoursTimeline(course, versions, start, end) {
  const first = `${start} 00:00:00`
  const last = `${end} 23:59:59`
  const timeline = [{ effectiveAt: first, hoursPerClass: Number(courseDetailAt(course, versions, first).hours_per_class) }]
  for (const row of versions) {
    if (row.course_id !== course.id) continue
    const effectiveAt = sqlDateTime(row.effective_at)
    const hoursPerClass = Number(row.hours_per_class)
    if (effectiveAt > first && effectiveAt <= last && hoursPerClass !== timeline.at(-1).hoursPerClass) {
      timeline.push({ effectiveAt, hoursPerClass })
    }
  }
  return timeline.length > 1 ? timeline : undefined
}

export async function readCourseDetailVersions(conn, courseId) {
  const [versions] = await conn.execute('SELECT * FROM course_detail_versions WHERE course_id = ? ORDER BY effective_at, id', [courseId])
  return versions
}
