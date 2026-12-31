import { randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { getEffectiveTeamMemberLimit } from '../config/plans.js'
import Notification from '../models/Notification.js'
import Project from '../models/Project.js'
import TeamInvitation from '../models/TeamInvitation.js'
import TeamMember from '../models/TeamMember.js'
import User from '../models/User.js'

const INVITATION_EXPIRY_MS = 24 * 60 * 60 * 1000
const ACTION_TOKEN_TTL_SECONDS = 10 * 60
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const getProjectTeamInvitations = async (req, res) => {
  const { projectId: requestedProjectId } = req.params

  if (!mongoose.isValidObjectId(requestedProjectId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    })
  }

  const projectId = new mongoose.Types.ObjectId(
    requestedProjectId,
  ).toString()

  try {
    const project = await Project.findOne({
      _id: projectId,
      user: req.auth.userId,
    })

    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      })
    }

    const invitations = await TeamInvitation.find({
      projectId: project._id,
      status: 'pending',
    })
      .select('email status expiresAt createdAt')
      .sort({ createdAt: -1 })

    return res.status(200).json({
      success: true,
      data: {
        invitations: invitations.map((invitation) => ({
          id: invitation._id.toString(),
          email: invitation.email,
          status: invitation.status,
          expiresAt: invitation.expiresAt,
          createdAt: invitation.createdAt,
        })),
      },
    })
  } catch (error) {
    console.error('Unable to fetch project invitations:', error)
    return res.status(500).json({
      success: false,
      message: 'Unable to fetch project invitations.',
    })
  }
}

const rollbackPendingInvitation = async (invitation) => {
  let rollbackCompleted = false

  try {
    const rollbackResult = await TeamInvitation.updateOne(
      {
        _id: invitation._id,
        tokenId: invitation.tokenId,
        status: 'pending',
      },
      {
        $set: { status: 'revoked' },
      },
    )

    rollbackCompleted = rollbackResult.matchedCount === 0

    if (rollbackResult.modifiedCount === 1) {
      rollbackCompleted = true
    }
  } catch (error) {
    console.error(
      'Unable to roll back invitation after notification failure:',
      error?.code ?? 'unknown error',
    )
  }

  if (!rollbackCompleted) {
    try {
      const deletionResult = await TeamInvitation.deleteOne({
        _id: invitation._id,
        tokenId: invitation.tokenId,
        status: 'pending',
      })
      rollbackCompleted = deletionResult.deletedCount === 1
    } catch (error) {
      console.error(
        'Unable to remove invitation after notification failure:',
        error?.code ?? 'unknown error',
      )
    }
  }

  return rollbackCompleted
}

