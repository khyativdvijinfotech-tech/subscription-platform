import { Router } from 'express'
import {
  cancelSubscription,
  createSubscriptionCheckout,
  getSubscriptionDetails,
  getUpgradePreview,
  upgradeSubscription,
} from '../controllers/subscriptionController.js'
import { authenticateToken } from '../middleware/authenticateToken.js'

const router = Router()

router.post('/checkout', authenticateToken, createSubscriptionCheckout)
router.get('/me', authenticateToken, getSubscriptionDetails)
router.get('/upgrade-preview', authenticateToken, getUpgradePreview)
router.post('/cancel', authenticateToken, cancelSubscription)
router.post('/upgrade', authenticateToken, upgradeSubscription)

export default router
