import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import express from 'express'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import projectRoutes from '../routes/projectRoutes.js'
import Project from '../models/Project.js'
import TeamMember from '../models/TeamMember.js'
import User from '../models/User.js'

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test_auth_secret_for_team_members'

const OWNER_ID = '507f1f77bcf86cd799439011'
const OTHER_USER_ID = '507f1f77bcf86cd799439013'
const PROJECT_ID = '507f1f77bcf86cd799439012'
const MEMBER_ID = '507f1f77bcf86cd799439015'
const MEMBER_USER_ID = '507f1f77bcf86cd799439016'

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

const sendRequest = async ({
  method = 'GET',
  projectId = PROJECT_ID,
  memberUserId = MEMBER_USER_ID,
  authUserId = OWNER_ID,
  authenticated = true,
} = {}) => {
  const headers = {}

  if (authenticated) {
    headers.Authorization = `Bearer ${createAuthToken(authUserId)}`
  }

  const path =
    method === 'DELETE'
      ? `/api/projects/${projectId}/members/${memberUserId}`
      : `/api/projects/${projectId}/members`
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
  })

  return {
    status: response.status,
    body: await response.json(),
  }
}

const setupMocks = ({
  projectOwned = true,
  memberships = [
    {
      _id: new mongoose.Types.ObjectId(MEMBER_ID),
      userId: {
        _id: new mongoose.Types.ObjectId(MEMBER_USER_ID),
        name: 'Team User',
        email: 'member@example.test',
        password: 'should-not-be-returned',
        refreshToken: 'should-not-be-returned',
        role: 'admin',
      },
      role: 'editor',
      joinedAt: new Date('2026-01-02T03:04:05.000Z'),
    },
  ],
  membershipPresent = true,
} = {}) => {
  const project = {
    _id: new mongoose.Types.ObjectId(PROJECT_ID),
    user: new mongoose.Types.ObjectId(OWNER_ID),
  }
  const account = {
    _id: new mongoose.Types.ObjectId(MEMBER_USER_ID),
    name: 'Team User',
    email: 'member@example.test',
    password: 'preserved-hash',
  }
  const originalMethods = {
    projectFindOne: Project.findOne,
    memberFind: TeamMember.find,
    memberFindOneAndDelete: TeamMember.findOneAndDelete,
    userFindById: User.findById,
    userDeleteOne: User.deleteOne,
  }
  const queryCalls = []
  let projectLookupCount = 0
  let userDeleteCount = 0

  Project.findOne = async (filter) => {
    projectLookupCount += 1
    assert.equal(filter._id, PROJECT_ID)
    return projectOwned && filter.user === OWNER_ID ? project : null
  }
  TeamMember.find = (filter) => {
    queryCalls.push({ type: 'find', filter })
    return {
      selectedFields: '',
      populatedPath: '',
      populatedFields: '',
      select(fields) {
        this.selectedFields = fields
        queryCalls.push({ type: 'select', fields })
        return this
      },
      populate(path, fields) {
        this.populatedPath = path
        this.populatedFields = fields
        queryCalls.push({ type: 'populate', path, fields })
        return this
      },
      then(resolve, reject) {
        return Promise.resolve(memberships).then(resolve, reject)
      },
    }
  }
  TeamMember.findOneAndDelete = async (filter) => {
    queryCalls.push({ type: 'delete', filter })
    assert.equal(filter.projectId, project._id)
    assert.equal(filter.userId, MEMBER_USER_ID)
    return membershipPresent
      ? {
          _id: new mongoose.Types.ObjectId(MEMBER_ID),
          projectId: project._id,
          userId: new mongoose.Types.ObjectId(MEMBER_USER_ID),
        }
      : null
  }
  User.findById = async (id) =>
    id.toString() === MEMBER_USER_ID ? account : null
  User.deleteOne = async () => {
    userDeleteCount += 1
    return { deletedCount: 1 }
  }

  return {
    account,
    queryCalls,
    get projectLookupCount() {
      return projectLookupCount
    },
    get userDeleteCount() {
      return userDeleteCount
    },
    restore() {
      Project.findOne = originalMethods.projectFindOne
      TeamMember.find = originalMethods.memberFind
      TeamMember.findOneAndDelete =
        originalMethods.memberFindOneAndDelete
      User.findById = originalMethods.userFindById
      User.deleteOne = originalMethods.userDeleteOne
    },
  }
}

