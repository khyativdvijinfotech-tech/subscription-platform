import { Router } from 'express'
import {
  getNotifications,
  markAllNotificationsAsRead,
  markNotificationAsRead,
} from '../controllers/notificationController.js'
import { authenticateToken } from '../middleware/authenticateToken.js'

const router = Router()

router.get('/', authenticateToken, getNotifications)
router.patch('/read-all', authenticateToken, markAllNotificationsAsRead)
router.patch('/:id/read', authenticateToken, markNotificationAsRead)

export default router
