import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import invitationRoutes from '../routes/invitationRoutes.js'
import TeamInvitation from '../models/TeamInvitation.js'
import User from '../models/User.js'

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_auth_secret_for_action_token'
process.env.JWT_INVITE_SECRET =
  process.env.JWT_INVITE_SECRET || 'test_invite_secret_for_action_token'

const INVITEE_ID = '507f1f77bcf86cd799439013'
const OTHER_USER_ID = '507f1f77bcf86cd799439015'
const INVITATION_ID = '507f1f77bcf86cd799439014'
const INVITEE_EMAIL = 'invitee@example.test'
const TOKEN_ID = 'stored-invitation-token-id'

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

const createAuthToken = (userId = INVITEE_ID) =>
  jwt.sign(
    { sub: userId, role: 'user' },
    process.env.JWT_SECRET,
    { expiresIn: '15m' },
  )

const requestActionToken = async ({
  id = INVITATION_ID,
  userId = INVITEE_ID,
} = {}) => {
  const headers = {}

  if (userId) {
    headers.Authorization = `Bearer ${createAuthToken(userId)}`
  }

  const response = await fetch(
    `${baseUrl}/api/invitations/${id}/action-token`,
    { headers },
  )

  return {
    status: response.status,
    body: await response.json(),
  }
}

const setupMocks = ({
  status = 'pending',
  expiresAt = new Date(Date.now() + 60 * 60 * 1000),
  userEmail = INVITEE_EMAIL,
} = {}) => {
  const invitation = {
    _id: new mongoose.Types.ObjectId(INVITATION_ID),
    email: INVITEE_EMAIL,
    tokenId: TOKEN_ID,
    status,
    expiresAt,
  }
  const user = { email: userEmail }
  const originalInvitationFindById = TeamInvitation.findById
  const originalUserFindById = User.findById

  TeamInvitation.findById = (id) => {
    assert.equal(id, INVITATION_ID)
    return {
      select: async (fields) => {
        assert.equal(fields, 'email tokenId status expiresAt')
        return invitation
      },
    }
  }
  User.findById = (id) => ({
    select: async (fields) => {
      assert.equal(fields, 'email')
      return id.toString() === INVITEE_ID ? user : null
    },
  })

  return {
    invitation,
    restore() {
      TeamInvitation.findById = originalInvitationFindById
      User.findById = originalUserFindById
    },
  }
}

test('requires authentication to retrieve an invitation action token', async () => {
  const response = await requestActionToken({ userId: '' })
  assert.equal(response.status, 401)
})

test('only the registered invitee can retrieve a short-lived action token', async () => {
  const harness = setupMocks()

  try {
    const response = await requestActionToken()

    assert.equal(response.status, 200)
    const payload = jwt.verify(
      response.body.data.token,
      process.env.JWT_INVITE_SECRET,
      { algorithms: ['HS256'] },
    )
    assert.equal(payload.invitationId, INVITATION_ID)
    assert.equal(payload.email, INVITEE_EMAIL)
    assert.equal(payload.tokenId, TOKEN_ID)
    assert.ok(payload.exp - payload.iat <= 10 * 60)
    assert.ok(
      payload.exp * 1000 <= harness.invitation.expiresAt.getTime(),
    )

    const unauthorized = await requestActionToken({
      userId: OTHER_USER_ID,
    })
    assert.equal(unauthorized.status, 404)
    assert.equal(unauthorized.body.data, undefined)
  } finally {
    harness.restore()
  }
})

test('rejects expired, revoked, and declined invitations', async () => {
  for (const options of [
    { expiresAt: new Date(Date.now() - 1000), expectedStatus: 410 },
    { status: 'revoked', expectedStatus: 409 },
    { status: 'declined', expectedStatus: 409 },
    { status: 'accepted', expectedStatus: 409 },
  ]) {
    const harness = setupMocks(options)

    try {
      const response = await requestActionToken()
      assert.equal(response.status, options.expectedStatus)
      assert.equal(response.body.data, undefined)
    } finally {
      harness.restore()
    }
  }
})

test('rejects an invitation action request for a different account', async () => {
  const harness = setupMocks({ userEmail: 'other@example.test' })

  try {
    const response = await requestActionToken()
    assert.equal(response.status, 404)
    assert.equal(response.body.data, undefined)
  } finally {
    harness.restore()
  }
})
