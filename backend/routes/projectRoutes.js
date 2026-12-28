import { Router } from 'express'
import multer from 'multer'
import {
  createProject,
  deleteProject,
  deleteProjectFile,
  deleteUploadedFile,
  getProjectFiles,
  getProjects,
  uploadProjectFile,
} from '../controllers/projectController.js'
import { authenticateToken } from '../middleware/authenticateToken.js'
import { upload } from '../middleware/uploadMiddleware.js'

const router = Router()

const uploadFile = (req, res, next) => {
  upload.single('file')(req, res, async (error) => {
    if (!error) {
      next()
      return
    }

    try {
      await deleteUploadedFile(req.file)
    } catch (cleanupError) {
      console.error('Unable to delete failed upload:', cleanupError)
    }

    const message =
      error instanceof multer.MulterError &&
      error.code === 'LIMIT_FILE_SIZE'
        ? 'File size must be 10 MB or smaller.'
        : 'Unable to process the uploaded file.'

    res.status(400).json({
      success: false,
      message,
    })
  })
}

router.post('/', authenticateToken, createProject)
router.get('/', authenticateToken, getProjects)
router.get('/:projectId/files', authenticateToken, getProjectFiles)
router.delete('/:projectId', authenticateToken, deleteProject)
router.delete(
  '/:projectId/files/:fileId',
  authenticateToken,
  deleteProjectFile,
)
router.post(
  '/:projectId/files',
  authenticateToken,
  uploadFile,
  uploadProjectFile,
)

export default router
