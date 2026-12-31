import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import {
  deleteProject,
  deleteProjectFile,
  getProjectFiles,
  getProjects,
  uploadProjectFile,
} from '../controllers/projectController.js'
import { removeProjectMember } from '../controllers/teamMemberController.js'
import { PLAN_CONFIG } from '../config/plans.js'
import File from '../models/File.js'
import Project from '../models/Project.js'
import TeamMember from '../models/TeamMember.js'
import User from '../models/User.js'
import { getProjectAccess } from '../utils/projectAccess.js'

const OWNER_ID = '507f1f77bcf86cd799439011'
const MEMBER_ID = '507f1f77bcf86cd799439016'
const PROJECT_ID = '507f1f77bcf86cd799439012'
const FILE_ID = '507f1f77bcf86cd799439017'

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

const createFile = (overrides = {}) => ({
  _id: FILE_ID,
  user: OWNER_ID,
  project: PROJECT_ID,
  originalName: 'shared.txt',
  fileType: 'text/plain',
  fileSize: 100,
  storageKey: 'shared.txt',
  fileUrl: '/uploads/shared.txt',
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
  toJSON() {
    return { ...this }
  },
  toObject() {
    return { ...this }
  },
  ...overrides,
})

const makeQuery = (value) => ({
  select() {
    return this
  },
  populate() {
    return this
  },
  sort() {
    return this
  },
  then(resolve, reject) {
    const result = typeof value === 'function' ? value() : value
    return Promise.resolve(result).then(resolve, reject)
  },
})

const setupHarness = ({
  userId = MEMBER_ID,
  memberRole = 'viewer',
  membershipActive = true,
  ownerStorageUsed = 0,
  files = [createFile()],
} = {}) => {
  const project = {
    _id: PROJECT_ID,
    user: OWNER_ID,
    name: 'Shared project',
    description: 'Project shared with a team member',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  }
  const owner = {
    _id: OWNER_ID,
    plan: 'monthly',
    storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
    storageUsed: ownerStorageUsed,
    subscriptionStatus: 'active',
  }
  const teamMember = {
    _id: MEMBER_ID,
    projectId: PROJECT_ID,
    userId,
    role: memberRole,
    joinedAt: new Date('2026-01-02T03:04:05.000Z'),
  }
  const createdFiles = []
  const deletedFiles = []
  const projectDeleteCalls = []
  const storageUpdateCalls = []
  const originalMethods = {
    projectFindById: Project.findById,
    projectFindOne: Project.findOne,
    projectFind: Project.find,
    projectDeleteOne: Project.deleteOne,
    memberFindOne: TeamMember.findOne,
    memberFind: TeamMember.find,
    memberFindOneAndDelete: TeamMember.findOneAndDelete,
    fileFind: File.find,
    fileFindOne: File.findOne,
    fileCreate: File.create,
    fileDeleteOne: File.deleteOne,
    fileDeleteMany: File.deleteMany,
    userFindById: User.findById,
    userUpdateOne: User.updateOne,
  }

  Project.findById = async (id) =>
    id.toString() === PROJECT_ID ? project : null
  Project.findOne = async (filter) =>
    filter._id.toString() === PROJECT_ID &&
    filter.user.toString() === OWNER_ID
      ? project
      : null
  Project.find = (filter) => {
    const projectForListing = {
      ...project,
      user: {
        _id: OWNER_ID,
        name: 'Project Owner',
      },
    }

    if (filter.user !== undefined) {
      return makeQuery(
        filter.user.toString() === userId && userId === OWNER_ID
          ? [projectForListing]
          : [],
      )
    }

    const requestedIds = filter._id?.$in ?? []
    return makeQuery(
      membershipActive &&
        requestedIds.some((id) => id.toString() === PROJECT_ID)
        ? [projectForListing]
        : [],
    )
  }
  Project.deleteOne = async (filter) => {
    projectDeleteCalls.push(filter)
    return { deletedCount: 1 }
  }
  TeamMember.findOne = (filter) =>
    makeQuery(
      membershipActive &&
        filter.projectId.toString() === PROJECT_ID &&
        filter.userId.toString() === userId
        ? { role: memberRole }
        : null,
    )
  TeamMember.find = (filter) =>
    makeQuery(
      membershipActive && filter.userId.toString() === userId
        ? [teamMember]
        : [],
    )
  TeamMember.findOneAndDelete = async (filter) => {
    if (
      filter.projectId.toString() !== PROJECT_ID ||
      filter.userId.toString() !== MEMBER_ID ||
      !membershipActive
    ) {
      return null
    }

    membershipActive = false
    return teamMember
  }
  File.find = (filter) => {
    assert.equal(filter.project.toString(), PROJECT_ID)
    assert.equal(filter.user.toString(), OWNER_ID)
    return makeQuery(files)
  }
  File.findOne = async (filter) => {
    assert.equal(filter.project.toString(), PROJECT_ID)
    assert.equal(filter.user.toString(), OWNER_ID)
    return files.find(
      (file) => file._id.toString() === filter._id.toString(),
    )
  }
  File.create = async (fileData) => {
    const file = createFile({
      ...fileData,
      _id: new mongoose.Types.ObjectId().toString(),
    })
    createdFiles.push(file)
    return file
  }
  File.deleteOne = async (filter) => {
    deletedFiles.push(filter)
    return { deletedCount: 1 }
  }
  File.deleteMany = async (filter) => {
    assert.equal(filter.project.toString(), PROJECT_ID)
    assert.equal(filter.user.toString(), OWNER_ID)
    return { deletedCount: files.length }
  }
  User.findById = async (id) =>
    id.toString() === OWNER_ID ? owner : null
  User.updateOne = async (filter, update) => {
    storageUpdateCalls.push({ filter, update })
    assert.equal(filter._id.toString(), OWNER_ID)
    const increment = update.$inc.storageUsed

    if (
      filter.storageUsed?.$lte !== undefined &&
      owner.storageUsed > filter.storageUsed.$lte
    ) {
      return { matchedCount: 0, modifiedCount: 0 }
    }

    if (
      filter.storageUsed?.$gte !== undefined &&
      owner.storageUsed < filter.storageUsed.$gte
    ) {
      return { matchedCount: 0, modifiedCount: 0 }
    }

    owner.storageUsed += increment
    return { matchedCount: 1, modifiedCount: 1 }
  }

  return {
    owner,
    project,
    createdFiles,
    deletedFiles,
    projectDeleteCalls,
    storageUpdateCalls,
    get membershipActive() {
      return membershipActive
    },
    restore() {
      Project.findById = originalMethods.projectFindById
      Project.findOne = originalMethods.projectFindOne
      Project.find = originalMethods.projectFind
      Project.deleteOne = originalMethods.projectDeleteOne
      TeamMember.findOne = originalMethods.memberFindOne
      TeamMember.find = originalMethods.memberFind
      TeamMember.findOneAndDelete =
        originalMethods.memberFindOneAndDelete
      File.find = originalMethods.fileFind
      File.findOne = originalMethods.fileFindOne
      File.create = originalMethods.fileCreate
      File.deleteOne = originalMethods.fileDeleteOne
      File.deleteMany = originalMethods.fileDeleteMany
      User.findById = originalMethods.userFindById
      User.updateOne = originalMethods.userUpdateOne
    },
  }
}

