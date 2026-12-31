import { unlink } from 'node:fs/promises'
import path from 'node:path'
import Project from '../models/Project.js'
import File from '../models/File.js'
import TeamMember from '../models/TeamMember.js'
import User from '../models/User.js'
import { getEffectivePlanConfig } from '../config/plans.js'
import { uploadsDirectory } from '../middleware/uploadMiddleware.js'
import { getProjectAccess } from '../utils/projectAccess.js'

export const deleteUploadedFile = async (file) => {
  if (!file?.path) {
    return
  }

  try {
    await unlink(file.path)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw error
    }
  }
}

const cleanupUploadedFile = async (file, res) => {
  try {
    await deleteUploadedFile(file)
  } catch (error) {
    console.error('Unable to delete uploaded file:', error)
    return res.status(500).json({
      success: false,
      message: 'Unable to remove the uploaded file.',
    })
  }

  return undefined
}

const rollbackUploadedFile = async (uploadedFile, file, res) => {
  try {
    await File.deleteOne({ _id: uploadedFile._id })
  } catch (error) {
    console.error('Unable to remove uploaded file metadata:', error)
  }

  return cleanupUploadedFile(file, res)
}

const restoreDeletedFile = async (file, fileSize, restoreStorage) => {
  try {
    await File.create(file.toObject())
  } catch (error) {
    console.error(
      'Unable to restore file metadata after deletion failure:',
      error,
    )
  }

  if (!restoreStorage) {
    return
  }

  try {
    await User.updateOne(
      { _id: file.user },
      { $inc: { storageUsed: fileSize } },
    )
  } catch (error) {
    console.error(
      'Unable to restore user storage after deletion failure:',
      error,
    )
  }
}

const restoreDeletedProject = async (
  project,
  files,
  totalSize,
  restoreProject = true,
) => {
  for (const file of files) {
    try {
      await File.updateOne(
        { _id: file._id },
        { $setOnInsert: file.toObject() },
        { upsert: true },
      )
    } catch (error) {
      console.error(
        'Unable to restore file metadata after project deletion failure:',
        error,
      )
    }
  }

  if (restoreProject) {
    try {
      await Project.updateOne(
        { _id: project._id },
        { $setOnInsert: project.toObject() },
        { upsert: true },
      )
    } catch (error) {
      console.error(
        'Unable to restore project after deletion failure:',
        error,
      )
    }
  }

  try {
    await User.updateOne(
      { _id: project.user },
      { $inc: { storageUsed: totalSize } },
    )
  } catch (error) {
    console.error(
      'Unable to restore user storage after project deletion failure:',
      error,
    )
  }
}

export const createProject = async (req, res) => {
  const body = req.body

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: 'Request body must be a JSON object.',
    })
  }

  const allowedFields = ['name', 'description']
  const unknownFields = Object.keys(body).filter(
    (field) => !allowedFields.includes(field),
  )

  if (unknownFields.length > 0) {
    return res.status(400).json({
      success: false,
      message: 'Only name and description are allowed.',
    })
  }

  const { name, description } = body

  if (typeof name !== 'string' || name.trim() === '') {
    return res.status(400).json({
      success: false,
      message: 'Project name is required.',
    })
  }

  if (
    description !== undefined &&
    typeof description !== 'string'
  ) {
    return res.status(400).json({
      success: false,
      message: 'Project description must be a string.',
    })
  }

  const user = await User.findById(req.auth.userId)

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  const projectCount = await Project.countDocuments({
    user: req.auth.userId,
  })

  const planConfig = getEffectivePlanConfig(user)
  const projectLimit = planConfig.projectLimit

  if (projectCount >= projectLimit) {
    return res.status(403).json({
      success: false,
      message: `${planConfig.id.charAt(0).toUpperCase()}${planConfig.id.slice(1)} plan users can create up to ${projectLimit} projects.`,
    })
  }

  const project = await Project.create({
    name: name.trim(),
    description,
    user: req.auth.userId,
  })

  return res.status(201).json({
    success: true,
    message: 'Project created successfully.',
    data: {
      project: project.toJSON(),
    },
  })
}

