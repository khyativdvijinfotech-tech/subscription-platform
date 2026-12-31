import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import apiClient from '../services/api'

const formatNotificationDate = (date) => {
  if (!date) {
    return ''
  }

  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(date))
}

const getNotificationMeta = (type) => {
  if (type === 'subscription_expiry_reminder') {
    return {
      label: 'Trial Ending',
      badgeClass: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
    }
  }

  if (type === 'subscription_expired') {
    return {
      label: 'Subscription Ended',
      badgeClass: 'border-red-500/40 bg-red-500/10 text-red-300',
    }
  }

  if (type === 'payment_succeeded') {
    return {
      label: 'Payment Successful',
      badgeClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    }
  }

  if (type === 'payment_failed') {
    return {
      label: 'Payment Failed',
      badgeClass: 'border-red-500/40 bg-red-500/10 text-red-300',
    }
  }

  if (type === 'payment_recovered') {
    return {
      label: 'Payment Recovered',
      badgeClass: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    }
  }

  if (type === 'team_invitation') {
    return {
      label: 'Team Invitation',
      badgeClass: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
    }
  }

  return {
    label: 'Subscription Update',
    badgeClass: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
  }
}

function NotificationsPanel({
  accessToken,
  title = 'Notifications',
  onPaymentStatusChange,
  refreshIntervalMs = 0,
  enableInvitationActions = false,
}) {
  const [notifications, setNotifications] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [markingId, setMarkingId] = useState(null)
  const [isMarkingAll, setIsMarkingAll] = useState(false)
  const [respondingInvitationId, setRespondingInvitationId] =
    useState(null)
  const [invitationActionMessages, setInvitationActionMessages] =
    useState({})
  const [invitationActionErrors, setInvitationActionErrors] =
    useState({})
  const handledPaymentNotificationIds = useRef(new Set())

  const notifyPaymentStatusChanged = useCallback(
    (nextNotifications) => {
      const newPaymentNotification = nextNotifications.find(
        (notification) =>
          (notification.type === 'payment_failed' ||
            notification.type === 'payment_recovered') &&
          !handledPaymentNotificationIds.current.has(
            notification.id,
          ),
      )

      if (!newPaymentNotification) {
        return
      }

      nextNotifications.forEach((notification) => {
        if (
          notification.type === 'payment_failed' ||
          notification.type === 'payment_recovered'
        ) {
          handledPaymentNotificationIds.current.add(
            notification.id,
          )
        }
      })
      onPaymentStatusChange?.()
    },
    [onPaymentStatusChange],
  )

  const loadNotifications = useCallback(
    async ({ silent = false } = {}) => {
      if (!accessToken) {
        return
      }

      if (silent) {
        setIsRefreshing(true)
      } else {
        setIsLoading(true)
      }
      setError('')

      try {
        const response = await apiClient.get('/notifications', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        })
        const nextNotifications =
          response.data?.data?.notifications ?? []
        setNotifications(nextNotifications)
        notifyPaymentStatusChanged(nextNotifications)
      } catch (requestError) {
        setError(
          requestError.response?.data?.message ??
            'Unable to load notifications.',
        )
      } finally {
        setIsLoading(false)
        setIsRefreshing(false)
      }
    },
    [accessToken, notifyPaymentStatusChanged],
  )

  useEffect(() => {
    if (!accessToken) {
      return
    }

    let isActive = true

    const fetchInitial = async () => {
      try {
        const response = await apiClient.get('/notifications', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        })

        if (isActive) {
          const nextNotifications =
            response.data?.data?.notifications ?? []
          setNotifications(nextNotifications)
          notifyPaymentStatusChanged(nextNotifications)
        }
      } catch (requestError) {
        if (isActive) {
          setError(
            requestError.response?.data?.message ??
              'Unable to load notifications.',
          )
        }
      } finally {
        if (isActive) {
          setIsLoading(false)
        }
      }
    }

    fetchInitial()

    return () => {
      isActive = false
    }
  }, [accessToken, notifyPaymentStatusChanged])

  useEffect(() => {
    if (
      !accessToken ||
      !Number.isFinite(refreshIntervalMs) ||
      refreshIntervalMs <= 0
    ) {
      return
    }

    let timerId
    let isActive = true

    const refresh = async () => {
      await loadNotifications({ silent: true })
      if (isActive) {
        timerId = window.setTimeout(refresh, refreshIntervalMs)
      }
    }

    timerId = window.setTimeout(refresh, refreshIntervalMs)

    return () => {
      isActive = false
      window.clearTimeout(timerId)
    }
  }, [accessToken, loadNotifications, refreshIntervalMs])

  const handleMarkAsRead = async (notificationId) => {
    if (markingId || isMarkingAll) {
      return
    }

    setMarkingId(notificationId)
    setError('')

    try {
      await apiClient.patch(
        `/notifications/${notificationId}/read`,
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setNotifications((current) =>
        current.map((notification) =>
          notification.id === notificationId
            ? { ...notification, isRead: true }
            : notification,
        ),
      )
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to mark notification as read.',
      )
    } finally {
      setMarkingId(null)
    }
  }

  const handleMarkAllAsRead = async () => {
    if (isMarkingAll || markingId) {
      return
    }

    setIsMarkingAll(true)
    setError('')

    try {
      await apiClient.patch(
        '/notifications/read-all',
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setNotifications((current) =>
        current.map((notification) => ({
          ...notification,
          isRead: true,
        })),
      )
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to mark all notifications as read.',
      )
    } finally {
      setIsMarkingAll(false)
    }
  }

  const handleInvitationAction = async (notification, action) => {
    if (
      respondingInvitationId !== null ||
      !notification.invitationId ||
      !notification.actions?.includes(action)
    ) {
      return
    }

    setRespondingInvitationId(notification.id)
    setInvitationActionMessages((current) => ({
      ...current,
      [notification.id]: '',
    }))
    setInvitationActionErrors((current) => ({
      ...current,
      [notification.id]: '',
    }))

    const config = {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }

    try {
      const tokenResponse = await apiClient.get(
        `/invitations/${notification.invitationId}/action-token`,
        config,
      )
      const actionToken = tokenResponse.data?.data?.token

      if (typeof actionToken !== 'string' || actionToken.length === 0) {
        throw new Error('Unable to authorize this invitation action.')
      }

      const response = await apiClient.post(
        `/invitations/${notification.invitationId}/${action}`,
        { token: actionToken },
        config,
      )

      setNotifications((current) =>
        current.map((item) =>
          item.id === notification.id
            ? {
                ...item,
                invitationStatus:
                  action === 'accept' ? 'accepted' : 'declined',
                actions: [],
              }
            : item,
        ),
      )
      setInvitationActionMessages((current) => ({
        ...current,
        [notification.id]:
          response.data?.message ??
          (action === 'accept'
            ? 'Invitation accepted.'
            : 'Invitation declined.'),
      }))
    } catch (requestError) {
      setInvitationActionErrors((current) => ({
        ...current,
        [notification.id]:
          requestError.response?.data?.message ??
          requestError.message ??
          'Unable to respond to this invitation.',
      }))
    } finally {
      setRespondingInvitationId(null)
    }
  }

  const unreadCount = notifications.filter(
    (notification) => !notification.isRead,
  ).length

  return (
    <section
      aria-label={title}
      className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <h2 className="text-xl font-semibold">{title}</h2>
          {unreadCount > 0 && (
            <span
              data-testid="unread-count"
              className="rounded-full border border-blue-500/40 bg-blue-500/15 px-2.5 py-0.5 text-xs font-medium text-blue-300"
            >
              {unreadCount} unread
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isLoading || isRefreshing}
            onClick={() => loadNotifications({ silent: true })}
            className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isRefreshing ? 'Refreshing...' : 'Refresh'}
          </button>

          {unreadCount > 0 && (
            <button
              type="button"
              disabled={isMarkingAll || markingId !== null}
              onClick={handleMarkAllAsRead}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isMarkingAll ? 'Updating...' : 'Mark all as read'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-4 text-sm text-red-400">
          {error}
        </p>
      )}

      {isLoading ? (
        <p role="status" className="mt-4 text-sm text-slate-400">
          Loading notifications...
        </p>
      ) : notifications.length === 0 ? (
        <p className="mt-4 text-sm text-slate-400">
          No notifications yet.
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {notifications.map((notification) => {
            const meta = getNotificationMeta(notification.type)

            return (
              <li
                key={notification.id}
                className={`rounded-lg border p-4 ${
                  notification.isRead
                    ? 'border-slate-800 bg-slate-950/60'
                    : 'border-blue-500/40 bg-slate-950'
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs font-medium ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                      {!notification.isRead && (
                        <span className="text-xs font-medium text-blue-300">
                          Unread
                        </span>
                      )}
                    </div>

                    <p
                      className={`text-sm ${
                        notification.isRead
                          ? 'text-slate-300'
                          : 'font-medium text-slate-100'
                      }`}
                    >
                      {notification.message}
                    </p>

                    {notification.createdAt && (
                      <p className="text-xs text-slate-500">
                        {formatNotificationDate(notification.createdAt)}
                      </p>
                    )}

                    {notification.type === 'team_invitation' && (
                      <div className="pt-1">
                        <p className="text-xs capitalize text-slate-400">
                          Invitation status: {notification.invitationStatus}
                        </p>
                        {invitationActionMessages[notification.id] && (
                          <p
                            role="status"
                            className="mt-2 text-sm text-emerald-400"
                          >
                            {invitationActionMessages[notification.id]}
                          </p>
                        )}
                        {invitationActionErrors[notification.id] && (
                          <p
                            role="alert"
                            className="mt-2 text-sm text-red-400"
                          >
                            {invitationActionErrors[notification.id]}
                          </p>
                        )}
                        {enableInvitationActions &&
                          notification.actions?.length > 0 && (
                          <div className="mt-3 flex gap-2">
                            <button
                              type="button"
                              disabled={
                                respondingInvitationId !== null
                              }
                              onClick={() =>
                                handleInvitationAction(
                                  notification,
                                  'accept',
                                )
                              }
                              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {respondingInvitationId ===
                              notification.id
                                ? 'Processing...'
                                : 'Accept'}
                            </button>
                            <button
                              type="button"
                              disabled={
                                respondingInvitationId !== null
                              }
                              onClick={() =>
                                handleInvitationAction(
                                  notification,
                                  'decline',
                                )
                              }
                              className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              Decline
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {!notification.isRead && (
                    <button
                      type="button"
                      disabled={
                        markingId !== null || isMarkingAll
                      }
                      onClick={() => handleMarkAsRead(notification.id)}
                      className="shrink-0 rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500 hover:text-blue-300 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {markingId === notification.id
                        ? 'Saving...'
                        : 'Mark as read'}
                    </button>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export default NotificationsPanel
