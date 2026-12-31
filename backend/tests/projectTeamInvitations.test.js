import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import projectRoutes from '../routes/projectRoutes.js'
import Project from '../models/Project.js'
import TeamInvitation from '../models/TeamInvitation.js'

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_auth_secret_for_project_invitations'

const OWNER_ID = '507f1f77bcf86cd799439011'
const OTHER_USER_ID = '507f1f77bcf86cd799439013'
const PROJECT_ID = '507f1f77bcf86cd799439012'
const INVITATION_ID = '507f1f77bcf86cd799439014'

const app = express()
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

const sendRequest = async ({
  projectId = PROJECT_ID,
  authUserId = OWNER_ID,
  authenticated = true,
} = {}) => {
  const headers = {}

  if (authenticated) {
    headers.Authorization = `Bearer ${createAuthToken(authUserId)}`
  }

  const response = await fetch(
    `${baseUrl}/api/projects/${projectId}/invitations`,
    { headers },
  )

  return {
    status: response.status,
    body: await response.json(),
  }
}

const setupMocks = ({ projectOwned = true } = {}) => {
  const project = {
    _id: new mongoose.Types.ObjectId(PROJECT_ID),
  }
  const invitations = [
    {
      _id: new mongoose.Types.ObjectId(INVITATION_ID),
      email: 'invitee@example.test',
      status: 'pending',
      expiresAt: new Date('2027-01-01T00:00:00.000Z'),
      createdAt: new Date('2026-12-30T00:00:00.000Z'),
      tokenId: 'must-not-be-returned',
    },
  ]
  const originalMethods = {
    projectFindOne: Project.findOne,
    invitationFind: TeamInvitation.find,
  }
  const calls = []

  Project.findOne = async (filter) => {
    calls.push({ type: 'project', filter })
    return projectOwned && filter.user === OWNER_ID ? project : null
  }
  TeamInvitation.find = (filter) => {
    calls.push({ type: 'find', filter })
    return {
      selectedFields: '',
      sortFields: null,
      select(fields) {
        this.selectedFields = fields
        calls.push({ type: 'select', fields })
        return this
      },
      sort(fields) {
        this.sortFields = fields
        calls.push({ type: 'sort', fields })
        return this
      },
      then(resolve, reject) {
        return Promise.resolve(invitations).then(resolve, reject)
      },
    }
  }

  return {
    calls,
    restore() {
      Project.findOne = originalMethods.projectFindOne
      TeamInvitation.find = originalMethods.invitationFind
    },
  }
}

test('requires authentication to list project invitations', async () => {
  const response = await sendRequest({ authenticated: false })
  assert.equal(response.status, 401)
})

test('project owner sees pending invitations without token data', async () => {
  const harness = setupMocks()

  try {
    const response = await sendRequest()

    assert.equal(response.status, 200)
    assert.deepEqual(response.body.data.invitations, [
      {
        id: INVITATION_ID,
        email: 'invitee@example.test',
        status: 'pending',
        expiresAt: '2027-01-01T00:00:00.000Z',
        createdAt: '2026-12-30T00:00:00.000Z',
      },
    ])
    assert.equal(JSON.stringify(response.body).includes('tokenId'), false)
    assert.equal(
      JSON.stringify(response.body).includes('must-not-be-returned'),
      false,
    )
    assert.deepEqual(
      harness.calls.find(({ type }) => type === 'find').filter,
      {
        projectId: new mongoose.Types.ObjectId(PROJECT_ID),
        status: 'pending',
      },
    )
    assert.equal(
      harness.calls.find(({ type }) => type === 'select').fields,
      'email status expiresAt createdAt',
    )
  } finally {
    harness.restore()
  }
})

test('non-owners cannot list project invitations', async () => {
  const harness = setupMocks({ projectOwned: false })

  try {
    const response = await sendRequest({ authUserId: OTHER_USER_ID })

    assert.equal(response.status, 404)
    assert.equal(
      harness.calls.some(({ type }) => type === 'find'),
      false,
    )
  } finally {
    harness.restore()
  }
})

test('rejects invalid project IDs before querying ownership', async () => {
  const harness = setupMocks()

  try {
    const response = await sendRequest({ projectId: 'invalid-project-id' })

    assert.equal(response.status, 400)
    assert.equal(harness.calls.length, 0)
  } finally {
    harness.restore()
  }
})
