import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { getEffectiveTeamMemberLimit } from '../config/plans.js'
import Project from '../models/Project.js'
import TeamInvitation from '../models/TeamInvitation.js'
import TeamMember from '../models/TeamMember.js'
import User from '../models/User.js'

class InvitationRequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const rejectRequest = (status, message) => {
  throw new InvitationRequestError(status, message)
}

const withSession = (query, session) =>
  session ? query.session(session) : query

const isTransactionUnsupported = (error) =>
  [20, 303].includes(error?.code) ||
  /Transaction numbers are only allowed|transactions are not supported|does not support transactions/i.test(
    error?.message ?? '',
  )

const verifyInvitationToken = (token, secret, invitationId) => {
  let payload

  try {
    payload = jwt.verify(token, secret, {
      algorithms: ['HS256'],
    })
  } catch {
    rejectRequest(401, 'Invalid or expired invitation token.')
  }

  if (
    typeof payload !== 'object' ||
    payload === null ||
    typeof payload.invitationId !== 'string' ||
    typeof payload.email !== 'string' ||
    typeof payload.tokenId !== 'string' ||
    typeof payload.exp !== 'number' ||
    payload.invitationId !== invitationId
  ) {
    rejectRequest(401, 'Invalid invitation token.')
  }

  return payload
}

const acceptInvitation = async ({
  invitationId,
  tokenPayload,
  userId,
  session,
  fallback,
}) => {
  let createdMembership

  try {
    const now = new Date()
    const invitation = await withSession(
      TeamInvitation.findById(invitationId),
      session,
    )

    if (!invitation) {
      rejectRequest(404, 'Invitation not found.')
    }

    if (invitation.tokenId !== tokenPayload.tokenId) {
      rejectRequest(401, 'Invalid invitation token.')
    }

    if (
      typeof invitation.email !== 'string' ||
      invitation.email.trim().toLowerCase() !==
        tokenPayload.email.trim().toLowerCase()
    ) {
      rejectRequest(401, 'Invalid invitation token.')
    }

    if (invitation.status !== 'pending') {
      rejectRequest(409, 'This invitation is no longer pending.')
    }

    if (
      !(invitation.expiresAt instanceof Date) ||
      invitation.expiresAt <= now
    ) {
      rejectRequest(410, 'This invitation has expired.')
    }

    const user = await withSession(User.findById(userId), session)

    if (!user) {
      rejectRequest(404, 'User not found.')
    }

    const normalizedEmail = user.email?.trim().toLowerCase()

    if (
      !normalizedEmail ||
      normalizedEmail !== invitation.email.trim().toLowerCase()
    ) {
      rejectRequest(
        403,
        'This invitation was sent to a different email address.',
      )
    }

    const project = await withSession(
      Project.findById(invitation.projectId),
      session,
    )

    if (!project) {
      rejectRequest(404, 'Project not found.')
    }

    if (project.user.toString() === user._id.toString()) {
      rejectRequest(409, 'Project owners cannot join as team members.')
    }

    const owner = await withSession(
      User.findById(project.user),
      session,
    )

    if (!owner) {
      rejectRequest(404, 'Project owner not found.')
    }

    const existingMembership = await withSession(
      TeamMember.findOne({
        projectId: invitation.projectId,
        userId: user._id,
      }),
      session,
    )

    if (existingMembership) {
      rejectRequest(409, 'You are already a member of this project.')
    }

    const ownerProjectIds = await withSession(
      Project.distinct('_id', { user: owner._id }),
      session,
    )
    const memberFilter = {
      projectId: { $in: ownerProjectIds },
      userId: { $ne: owner._id },
    }
    const invitationFilter = {
      projectId: { $in: ownerProjectIds },
      status: 'pending',
      expiresAt: { $gt: now },
    }
    const [memberCount, pendingInvitationCount] =
      ownerProjectIds.length > 0
        ? await Promise.all([
            withSession(
              TeamMember.countDocuments(memberFilter),
              session,
            ),
            withSession(
              TeamInvitation.countDocuments(invitationFilter),
              session,
            ),
          ])
        : [0, 0]
    const teamMemberLimit = getEffectiveTeamMemberLimit(owner)

    if (
      teamMemberLimit !== null &&
      memberCount + pendingInvitationCount > teamMemberLimit
    ) {
      rejectRequest(
        403,
        "The project owner's team member limit has been reached.",
      )
    }

    const [membership] = await TeamMember.create(
      [
        {
          projectId: invitation.projectId,
          userId: user._id,
          role: 'viewer',
        },
      ],
      session ? { session } : {},
    )
    createdMembership = membership

    const updateResult = await TeamInvitation.updateOne(
      {
        _id: invitation._id,
        tokenId: tokenPayload.tokenId,
        status: 'pending',
        expiresAt: { $gt: now },
      },
      {
        $set: { status: 'accepted' },
      },
      session ? { session } : {},
    )

    if (updateResult.matchedCount !== 1) {
      rejectRequest(
        409,
        'This invitation is no longer pending or has expired.',
      )
    }

    return membership
  } catch (error) {
    if (fallback && createdMembership) {
      try {
        await TeamMember.deleteOne({ _id: createdMembership._id })
      } catch (cleanupError) {
        console.error(
          'Unable to remove membership after failed invitation acceptance:',
          cleanupError,
        )
      }
    }

    throw error
  }
}