test('requires authentication to list or remove project members', async () => {
  const listResponse = await sendRequest({ authenticated: false })
  const removeResponse = await sendRequest({
    method: 'DELETE',
    authenticated: false,
  })

  assert.equal(listResponse.status, 401)
  assert.equal(removeResponse.status, 401)
})

test('owner can list project members with only public identity fields', async () => {
  const harness = setupMocks()

  try {
    const response = await sendRequest()

    assert.equal(response.status, 200)
    assert.deepEqual(response.body.data.members, [
      {
        id: MEMBER_ID,
        user: {
          id: MEMBER_USER_ID,
          name: 'Team User',
          email: 'member@example.test',
        },
        role: 'editor',
        joinedAt: '2026-01-02T03:04:05.000Z',
      },
    ])
    const selectedFields = harness.queryCalls.find(
      ({ type }) => type === 'select',
    )
    assert.equal(selectedFields.fields, 'userId role joinedAt')
    const populatedFields = harness.queryCalls.find(
      ({ type }) => type === 'populate',
    )
    assert.equal(populatedFields.path, 'userId')
    assert.equal(populatedFields.fields, 'name email')
    assert.equal(JSON.stringify(response.body).includes('password'), false)
    assert.equal(JSON.stringify(response.body).includes('refreshToken'), false)
  } finally {
    harness.restore()
  }
})

test('owner can remove a member without deleting the user account', async () => {
  const harness = setupMocks()

  try {
    const response = await sendRequest({ method: 'DELETE' })

    assert.equal(response.status, 200)
    assert.equal(response.body.data.userId, MEMBER_USER_ID)
    assert.equal(response.body.data.projectId, PROJECT_ID)
    assert.equal(harness.queryCalls.filter(({ type }) => type === 'delete').length, 1)
    assert.equal(harness.userDeleteCount, 0)
    assert.equal(
      await User.findById(MEMBER_USER_ID),
      harness.account,
    )
  } finally {
    harness.restore()
  }
})

test('non-owners cannot list or remove project members', async () => {
  const harness = setupMocks({ projectOwned: false })

  try {
    const listResponse = await sendRequest({
      authUserId: OTHER_USER_ID,
    })
    const removeResponse = await sendRequest({
      method: 'DELETE',
      authUserId: OTHER_USER_ID,
    })

    assert.equal(listResponse.status, 404)
    assert.equal(removeResponse.status, 404)
    assert.equal(harness.queryCalls.length, 0)
  } finally {
    harness.restore()
  }
})

test('rejects invalid project and member IDs', async () => {
  const harness = setupMocks()

  try {
    const invalidProjectResponse = await sendRequest({
      projectId: 'invalid-project-id',
    })
    const invalidUserResponse = await sendRequest({
      method: 'DELETE',
      memberUserId: 'invalid-user-id',
    })

    assert.equal(invalidProjectResponse.status, 400)
    assert.equal(invalidUserResponse.status, 400)
    assert.equal(harness.projectLookupCount, 0)
  } finally {
    harness.restore()
  }
})

test('returns not found when the requested membership does not exist', async () => {
  const harness = setupMocks({ membershipPresent: false })

  try {
    const response = await sendRequest({ method: 'DELETE' })
    assert.equal(response.status, 404)
    assert.equal(harness.userDeleteCount, 0)
  } finally {
    harness.restore()
  }
})