const projectRequest = (userId, params = {}) => ({
  auth: { userId },
  params: { projectId: PROJECT_ID, ...params },
})

test('owner retains full access and appears only with their own projects', async () => {
  const harness = setupHarness({ userId: OWNER_ID })

  try {
    const access = await getProjectAccess(PROJECT_ID, OWNER_ID)
    assert.equal(access.role, 'owner')
    assert.equal(access.canUploadFiles, true)
    assert.equal(access.canDeleteFiles, true)
    assert.equal(access.canDeleteProject, true)

    const res = createMockRes()
    await getProjects({ auth: { userId: OWNER_ID } }, res)
    assert.equal(res.statusCode, 200)
    assert.deepEqual(
      res.body.data.projects.map((item) => item.role),
      ['owner'],
    )
    assert.equal(res.body.data.projects[0].ownerId, OWNER_ID)
    assert.equal(res.body.data.projects[0].ownerName, 'Project Owner')
  } finally {
    harness.restore()
  }
})

test('viewer can see shared project details and list its files', async () => {
  const harness = setupHarness({ memberRole: 'viewer' })

  try {
    const projectListRes = createMockRes()
    await getProjects(
      { auth: { userId: MEMBER_ID } },
      projectListRes,
    )
    assert.equal(projectListRes.statusCode, 200)
    assert.equal(projectListRes.body.data.projects.length, 1)
    assert.equal(projectListRes.body.data.projects[0].role, 'viewer')
    assert.equal(projectListRes.body.data.projects[0].ownerId, OWNER_ID)
    assert.equal(
      projectListRes.body.data.projects[0].ownerName,
      'Project Owner',
    )

    const filesRes = createMockRes()
    await getProjectFiles(projectRequest(MEMBER_ID), filesRes)
    assert.equal(filesRes.statusCode, 200)
    assert.equal(filesRes.body.data.files.length, 1)
    assert.equal(filesRes.body.data.files[0].name, 'shared.txt')
  } finally {
    harness.restore()
  }
})

