// 课时保存后保持不变，名单只能通过撤销减少，重新点名会生成新 ID。
// 固定排序让确认时的记录不受分页顺序影响。
export function attendanceSnapshot(records) {
  return records.map(record => [record.id, record.studentIds.length, Number(record.hoursDeducted)])
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
}

export const teachingHours = hours => Math.min(2, Number(hours))

// 同一次授课取有效批次中的最小值，单次最多给教师记 2 课时。
export function teacherSessions(records, keyOf = row => row.teacherSessionId ?? null) {
  const groups = new Map()
  for (const record of records) {
    const id = keyOf(record)
    const current = groups.get(id)
    const hours = teachingHours(record.hoursDeducted ?? 1)
    if (!current || hours < current.hours) groups.set(id, { id, hours, record })
  }
  return [...groups.values()].sort((a, b) => Number(!!a.id) - Number(!!b.id))
}

export function summarizeAttendance(records) {
  const students = new Map()
  let total = 0
  for (const record of records) {
    const hours = Number(record.hoursDeducted)
    for (const id of record.studentIds) {
      const current = students.get(id) || { count: 0, hours: 0 }
      current.count++
      current.hours = Math.round((current.hours + hours) * 100) / 100
      students.set(id, current)
      total += hours
    }
  }
  return { students, count: records.length, hours: Math.round(total * 100) / 100 }
}
