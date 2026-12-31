import Project from '../models/Project.js'
import TeamMember from '../models/TeamMember.js'

export const getProjectAccess = async (projectId, userId) => {
  const project = await Project.findById(projectId)

  if (!project) {
    return null
  }

  if (project.user.toString() === userId.toString()) {
    return {
      project,
      role: 'owner',
      canView: true,
      canUploadFiles: true,
      canDeleteFiles: true,
      canDeleteProject: true,
    }
  }

  const membership = await TeamMember.findOne({
    projectId: project._id,
    userId,
  }).select('role')

  if (
    !membership ||
    (membership.role !== 'viewer' && membership.role !== 'editor')
  ) {
    return null
  }

  const canWriteFiles = membership.role === 'editor'

  return {
    project,
    role: membership.role,
    canView: true,
    canUploadFiles: canWriteFiles,
    canDeleteFiles: canWriteFiles,
    canDeleteProject: false,
  }
}
