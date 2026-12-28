import { Router } from 'express'
import { handleSubscriptionWebhook } from '../controllers/subscriptionController.js'

const router = Router()

router.post('/', handleSubscriptionWebhook)

export default router
