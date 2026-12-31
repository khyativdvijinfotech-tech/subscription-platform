import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import invitationRoutes from '../routes/invitationRoutes.js'
import Project from '../models/Project.js'
import TeamInvitation from '../models/TeamInvitation.js'

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_auth_secret_for_revoke'
process.env.JWT_INVITE_SECRET =
  process.env.JWT_INVITE_SECRET || 'test_invite_secret_for_revoke'

const OWNER_ID = '507f1f77bcf86cd799439011'
const OTHER_USER_ID = '507f1f77bcf86cd799439013'
const PROJECT_ID = '507f1f77bcf86cd799439012'
const INVITATION_ID = '507f1f77bcf86cd799439014'
const INVITEE_EMAIL = 'invitee@example.test'
const TOKEN_ID = 'revoke-invitation-token'

const app = express()
app.use(express.json())
app.use('/api/invitations', invitationRoutes)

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

const createInvitationToken = () =>
  jwt.sign(
    {
      invitationId: INVITATION_ID,
      email: INVITEE_EMAIL,
      tokenId: TOKEN_ID,
    },
    process.env.JWT_INVITE_SECRET,
    { expiresIn: '24h' },
  )

const sendRequest = async ({
  method = 'DELETE',
  id = INVITATION_ID,
  userId = OWNER_ID,
  body,
} = {}) => {
  const headers = {}

  if (userId) {
    headers.Authorization = `Bearer ${createAuthToken(userId)}`
  }

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  const path =
    method === 'POST'
      ? `/api/invitations/${id}/accept`
      : `/api/invitations/${id}`
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  return {
    status: response.status,
    body: await response.json(),
  }
}

const setupMocks = ({
  invitationStatus = 'pending',
  projectOwnerId = OWNER_ID,
} = {}) => {
  const invitation = {
    _id: new mongoose.Types.ObjectId(INVITATION_ID),
    projectId: new mongoose.Types.ObjectId(PROJECT_ID),
    email: INVITEE_EMAIL,
    status: invitationStatus,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    tokenId: TOKEN_ID,
  }
  const project = {
    _id: new mongoose.Types.ObjectId(PROJECT_ID),
    user: new mongoose.Types.ObjectId(projectOwnerId),
  }
  const updateCalls = []
  const originalStartSession = mongoose.startSession
  const originalInvitationFindById = TeamInvitation.findById
  const originalInvitationUpdateOne = TeamInvitation.updateOne
  const originalProjectFindById = Project.findById

  TeamInvitation.findById = (id) => {
    assert.equal(id, INVITATION_ID)
    return {
      session() {
        return this
      },
      then(resolve, reject) {
        return Promise.resolve(invitation).then(resolve, reject)
      },
    }
  }
  mongoose.startSession = async () => ({
    withTransaction: async (callback) => callback(),
    endSession: async () => {},
  })
  TeamInvitation.updateOne = async (filter, update) => {
    updateCalls.push({ filter, update })

    if (
      filter._id.toString() !== invitation._id.toString() ||
      filter.projectId.toString() !== invitation.projectId.toString() ||
      filter.status !== 'pending' ||
      invitation.status !== filter.status
    ) {
      return { matchedCount: 0, modifiedCount: 0 }
    }

    invitation.status = update.$set.status
    return { matchedCount: 1, modifiedCount: 1 }
  }
  Project.findById = async (id) => {
    assert.equal(id.toString(), PROJECT_ID)
    return project
  }

  return {
    invitation,
    updateCalls,
    restore() {
      mongoose.startSession = originalStartSession
      TeamInvitation.findById = originalInvitationFindById
      TeamInvitation.updateOne = originalInvitationUpdateOne
      Project.findById = originalProjectFindById
    },
  }
}

test('requires authentication to revoke an invitation', async () => {
  const response = await sendRequest({ userId: '' })
  assert.equal(response.status, 401)
})

test('rejects invalid invitation IDs', async () => {
  const response = await sendRequest({ id: 'not-an-object-id' })
  assert.equal(response.status, 400)
})

test('only the project owner can revoke the invitation', async () => {
  const harness = setupMocks()

  try {
    const response = await sendRequest({ userId: OTHER_USER_ID })
    assert.equal(response.status, 403)
    assert.equal(harness.invitation.status, 'pending')
    assert.equal(harness.updateCalls.length, 0)
  } finally {
    harness.restore()
  }
})

test('revokes a pending invitation without deleting the record', async () => {
  const harness = setupMocks()

  try {
    const response = await sendRequest()

    assert.equal(response.status, 200)
    assert.equal(response.body.data.invitation.id, INVITATION_ID)
    assert.equal(response.body.data.invitation.status, 'revoked')
    assert.equal(harness.invitation.status, 'revoked')
    assert.equal(harness.updateCalls.length, 1)
    assert.equal(harness.updateCalls[0].filter.status, 'pending')
    assert.deepEqual(harness.updateCalls[0].update, {
      $set: { status: 'revoked' },
    })
  } finally {
    harness.restore()
  }
})

test('rejects accepted invitations and duplicate revocation requests', async () => {
  const acceptedHarness = setupMocks({
    invitationStatus: 'accepted',
  })

  try {
    const response = await sendRequest()
    assert.equal(response.status, 409)
    assert.equal(acceptedHarness.updateCalls.length, 0)
  } finally {
    acceptedHarness.restore()
  }

  const duplicateHarness = setupMocks()

  try {
    const firstResponse = await sendRequest()
    const secondResponse = await sendRequest()

    assert.equal(firstResponse.status, 200)
    assert.equal(secondResponse.status, 409)
    assert.equal(duplicateHarness.invitation.status, 'revoked')
    assert.equal(duplicateHarness.updateCalls.length, 1)
  } finally {
    duplicateHarness.restore()
  }
})

test('the revoked invitation JWT cannot be used to accept the invitation', async () => {
  const harness = setupMocks()

  try {
    const revokeResponse = await sendRequest()
    assert.equal(revokeResponse.status, 200)

    const acceptResponse = await sendRequest({
      method: 'POST',
      userId: OTHER_USER_ID,
      body: { token: createInvitationToken() },
    })

    assert.equal(acceptResponse.status, 409)
    assert.equal(harness.invitation.status, 'revoked')
  } finally {
    harness.restore()
  }
})
