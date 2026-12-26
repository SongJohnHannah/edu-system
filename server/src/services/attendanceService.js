import pool from '../config/database.js'
import { generateId } from '../utils/helpers.js'
import { formatDate, formatDateTime } from '../utils/dateFormat.js'
import { listOccurrences, acquireScheduleLock, closeScheduleConnection } from './scheduleService.js'
import { PRIMARY_SLOT } from '../../../shared/occurrenceKey.js'
import { attendanceSnapshot } from '../../../shared/attendanceSummary.js'
import { readScheduleSlot } from '../utils/scheduleSlot.js'

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }) }
const idsOf = value => typeof value === 'string' ? JSON.parse(value) : (value || [])
function normalizeGiftStudentIds(value, studentIds) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) fail('赠送课时名单无效')
  const unique = [...new Set(value)]
  if (unique.some(id => !studentIds.includes(id))) fail('赠送课时名单只能包含本次出勤学生')
  return unique
}
function validateHours(value) {
  const hours = Number(value)
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === ''
    || !Number.isFinite(hours) || hours < 0.5 || hours > 999.5 || hours % 0.5 !== 0) {
    fail('扣除课时须为 0.5 至 999.5 的半课时倍数')
  }
  return hours
}

function formatAttendance(row) {
  return {
    ...row, date: formatDate(row.date), courseId: row.course_id,
    originalDate: row.original_date ? formatDate(row.original_date) : null,
    ...(row.additional_schedule_id > PRIMARY_SLOT && { scheduleSlot: row.additional_schedule_id }),
    startTime: row.start_time_snapshot || null, endTime: row.end_time_snapshot || null,
    studentIds: idsOf(row.student_ids), giftStudentIds: idsOf(row.gift_student_ids), hoursDeducted: Number(row.hours_deducted),
    originalStudentIds: idsOf(row.original_student_ids || row.student_ids),
    recordedBy: row.recorded_by, teachingTeacherId: row.teaching_teacher_id || null, isTest: !!row.is_test,
    teacherSessionId: row.teacher_session_id ?? null,
    courseName: row.course_name_snapshot || '', teacherName: row.teacher_name_snapshot || '',
    studentNamesSnapshot: typeof row.student_names_snapshot === 'string'
      ? JSON.parse(row.student_names_snapshot) : (row.student_names_snapshot || {}),
    createdAt: formatDateTime(row.created_at),
    voidedAt: row.voided_at ? formatDateTime(row.voided_at) : null
  }
}

export async function getAll(teacherScope, { limit = 50, offset = 0, includeVoided = false, courseId, month, date, originalDate, scheduleSlot, scope = 'all' } = {}) {
  const pageSize = Math.min(Math.max(Number.parseInt(limit) || 50, 1), 200)
  const skip = Math.max(Number.parseInt(offset) || 0, 0)
  const clauses = []
  const params = []
  if (!includeVoided) clauses.push('voided_at IS NULL')
  if (scope === 'mine' && teacherScope) { clauses.push('recorded_by = ?'); params.push(teacherScope) }
  if (courseId) { clauses.push('course_id = ?'); params.push(courseId) }
  if (month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail('月份无效')
    const [year, monthNumber] = month.split('-').map(Number)
    if (year < 1900 || year > 9998) fail('月份无效')
    const nextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10)
    clauses.push('date >= ? AND date < ?')
    params.push(`${month}-01`, nextMonth)
  }
  if (date) {
    const parsed = new Date(`${date}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) fail('日期无效')
    clauses.push('date = ?')
    params.push(date)
  }
  if (originalDate) {
    const parsed = new Date(`${originalDate}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(originalDate) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== originalDate) fail('原上课日期无效')
    clauses.push('(original_date = ? OR original_date IS NULL)')
    params.push(originalDate)
  }
  if (originalDate || scheduleSlot !== undefined) {
    clauses.push('additional_schedule_id = ?')
    params.push(readScheduleSlot(scheduleSlot))
  }
  const [rows] = await pool.execute(
    `SELECT * FROM attendance ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''} ORDER BY created_at DESC, id DESC LIMIT ${pageSize + 1} OFFSET ${skip}`,
    params
  )
  return { data: rows.slice(0, pageSize).map(formatAttendance), hasMore: rows.length > pageSize }
}

