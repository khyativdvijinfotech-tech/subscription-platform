import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import notificationRoutes from '../routes/notificationRoutes.js'
import Notification from '../models/Notification.js'
import TeamInvitation from '../models/TeamInvitation.js'

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_auth_secret_for_notifications'

const INVITEE_ID = '507f1f77bcf86cd799439013'
const INVITATION_ID = '507f1f77bcf86cd799439014'
const NOTIFICATION_ID = '507f1f77bcf86cd799439016'
const PRIVATE_TOKEN_ID = 'must-not-be-returned'

const app = express()
app.use('/api/notifications', notificationRoutes)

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

const requestNotifications = async (userId = INVITEE_ID) => {
  const headers = {}

  if (userId) {
    headers.Authorization = `Bearer ${createAuthToken(userId)}`
  }

  const response = await fetch(`${baseUrl}/api/notifications`, {
    headers,
  })

  return {
    status: response.status,
    body: await response.json(),
  }
}

const makeQuery = (value) => ({
  select() {
    return this
  },
  sort() {
    return this
  },
  then(resolve, reject) {
    return Promise.resolve(value).then(resolve, reject)
  },
})

test('notification schema supports invitation fields without changing subscription requirements', async () => {
  const invitationNotification = new Notification({
    user: new mongoose.Types.ObjectId(INVITEE_ID),
    type: 'team_invitation',
    message: 'Project Owner invited you to join "Design Review".',
    invitationId: new mongoose.Types.ObjectId(INVITATION_ID),
    inviterName: 'Project Owner',
    projectName: 'Design Review',
  })

  await assert.doesNotReject(() => invitationNotification.validate())

  const paymentNotification = new Notification({
    user: new mongoose.Types.ObjectId(INVITEE_ID),
    type: 'payment_failed',
    message: 'Payment failed.',
    subscriptionId: 'sub_test',
  })

  await assert.doesNotReject(() => paymentNotification.validate())

  const invalidPaymentNotification = new Notification({
    user: new mongoose.Types.ObjectId(INVITEE_ID),
    type: 'payment_failed',
    message: 'Payment failed.',
  })

  await assert.rejects(
    () => invalidPaymentNotification.validate(),
    /subscriptionId/,
  )
})

const setupMocks = ({
  invitationStatus = 'pending',
  expiresAt = new Date(Date.now() + 60 * 60 * 1000),
} = {}) => {
  const notification = {
    _id: new mongoose.Types.ObjectId(NOTIFICATION_ID),
    user: new mongoose.Types.ObjectId(INVITEE_ID),
    type: 'team_invitation',
    message: 'Project Owner invited you to join "Design Review".',
    isRead: false,
    createdAt: new Date(),
    invitationId: new mongoose.Types.ObjectId(INVITATION_ID),
    inviterName: 'Project Owner',
    projectName: 'Design Review',
  }
  const invitation = {
    _id: new mongoose.Types.ObjectId(INVITATION_ID),
    status: invitationStatus,
    expiresAt,
    tokenId: PRIVATE_TOKEN_ID,
  }
  const originalNotificationFind = Notification.find
  const originalInvitationFind = TeamInvitation.find

  Notification.find = (filter) => {
    assert.equal(filter.user.toString(), INVITEE_ID)
    return makeQuery([notification])
  }
  TeamInvitation.find = (filter) => {
    assert.deepEqual(
      filter._id.$in.map((id) => id.toString()),
      [INVITATION_ID],
    )
    return makeQuery([invitation])
  }

  return {
    restore() {
      Notification.find = originalNotificationFind
      TeamInvitation.find = originalInvitationFind
    },
  }
}

test('requires authentication to list notifications', async () => {
  const response = await requestNotifications('')
  assert.equal(response.status, 401)
})

test('returns invited-user action metadata but never returns invitation tokens', async () => {
  const harness = setupMocks()

  try {
    const response = await requestNotifications()

    assert.equal(response.status, 200)
    const notification = response.body.data.notifications[0]
    assert.equal(notification.invitationId, INVITATION_ID)
    assert.equal(notification.inviterName, 'Project Owner')
    assert.equal(notification.projectName, 'Design Review')
    assert.equal(notification.invitationStatus, 'pending')
    assert.deepEqual(notification.actions, ['accept', 'decline'])
    assert.equal(
      JSON.stringify(response.body).includes(PRIVATE_TOKEN_ID),
      false,
    )
    assert.equal(
      JSON.stringify(response.body).includes('token'),
      false,
    )
  } finally {
    harness.restore()
  }
})

test('does not offer actions for expired or revoked invitations', async () => {
  for (const options of [
    { invitationStatus: 'revoked', expectedStatus: 'revoked' },
    {
      invitationStatus: 'pending',
      expiresAt: new Date(Date.now() - 1000),
      expectedStatus: 'expired',
    },
  ]) {
    const harness = setupMocks(options)

    try {
      const response = await requestNotifications()
      const notification = response.body.data.notifications[0]
      assert.equal(notification.invitationStatus, options.expectedStatus)
      assert.deepEqual(notification.actions, [])
    } finally {
      harness.restore()
    }
  }
})
