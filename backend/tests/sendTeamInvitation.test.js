import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import projectRoutes from '../routes/projectRoutes.js'
import Notification from '../models/Notification.js'
import Project from '../models/Project.js'
import TeamInvitation from '../models/TeamInvitation.js'
import TeamMember from '../models/TeamMember.js'
import User from '../models/User.js'

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_auth_secret_for_invitations'
process.env.JWT_INVITE_SECRET =
  process.env.JWT_INVITE_SECRET || 'test_invite_secret_for_invitations'

const OWNER_ID = '507f1f77bcf86cd799439011'
const PROJECT_ID = '507f1f77bcf86cd799439012'
const INVITEE_ID = '507f1f77bcf86cd799439013'
const INVITEE_EMAIL = 'invitee@example.test'

const app = express()
app.use(express.json())
app.use('/api/projects', projectRoutes)

let server
let baseUrl

test.before(async () => {
  server = http.createServer(app)
  await new Promise((resolve) =>
    server.listen(0, '127.0.0.1', resolve),
  )
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve))
  }
})

const createAuthToken = (userId = OWNER_ID) =>
  jwt.sign(
    { sub: userId, role: 'user' },
    process.env.JWT_SECRET,
    { expiresIn: '15m' },
  )

const sendRequest = async ({ token, body, projectId = PROJECT_ID }) => {
  const headers = {}

  if (token) {
    headers.Authorization = `Bearer ${token}`
  }

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  const response = await fetch(
    `${baseUrl}/api/projects/${projectId}/invitations`,
    {
      method: 'POST',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  )

  return {
    status: response.status,
    body: await response.json(),
  }
}

const setupMocks = ({
  owner = {
    _id: new mongoose.Types.ObjectId(OWNER_ID),
    name: 'Project Owner',
    email: 'owner@example.test',
    plan: 'free',
    subscriptionStatus: 'inactive',
  },
  projectOwned = true,
  invitedUser = {
    _id: new mongoose.Types.ObjectId(INVITEE_ID),
    email: INVITEE_EMAIL,
  },
  activeInvitation = false,
  existingMember = false,
  memberCount = 0,
  pendingInvitationCount = 0,
  notificationFailure = null,
  rollbackUpdateFailure = null,
} = {}) => {
  const createdInvitations = []
  const createdNotifications = []
  const countQueries = []
  const rollbackQueries = []
  const originalMethods = {
    userFindById: User.findById,
    userFindOne: User.findOne,
    projectFindOne: Project.findOne,
    projectDistinct: Project.distinct,
    memberExists: TeamMember.exists,
    memberCountDocuments: TeamMember.countDocuments,
    invitationExists: TeamInvitation.exists,
    invitationCountDocuments: TeamInvitation.countDocuments,
    invitationCreate: TeamInvitation.create,
    invitationUpdateOne: TeamInvitation.updateOne,
    invitationDeleteOne: TeamInvitation.deleteOne,
    notificationCreate: Notification.create,
    notificationDeleteOne: Notification.deleteOne,
  }

  User.findById = async (id) =>
    id.toString() === OWNER_ID ? owner : null
  User.findOne = (filter) => ({
    select: async () => {
      assert.equal(filter.email, INVITEE_EMAIL)
      return invitedUser
    },
  })
  Project.findOne = async (filter) => {
    assert.equal(filter._id, PROJECT_ID)
    assert.equal(filter.user, owner._id)
    return projectOwned
      ? {
          _id: new mongoose.Types.ObjectId(PROJECT_ID),
          name: 'Shared project',
        }
      : null
  }
  Project.distinct = async (field, filter) => {
    assert.equal(field, '_id')
    assert.equal(filter.user, owner._id)
    return [new mongoose.Types.ObjectId(PROJECT_ID)]
  }
  TeamMember.exists = async (filter) => {
    assert.equal(filter.projectId, PROJECT_ID)
    assert.equal(filter.userId, invitedUser?._id)
    return existingMember ? { _id: INVITEE_ID } : null
  }
  TeamMember.countDocuments = async (filter) => {
    countQueries.push({ type: 'members', filter })
    return memberCount
  }
  TeamInvitation.exists = async (filter) => {
    assert.equal(filter.projectId, PROJECT_ID)
    assert.equal(filter.email, INVITEE_EMAIL)
    assert.equal(filter.status, 'pending')
    assert.ok(filter.expiresAt.$gt instanceof Date)
    return activeInvitation ? { _id: 'active-invite' } : null
  }
  TeamInvitation.countDocuments = async (filter) => {
    countQueries.push({ type: 'invitations', filter })
    return pendingInvitationCount
  }
  TeamInvitation.create = async (invitation) => {
    createdInvitations.push(invitation)
    return invitation
  }
  TeamInvitation.updateOne = async (filter, update) => {
    rollbackQueries.push({ filter, update })

    if (rollbackUpdateFailure) {
      throw rollbackUpdateFailure
    }

    const invitation = createdInvitations.find(
      (candidate) =>
        candidate._id.toString() === filter._id.toString() &&
        candidate.tokenId === filter.tokenId &&
        candidate.status === filter.status,
    )

    if (!invitation) {
      return { matchedCount: 0, modifiedCount: 0 }
    }

    invitation.status = update.$set.status
    return { matchedCount: 1, modifiedCount: 1 }
  }
  TeamInvitation.deleteOne = async (filter) => {
    const index = createdInvitations.findIndex(
      (candidate) =>
        candidate._id.toString() === filter._id.toString() &&
        candidate.tokenId === filter.tokenId &&
        candidate.status === filter.status,
    )

    if (index === -1) {
      return { deletedCount: 0 }
    }

    createdInvitations.splice(index, 1)
    return { deletedCount: 1 }
  }
  Notification.create = async (notification) => {
    if (notificationFailure) {
      throw notificationFailure
    }

    createdNotifications.push(notification)
    return notification
  }
  Notification.deleteOne = async (filter) => {
    const index = createdNotifications.findIndex(
      (notification) =>
        notification.user.toString() === filter.user.toString() &&
        notification.invitationId.toString() ===
          filter.invitationId.toString() &&
        notification.type === filter.type,
    )

    if (index === -1) {
      return { deletedCount: 0 }
    }

    createdNotifications.splice(index, 1)
    return { deletedCount: 1 }
  }

  return {
    createdInvitations,
    createdNotifications,
    countQueries,
    rollbackQueries,
    restore() {
      User.findById = originalMethods.userFindById
      User.findOne = originalMethods.userFindOne
      Project.findOne = originalMethods.projectFindOne
      Project.distinct = originalMethods.projectDistinct
      TeamMember.exists = originalMethods.memberExists
      TeamMember.countDocuments =
        originalMethods.memberCountDocuments
      TeamInvitation.exists = originalMethods.invitationExists
      TeamInvitation.countDocuments =
        originalMethods.invitationCountDocuments
      TeamInvitation.create = originalMethods.invitationCreate
      TeamInvitation.updateOne = originalMethods.invitationUpdateOne
      TeamInvitation.deleteOne = originalMethods.invitationDeleteOne
      Notification.create = originalMethods.notificationCreate
      Notification.deleteOne = originalMethods.notificationDeleteOne
    },
  }
}

test('requires authentication before handling an invitation request', async () => {
  const response = await sendRequest({
    body: { email: INVITEE_EMAIL },
  })

  assert.equal(response.status, 401)
  assert.equal(response.body.success, false)
})

test('only the project owner can send an invitation', async () => {
  const harness = setupMocks({ projectOwned: false })

  try {
    const response = await sendRequest({
      token: createAuthToken(),
      body: { email: INVITEE_EMAIL },
    })

    assert.equal(response.status, 404)
    assert.equal(harness.createdInvitations.length, 0)
    assert.equal(harness.createdNotifications.length, 0)
  } finally {
    harness.restore()
  }
})

test('rejects invitations to unregistered email addresses', async () => {
  const harness = setupMocks({ invitedUser: null })

  try {
    const response = await sendRequest({
      token: createAuthToken(),
      body: { email: INVITEE_EMAIL },
    })

    assert.equal(response.status, 404)
    assert.equal(response.body.message, 'Only registered users can be invited.')
    assert.equal(harness.createdInvitations.length, 0)
    assert.equal(harness.createdNotifications.length, 0)
  } finally {
    harness.restore()
  }
})

test('blocks invitations when members and active invites reach the effective plan limit', async () => {
  for (const counts of [
    { memberCount: 1, pendingInvitationCount: 0 },
    { memberCount: 0, pendingInvitationCount: 1 },
  ]) {
    const harness = setupMocks(counts)

    try {
      const response = await sendRequest({
        token: createAuthToken(),
        body: { email: INVITEE_EMAIL },
      })

      assert.equal(response.status, 403)
      assert.equal(harness.createdInvitations.length, 0)
      assert.equal(harness.createdNotifications.length, 0)
      assert.deepEqual(
        harness.countQueries.map(({ type }) => type).sort(),
        ['invitations', 'members'],
      )
      const memberQuery = harness.countQueries.find(
        ({ type }) => type === 'members',
      ).filter
      assert.equal(memberQuery.userId.$ne.toString(), OWNER_ID)
    } finally {
      harness.restore()
    }
  }
})

test('rejects invalid email addresses and self-invitations', async () => {
  const harness = setupMocks()

  try {
    const invalidEmailResponse = await sendRequest({
      token: createAuthToken(),
      body: { email: 'not-an-email' },
    })
    assert.equal(invalidEmailResponse.status, 400)

    const selfInviteResponse = await sendRequest({
      token: createAuthToken(),
      body: { email: ' OWNER@EXAMPLE.TEST ' },
    })
    assert.equal(selfInviteResponse.status, 400)
    assert.equal(harness.createdInvitations.length, 0)
    assert.equal(harness.createdNotifications.length, 0)
  } finally {
    harness.restore()
  }
})

test('rejects duplicate active invitations and existing project members', async () => {
  const duplicateHarness = setupMocks({ activeInvitation: true })

  try {
    const response = await sendRequest({
      token: createAuthToken(),
      body: { email: ` ${INVITEE_EMAIL.toUpperCase()} ` },
    })

    assert.equal(response.status, 409)
    assert.equal(duplicateHarness.createdInvitations.length, 0)
    assert.equal(duplicateHarness.createdNotifications.length, 0)
  } finally {
    duplicateHarness.restore()
  }

  const memberHarness = setupMocks({ existingMember: true })

  try {
    const response = await sendRequest({
      token: createAuthToken(),
      body: { email: INVITEE_EMAIL },
    })

    assert.equal(response.status, 409)
    assert.equal(memberHarness.createdInvitations.length, 0)
    assert.equal(memberHarness.createdNotifications.length, 0)
  } finally {
    memberHarness.restore()
  }
})

test('creates an invitation notification without exposing a JWT', async () => {
  const harness = setupMocks()

  try {
    const response = await sendRequest({
      token: createAuthToken(),
      body: { email: ` ${INVITEE_EMAIL.toUpperCase()} ` },
    })

    assert.equal(response.status, 201)
    assert.equal(harness.createdInvitations.length, 1)
    assert.equal(harness.createdNotifications.length, 1)
    const invitation = harness.createdInvitations[0]
    const notification = harness.createdNotifications[0]

    assert.equal(invitation.email, INVITEE_EMAIL)
    assert.equal(invitation.status, 'pending')
    assert.equal(notification.user.toString(), INVITEE_ID)
    assert.equal(notification.type, 'team_invitation')
    assert.equal(notification.invitationId.toString(), invitation._id.toString())
    assert.equal(notification.inviterName, 'Project Owner')
    assert.equal(notification.projectName, 'Shared project')
    assert.match(notification.message, /Project Owner/)
    assert.match(notification.message, /Shared project/)
    assert.ok(invitation.expiresAt > new Date())
    assert.ok(
      invitation.expiresAt.getTime() <=
        Date.now() + 24 * 60 * 60 * 1000,
    )
    assert.equal(
      response.body.data.invitation.tokenId,
      invitation.tokenId,
    )
    assert.equal(
      Object.hasOwn(response.body.data, 'invitationLink'),
      false,
    )
    assert.equal(Object.hasOwn(response.body.data, 'token'), false)
  } finally {
    harness.restore()
  }
})

test('rolls back a pending invitation when notification creation fails', async () => {
  const harness = setupMocks({
    notificationFailure: Object.assign(
      new Error('Notification insert failed'),
      { code: 11000 },
    ),
  })

  try {
    const response = await sendRequest({
      token: createAuthToken(),
      body: { email: INVITEE_EMAIL },
    })

    assert.equal(response.status, 503)
    assert.equal(response.body.success, false)
    assert.equal(harness.createdInvitations[0].status, 'revoked')
    assert.equal(harness.createdNotifications.length, 0)
    assert.equal(harness.rollbackQueries.length, 1)
  } finally {
    harness.restore()
  }
})

test('deletes the invitation if status rollback fails', async () => {
  const harness = setupMocks({
    notificationFailure: new Error('Notification insert failed'),
    rollbackUpdateFailure: Object.assign(
      new Error('Mongo unavailable'),
      { code: 'ECONNRESET' },
    ),
  })

  try {
    const response = await sendRequest({
      token: createAuthToken(),
      body: { email: INVITEE_EMAIL },
    })

    assert.equal(response.status, 503)
    assert.equal(harness.createdInvitations.length, 0)
    assert.equal(harness.createdNotifications.length, 0)
  } finally {
    harness.restore()
  }
})