export const acceptTeamInvitation = async (req, res) => {
  const { id: requestedId } = req.params
  const body = req.body

  if (!mongoose.isValidObjectId(requestedId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid invitation ID.',
    })
  }

  const id = new mongoose.Types.ObjectId(requestedId).toString()

  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    typeof body.token !== 'string' ||
    body.token.trim() === ''
  ) {
    return res.status(400).json({
      success: false,
      message: 'A valid invitation token is required.',
    })
  }

  const invitationSecret = process.env.JWT_INVITE_SECRET

  if (!invitationSecret) {
    console.error('JWT_INVITE_SECRET is not configured.')
    return res.status(500).json({
      success: false,
      message: 'Unable to accept invitation.',
    })
  }

  let tokenPayload

  try {
    tokenPayload = verifyInvitationToken(
      body.token,
      invitationSecret,
      id,
    )
  } catch (error) {
    if (error instanceof InvitationRequestError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      })
    }

    throw error
  }

  let session

  try {
    session = await mongoose.startSession()

    let membership

    try {
      await session.withTransaction(async () => {
        membership = await acceptInvitation({
          invitationId: id,
          tokenPayload,
          userId: req.auth.userId,
          session,
          fallback: false,
        })
      })
    } catch (error) {
      if (!isTransactionUnsupported(error)) {
        throw error
      }

      console.warn(
        'MongoDB transactions are unavailable; using guarded invitation acceptance.',
      )
      membership = await acceptInvitation({
        invitationId: id,
        tokenPayload,
        userId: req.auth.userId,
        session: null,
        fallback: true,
      })
    }

    return res.status(200).json({
      success: true,
      message: 'Invitation accepted successfully.',
      data: {
        membership: {
          id: membership._id.toString(),
          projectId: membership.projectId.toString(),
          userId: membership.userId.toString(),
          role: membership.role,
          joinedAt: membership.joinedAt,
        },
      },
    })
  } catch (error) {
    if (error instanceof InvitationRequestError) {
      return res.status(error.status).json({
        success: false,
        message: error.message,
      })
    }

    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'You are already a member of this project.',
      })
    }

    console.error('Unable to accept team invitation:', error)
    return res.status(500).json({
      success: false,
      message: 'Unable to accept invitation.',
    })
  } finally {
    if (session) {
      try {
        await session.endSession()
      } catch (error) {
        console.error('Unable to end invitation acceptance session:', error)
      }
    }
  }
}