export const getProjects = async (req, res) => {
  let ownedProjects
  let memberships

  try {
    const results = await Promise.all([
      Project.find({ user: req.auth.userId })
        .select('name description createdAt user')
        .populate('user', 'name'),
      TeamMember.find({ userId: req.auth.userId }).select(
        'projectId role',
      ),
    ])
    ownedProjects = results[0]
    memberships = results[1]
  } catch (error) {
    console.error('Unable to fetch projects:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch projects.',
    })
  }

  const ownedProjectIds = new Set(
    ownedProjects.map((project) => project._id.toString()),
  )
  const sharedMemberships = memberships.filter(
    (membership) =>
      (membership.role === 'viewer' ||
        membership.role === 'editor') &&
      !ownedProjectIds.has(membership.projectId.toString()),
  )
  let sharedProjects = []

  if (sharedMemberships.length > 0) {
    try {
      sharedProjects = await Project.find({
        _id: {
          $in: sharedMemberships.map(
            (membership) => membership.projectId,
          ),
        },
      })
        .select('name description createdAt user')
        .populate('user', 'name')
    } catch (error) {
      console.error('Unable to fetch shared projects:', error)

      return res.status(500).json({
        success: false,
        message: 'Unable to fetch projects.',
      })
    }
  }

  const roleByProjectId = new Map(
    sharedMemberships.map((membership) => [
      membership.projectId.toString(),
      membership.role,
    ]),
  )
  const projects = [
    ...ownedProjects.map((project) => ({
      project,
      role: 'owner',
    })),
    ...sharedProjects.map((project) => ({
      project,
      role: roleByProjectId.get(project._id.toString()),
    })),
  ].sort(
    (left, right) =>
      right.project.createdAt - left.project.createdAt,
  )

  return res.status(200).json({
    success: true,
    data: {
      projects: projects.map(({ project, role }) => ({
        id: project._id,
        name: project.name,
        description: project.description,
        createdAt: project.createdAt,
        ownerId: (project.user?._id ?? project.user).toString(),
        ...(project.user?.name
          ? { ownerName: project.user.name }
          : {}),
        role,
      })),
    },
  })
}

export const getProjectFiles = async (req, res) => {
  const projectId = req.params.projectId

  if (
    typeof projectId !== 'string' ||
    !Project.db.base.isValidObjectId(projectId)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    })
  }

  let access

  try {
    access = await getProjectAccess(projectId, req.auth.userId)
  } catch (error) {
    console.error('Unable to verify project access:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to verify project access.',
    })
  }

  if (!access?.canView) {
    return res.status(404).json({
      success: false,
      message: 'Project not found.',
    })
  }

  let files

  try {
    files = await File.find({
      project: access.project._id,
      user: access.project.user,
    })
      .select('originalName fileType fileSize createdAt')
      .sort({ createdAt: -1 })
  } catch (error) {
    console.error('Unable to fetch project files:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch project files.',
    })
  }

  return res.status(200).json({
    success: true,
    data: {
      files: files.map((file) => ({
        id: file._id,
        name: file.originalName,
        type: file.fileType,
        size: file.fileSize,
        uploadDate: file.createdAt,
      })),
    },
  })
}

