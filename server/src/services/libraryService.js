import { randomUUID } from 'node:crypto'
import pool from '../config/database.js'
import { normalizeIsbn } from '../../../shared/isbn.js'
import { decodeCover } from './libraryCover.js'

const error = (status, message) => Object.assign(new Error(message), { status })
const bookFields = 'id, isbn, title, cover'
const pageSize = 20
const now = 'DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 8 HOUR)'
const loanFields = `l.id, l.student_id AS studentId, l.student_name AS studentName,
  l.borrowed_by AS borrowedById, l.borrowed_by_name AS borrowedBy, l.borrowed_at AS borrowedAt,
  l.returned_by_name AS returnedBy, l.returned_at AS returnedAt, b.id AS bookId, b.isbn, b.title,
  GREATEST(0, DATEDIFF(COALESCE(l.returned_at, ${now}), l.borrowed_at)) AS daysOut`

function isbnOf(value) {
  const isbn = normalizeIsbn(value)
  if (!isbn) throw error(400, '请输入有效的 ISBN')
  return isbn
}

function paging(page) {
  const number = Number(page ?? 1)
  if (!Number.isInteger(number) || number < 1 || number > 100000) throw error(400, '页码无效')
  return [pageSize + 1, (number - 1) * pageSize]
}

function paged(rows) {
  return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize }
}

function searchTerm(value) {
  return typeof value === 'string' ? value.trim().slice(0, 255) : ''
}

function isbnSearchTerm(term) {
  return normalizeIsbn(term) || (/^\d+$/.test(term) ? term : '')
}

export async function listStudents() {
  const [students] = await pool.execute("SELECT id, name FROM students WHERE status = 'active' ORDER BY name, id")
  return students
}

export async function lookupBook(value) {
  const isbn = isbnOf(value)
  const [[book]] = await pool.execute(`SELECT ${bookFields} FROM library_books WHERE isbn = ?`, [isbn])
  return { book: book || null }
}

export async function listBooks(query) {
  const term = searchTerm(query.q)
  const isbn = isbnSearchTerm(term)
  const conditions = term ? `WHERE INSTR(title, ?) > 0${isbn ? ' OR INSTR(isbn, ?) > 0' : ''}` : ''
  const parameters = term ? [term] : []
  if (isbn) parameters.push(isbn)
  const [limit, offset] = paging(query.page)
  const [rows] = await pool.execute(`SELECT ${bookFields} FROM library_books ${conditions} ORDER BY title, id LIMIT ${limit} OFFSET ${offset}`, parameters)
  return paged(rows)
}

function bookDetails(input) {
  const title = typeof input?.title === 'string' ? input.title.trim() : ''
  if (!title || [...title].length > 255) throw error(400, '请输入 255 字以内的书名')
  if (!decodeCover(input.cover)) throw error(400, '请添加有效的封面照片')
  return [title, input.cover]
}

async function saveBook(input, conn) {
  if (typeof input?.id === 'string' && input.id) {
    if (input.title !== undefined || input.cover !== undefined) {
      await conn.execute('UPDATE library_books SET title = ?, cover = ? WHERE id = ?', [...bookDetails(input), input.id])
    }
    const [[book]] = await conn.execute(`SELECT ${bookFields} FROM library_books WHERE id = ?`, [input.id])
    if (!book) throw error(404, '图书不存在')
    return book
  }
  const isbn = isbnOf(input?.isbn)
  const [title, cover] = bookDetails(input)
  const id = randomUUID()
  // Keep the first saved description when two operators register the same ISBN.
  await conn.execute('INSERT INTO library_books (id, isbn, title, cover) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id', [id, isbn, title, cover])
  const [[book]] = await conn.execute(`SELECT ${bookFields} FROM library_books WHERE isbn = ? FOR UPDATE`, [isbn])
  return book
}

export async function saveCatalogBook(input) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const book = await saveBook(input, conn)
    await conn.commit()
    return book
  } catch (err) { await conn.rollback(); throw err }
  finally { conn.release() }
}

