import { Router } from 'express'
import {
  getStorageUsage,
  loginUser,
  logoutUser,
  refreshAccessToken,
  registerUser,
} from '../controllers/authController.js'
import { authenticateToken } from '../middleware/authenticateToken.js'

const router = Router()

router.post('/register', registerUser)
router.post('/login', loginUser)
router.get('/storage', authenticateToken, getStorageUsage)
router.post('/refresh-token', refreshAccessToken)
router.post('/logout', logoutUser)

export default router