export const deleteProjectFile = async (req, res) => {
  const { projectId, fileId } = req.params

  if (
    typeof projectId !== 'string' ||
    !Project.db.base.isValidObjectId(projectId) ||
    typeof fileId !== 'string' ||
    !File.db.base.isValidObjectId(fileId)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project or file ID.',
    })
  }

  let access

  try {
    access = await getProjectAccess(projectId, req.auth.userId)
  } catch (error) {
    console.error('Unable to verify project access:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to verify project access.',
    })
  }

  if (!access?.canView) {
    return res.status(404).json({
      success: false,
      message: 'Project not found.',
    })
  }

  if (!access.canDeleteFiles) {
    return res.status(403).json({
      success: false,
      message: 'You do not have permission to delete project files.',
    })
  }

  let file

  try {
    file = await File.findOne({
      _id: fileId,
      project: access.project._id,
      user: access.project.user,
    })
  } catch (error) {
    console.error('Unable to verify file:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to verify file.',
    })
  }

  if (!file) {
    return res.status(404).json({
      success: false,
      message: 'File not found.',
    })
  }

  const fileSize = file.fileSize

  if (
    typeof fileSize !== 'number' ||
    !Number.isFinite(fileSize) ||
    fileSize < 0
  ) {
    return res.status(500).json({
      success: false,
      message: 'Unable to delete file metadata.',
    })
  }

  let metadataDeletion

  try {
    metadataDeletion = await File.deleteOne({
      _id: fileId,
      project: access.project._id,
      user: access.project.user,
    })
  } catch (error) {
    console.error('Unable to delete file metadata:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to delete file metadata.',
    })
  }

  if (metadataDeletion.deletedCount !== 1) {
    return res.status(404).json({
      success: false,
      message: 'File not found.',
    })
  }

  let storageUpdate

  try {
    storageUpdate = await User.updateOne(
      {
        _id: access.project.user,
        storageUsed: { $gte: fileSize },
      },
      {
        $inc: {
          storageUsed: -fileSize,
        },
      },
    )
  } catch (error) {
    console.error('Unable to update user storage:', error)
    await restoreDeletedFile(file, fileSize, false)

    return res.status(500).json({
      success: false,
      message: 'Unable to update storage usage.',
    })
  }

  if (storageUpdate.matchedCount !== 1) {
    await restoreDeletedFile(file, fileSize, false)

    return res.status(500).json({
      success: false,
      message: 'Unable to update storage usage.',
    })
  }

  if (
    typeof file.storageKey !== 'string' ||
    path.basename(file.storageKey) !== file.storageKey
  ) {
    await restoreDeletedFile(file, fileSize, true)

    return res.status(500).json({
      success: false,
      message: 'Unable to delete uploaded file.',
    })
  }

  try {
    await unlink(path.join(uploadsDirectory, file.storageKey))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      console.error('Unable to delete uploaded file:', error)
      await restoreDeletedFile(file, fileSize, true)

      return res.status(500).json({
        success: false,
        message: 'Unable to delete uploaded file.',
      })
    }
  }

  return res.status(200).json({
    success: true,
    message: 'File deleted successfully.',
  })
}

export const deleteProject = async (req, res) => {
  const projectId = req.params.projectId

  if (
    typeof projectId !== 'string' ||
    !Project.db.base.isValidObjectId(projectId)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    })
  }

  let access

  try {
    access = await getProjectAccess(projectId, req.auth.userId)
  } catch (error) {
    console.error('Unable to verify project access:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to verify project access.',
    })
  }

  if (!access?.canView) {
    return res.status(404).json({
      success: false,
      message: 'Project not found.',
    })
  }

  if (!access.canDeleteProject) {
    return res.status(403).json({
      success: false,
      message: 'Only the project owner can delete the project.',
    })
  }

  const project = access.project

  let files

  try {
    files = await File.find({
      project: project._id,
      user: project.user,
    })
  } catch (error) {
    console.error('Unable to fetch project files:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch project files.',
    })
  }

  const invalidFile = files.find(
    (file) =>
      typeof file.fileSize !== 'number' ||
      !Number.isFinite(file.fileSize) ||
      file.fileSize < 0 ||
      typeof file.storageKey !== 'string' ||
      file.storageKey === '' ||
      path.basename(file.storageKey) !== file.storageKey,
  )

  if (invalidFile) {
    return res.status(500).json({
      success: false,
      message: 'Unable to delete project files.',
    })
  }

  const totalSize = files.reduce(
    (total, file) => total + file.fileSize,
    0,
  )

  let metadataDeletion

  try {
    metadataDeletion = await File.deleteMany({
      project: project._id,
      user: project.user,
    })
  } catch (error) {
    console.error('Unable to delete project file metadata:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to delete project file metadata.',
    })
  }

  if (metadataDeletion.deletedCount !== files.length) {
    if (metadataDeletion.deletedCount > 0) {
      await restoreDeletedProject(project, files, 0)
    }

    return res.status(500).json({
      success: false,
      message: 'Unable to delete project file metadata.',
    })
  }

  let storageUpdate

  try {
    storageUpdate = await User.updateOne(
      {
        _id: project.user,
        storageUsed: { $gte: totalSize },
      },
      {
        $inc: {
          storageUsed: -totalSize,
        },
      },
    )
  } catch (error) {
    console.error('Unable to update user storage:', error)
    await restoreDeletedProject(project, files, 0)

    return res.status(500).json({
      success: false,
      message: 'Unable to update storage usage.',
    })
  }

  if (storageUpdate.matchedCount !== 1) {
    await restoreDeletedProject(project, files, 0)

    return res.status(500).json({
      success: false,
      message: 'Unable to update storage usage.',
    })
  }

  let projectDeletion

  try {
    projectDeletion = await Project.deleteOne({
      _id: project._id,
      user: project.user,
    })
  } catch (error) {
    console.error('Unable to delete project:', error)
    await restoreDeletedProject(project, files, totalSize)

    return res.status(500).json({
      success: false,
      message: 'Unable to delete project.',
    })
  }

  if (projectDeletion.deletedCount !== 1) {
    await restoreDeletedProject(project, files, totalSize, false)

    return res.status(404).json({
      success: false,
      message: 'Project not found.',
    })
  }

  try {
    await Promise.all(
      files.map((file) =>
        deleteUploadedFile({
          path: path.join(uploadsDirectory, file.storageKey),
        }),
      ),
    )
  } catch (error) {
    console.error('Unable to delete project files:', error)
    await restoreDeletedProject(project, files, totalSize)

    return res.status(500).json({
      success: false,
      message: 'Unable to delete project files.',
    })
  }

  return res.status(200).json({
    success: true,
    message: 'Project deleted successfully.',
  })
}