async function loanOperator(userId, conn = pool) {
  // Reuse teacher IDs for earlier loans and retries. Administrators use their account ID.
  const [[operator]] = await conn.execute(`SELECT COALESCE(t.id, u.id) AS id,
    COALESCE(NULLIF(t.name, ''), NULLIF(u.display_name, ''), u.username) AS name
    FROM users u LEFT JOIN teachers t ON u.role = 'teacher' AND t.id = u.teacher_id
    WHERE u.id = ? AND u.is_active = TRUE`, [userId])
  if (!operator) throw error(401, '登录已失效，请重新登录')
  return operator
}

async function getLoan(id, conn = pool) {
  const [[loan]] = await conn.execute(`SELECT ${loanFields} FROM library_loans l JOIN library_books b ON b.id = l.book_id WHERE l.id = ?`, [id])
  return loan
}

export async function listLoans(query) {
  const conditions = [query.status === 'returned' ? 'l.returned_at IS NOT NULL' : 'l.returned_at IS NULL']
  const values = []
  if (query.isbn) {
    conditions.push('b.isbn = ?')
    values.push(isbnOf(query.isbn))
  }
  const term = searchTerm(query.q)
  if (term) {
    const isbn = isbnSearchTerm(term)
    conditions.push(`(INSTR(b.title, ?) > 0 OR INSTR(l.student_name, ?) > 0${isbn ? ' OR INSTR(b.isbn, ?) > 0' : ''})`)
    values.push(term, term)
    if (isbn) values.push(isbn)
  }
  const sort = query.status === 'returned' ? 'l.returned_at DESC' : 'l.borrowed_at ASC'
  const [limit, offset] = paging(query.page)
  const [rows] = await pool.execute(`SELECT ${loanFields} FROM library_loans l JOIN library_books b ON b.id = l.book_id
    WHERE ${conditions.join(' AND ')} ORDER BY ${sort}, l.id DESC LIMIT ${limit} OFFSET ${offset}`, values)
  return paged(rows)
}

function repeatedLoan(loan, studentId, operatorId) {
  if (loan.studentId !== studentId || loan.borrowedById !== operatorId) throw error(409, '这次借书请求已用于另一笔记录')
  return loan
}

export async function borrowBook(input, userId) {
  const { requestId, studentId, book: inputBook } = input || {}
  if (typeof requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId)) throw error(400, '借书请求编号无效')
  if (typeof studentId !== 'string' || !studentId || studentId.length > 32) throw error(400, '请选择学生')
  const conn = await pool.getConnection()
  let operator
  try {
    await conn.beginTransaction()
    operator = await loanOperator(userId, conn)
    const existing = await getLoan(requestId, conn)
    if (existing) {
      const loan = repeatedLoan(existing, studentId, operator.id)
      await conn.commit()
      return loan
    }
    const [[student]] = await conn.execute("SELECT id, name FROM students WHERE id = ? AND status = 'active' FOR UPDATE", [studentId])
    if (!student) throw error(404, '仅正常状态的学生可借书，请重新选择')
    const book = await saveBook(inputBook, conn)
    await conn.execute(`INSERT INTO library_loans (id, book_id, student_id, student_name, borrowed_by, borrowed_by_name, borrowed_at)
      VALUES (?, ?, ?, ?, ?, ?, ${now})`, [requestId, book.id, student.id, student.name, operator.id, operator.name])
    const loan = await getLoan(requestId, conn)
    await conn.commit()
    return loan
  } catch (err) {
    await conn.rollback()
    if (operator && err.code === 'ER_DUP_ENTRY') {
      const existing = await getLoan(requestId, conn)
      if (existing) return repeatedLoan(existing, studentId, operator.id)
    }
    throw err
  } finally { conn.release() }
}

export async function returnBook(id, userId) {
  const operator = await loanOperator(userId)
  await pool.execute(`UPDATE library_loans SET returned_by = ?, returned_by_name = ?, returned_at = ${now}
    WHERE id = ? AND returned_at IS NULL`, [operator.id, operator.name, id])
  const loan = await getLoan(id)
  if (!loan) throw error(404, '借阅记录不存在')
  return loan
}
