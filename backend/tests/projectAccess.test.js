import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  createProject,
  uploadProjectFile,
} from '../controllers/projectController.js'
import { PLAN_CONFIG } from '../config/plans.js'
import File from '../models/File.js'
import Project from '../models/Project.js'
import User from '../models/User.js'

const USER_ID = '507f1f77bcf86cd799439011'
const PROJECT_ID = '507f1f77bcf86cd799439012'

const createMockRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code
    return this
  },
  json(payload) {
    this.body = payload
    return this
  },
})

const setupHarness = (user, projectCount) => {
  const createdProjects = []
  const createdFiles = []
  const originalFindById = User.findById
  const originalUpdateOne = User.updateOne
  const originalCountDocuments = Project.countDocuments
  const originalCreateProject = Project.create
  const originalFindOne = Project.findOne
  const originalCreateFile = File.create

  User.findById = async (id) => (id === USER_ID ? user : null)
  User.updateOne = async () => ({
    matchedCount: 1,
    modifiedCount: 1,
  })
  Project.countDocuments = async () => projectCount
  Project.create = async (project) => {
    createdProjects.push(project)
    return {
      ...project,
      _id: PROJECT_ID,
      toJSON: () => ({ ...project, id: PROJECT_ID }),
    }
  }
  Project.findOne = async () => ({
    _id: PROJECT_ID,
    user: USER_ID,
  })
  File.create = async (file) => {
    createdFiles.push(file)
    return file
  }

  return {
    createdProjects,
    createdFiles,
    restore() {
      User.findById = originalFindById
      User.updateOne = originalUpdateOne
      Project.countDocuments = originalCountDocuments
      Project.create = originalCreateProject
      Project.findOne = originalFindOne
      File.create = originalCreateFile
    },
  }
}

const makePremiumUser = (subscriptionStatus, storageUsed = 0) => ({
  _id: USER_ID,
  plan: 'premium',
  storageLimit: PLAN_CONFIG.premium.storageLimitBytes,
  storageUsed,
  subscriptionStatus,
})

test('past_due, unpaid, and canceled Premium users are limited to Free project capacity', async () => {
  for (const subscriptionStatus of [
    'past_due',
    'unpaid',
    'canceled',
  ]) {
    const harness = setupHarness(
      makePremiumUser(subscriptionStatus),
      1,
    )

    try {
      const res = createMockRes()
      await createProject(
        {
          auth: { userId: USER_ID },
          body: { name: 'Another project' },
        },
        res,
      )

      assert.equal(res.statusCode, 403)
      assert.equal(harness.createdProjects.length, 0)
    } finally {
      harness.restore()
    }
  }
})

test('active payment recovery restores Premium project capacity and trials retain Monthly capacity', async () => {
  const recoveredUser = makePremiumUser('past_due')
  const recoveredHarness = setupHarness(recoveredUser, 9)

  try {
    const deniedRes = createMockRes()
    await createProject(
      {
        auth: { userId: USER_ID },
        body: { name: 'New project' },
      },
      deniedRes,
    )
    assert.equal(deniedRes.statusCode, 403)

    recoveredUser.subscriptionStatus = 'active'
    const recoveredRes = createMockRes()
    await createProject(
      {
        auth: { userId: USER_ID },
        body: { name: 'New project' },
      },
      recoveredRes,
    )
    assert.equal(recoveredRes.statusCode, 201)
    assert.equal(recoveredHarness.createdProjects.length, 1)
  } finally {
    recoveredHarness.restore()
  }

  const trialUser = {
    ...makePremiumUser(
      'trialing',
      0,
    ),
    storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
  }
  const trialHarness = setupHarness(trialUser, 4)

  try {
    const res = createMockRes()
    await createProject(
      {
        auth: { userId: USER_ID },
        body: { name: 'Trial project' },
      },
      res,
    )
    assert.equal(res.statusCode, 201)
    assert.equal(trialHarness.createdProjects.length, 1)
  } finally {
    trialHarness.restore()
  }
})

test('past_due users cannot upload beyond Free storage without changing stored data', async () => {
  const storageUsed = PLAN_CONFIG.free.storageLimitBytes + 1
  const user = makePremiumUser('past_due', storageUsed)
  const harness = setupHarness(user, 1)

  try {
    const res = createMockRes()
    await uploadProjectFile(
      {
        auth: { userId: USER_ID },
        params: { projectId: PROJECT_ID },
        file: {
          size: 1,
          path: path.join(
            os.tmpdir(),
            `missing-premium-access-${randomUUID()}`,
          ),
          originalname: 'new-file.txt',
          mimetype: 'text/plain',
          filename: 'new-file.txt',
        },
      },
      res,
    )

    assert.equal(res.statusCode, 403)
    assert.equal(user.storageUsed, storageUsed)
    assert.equal(harness.createdFiles.length, 0)
  } finally {
    harness.restore()
  }
})
