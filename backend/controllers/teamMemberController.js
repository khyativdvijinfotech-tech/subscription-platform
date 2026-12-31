import mongoose from 'mongoose'
import Project from '../models/Project.js'
import TeamMember from '../models/TeamMember.js'

export const getProjectMembers = async (req, res) => {
  const { projectId: requestedProjectId } = req.params

  if (!mongoose.isValidObjectId(requestedProjectId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    })
  }

  const projectId = new mongoose.Types.ObjectId(
    requestedProjectId,
  ).toString()

  try {
    const project = await Project.findOne({
      _id: projectId,
      user: req.auth.userId,
    })

    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      })
    }

    const memberships = await TeamMember.find({
      projectId: project._id,
    })
      .select('userId role joinedAt')
      .populate('userId', 'name email')

    const members = memberships.map((membership) => {
      const user = membership.userId

      return {
        id: membership._id.toString(),
        user: user
          ? {
              id: user._id.toString(),
              name: user.name,
              email: user.email,
            }
          : null,
        role: membership.role,
        joinedAt: membership.joinedAt,
      }
    })

    return res.status(200).json({
      success: true,
      data: { members },
    })
  } catch (error) {
    console.error('Unable to fetch project team members:', error)
    return res.status(500).json({
      success: false,
      message: 'Unable to fetch project members.',
    })
  }
}

export const removeProjectMember = async (req, res) => {
  const {
    projectId: requestedProjectId,
    userId: requestedUserId,
  } = req.params

  if (!mongoose.isValidObjectId(requestedProjectId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid project ID.',
    })
  }

  if (!mongoose.isValidObjectId(requestedUserId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid user ID.',
    })
  }

  const projectId = new mongoose.Types.ObjectId(
    requestedProjectId,
  ).toString()
  const userId = new mongoose.Types.ObjectId(
    requestedUserId,
  ).toString()

  try {
    const project = await Project.findOne({
      _id: projectId,
      user: req.auth.userId,
    })

    if (!project) {
      return res.status(404).json({
        success: false,
        message: 'Project not found.',
      })
    }

    const membership = await TeamMember.findOneAndDelete({
      projectId: project._id,
      userId,
    })

    if (!membership) {
      return res.status(404).json({
        success: false,
        message: 'Team member not found in this project.',
      })
    }

    return res.status(200).json({
      success: true,
      message: 'Team member removed successfully.',
      data: {
        projectId: project._id.toString(),
        userId,
      },
    })
  } catch (error) {
    console.error('Unable to remove project team member:', error)
    return res.status(500).json({
      success: false,
      message: 'Unable to remove project member.',
    })
  }
}