export const sendTeamInvitation = async (req, res) => {
  const body = req.body

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: 'Request body must be a JSON object.',
    })
  }

  const unknownFields = Object.keys(body).filter(
    (field) => field !== 'email',
  )

  if (unknownFields.length > 0) {
    return res.status(400).json({
      success: false,
      message: 'Only email is allowed.',
    })
  }

  if (typeof body.email !== 'string') {
    return res.status(400).json({
      success: false,
      message: 'A valid email is required.',
    })
  }

  const email = body.email.trim().toLowerCase()

  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return res.status(400).json({
      success: false,
      message: 'A valid email is required.',
    })
  }

  const { projectId } = req.params

  if (!mongoose.isValidObjectId(projectId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    })
  }

  if (!process.env.JWT_INVITE_SECRET) {
    console.error('JWT_INVITE_SECRET is not configured.')
    return res.status(500).json({
      success: false,
      message: 'Unable to create invitation.',
    })
  }

  const now = new Date()

  try {
    const user = await User.findById(req.auth.userId)

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      })
    }

    const project = await Project.findOne({
      _id: projectId,
      user: user._id,
    })

    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      })
    }

    if (email === user.email?.trim().toLowerCase()) {
      return res.status(400).json({
        success: false,
        message: 'You cannot invite yourself.',
      })
    }

    const invitedUser = await User.findOne({ email }).select('_id')

    if (!invitedUser) {
      return res.status(404).json({
        success: false,
        message: 'Only registered users can be invited.',
      })
    }

    const existingInvitation = await TeamInvitation.exists({
      projectId,
      email,
      status: 'pending',
      expiresAt: { $gt: now },
    })

    if (existingInvitation) {
      return res.status(409).json({
        success: false,
        message: 'An active invitation already exists for this email.',
      })
    }

    const existingMember = await TeamMember.exists({
      projectId,
      userId: invitedUser._id,
    })

    if (existingMember) {
      return res.status(409).json({
        success: false,
        message: 'This user is already a project member.',
      })
    }

    const ownerProjectIds = await Project.distinct('_id', {
      user: user._id,
    })
    const [memberCount, pendingInvitationCount] =
      ownerProjectIds.length > 0
        ? await Promise.all([
            TeamMember.countDocuments({
              projectId: { $in: ownerProjectIds },
              userId: { $ne: user._id },
            }),
            TeamInvitation.countDocuments({
              projectId: { $in: ownerProjectIds },
              status: 'pending',
              expiresAt: { $gt: now },
            }),
          ])
        : [0, 0]
    const teamMemberLimit = getEffectiveTeamMemberLimit(user)

    if (
      teamMemberLimit !== null &&
      memberCount + pendingInvitationCount >= teamMemberLimit
    ) {
      return res.status(403).json({
        success: false,
        message: 'Your plan team member limit has been reached.',
      })
    }

    const invitation = await TeamInvitation.create({
      _id: new mongoose.Types.ObjectId(),
      projectId: project._id,
      invitedBy: user._id,
      email,
      status: 'pending',
      expiresAt: new Date(now.getTime() + INVITATION_EXPIRY_MS),
      tokenId: randomUUID(),
    })

    try {
      await Notification.create({
        user: invitedUser._id,
        type: 'team_invitation',
        message: `${user.name} invited you to join "${project.name}".`,
        invitationId: invitation._id,
        inviterName: user.name,
        projectName: project.name,
      })
    } catch (error) {
      console.error(
        'Unable to create team invitation notification:',
        error?.code ?? 'unknown error',
      )

      try {
        await Notification.deleteOne({
          user: invitedUser._id,
          type: 'team_invitation',
          invitationId: invitation._id,
        })
      } catch (cleanupError) {
        console.error(
          'Unable to remove notification after invitation failure:',
          cleanupError?.code ?? 'unknown error',
        )
      }

      const rollbackCompleted =
        await rollbackPendingInvitation(invitation)

      return res.status(rollbackCompleted ? 503 : 500).json({
        success: false,
        message: rollbackCompleted
          ? 'Unable to create the dashboard notification. Please try again.'
          : 'The invitation notification failed and the invitation could not be rolled back. Please contact support.',
      })
    }

    return res.status(201).json({
      success: true,
      message: 'Team invitation created successfully.',
      data: {
        invitation: {
          id: invitation._id.toString(),
          projectId: invitation.projectId.toString(),
          email: invitation.email,
          status: invitation.status,
          expiresAt: invitation.expiresAt,
          tokenId: invitation.tokenId,
        },
      },
    })
  } catch (error) {
    console.error(
      'Unable to create team invitation:',
      error?.code ?? 'unknown error',
    )
    return res.status(500).json({
      success: false,
      message: 'Unable to create invitation.',
    })
  }
}

export const getTeamInvitationActionToken = async (req, res) => {
  const { id } = req.params

  if (!mongoose.isValidObjectId(id)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid invitation ID.',
    })
  }

  const invitationSecret = process.env.JWT_INVITE_SECRET

  if (!invitationSecret) {
    console.error('JWT_INVITE_SECRET is not configured.')
    return res.status(500).json({
      success: false,
      message: 'Unable to authorize invitation action.',
    })
  }

  try {
    const invitation = await TeamInvitation.findById(id).select(
      'email tokenId status expiresAt',
    )

    if (!invitation) {
      return res.status(404).json({
        success: false,
        message: 'Invitation not found.',
      })
    }

    const user = await User.findById(req.auth.userId).select('email')

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      })
    }

    if (
      user.email?.trim().toLowerCase() !==
      invitation.email?.trim().toLowerCase()
    ) {
      return res.status(404).json({
        success: false,
        message: 'Invitation not found.',
      })
    }

    if (invitation.status !== 'pending') {
      return res.status(409).json({
        success: false,
        message: 'This invitation is no longer pending.',
      })
    }

    const now = new Date()
    const secondsUntilExpiry = Math.floor(
      (invitation.expiresAt.getTime() - now.getTime()) / 1000,
    )

    if (secondsUntilExpiry <= 0) {
      return res.status(410).json({
        success: false,
        message: 'This invitation has expired.',
      })
    }

    const expiresIn = Math.min(
      ACTION_TOKEN_TTL_SECONDS,
      secondsUntilExpiry,
    )
    const token = jwt.sign(
      {
        invitationId: invitation._id.toString(),
        email: invitation.email,
        tokenId: invitation.tokenId,
      },
      invitationSecret,
      { expiresIn },
    )

    return res.status(200).json({
      success: true,
      data: {
        token,
        expiresAt: new Date(now.getTime() + expiresIn * 1000),
      },
    })
  } catch (error) {
    console.error(
      'Unable to authorize invitation action:',
      error?.code ?? 'unknown error',
    )
    return res.status(500).json({
      success: false,
      message: 'Unable to authorize invitation action.',
    })
  }
}