export const uploadProjectFile = async (req, res) => {
  const file = req.file
  const projectId = req.params.projectId

  if (!file) {
    return res.status(400).json({
      success: false,
      message: 'A file is required.',
    })
  }

  if (
    typeof projectId !== 'string' ||
    !Project.db.base.isValidObjectId(projectId)
  ) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    })
  }

  let access

  try {
    access = await getProjectAccess(projectId, req.auth.userId)
  } catch (error) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    console.error('Unable to verify project access:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to verify project access.',
    })
  }

  if (!access?.canView) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    return res.status(404).json({
      success: false,
      message: 'Project not found.',
    })
  }

  if (!access.canUploadFiles) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    return res.status(403).json({
      success: false,
      message: 'You do not have permission to upload project files.',
    })
  }

  const project = access.project
  let user

  try {
    user = await User.findById(project.user)
  } catch (error) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    console.error('Unable to verify user:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to verify user.',
    })
  }

  if (!user) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  const storageLimit = getEffectivePlanConfig(user).storageLimitBytes

  if (user.storageUsed + file.size > storageLimit) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    return res.status(403).json({
      success: false,
      message: 'Storage limit exceeded.',
    })
  }

  let uploadedFile

  try {
    uploadedFile = await File.create({
      user: project.user,
      project: project._id,
      originalName: file.originalname,
      fileType: file.mimetype,
      fileSize: file.size,
      storageKey: file.filename,
      fileUrl: `/uploads/${file.filename}`,
    })
  } catch (error) {
    const cleanupError = await cleanupUploadedFile(file, res)

    if (cleanupError) {
      return cleanupError
    }

    console.error('Unable to save uploaded file metadata:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to save uploaded file.',
    })
  }

  let storageUpdate

  try {
    storageUpdate = await User.updateOne(
      {
        _id: project.user,
        storageUsed: { $lte: storageLimit - file.size },
      },
      {
        $inc: {
          storageUsed: file.size,
        },
      },
    )
  } catch (error) {
    const cleanupError = await rollbackUploadedFile(
      uploadedFile,
      file,
      res,
    )

    if (cleanupError) {
      return cleanupError
    }

    console.error('Unable to update user storage:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to update storage usage.',
    })
  }

  if (storageUpdate.modifiedCount !== 1) {
    const cleanupError = await rollbackUploadedFile(
      uploadedFile,
      file,
      res,
    )

    if (cleanupError) {
      return cleanupError
    }

    return res.status(403).json({
      success: false,
      message: 'Storage limit exceeded.',
    })
  }

  return res.status(201).json({
    success: true,
    message: 'File uploaded successfully.',
    data: {
      file: uploadedFile.toJSON(),
    },
  })
}