export const declineTeamInvitation = async (req, res) => {
    const { id: requestedId } = req.params
    const body = req.body

    if (!mongoose.isValidObjectId(requestedId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid invitation ID.',
      })
    }

    const id = new mongoose.Types.ObjectId(requestedId).toString()

    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      typeof body.token !== 'string' ||
      body.token.trim() === ''
    ) {
      return res.status(400).json({
        success: false,
        message: 'A valid invitation token is required.',
      })
    }

    const invitationSecret = process.env.JWT_INVITE_SECRET

    if (!invitationSecret) {
      console.error('JWT_INVITE_SECRET is not configured.')
      return res.status(500).json({
        success: false,
        message: 'Unable to decline invitation.',
      })
    }

    let tokenPayload

    try {
      tokenPayload = verifyInvitationToken(
        body.token,
        invitationSecret,
        id,
      )
    } catch (error) {
      if (error instanceof InvitationRequestError) {
        return res.status(error.status).json({
          success: false,
          message: error.message,
        })
      }

      throw error
    }

    try {
      const invitation = await TeamInvitation.findById(id)

      if (!invitation) {
        return res.status(404).json({
          success: false,
          message: 'Invitation not found.',
        })
      }

      if (invitation.tokenId !== tokenPayload.tokenId) {
        rejectRequest(401, 'Invalid invitation token.')
      }

      if (
        typeof invitation.email !== 'string' ||
        invitation.email.trim().toLowerCase() !==
          tokenPayload.email.trim().toLowerCase()
      ) {
        rejectRequest(401, 'Invalid invitation token.')
      }

      if (invitation.status !== 'pending') {
        rejectRequest(409, 'This invitation is no longer pending.')
      }

      const now = new Date()

      if (
        !(invitation.expiresAt instanceof Date) ||
        invitation.expiresAt <= now
      ) {
        rejectRequest(410, 'This invitation has expired.')
      }

      const user = await User.findById(req.auth.userId)

      if (!user) {
        rejectRequest(404, 'User not found.')
      }

      const normalizedEmail = user.email?.trim().toLowerCase()

      if (
        !normalizedEmail ||
        normalizedEmail !== invitation.email.trim().toLowerCase()
      ) {
        rejectRequest(
          403,
          'This invitation was sent to a different email address.',
        )
      }

      const updateResult = await TeamInvitation.updateOne(
        {
          _id: invitation._id,
          tokenId: tokenPayload.tokenId,
          status: 'pending',
          email: invitation.email,
          expiresAt: { $gt: new Date() },
        },
        {
          $set: { status: 'declined' },
        },
      )

      if (updateResult.matchedCount !== 1) {
        rejectRequest(
          409,
          'This invitation is no longer pending or has expired.',
        )
      }

      return res.status(200).json({
        success: true,
        message: 'Invitation declined successfully.',
        data: {
          invitation: {
            id: invitation._id.toString(),
            status: 'declined',
          },
        },
      })
    } catch (error) {
      if (error instanceof InvitationRequestError) {
        return res.status(error.status).json({
          success: false,
          message: error.message,
        })
      }

      console.error('Unable to decline team invitation:', error)
      return res.status(500).json({
        success: false,
        message: 'Unable to decline invitation.',
      })
    }
  }

export const revokeTeamInvitation = async (req, res) => {
  const { id: requestedId } = req.params

  if (!mongoose.isValidObjectId(requestedId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid invitation ID.',
    })
  }

  const id = new mongoose.Types.ObjectId(requestedId).toString()

  try {
    const invitation = await TeamInvitation.findById(id)

    if (!invitation) {
      return res.status(404).json({
        success: false,
        message: 'Invitation not found.',
      })
    }

    const project = await Project.findById(invitation.projectId)

    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      })
    }

    if (project.user.toString() !== req.auth.userId) {
      return res.status(403).json({
        success: false,
        message: 'Only the project owner can revoke this invitation.',
      })
    }

    if (invitation.status !== 'pending') {
      return res.status(409).json({
        success: false,
        message: 'Only pending invitations can be revoked.',
      })
    }

    const updateResult = await TeamInvitation.updateOne(
      {
        _id: invitation._id,
        projectId: invitation.projectId,
        status: 'pending',
      },
      {
        $set: { status: 'revoked' },
      },
    )

    if (updateResult.matchedCount !== 1) {
      return res.status(409).json({
        success: false,
        message: 'This invitation is no longer pending.',
      })
    }

    return res.status(200).json({
      success: true,
      message: 'Invitation revoked successfully.',
      data: {
        invitation: {
          id: invitation._id.toString(),
          status: 'revoked',
        },
      },
    })
  } catch (error) {
    console.error('Unable to revoke team invitation:', error)
    return res.status(500).json({
      success: false,
      message: 'Unable to revoke invitation.',
    })
  }
}
