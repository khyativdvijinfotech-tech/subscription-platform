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
  process.env.JWT_SECRET || 'test_auth_secret_for_decline'
process.env.JWT_INVITE_SECRET =
  process.env.JWT_INVITE_SECRET || 'test_invite_secret_for_decline'

const USER_ID = '507f1f77bcf86cd799439013'
const INVITATION_ID = '507f1f77bcf86cd799439014'
const INVITEE_EMAIL = 'invitee@example.test'
const TOKEN_ID = 'decline-invitation-token'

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

const createAuthToken = () =>
  jwt.sign(
    { sub: USER_ID, role: 'user' },
    process.env.JWT_SECRET,
    { expiresIn: '15m' },
  )

const createInvitationToken = ({
  invitationId = INVITATION_ID,
  email = INVITEE_EMAIL,
  tokenId = TOKEN_ID,
  secret = process.env.JWT_INVITE_SECRET,
  expiresIn = '24h',
} = {}) =>
  jwt.sign(
    { invitationId, email, tokenId },
    secret,
    { expiresIn },
  )

const sendDeclineRequest = async ({
  token = createInvitationToken(),
  authToken = createAuthToken(),
  invitationId = INVITATION_ID,
} = {}) => {
  const headers = {}

  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`
  }

  headers['Content-Type'] = 'application/json'

  const response = await fetch(
    `${baseUrl}/api/invitations/${invitationId}/decline`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({ token }),
    },
  )

  return {
    status: response.status,
    body: await response.json(),
  }
}

const requestActionToken = async () => {
  const response = await fetch(
    `${baseUrl}/api/invitations/${INVITATION_ID}/action-token`,
    {
      headers: {
        Authorization: `Bearer ${createAuthToken()}`,
      },
    },
  )

  return {
    status: response.status,
    body: await response.json(),
  }
}

const makeQuery = (value) => ({
  select() {
    return this
  },
  then(resolve, reject) {
    const result = typeof value === 'function' ? value() : value
    return Promise.resolve(result).then(resolve, reject)
  },
})

const setupMocks = ({
  invitationStatus = 'pending',
  invitationExpiresAt = new Date(Date.now() + 60 * 60 * 1000),
  invitationTokenId = TOKEN_ID,
  invitationEmail = INVITEE_EMAIL,
  userEmail = INVITEE_EMAIL,
  synchronizeReads = false,
} = {}) => {
  const invitation = {
    _id: new mongoose.Types.ObjectId(INVITATION_ID),
    email: invitationEmail,
    status: invitationStatus,
    expiresAt: invitationExpiresAt,
    tokenId: invitationTokenId,
  }
  const user = {
    _id: new mongoose.Types.ObjectId(USER_ID),
    email: userEmail,
  }
  const updateCalls = []
  const originalFindById = TeamInvitation.findById
  const originalUpdateOne = TeamInvitation.updateOne
  const originalUserFindById = User.findById
  let reads = 0
  let releaseReads
  const readsBarrier = new Promise((resolve) => {
    releaseReads = resolve
  })

  TeamInvitation.findById = (id) => {
    assert.equal(id, INVITATION_ID)
    return makeQuery(async () => {
      if (!synchronizeReads) {
        return invitation
      }

      reads += 1
      const snapshot = { ...invitation }
      if (reads === 2) {
        releaseReads()
      }
      await readsBarrier
      return snapshot
    })
  }
  TeamInvitation.updateOne = async (filter, update) => {
    updateCalls.push({ filter, update })
    if (
      filter._id.toString() !== invitation._id.toString() ||
      filter.tokenId !== invitation.tokenId ||
      invitation.status !== filter.status ||
      invitation.email !== filter.email ||
      invitation.expiresAt <= filter.expiresAt.$gt
    ) {
      return { matchedCount: 0, modifiedCount: 0 }
    }

    invitation.status = update.$set.status
    return { matchedCount: 1, modifiedCount: 1 }
  }
  User.findById = (id) =>
    makeQuery(id.toString() === USER_ID ? user : null)

  return {
    invitation,
    updateCalls,
    restore() {
      TeamInvitation.findById = originalFindById
      TeamInvitation.updateOne = originalUpdateOne
      User.findById = originalUserFindById
    },
  }
}

test('requires authentication to decline an invitation', async () => {
  const response = await sendDeclineRequest({ authToken: '' })
  assert.equal(response.status, 401)
})

test('rejects invalid and expired invitation JWTs', async () => {
  const harness = setupMocks()

  try {
    const invalidResponse = await sendDeclineRequest({
      token: createInvitationToken({ secret: 'invalid-secret' }),
    })
    assert.equal(invalidResponse.status, 401)

    const expiredResponse = await sendDeclineRequest({
      token: createInvitationToken({ expiresIn: -1 }),
    })
    assert.equal(expiredResponse.status, 401)
    assert.equal(harness.updateCalls.length, 0)
  } finally {
    harness.restore()
  }
})

test('rejects invitation IDs and token IDs that do not match', async () => {
  const harness = setupMocks()

  try {
    const idResponse = await sendDeclineRequest({
      token: createInvitationToken({
        invitationId: '507f1f77bcf86cd799439099',
      }),
    })
    assert.equal(idResponse.status, 401)

    const tokenIdResponse = await sendDeclineRequest({
      token: createInvitationToken({ tokenId: 'different-token-id' }),
    })
    assert.equal(tokenIdResponse.status, 401)
    assert.equal(harness.updateCalls.length, 0)
  } finally {
    harness.restore()
  }
})

test('rejects email mismatches and expired database invitations', async () => {
  const emailHarness = setupMocks({
    userEmail: 'someone-else@example.test',
  })

  try {
    const response = await sendDeclineRequest()
    assert.equal(response.status, 403)
    assert.equal(emailHarness.updateCalls.length, 0)
  } finally {
    emailHarness.restore()
  }

  const expiryHarness = setupMocks({
    invitationExpiresAt: new Date(Date.now() - 1000),
  })

  try {
    const response = await sendDeclineRequest()
    assert.equal(response.status, 410)
    assert.equal(expiryHarness.updateCalls.length, 0)
  } finally {
    expiryHarness.restore()
  }
})

test('rejects accepted, declined, or revoked invitations', async () => {
  for (const invitationStatus of [
    'accepted',
    'declined',
    'revoked',
  ]) {
    const harness = setupMocks({ invitationStatus })

    try {
      const response = await sendDeclineRequest()
      assert.equal(response.status, 409)
      assert.equal(harness.updateCalls.length, 0)
    } finally {
      harness.restore()
    }
  }
})

test('declines a pending invitation with a conditional status update', async () => {
  const harness = setupMocks()

  try {
    const response = await sendDeclineRequest()

    assert.equal(response.status, 200)
    assert.equal(harness.invitation.status, 'declined')
    assert.deepEqual(response.body.data.invitation, {
      id: INVITATION_ID,
      status: 'declined',
    })
    assert.equal(harness.updateCalls.length, 1)
    const { filter, update } = harness.updateCalls[0]
    assert.equal(filter.status, 'pending')
    assert.equal(filter.tokenId, TOKEN_ID)
    assert.ok(filter.expiresAt.$gt instanceof Date)
    assert.deepEqual(update, { $set: { status: 'declined' } })
  } finally {
    harness.restore()
  }
})

test('invitee can decline from the dashboard using an action token', async () => {
  const harness = setupMocks()

  try {
    const tokenResponse = await requestActionToken()
    assert.equal(tokenResponse.status, 200)

    const response = await sendDeclineRequest({
      token: tokenResponse.body.data.token,
    })

    assert.equal(response.status, 200)
    assert.equal(harness.invitation.status, 'declined')
    assert.equal(harness.updateCalls.length, 1)
  } finally {
    harness.restore()
  }
})

test('prevents duplicate and concurrent decline requests', async () => {
  const sequentialHarness = setupMocks()

  try {
    const firstResponse = await sendDeclineRequest()
    const secondResponse = await sendDeclineRequest()

    assert.equal(firstResponse.status, 200)
    assert.equal(secondResponse.status, 409)
    assert.equal(sequentialHarness.updateCalls.length, 1)
  } finally {
    sequentialHarness.restore()
  }

  const concurrentHarness = setupMocks({ synchronizeReads: true })

  try {
    const responses = await Promise.all([
      sendDeclineRequest(),
      sendDeclineRequest(),
    ])

    assert.deepEqual(
      responses.map(({ status }) => status).sort(),
      [200, 409],
    )
    assert.equal(concurrentHarness.invitation.status, 'declined')
    assert.equal(
      concurrentHarness.updateCalls.filter(
        ({ update }) => update.$set.status === 'declined',
      ).length,
      2,
    )
  } finally {
    concurrentHarness.restore()
  }
})
