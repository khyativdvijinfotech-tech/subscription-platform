import { Router } from 'express'
import {
  acceptTeamInvitation,
  declineTeamInvitation,
  revokeTeamInvitation,
} from '../controllers/invitationController.js'
import { getTeamInvitationActionToken } from '../controllers/teamInvitationController.js'
import { authenticateToken } from '../middleware/authenticateToken.js'

const router = Router()

router.get(
  '/:id/action-token',
  authenticateToken,
  getTeamInvitationActionToken,
)
router.post('/:id/accept', authenticateToken, acceptTeamInvitation)
router.post('/:id/decline', authenticateToken, declineTeamInvitation)
router.delete('/:id', authenticateToken, revokeTeamInvitation)

export default router