export async function create(data, teacherScope, user) {
  if (!Array.isArray(data.studentIds) || !data.studentIds.length || new Set(data.studentIds).size !== data.studentIds.length) fail('请选择有效的正式课程学生')
  const giftStudentIds = normalizeGiftStudentIds(data.giftStudentIds, data.studentIds)
  const giftSet = new Set(giftStudentIds)
  const requestedHours = data.hoursDeducted === undefined ? undefined : validateHours(data.hoursDeducted)
  const expectedHoursPerClass = data.expectedHoursPerClass === undefined ? undefined : validateHours(data.expectedHoursPerClass)
  const requestedSlot = data.scheduleSlot === undefined ? null : readScheduleSlot(data.scheduleSlot)
  const conn = await pool.getConnection()
  let locked = false
  try {
    await acquireScheduleLock(conn)
    locked = true
    await conn.beginTransaction()
    const [courseRows] = await conn.execute('SELECT archived_at, is_test FROM courses WHERE id = ?', [data.courseId])
    if (!courseRows.length || courseRows[0].archived_at) fail('归档课程不能新增点名')
    const matches = (await listOccurrences(data.date, data.date, conn)).filter(item => item.courseId === data.courseId &&
      (!data.originalDate || item.originalDate === data.originalDate) &&
      (requestedSlot === null || (item.scheduleSlot ?? PRIMARY_SLOT) === requestedSlot))
    if (matches.length > 1) fail('同日有多节该课程，请选择具体课次')
    const occurrence = matches[0]
    if (!occurrence) fail('所选日期没有该正式课程')
    const scheduleSlot = occurrence.scheduleSlot ?? PRIMARY_SLOT
    const hours = requestedHours ?? validateHours(occurrence.hoursPerClass)
    if (teacherScope && occurrence.teacherId !== teacherScope) fail('只能点名自己的课程', 403)
    if (expectedHoursPerClass !== undefined && expectedHoursPerClass !== occurrence.hoursPerClass) {
      fail('课程默认课时已更新，请核对后重新确认', 409)
    }
    if (data.studentIds.some(id => !occurrence.studentIds.includes(id))) fail('点名名单只能包含正式课程学生')
    const [studentRows] = await conn.execute(`SELECT id, name FROM students WHERE id IN (${data.studentIds.map(() => '?').join(',')})`, data.studentIds)
    const studentNames = Object.fromEntries(studentRows.map(row => [row.id, row.name]))
    // 在锁内复核弹窗所依据的当日记录。即使重复发送已确认的请求，也不会连续扣两次。
    const [batches] = await conn.execute(`SELECT id, student_ids, hours_deducted, original_date, additional_schedule_id, teacher_session_id
      FROM attendance WHERE course_id = ? AND date = ? AND voided_at IS NULL FOR UPDATE`,
    [data.courseId, data.date])
    const sameLesson = batches.filter(row => row.additional_schedule_id === scheduleSlot &&
      (!row.original_date || formatDate(row.original_date) === occurrence.originalDate))
    const repeatsStudent = sameLesson.some(row => idsOf(row.student_ids).some(id => data.studentIds.includes(id)))
    if (data.confirmedBatches !== undefined) {
      const current = attendanceSnapshot(batches.map(row => ({
        id: row.id, studentIds: idsOf(row.student_ids), hoursDeducted: row.hours_deducted
      })))
      if (JSON.stringify(data.confirmedBatches) !== JSON.stringify(current)) {
        fail('本班当天的点名记录已变化，本次未扣课。请核对最新课时后重新确认', 409)
      }
    } else if (repeatsStudent) {
      // 兼容未携带确认信息的旧客户端，保留原有分批补点及独立课次行为。
      fail('所选学生在该课次已经点名，请核对当天已扣课时后确认继续点名', 409)
    }
    const id = generateId()
    let teacherSessionId = null
    // 同一学生再次出勤代表又上了一次课。一批多人重复也只新增一次授课。
    if (repeatsStudent || data.teacherMode === 'separate') {
      if (!sameLesson.length || !data.confirmedBatches) fail('该课次暂无已确认的授课记录，请重新核对', 409)
      teacherSessionId = id
    } else {
      if (data.teacherMode !== undefined && data.teacherMode !== 'merge') fail('教师课时计算方式无效')
      if (sameLesson.length && data.confirmedBatches !== undefined && data.teacherMode !== 'merge') {
        fail('请选择是否为老师另记一次授课')
      }
      if (sameLesson.length) {
        // 原记录全部撤销后，仍可以补点到已有的另计授课中。
        teacherSessionId = data.teacherSessionId ?? null
        if (!sameLesson.some(row => (row.teacher_session_id ?? null) === teacherSessionId)) {
          fail('要合并的授课记录已变化，请重新确认', 409)
        }
      }
    }
    await conn.execute(
      `INSERT INTO attendance (id, course_id, date, original_date, additional_schedule_id, student_ids, gift_student_ids,
       hours_deducted, recorded_by, is_test, course_name_snapshot, teacher_name_snapshot, student_names_snapshot,
       original_student_ids, start_time_snapshot, end_time_snapshot, teaching_teacher_id, teacher_session_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, data.courseId, data.date, occurrence.originalDate, scheduleSlot, JSON.stringify(data.studentIds),
        JSON.stringify(giftStudentIds), hours, teacherScope || null,
       (data.isTest || courseRows[0].is_test) ? 1 : 0, occurrence.name, occurrence.teacherName,
       JSON.stringify(studentNames), JSON.stringify(data.studentIds), occurrence.startTime, occurrence.endTime, occurrence.teacherId,
       teacherSessionId]
    )
    for (const studentId of data.studentIds) {
      const isGift = giftSet.has(studentId)
      const column = isGift ? 'gift_used_hours' : 'used_hours'
      await conn.execute(`UPDATE students SET ${column} = ${column} + ? WHERE id = ?`, [hours, studentId])
      await conn.execute(
        'INSERT INTO hour_records (id, student_id, type, hours_type, hours, remark, related_id, operator, is_test) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [generateId(), studentId, 'deduct', isGift ? 'gift' : 'normal', hours,
          isGift ? '点名扣除（集训课时赠）' : '点名扣除', id, user.username, (data.isTest || courseRows[0].is_test) ? 1 : 0]
      )
    }
    const [rows] = await conn.execute('SELECT * FROM attendance WHERE id = ?', [id])
    const result = formatAttendance(rows[0])
    await conn.commit()
    return result
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    await closeScheduleConnection(conn, locked)
  }
}

async function reverse(attendanceId, studentIdsToRemove, teacherScope, user) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const [rows] = await conn.execute('SELECT * FROM attendance WHERE id = ? FOR UPDATE', [attendanceId])
    if (!rows.length) fail('点名记录不存在', 404)
    const record = rows[0]
    if (record.voided_at) fail('该点名已撤销', 409)
    if (teacherScope && record.recorded_by !== teacherScope) fail('只能撤销自己记录的点名', 403)
    const current = idsOf(record.student_ids)
    const giftSet = new Set(idsOf(record.gift_student_ids))
    if (studentIdsToRemove !== null && !Array.isArray(studentIdsToRemove)) fail('撤销名单无效')
    const requested = studentIdsToRemove || current
    if (requested.some(id => !current.includes(id))) fail('选择的学生已不在当前点名记录中，请刷新后重试', 409)
    const valid = [...new Set(requested)]
    if (!valid.length) fail('没有可撤销的学生')
    for (const studentId of valid) {
      const isGift = giftSet.has(studentId)
      const column = isGift ? 'gift_used_hours' : 'used_hours'
      await conn.execute(`UPDATE students SET ${column} = GREATEST(0, ${column} - ?) WHERE id = ?`, [record.hours_deducted, studentId])
      await conn.execute(
        'INSERT INTO hour_records (id, student_id, type, hours_type, hours, remark, related_id, operator, is_test) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [generateId(), studentId, 'restore', isGift ? 'gift' : 'normal', record.hours_deducted, '撤销点名还原', attendanceId,
          user?.username || teacherScope || 'admin', record.is_test || 0]
      )
      await conn.execute('INSERT INTO attendance_reversals (id, attendance_id, student_id, hours) VALUES (?, ?, ?, ?)',
        [generateId(), attendanceId, studentId, record.hours_deducted])
    }
    const remaining = current.filter(id => !valid.includes(id))
    const remainingGift = [...giftSet].filter(id => !valid.includes(id))
    await conn.execute(
      'UPDATE attendance SET student_ids = ?, gift_student_ids = ?, voided_at = ? WHERE id = ?',
      [JSON.stringify(remaining), JSON.stringify(remainingGift), remaining.length ? null : new Date(), attendanceId]
    )
    await conn.commit()
  } catch (error) {
    await conn.rollback()
    throw error
  } finally {
    conn.release()
  }
}

export const remove = (attendanceId, teacherScope, user) => reverse(attendanceId, null, teacherScope, user)
export const removeStudents = (attendanceId, studentIds, teacherScope, user) => reverse(attendanceId, studentIds, teacherScope, user)