test('viewer cannot upload or delete project files', async () => {
  const harness = setupHarness({ memberRole: 'viewer' })

  try {
    const uploadRes = createMockRes()
    await uploadProjectFile(
      {
        ...projectRequest(MEMBER_ID),
        file: {
          size: 10,
          path: path.join(os.tmpdir(), `missing-${randomUUID()}`),
          originalname: 'new.txt',
          mimetype: 'text/plain',
          filename: 'new.txt',
        },
      },
      uploadRes,
    )
    assert.equal(uploadRes.statusCode, 403)
    assert.equal(harness.createdFiles.length, 0)

    const deleteRes = createMockRes()
    await deleteProjectFile(
      projectRequest(MEMBER_ID, { fileId: FILE_ID }),
      deleteRes,
    )
    assert.equal(deleteRes.statusCode, 403)
    assert.equal(harness.deletedFiles.length, 0)
  } finally {
    harness.restore()
  }
})

test('editor can upload and delete files using the project owner storage', async () => {
  const harness = setupHarness({
    memberRole: 'editor',
    ownerStorageUsed: 500,
  })

  try {
    const uploadRes = createMockRes()
    await uploadProjectFile(
      {
        ...projectRequest(MEMBER_ID),
        file: {
          size: 25,
          path: path.join(os.tmpdir(), `editor-${randomUUID()}`),
          originalname: 'editor.txt',
          mimetype: 'text/plain',
          filename: 'editor.txt',
        },
      },
      uploadRes,
    )

    assert.equal(uploadRes.statusCode, 201)
    assert.equal(harness.createdFiles[0].user.toString(), OWNER_ID)
    assert.equal(harness.storageUpdateCalls[0].filter._id.toString(), OWNER_ID)
    assert.equal(harness.owner.storageUsed, 525)

    const deleteRes = createMockRes()
    await deleteProjectFile(
      projectRequest(MEMBER_ID, { fileId: FILE_ID }),
      deleteRes,
    )

    assert.equal(deleteRes.statusCode, 200)
    assert.equal(harness.owner.storageUsed, 425)
    assert.equal(harness.storageUpdateCalls[1].filter._id.toString(), OWNER_ID)
  } finally {
    harness.restore()
  }
})

test('non-members and removed members cannot access shared project files', async () => {
  const nonMemberHarness = setupHarness({ membershipActive: false })

  try {
    const res = createMockRes()
    await getProjectFiles(projectRequest(MEMBER_ID), res)
    assert.equal(res.statusCode, 404)
  } finally {
    nonMemberHarness.restore()
  }

  const removedMemberHarness = setupHarness()

  try {
    const removeRes = createMockRes()
    await removeProjectMember(
      {
        auth: { userId: OWNER_ID },
        params: {
          projectId: PROJECT_ID,
          userId: MEMBER_ID,
        },
      },
      removeRes,
    )
    assert.equal(removeRes.statusCode, 200)
    assert.equal(removedMemberHarness.membershipActive, false)

    const filesRes = createMockRes()
    await getProjectFiles(projectRequest(MEMBER_ID), filesRes)
    assert.equal(filesRes.statusCode, 404)
  } finally {
    removedMemberHarness.restore()
  }
})

test('shared member cannot delete the project; owner can', async () => {
  const memberHarness = setupHarness({ memberRole: 'editor' })

  try {
    const memberRes = createMockRes()
    await deleteProject(projectRequest(MEMBER_ID), memberRes)
    assert.equal(memberRes.statusCode, 403)
    assert.equal(memberHarness.projectDeleteCalls.length, 0)
  } finally {
    memberHarness.restore()
  }

  const ownerHarness = setupHarness({
    userId: OWNER_ID,
    ownerStorageUsed: 100,
  })

  try {
    const ownerRes = createMockRes()
    await deleteProject(projectRequest(OWNER_ID), ownerRes)
    assert.equal(ownerRes.statusCode, 200)
    assert.equal(ownerHarness.projectDeleteCalls.length, 1)
    assert.equal(ownerHarness.owner.storageUsed, 0)
  } finally {
    ownerHarness.restore()
  }
})

test('a member cannot access a different project owned by the same owner', async () => {
  const harness = setupHarness({ membershipActive: false })

  try {
    const otherProjectRes = createMockRes()
    await getProjectFiles(
      projectRequest(MEMBER_ID, {
        projectId: '507f1f77bcf86cd799439099',
      }),
      otherProjectRes,
    )

    assert.equal(otherProjectRes.statusCode, 404)
  } finally {
    harness.restore()
  }
})
