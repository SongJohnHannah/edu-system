import { Router } from 'express'
import * as library from '../services/libraryService.js'
import { recognizeCover } from '../services/libraryCoverOcr.js'

const router = Router()
const handle = (action, status = 200) => async (req, res, next) => {
  try { res.status(status).json(await action(req)) }
  catch (error) {
    if (error.code === 'ER_NO_SUCH_TABLE') return res.status(503).json({ error: '图书馆尚未完成数据库升级' })
    next(error)
  }
}

router.get('/students', handle(() => library.listStudents()))
router.get('/books', handle(req => library.listBooks(req.query)))
router.get('/books/lookup', handle(req => library.lookupBook(req.query.isbn)))
router.post('/covers/recognize', handle(req => recognizeCover(req.body?.cover)))
router.post('/books', handle(req => library.saveCatalogBook(req.body), 201))
router.get('/loans', handle(req => library.listLoans(req.query)))
router.post('/loans', handle(req => library.borrowBook(req.body, req.user.id), 201))
router.put('/loans/:id/return', handle(req => library.returnBook(req.params.id, req.user.id)))

export default router
