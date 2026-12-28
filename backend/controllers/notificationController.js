import Notification from '../models/Notification.js'

export const getNotifications = async (req, res) => {
  let notifications

  try {
    notifications = await Notification.find({
      user: req.auth.userId,
    })
      .select('type message isRead createdAt')
      .sort({ createdAt: -1 })
  } catch (error) {
    console.error('Unable to fetch notifications:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch notifications.',
    })
  }

  return res.status(200).json({
    success: true,
    data: {
      notifications: notifications.map((notification) => ({
        id: notification._id,
        type: notification.type,
        message: notification.message,
        isRead: notification.isRead,
        createdAt: notification.createdAt,
      })),
    },
  })
}

export const markNotificationAsRead = async (req, res) => {
  const notificationId = req.params.id

  if (
    typeof notificationId !== 'string' ||
    !Notification.db.base.isValidObjectId(notificationId)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid notification ID.',
    })
  }

  let notification

  try {
    notification = await Notification.findOneAndUpdate(
      {
        _id: notificationId,
        user: req.auth.userId,
      },
      {
        $set: {
          isRead: true,
        },
      },
      {
        new: true,
      },
    ).select('type message isRead createdAt')
  } catch (error) {
    console.error('Unable to mark notification as read:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to mark notification as read.',
    })
  }

  if (!notification) {
    return res.status(404).json({
      success: false,
      message: 'Notification not found.',
    })
  }

  return res.status(200).json({
    success: true,
    data: {
      notification: {
        id: notification._id,
        type: notification.type,
        message: notification.message,
        isRead: notification.isRead,
        createdAt: notification.createdAt,
      },
    },
  })
}

export const markAllNotificationsAsRead = async (req, res) => {
  let result

  try {
    result = await Notification.updateMany(
      {
        user: req.auth.userId,
        isRead: false,
      },
      {
        $set: {
          isRead: true,
        },
      },
    )
  } catch (error) {
    console.error('Unable to mark notifications as read:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to mark notifications as read.',
    })
  }

  return res.status(200).json({
    success: true,
    data: {
      modifiedCount: result.modifiedCount,
    },
  })
}
