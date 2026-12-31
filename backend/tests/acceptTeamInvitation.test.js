import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import invitationRoutes from '../routes/invitationRoutes.js'
import Project from '../models/Project.js'
import TeamInvitation from '../models/TeamInvitation.js'
import TeamMember from '../models/TeamMember.js'
import User from '../models/User.js'

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_auth_secret_for_acceptance'
process.env.JWT_INVITE_SECRET =
  process.env.JWT_INVITE_SECRET || 'test_invite_secret_for_acceptance'

const OWNER_ID = '507f1f77bcf86cd799439011'
const INVITEE_ID = '507f1f77bcf86cd799439013'
const PROJECT_ID = '507f1f77bcf86cd799439012'
const INVITATION_ID = '507f1f77bcf86cd799439014'
const INVITEE_EMAIL = 'invitee@example.test'
const TOKEN_ID = 'invitation-token-id'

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
    { sub: INVITEE_ID, role: 'user' },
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

const sendAcceptRequest = async ({
  token = createInvitationToken(),
  authToken = createAuthToken(),
  invitationId = INVITATION_ID,
}) => {
  const response = await fetch(
    `${baseUrl}/api/invitations/${invitationId}/accept`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${authToken}`,
        'Content-Type': 'application/json',
      },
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

const makeQuery = (value, sessionCalls) => ({
  select() {
    return this
  },
  session(session) {
    sessionCalls.push(session)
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
  existingMembership = false,
  ownerPlan = 'monthly',
  ownerStatus = 'active',
  ownerStorageLimit,
  memberCount = 0,
  pendingInvitationCount = 1,
  transactionError = null,
  synchronizeReads = false,
} = {}) => {
  const ownerId = new mongoose.Types.ObjectId(OWNER_ID)
  const inviteeId = new mongoose.Types.ObjectId(INVITEE_ID)
  const projectId = new mongoose.Types.ObjectId(PROJECT_ID)
  const invitation = {
    _id: new mongoose.Types.ObjectId(INVITATION_ID),
    projectId,
    email: invitationEmail,
    status: invitationStatus,
    expiresAt: invitationExpiresAt,
    tokenId: invitationTokenId,
  }
  const owner = {
    _id: ownerId,
    plan: ownerPlan,
    subscriptionStatus: ownerStatus,
  }

  if (ownerStorageLimit !== undefined) {
    owner.storageLimit = ownerStorageLimit
  }

  const invitee = {
    _id: inviteeId,
    email: userEmail,
  }
  const memberships = []
  const sessionCalls = []
  const originalMethods = {
    startSession: mongoose.startSession,
    invitationFindById: TeamInvitation.findById,
    invitationUpdateOne: TeamInvitation.updateOne,
    invitationCountDocuments: TeamInvitation.countDocuments,
    projectFindById: Project.findById,
    projectDistinct: Project.distinct,
    userFindById: User.findById,
    memberFindOne: TeamMember.findOne,
    memberCountDocuments: TeamMember.countDocuments,
    memberCreate: TeamMember.create,
    memberDeleteOne: TeamMember.deleteOne,
  }

  let invitationReadCount = 0
  let membershipReadCount = 0
  let releaseInvitationReads
  let releaseMembershipReads
  const invitationReadsBarrier = new Promise((resolve) => {
    releaseInvitationReads = resolve
  })
  const membershipReadsBarrier = new Promise((resolve) => {
    releaseMembershipReads = resolve
  })

  mongoose.startSession = async () => ({
    withTransaction: async (callback) => {
      if (transactionError) {
        throw transactionError
      }

      return callback()
    },
    endSession: async () => {},
  })

  TeamInvitation.findById = (id) => {
    assert.equal(id, INVITATION_ID)
    return makeQuery(async () => {
      if (synchronizeReads) {
        invitationReadCount += 1
        const snapshot = { ...invitation }
        if (invitationReadCount === 2) {
          releaseInvitationReads()
        }
        await invitationReadsBarrier
        return snapshot
      }

      return invitation
    }, sessionCalls)
  }
  TeamInvitation.updateOne = async (filter, update, options) => {
    if (options?.session) {
      sessionCalls.push(options.session)
    }

    if (
      invitation._id.toString() !== filter._id.toString() ||
      invitation.tokenId !== filter.tokenId ||
      invitation.status !== filter.status ||
      invitation.expiresAt <= filter.expiresAt.$gt
    ) {
      return { matchedCount: 0, modifiedCount: 0 }
    }

    invitation.status = update.$set.status
    return { matchedCount: 1, modifiedCount: 1 }
  }
  TeamInvitation.countDocuments = (filter) => {
    assert.equal(filter.status, 'pending')
    assert.ok(filter.expiresAt.$gt instanceof Date)
    return makeQuery(pendingInvitationCount, sessionCalls)
  }
  Project.findById = (id) => {
    assert.equal(id.toString(), PROJECT_ID)
    return makeQuery(
      { _id: projectId, user: ownerId },
      sessionCalls,
    )
  }
  Project.distinct = (field, filter) => {
    assert.equal(field, '_id')
    assert.equal(filter.user, ownerId)
    return makeQuery([projectId], sessionCalls)
  }
  User.findById = (id) =>
    makeQuery(
      id.toString() === INVITEE_ID
        ? invitee
        : id.toString() === OWNER_ID
          ? owner
          : null,
      sessionCalls,
    )
  TeamMember.findOne = (filter) => {
    assert.equal(filter.projectId, projectId)

    if (!synchronizeReads) {
      return makeQuery(
        existingMembership ? { _id: 'existing-member' } : null,
        sessionCalls,
      )
    }

    return makeQuery(async () => {
      membershipReadCount += 1
      if (membershipReadCount === 2) {
        releaseMembershipReads()
      }
      await membershipReadsBarrier
      return null
    }, sessionCalls)
  }
  TeamMember.countDocuments = (filter) => {
    assert.equal(filter.userId.$ne, ownerId)
    return makeQuery(memberCount, sessionCalls)
  }
  TeamMember.create = async (documents, options) => {
    if (options?.session) {
      sessionCalls.push(options.session)
    }

    const data = documents[0]
    if (
      memberships.some(
        (member) =>
          member.projectId.toString() === data.projectId.toString() &&
          member.userId.toString() === data.userId.toString(),
      )
    ) {
      throw Object.assign(new Error('Duplicate membership.'), {
        code: 11000,
      })
    }

    const membership = {
      ...data,
      _id: new mongoose.Types.ObjectId(),
      joinedAt: new Date(),
    }
    memberships.push(membership)
    return [membership]
  }
  TeamMember.deleteOne = async ({ _id }) => {
    const index = memberships.findIndex(
      (member) => member._id.toString() === _id.toString(),
    )
    if (index !== -1) {
      memberships.splice(index, 1)
    }
    return { deletedCount: index === -1 ? 0 : 1 }
  }

  return {
    invitation,
    memberships,
    sessionCalls,
    restore() {
      mongoose.startSession = originalMethods.startSession
      TeamInvitation.findById =
        originalMethods.invitationFindById
      TeamInvitation.updateOne =
        originalMethods.invitationUpdateOne
      TeamInvitation.countDocuments =
        originalMethods.invitationCountDocuments
      Project.findById = originalMethods.projectFindById
      Project.distinct = originalMethods.projectDistinct
      User.findById = originalMethods.userFindById
      TeamMember.findOne = originalMethods.memberFindOne
      TeamMember.countDocuments =
        originalMethods.memberCountDocuments
      TeamMember.create = originalMethods.memberCreate
      TeamMember.deleteOne = originalMethods.memberDeleteOne
    },
  }
}

test('requires authentication for invitation acceptance', async () => {
  const response = await sendAcceptRequest({ authToken: '' })
  assert.equal(response.status, 401)
})

test('rejects invalid and expired invitation JWTs', async () => {
  const harness = setupMocks()

  try {
    const invalidTokenResponse = await sendAcceptRequest({
      token: createInvitationToken({ secret: 'wrong-secret' }),
    })
    assert.equal(invalidTokenResponse.status, 401)

    const expiredTokenResponse = await sendAcceptRequest({
      token: createInvitationToken({ expiresIn: -1 }),
    })
    assert.equal(expiredTokenResponse.status, 401)
    assert.equal(harness.memberships.length, 0)
  } finally {
    harness.restore()
  }
})

test('rejects a JWT whose invitation ID or token ID does not match', async () => {
  const idHarness = setupMocks()

  try {
    const response = await sendAcceptRequest({
      token: createInvitationToken({
        invitationId: '507f1f77bcf86cd799439099',
      }),
    })
    assert.equal(response.status, 401)
    assert.equal(idHarness.memberships.length, 0)
  } finally {
    idHarness.restore()
  }

  const tokenIdHarness = setupMocks()
  try {
    const response = await sendAcceptRequest({
      token: createInvitationToken({ tokenId: 'different-token-id' }),
    })
    assert.equal(response.status, 401)
    assert.equal(tokenIdHarness.memberships.length, 0)
  } finally {
    tokenIdHarness.restore()
  }
})

test('rejects expired, revoked, declined, and already accepted invitations', async () => {
  const cases = [
    {
      options: {
        invitationExpiresAt: new Date(Date.now() - 1000),
      },
      status: 410,
    },
    {
      options: { invitationStatus: 'revoked' },
      status: 409,
    },
    {
      options: { invitationStatus: 'declined' },
      status: 409,
    },
    {
      options: { invitationStatus: 'accepted' },
      status: 409,
    },
  ]

  for (const { options, status } of cases) {
    const harness = setupMocks(options)

    try {
      const response = await sendAcceptRequest({})
      assert.equal(response.status, status)
      assert.equal(harness.memberships.length, 0)
    } finally {
      harness.restore()
    }
  }
})

test('rejects email mismatches and duplicate project membership', async () => {
  const emailHarness = setupMocks({
    userEmail: 'someone-else@example.test',
  })

  try {
    const response = await sendAcceptRequest({})
    assert.equal(response.status, 403)
    assert.equal(emailHarness.memberships.length, 0)
  } finally {
    emailHarness.restore()
  }

  const memberHarness = setupMocks({ existingMembership: true })

  try {
    const response = await sendAcceptRequest({})
    assert.equal(response.status, 409)
    assert.equal(memberHarness.memberships.length, 0)
  } finally {
    memberHarness.restore()
  }
})

test('rechecks the project owner plan limit before accepting', async () => {
  const harness = setupMocks({
    ownerPlan: 'premium',
    ownerStatus: 'past_due',
    memberCount: 1,
    pendingInvitationCount: 1,
  })

  try {
    const response = await sendAcceptRequest({})
    assert.equal(response.status, 403)
    assert.equal(harness.memberships.length, 0)
    assert.equal(harness.invitation.status, 'pending')
  } finally {
    harness.restore()
  }
})

test('creates a viewer membership and accepts the invitation transactionally', async () => {
  const harness = setupMocks()

  try {
    const response = await sendAcceptRequest({})

    assert.equal(response.status, 200)
    assert.equal(harness.invitation.status, 'accepted')
    assert.equal(harness.memberships.length, 1)
    assert.equal(harness.memberships[0].role, 'viewer')
    assert.equal(
      response.body.data.membership.projectId,
      PROJECT_ID,
    )
    assert.equal(
      response.body.data.membership.userId,
      INVITEE_ID,
    )
    assert.ok(response.body.data.membership.joinedAt)
    assert.ok(harness.sessionCalls.length > 0)
  } finally {
    harness.restore()
  }
})

test('invitee can accept from the dashboard using an action token', async () => {
  const harness = setupMocks()

  try {
    const tokenResponse = await requestActionToken()
    assert.equal(tokenResponse.status, 200)

    const response = await sendAcceptRequest({
      token: tokenResponse.body.data.token,
    })

    assert.equal(response.status, 200)
    assert.equal(response.body.data.membership.role, 'viewer')
    assert.equal(harness.invitation.status, 'accepted')
    assert.equal(harness.memberships.length, 1)
  } finally {
    harness.restore()
  }
})

test('a repeated acceptance cannot create a second membership', async () => {
  const harness = setupMocks()

  try {
    const firstResponse = await sendAcceptRequest({})
    const secondResponse = await sendAcceptRequest({})

    assert.equal(firstResponse.status, 200)
    assert.equal(secondResponse.status, 409)
    assert.equal(harness.memberships.length, 1)
  } finally {
    harness.restore()
  }
})

test('uses the guarded acceptance path when MongoDB transactions are unavailable', async () => {
  const harness = setupMocks({
    transactionError: Object.assign(
      new Error(
        'Transaction numbers are only allowed on a replica set member or mongos.',
      ),
      { code: 20 },
    ),
  })

  try {
    const response = await sendAcceptRequest({})

    assert.equal(response.status, 200)
    assert.equal(harness.invitation.status, 'accepted')
    assert.equal(harness.memberships.length, 1)
    assert.equal(harness.sessionCalls.length, 0)
  } finally {
    harness.restore()
  }
})

test('concurrent standalone acceptance creates only one membership', async () => {
  const harness = setupMocks({
    transactionError: Object.assign(
      new Error(
        'Transaction numbers are only allowed on a replica set member or mongos.',
      ),
      { code: 20 },
    ),
    synchronizeReads: true,
  })

  try {
    const responses = await Promise.all([
      sendAcceptRequest({}),
      sendAcceptRequest({}),
    ])

    assert.deepEqual(
      responses.map(({ status }) => status).sort(),
      [200, 409],
    )
    assert.equal(harness.memberships.length, 1)
    assert.equal(harness.invitation.status, 'accepted')
  } finally {
    harness.restore()
  }
})
