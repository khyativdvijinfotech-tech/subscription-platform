import { useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
} from 'react-router-dom'
import { initializeAuth } from '../redux/authSlice'
import apiClient from '../services/api'

const decodeInvitationId = (token) => {
  if (typeof token !== 'string') {
    return null
  }

  const segments = token.split('.')

  if (segments.length !== 3 || !segments[1]) {
    return null
  }

  try {
    const base64 = segments[1]
      .replace(/-/g, '+')
      .replace(/_/g, '/')
    const paddedBase64 = base64.padEnd(
      Math.ceil(base64.length / 4) * 4,
      '=',
    )
    const bytes = Uint8Array.from(
      atob(paddedBase64),
      (character) => character.charCodeAt(0),
    )
    const payload = JSON.parse(new TextDecoder().decode(bytes))

    return typeof payload.invitationId === 'string' &&
      /^[a-f\d]{24}$/i.test(payload.invitationId)
      ? payload.invitationId
      : null
  } catch {
    return null
  }
}

const getInvitationErrorMessage = (requestError) => {
  const status = requestError.response?.status
  const serverMessage = requestError.response?.data?.message
  const normalizedMessage =
    typeof serverMessage === 'string'
      ? serverMessage.toLowerCase()
      : ''

  if (status === 410) {
    return 'This invitation has expired. Ask the project owner for a new invitation.'
  }

  if (normalizedMessage.includes('different email address')) {
    return 'This invitation was sent to a different email address. Sign in with the invited account.'
  }

  if (status === 401 && normalizedMessage.includes('expired')) {
    return 'This invitation token is invalid or has expired. Ask the project owner for a new invitation.'
  }

  if (status === 401) {
    return 'This invitation token is invalid. Ask the project owner for a new invitation.'
  }

  if (
    status === 409 &&
    (normalizedMessage.includes('no longer pending') ||
      normalizedMessage.includes('already a member'))
  ) {
    return 'This invitation is no longer pending. It may have already been accepted, declined, or revoked.'
  }

  return (
    serverMessage ?? 'Unable to process this invitation. Please try again.'
  )
}

function TeamInvitation() {
  const dispatch = useDispatch()
  const location = useLocation()
  const navigate = useNavigate()
  const { accessToken, user, isInitialized, initializationError } =
    useSelector((state) => state.auth)
  const token = new URLSearchParams(location.search).get('token')
  const invitationId = decodeInvitationId(token)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [pendingAction, setPendingAction] = useState(null)
  const [completedAction, setCompletedAction] = useState(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const handleInvitationAction = async (action) => {
    setMessage('')
    setError('')
    setPendingAction(action)
    setIsSubmitting(true)

    try {
      const response = await apiClient.post(
        `/invitations/${invitationId}/${action}`,
        { token },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setCompletedAction(action)
      setMessage(
        response.data.message ??
          (action === 'accept'
            ? 'Invitation accepted successfully.'
            : 'Invitation declined successfully.'),
      )
    } catch (requestError) {
      const serverMessage = requestError.response?.data?.message

      if (
        requestError.response?.status === 401 &&
        !/invitation token/i.test(
          typeof serverMessage === 'string' ? serverMessage : '',
        )
      ) {
        navigate('/login', {
          replace: true,
          state: {
            from: `${location.pathname}${location.search}`,
          },
        })
        return
      }

      setError(getInvitationErrorMessage(requestError))
    } finally {
      setPendingAction(null)
      setIsSubmitting(false)
    }
  }

  if (!isInitialized) {
    return (
      <main className="min-h-screen bg-slate-950 px-6 text-slate-100">
        <div className="mx-auto max-w-md py-12">
          {initializationError ? (
            <>
              <p role="alert" className="text-sm text-red-400">
                {initializationError}
              </p>
              <button
                type="button"
                className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-500"
                onClick={() => dispatch(initializeAuth())}
              >
                Try again
              </button>
            </>
          ) : (
            <p role="status" className="text-sm text-slate-400">
              Restoring session...
            </p>
          )}
        </div>
      </main>
    )
  }

  if (!accessToken || !user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{
          from: `${location.pathname}${location.search}`,
        }}
      />
    )
  }

  const hasValidInvitationToken = Boolean(token && invitationId)

  return (
    <main className="min-h-screen bg-slate-950 px-6 text-slate-100">
      <div className="mx-auto flex min-h-screen max-w-md items-center">
        <section className="w-full rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <h1 className="text-2xl font-semibold">Team Invitation</h1>
          <p className="mt-2 text-sm text-slate-400">
            Review your invitation and choose whether to join the team.
          </p>

          {!hasValidInvitationToken && (
            <p role="alert" className="mt-4 text-sm text-red-400">
              This invitation link is invalid or incomplete.
            </p>
          )}
          {isSubmitting && (
            <p role="status" className="mt-4 text-sm text-blue-400">
              {pendingAction === 'decline'
                ? 'Declining invitation...'
                : 'Accepting invitation...'}
            </p>
          )}
          {message && (
            <p role="status" className="mt-4 text-sm text-emerald-400">
              {message}
            </p>
          )}
          {error && (
            <p role="alert" className="mt-4 text-sm text-red-400">
              {error}
            </p>
          )}

          <div className="mt-6 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => handleInvitationAction('accept')}
              disabled={
                !hasValidInvitationToken ||
                isSubmitting ||
                completedAction !== null
              }
              className="rounded-md bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting && pendingAction === 'accept'
                ? 'Accepting...'
                : 'Accept Invitation'}
            </button>
            <button
              type="button"
              onClick={() => handleInvitationAction('decline')}
              disabled={
                !hasValidInvitationToken ||
                isSubmitting ||
                completedAction !== null
              }
              className="rounded-md border border-slate-700 px-4 py-2 font-medium text-slate-300 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting && pendingAction === 'decline'
                ? 'Declining...'
                : 'Decline Invitation'}
            </button>
          </div>

          {completedAction === 'accept' && (
            <button
              type="button"
              onClick={() => navigate('/dashboard', { replace: true })}
              className="mt-4 rounded-md border border-blue-500 px-4 py-2 text-sm font-medium text-blue-400 hover:bg-blue-950"
            >
              Go to Dashboard
            </button>
          )}

          <p className="mt-6 text-sm text-slate-400">
            Signed in as {user.email}
          </p>
          <Link
            className="mt-4 inline-block text-sm text-blue-400 hover:text-blue-300"
            to="/dashboard"
          >
            Return to dashboard
          </Link>
        </section>
      </div>
    </main>
  )
}

export default TeamInvitation
