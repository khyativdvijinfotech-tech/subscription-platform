import { useCallback, useEffect, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import NotificationsPanel from '../components/NotificationsPanel'
import {
  clearCredentials,
  initializeAuth,
} from '../redux/authSlice'
import apiClient, { setAccessToken } from '../services/api'

const PLAN_DISPLAY = {
  free: {
    name: 'Free',
    storageLabel: '100 MB',
    projectsLabel: '1 project',
  },
  monthly: {
    name: 'Monthly',
    storageLabel: '1 GB',
    projectsLabel: '5 projects',
  },
  premium: {
    name: 'Premium',
    storageLabel: '5 GB',
    projectsLabel: '10 projects',
  },
}

const formatFileSize = (bytes) => {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

const formatUploadDate = (date) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(date))

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function ProjectCard({
  project,
  isOwner,
  accessToken,
  uploadingProjectId,
  uploadMessages,
  uploadErrors,
  onUpload,
  fileRefreshVersion,
  onFileDeleted,
  onStorageChanged,
}) {
  const [files, setFiles] = useState([])
  const [isLoadingFiles, setIsLoadingFiles] = useState(isOwner)
  const [isFilesVisible, setIsFilesVisible] = useState(isOwner)
  const [fileError, setFileError] = useState('')
  const [deletingFileId, setDeletingFileId] = useState(null)
  const [deleteMessage, setDeleteMessage] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [isInvitationFormOpen, setIsInvitationFormOpen] =
    useState(false)
  const [invitationEmail, setInvitationEmail] = useState('')
  const [isSendingInvitation, setIsSendingInvitation] =
    useState(false)
  const [invitationMessage, setInvitationMessage] = useState('')
  const [invitationError, setInvitationError] = useState('')
  const [invitationLink, setInvitationLink] = useState('')
  const [isTeamVisible, setIsTeamVisible] = useState(false)
  const [teamMembers, setTeamMembers] = useState([])
  const [pendingInvitations, setPendingInvitations] = useState([])
  const [isLoadingTeam, setIsLoadingTeam] = useState(false)
  const [teamError, setTeamError] = useState('')
  const [teamMessage, setTeamMessage] = useState('')
  const [teamRefreshVersion, setTeamRefreshVersion] = useState(0)
  const [removingMemberId, setRemovingMemberId] = useState(null)
  const [revokingInvitationId, setRevokingInvitationId] =
    useState(null)
  const canEditFiles = isOwner || project.role === 'editor'

  useEffect(() => {
    if (!isOwner || !isTeamVisible) {
      return
    }

    let isActive = true

    const loadTeam = async () => {
      setIsLoadingTeam(true)
      setTeamError('')

      try {
        const [membersResponse, invitationsResponse] =
          await Promise.all([
            apiClient.get(`/projects/${project.id}/members`, {
              headers: {
                Authorization: `Bearer ${accessToken}`,
              },
            }),
            apiClient.get(`/projects/${project.id}/invitations`, {
              headers: {
                Authorization: `Bearer ${accessToken}`,
              },
            }),
          ])

        if (isActive) {
          setTeamMembers(membersResponse.data.data.members)
          setPendingInvitations(
            invitationsResponse.data.data.invitations,
          )
        }
      } catch (requestError) {
        if (isActive) {
          setTeamError(
            requestError.response?.data?.message ??
              'Unable to load this project’s team.',
          )
        }
      } finally {
        if (isActive) {
          setIsLoadingTeam(false)
        }
      }
    }

    loadTeam()

    return () => {
      isActive = false
    }
  }, [
    accessToken,
    isOwner,
    isTeamVisible,
    project.id,
    teamRefreshVersion,
  ])

  useEffect(() => {
    if (!isFilesVisible) {
      return
    }

    let isActive = true

    const loadFiles = async () => {
      setIsLoadingFiles(true)
      setFileError('')

      try {
        const response = await apiClient.get(
          `/projects/${project.id}/files`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          },
        )

        if (isActive) {
          setFiles(response.data.data.files)
        }
      } catch (requestError) {
        if (isActive) {
          setFileError(
            requestError.response?.data?.message ??
              'Unable to load files.',
          )
        }
      } finally {
        if (isActive) {
          setIsLoadingFiles(false)
        }
      }
    }

    loadFiles()

    return () => {
      isActive = false
    }
  }, [accessToken, fileRefreshVersion, isFilesVisible, project.id])

  const handleDelete = async (file) => {
    if (
      deletingFileId ||
      !window.confirm(`Delete "${file.name}"?`)
    ) {
      return
    }

    setDeletingFileId(file.id)
    setDeleteMessage('')
    setDeleteError('')

    try {
      const response = await apiClient.delete(
        `/projects/${project.id}/files/${file.id}`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setDeleteMessage(response.data.message)
      onFileDeleted(project.id)
      onStorageChanged()
    } catch (requestError) {
      setDeleteError(
        requestError.response?.data?.message ??
          'Unable to delete file.',
      )
    } finally {
      setDeletingFileId(null)
    }
  }

  const handleSendInvitation = async (event) => {
    event.preventDefault()

    setInvitationMessage('')
    setInvitationError('')
    setInvitationLink('')

    const email = invitationEmail.trim().toLowerCase()

    if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
      setInvitationError('Enter a valid email address.')
      return
    }

    setIsSendingInvitation(true)

    try {
      const response = await apiClient.post(
        `/projects/${project.id}/invitations`,
        { email },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setInvitationMessage(
        response.data.message ?? 'Invitation sent successfully.',
      )
      setInvitationLink(
        response.data.data?.invitationLink ?? '',
      )
      setInvitationEmail('')
      setTeamRefreshVersion((version) => version + 1)
    } catch (requestError) {
      const status = requestError.response?.status
      const serverMessage = requestError.response?.data?.message
      let errorMessage =
        serverMessage ?? 'Unable to send the invitation.'

      if (status === 401) {
        errorMessage =
          'Your session is no longer authorized. Sign in again to send an invitation.'
      } else if (
        status === 400 &&
        /email/i.test(serverMessage ?? '')
      ) {
        errorMessage = 'Enter a valid email address.'
      } else if (
        status === 409 &&
        /already exists/i.test(serverMessage ?? '')
      ) {
        errorMessage =
          'An active invitation already exists for this email.'
      } else if (
        status === 409 &&
        /already a project member/i.test(serverMessage ?? '')
      ) {
        errorMessage =
          'This person is already a member of this project.'
      } else if (
        status === 403 &&
        /team member limit/i.test(serverMessage ?? '')
      ) {
        errorMessage =
          'Your plan has reached its team member limit.'
      } else if (status === 403) {
        errorMessage =
          'You are not authorized to invite members to this project.'
      }

      setInvitationError(errorMessage)
    } finally {
      setIsSendingInvitation(false)
    }
  }

  const closeInvitationForm = () => {
    if (isSendingInvitation) {
      return
    }

    setIsInvitationFormOpen(false)
    setInvitationEmail('')
    setInvitationMessage('')
    setInvitationError('')
    setInvitationLink('')
  }

  const handleRemoveMember = async (member) => {
    if (
      removingMemberId ||
      !window.confirm(
        `Remove ${member.user?.name ?? member.user?.email ?? 'this member'} from this project?`,
      )
    ) {
      return
    }

    setRemovingMemberId(member.user.id)
    setTeamMessage('')
    setTeamError('')

    try {
      const response = await apiClient.delete(
        `/projects/${project.id}/members/${member.user.id}`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setTeamMessage(
        response.data.message ?? 'Team member removed successfully.',
      )
      setTeamRefreshVersion((version) => version + 1)
    } catch (requestError) {
      setTeamError(
        requestError.response?.data?.message ??
          'Unable to remove this team member.',
      )
    } finally {
      setRemovingMemberId(null)
    }
  }

  const handleRevokeInvitation = async (invitation) => {
    if (
      revokingInvitationId ||
      !window.confirm(
        `Cancel the invitation sent to ${invitation.email}?`,
      )
    ) {
      return
    }

    setRevokingInvitationId(invitation.id)
    setTeamMessage('')
    setTeamError('')

    try {
      const response = await apiClient.delete(
        `/invitations/${invitation.id}`,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setTeamMessage(
        response.data.message ?? 'Invitation cancelled successfully.',
      )
      setTeamRefreshVersion((version) => version + 1)
    } catch (requestError) {
      setTeamError(
        requestError.response?.data?.message ??
          'Unable to cancel this invitation.',
      )
    } finally {
      setRevokingInvitationId(null)
    }
  }

  return (
    <article className="rounded-lg border border-slate-800 bg-slate-950 p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-medium">{project.name}</h3>
        {isOwner && (
          <div className="flex shrink-0 flex-wrap justify-end gap-2">
            <button
              type="button"
              aria-controls={`project-team-${project.id}`}
              aria-expanded={isTeamVisible}
              onClick={() => setIsTeamVisible((visible) => !visible)}
              className="rounded-md border border-blue-500 px-3 py-2 text-sm font-medium text-blue-400 hover:bg-blue-950"
            >
              {isTeamVisible ? 'Hide Team' : 'Manage Team'}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsInvitationFormOpen(true)
                setInvitationMessage('')
                setInvitationError('')
                setInvitationLink('')
              }}
              className="rounded-md border border-blue-500 px-3 py-2 text-sm font-medium text-blue-400 hover:bg-blue-950"
            >
              Invite Member
            </button>
          </div>
        )}
      </div>
      {project.description && (
        <p className="mt-1 text-sm text-slate-400">
          {project.description}
        </p>
      )}

      {!isOwner && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="text-sm text-slate-400">
            {project.ownerName && (
              <p>Owner: {project.ownerName}</p>
            )}
            <p className="capitalize">Role: {project.role}</p>
          </div>
          <button
            type="button"
            aria-controls={`project-files-${project.id}`}
            aria-expanded={isFilesVisible}
            onClick={() => setIsFilesVisible((visible) => !visible)}
            className="rounded-md border border-blue-500 px-3 py-2 text-sm font-medium text-blue-400 hover:bg-blue-950"
          >
            {isFilesVisible ? 'Hide Files' : 'View Files'}
          </button>
        </div>
      )}

      {isOwner && isInvitationFormOpen && (
        <section
          aria-labelledby={`invite-heading-${project.id}`}
          className="mt-4 rounded-md border border-slate-800 bg-slate-900 p-4"
        >
          <h4
            id={`invite-heading-${project.id}`}
            className="font-medium"
          >
            Invite a team member
          </h4>
          <form
            className="mt-3 space-y-3"
            noValidate
            onSubmit={handleSendInvitation}
          >
            <label
              className="block text-sm text-slate-300"
              htmlFor={`invite-email-${project.id}`}
            >
              Member email
              <input
                id={`invite-email-${project.id}`}
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-blue-500"
                type="email"
                autoComplete="email"
                maxLength={254}
                value={invitationEmail}
                onChange={(event) =>
                  setInvitationEmail(event.target.value)
                }
                disabled={isSendingInvitation}
              />
            </label>

            {isSendingInvitation && (
              <p role="status" className="text-sm text-blue-400">
                Sending invitation...
              </p>
            )}
            {invitationError && (
              <p role="alert" className="text-sm text-red-400">
                {invitationError}
              </p>
            )}
            {invitationMessage && (
              <p role="status" className="text-sm text-emerald-400">
                {invitationMessage}
              </p>
            )}
            {invitationLink && (
              <p className="break-all text-sm text-slate-300">
                Development invitation link:{' '}
                <a
                  className="text-blue-400 underline hover:text-blue-300"
                  href={invitationLink}
                >
                  {invitationLink}
                </a>
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={isSendingInvitation}
                className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSendingInvitation
                  ? 'Sending...'
                  : 'Send Invitation'}
              </button>
              <button
                type="button"
                onClick={closeInvitationForm}
                disabled={isSendingInvitation}
                className="rounded-md border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-60"
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      )}

      {isOwner && isTeamVisible && (
        <section
          id={`project-team-${project.id}`}
          aria-labelledby={`team-heading-${project.id}`}
          className="mt-4 rounded-md border border-slate-800 bg-slate-900 p-4"
        >
          <h4
            id={`team-heading-${project.id}`}
            className="font-medium"
          >
            Team Members
          </h4>

          {teamError && (
            <p role="alert" className="mt-3 text-sm text-red-400">
              {teamError}
            </p>
          )}
          {teamMessage && (
            <p role="status" className="mt-3 text-sm text-emerald-400">
              {teamMessage}
            </p>
          )}
          {isLoadingTeam ? (
            <p role="status" className="mt-3 text-sm text-slate-400">
              Loading team...
            </p>
          ) : (
            <>
              <h5 className="mt-4 text-sm font-medium text-slate-300">
                Accepted members
              </h5>
              {teamMembers.length === 0 ? (
                <p className="mt-2 text-sm text-slate-400">
                  No members have joined this project.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {teamMembers.map((member) => (
                    <li
                      key={member.id}
                      className="flex flex-col gap-3 rounded-md border border-slate-800 p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="font-medium">
                          {member.user?.name ?? 'Unknown user'}
                        </p>
                        <p className="text-sm text-slate-400">
                          {member.user?.email ?? 'Email unavailable'}
                        </p>
                        <p className="text-sm capitalize text-slate-400">
                          Role: {member.role}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={
                          removingMemberId !== null ||
                          !member.user?.id
                        }
                        onClick={() => handleRemoveMember(member)}
                        className="rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {removingMemberId === member.user?.id
                          ? 'Removing...'
                          : 'Remove'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <h5 className="mt-5 text-sm font-medium text-slate-300">
                Pending invitations
              </h5>
              {pendingInvitations.length === 0 ? (
                <p className="mt-2 text-sm text-slate-400">
                  No pending invitations.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {pendingInvitations.map((invitation) => (
                    <li
                      key={invitation.id}
                      className="flex flex-col gap-3 rounded-md border border-slate-800 p-3 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div>
                        <p className="font-medium">{invitation.email}</p>
                        <p className="text-sm capitalize text-slate-400">
                          Status: {invitation.status}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={revokingInvitationId !== null}
                        onClick={() =>
                          handleRevokeInvitation(invitation)
                        }
                        className="rounded-md border border-red-500 px-3 py-2 text-sm font-medium text-red-400 hover:bg-red-950 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {revokingInvitationId === invitation.id
                          ? 'Cancelling...'
                          : 'Cancel Invitation'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
      )}

      {isFilesVisible && (
        <>
          {canEditFiles && (
            <div className="mt-4 border-t border-slate-800 pt-4">
              <label className="block text-sm text-slate-300">
                Upload a file
                <input
                  className="mt-2 block w-full text-sm text-slate-400 file:mr-3 file:rounded-md file:border-0 file:bg-blue-600 file:px-3 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-blue-500"
                  type="file"
                  disabled={uploadingProjectId === project.id}
                  onChange={(event) => onUpload(project.id, event)}
                />
              </label>

              {uploadingProjectId === project.id && (
                <p role="status" className="mt-2 text-sm text-blue-400">
                  Uploading file...
                </p>
              )}
              {uploadMessages[project.id] && (
                <p
                  role="status"
                  className="mt-2 text-sm text-emerald-400"
                >
                  {uploadMessages[project.id]}
                </p>
              )}
              {uploadErrors[project.id] && (
                <p role="alert" className="mt-2 text-sm text-red-400">
                  {uploadErrors[project.id]}
                </p>
              )}
            </div>
          )}

          <div
            id={`project-files-${project.id}`}
            className="mt-4 border-t border-slate-800 pt-4"
          >
            <h4 className="text-sm font-medium text-slate-300">
              Files
            </h4>

            {isLoadingFiles ? (
              <p role="status" className="mt-3 text-sm text-slate-400">
                Loading files...
              </p>
            ) : fileError ? (
              <p role="alert" className="mt-3 text-sm text-red-400">
                {fileError}
              </p>
            ) : files.length === 0 ? (
              <p className="mt-3 text-sm text-slate-400">
                No files uploaded
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {files.map((file) => (
                  <li
                    key={file.id}
                    className="rounded-md border border-slate-800 p-3"
                  >
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div>
                        <p className="font-medium">{file.name}</p>
                        <p className="mt-1 text-sm text-slate-400">
                          {file.type} · {formatFileSize(file.size)}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          Uploaded {formatUploadDate(file.uploadDate)}
                        </p>
                      </div>

                      {canEditFiles && (
                        <button
                          type="button"
                          disabled={deletingFileId !== null}
                          onClick={() => handleDelete(file)}
                          className="rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {deletingFileId === file.id
                            ? 'Deleting...'
                            : 'Delete'}
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {deleteMessage && (
              <p
                role="status"
                className="mt-3 text-sm text-emerald-400"
              >
                {deleteMessage}
              </p>
            )}
            {deleteError && (
              <p role="alert" className="mt-3 text-sm text-red-400">
                {deleteError}
              </p>
            )}
          </div>
        </>
      )}
    </article>
  )
}

function Dashboard() {
  const dispatch = useDispatch()
  const navigate = useNavigate()
  const {
    accessToken,
    user,
    isInitialized,
    initializationError,
  } = useSelector((state) => state.auth)
  const [projects, setProjects] = useState([])
  const [projectName, setProjectName] = useState('')
  const [projectDescription, setProjectDescription] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [uploadingProjectId, setUploadingProjectId] = useState(null)
  const [uploadMessages, setUploadMessages] = useState({})
  const [uploadErrors, setUploadErrors] = useState({})
  const [fileRefreshVersions, setFileRefreshVersions] = useState({})
  const [storageUsage, setStorageUsage] = useState({
    storageUsed: 0,
    storageLimit: 0,
  })
  const [isLoadingStorage, setIsLoadingStorage] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [subscription, setSubscription] = useState(null)
  const [isLoadingSubscription, setIsLoadingSubscription] =
    useState(true)
  const [subscriptionError, setSubscriptionError] = useState('')
  const [isLoadingProjects, setIsLoadingProjects] = useState(true)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [isLoggingOut, setIsLoggingOut] = useState(false)

  const fetchProjects = useCallback(async () => {
    setIsLoadingProjects(true)
    setError('')

    try {
      const response = await apiClient.get('/projects', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })
      setProjects(response.data.data.projects)
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to load projects.',
      )
    } finally {
      setIsLoadingProjects(false)
    }
  }, [accessToken])

  const refreshStorage = useCallback(async () => {
    setIsLoadingStorage(true)
    setStorageError('')

    try {
      const response = await apiClient.get('/auth/storage', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })
      setStorageUsage(response.data.data)
    } catch (requestError) {
      setStorageError(
        requestError.response?.data?.message ??
          'Unable to load storage usage.',
      )
    } finally {
      setIsLoadingStorage(false)
    }
  }, [accessToken])

  useEffect(() => {
    if (!accessToken || !user) {
      return
    }

    let isActive = true

    const loadProjects = async () => {
      try {
        const response = await apiClient.get('/projects', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        })

        if (isActive) {
          setProjects(response.data.data.projects)
        }
      } catch (requestError) {
        if (isActive) {
          setError(
            requestError.response?.data?.message ??
              'Unable to load projects.',
          )
        }
      } finally {
        if (isActive) {
          setIsLoadingProjects(false)
        }
      }
    }

    loadProjects()

    return () => {
      isActive = false
    }
  }, [accessToken, user])

  useEffect(() => {
    if (!accessToken || !user) {
      return
    }

    let isActive = true

    const loadStorage = async () => {
      try {
        const response = await apiClient.get('/auth/storage', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        })

        if (isActive) {
          setStorageUsage(response.data.data)
        }
      } catch (requestError) {
        if (isActive) {
          setStorageError(
            requestError.response?.data?.message ??
              'Unable to load storage usage.',
          )
        }
      } finally {
        if (isActive) {
          setIsLoadingStorage(false)
        }
      }
    }

    loadStorage()

    return () => {
      isActive = false
    }
  }, [accessToken, user])

  useEffect(() => {
    if (!accessToken || !user) {
      return
    }

    let isActive = true

    const loadSubscription = async () => {
      setIsLoadingSubscription(true)
      setSubscriptionError('')

      try {
        const response = await apiClient.get('/subscriptions/me', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        })

        if (isActive) {
          setSubscription(response.data.data)
        }
      } catch (requestError) {
        if (isActive) {
          setSubscriptionError(
            requestError.response?.data?.message ??
              'Unable to load subscription details.',
          )
        }
      } finally {
        if (isActive) {
          setIsLoadingSubscription(false)
        }
      }
    }

    loadSubscription()

    return () => {
      isActive = false
    }
  }, [accessToken, user])

  if (!isInitialized) {
    if (initializationError) {
      return (
        <main className="min-h-screen bg-slate-950 px-6 text-slate-100">
          <div className="mx-auto max-w-md py-12">
            <p role="alert" className="text-sm text-red-400">
              {initializationError}
            </p>
            <button
              type="button"
              className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium"
              onClick={() => dispatch(initializeAuth())}
            >
              Try again
            </button>
          </div>
        </main>
      )
    }

    return (
      <main className="min-h-screen bg-slate-950 text-slate-100">
        <p className="p-6 text-sm text-slate-400">
          Restoring session...
        </p>
      </main>
    )
  }

  if (!accessToken || !user) {
    return <Navigate to="/login" replace />
  }

  const handleCreateProject = async (event) => {
    event.preventDefault()

    setMessage('')
    setError('')

    if (!projectName.trim()) {
      setError('Project name is required.')
      return
    }

    setIsCreating(true)

    try {
      const response = await apiClient.post(
        '/projects',
        {
          name: projectName.trim(),
          description: projectDescription.trim(),
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setProjectName('')
      setProjectDescription('')
      setMessage(response.data.message)
      await fetchProjects()
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to create project.',
      )
    } finally {
      setIsCreating(false)
    }
  }

  const handleUpload = async (projectId, event) => {
    const file = event.target.files?.[0]

    if (!file) {
      return
    }

    setUploadMessages((current) => ({
      ...current,
      [projectId]: '',
    }))
    setUploadErrors((current) => ({
      ...current,
      [projectId]: '',
    }))

    if (file.size > 10 * 1024 * 1024) {
      setUploadErrors((current) => ({
        ...current,
        [projectId]: 'File size must be 10 MB or smaller.',
      }))
      event.target.value = ''
      return
    }

    const formData = new FormData()
    formData.append('file', file)
    setUploadingProjectId(projectId)

    try {
      const response = await apiClient.post(
        `/projects/${projectId}/files`,
        formData,
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setUploadMessages((current) => ({
        ...current,
        [projectId]: response.data.message,
      }))
      setFileRefreshVersions((current) => ({
        ...current,
        [projectId]: (current[projectId] ?? 0) + 1,
      }))
      refreshStorage()
    } catch (requestError) {
      setUploadErrors((current) => ({
        ...current,
        [projectId]:
          requestError.response?.data?.message ??
          'Unable to upload file.',
      }))
    } finally {
      setUploadingProjectId(null)
      event.target.value = ''
    }
  }

  const handleFileDeleted = (projectId) => {
    setFileRefreshVersions((current) => ({
      ...current,
      [projectId]: (current[projectId] ?? 0) + 1,
    }))
  }

  const handleLogout = async () => {
    setError('')
    setIsLoggingOut(true)

    try {
      await apiClient.post('/auth/logout')
    } catch {
      setError('Unable to log out from the server.')
    } finally {
      setAccessToken(null)
      dispatch(clearCredentials())
      navigate('/login', { replace: true })
    }
  }

  const currentPlanKey = subscription?.plan ?? 'free'
  const currentPlanDisplay =
    PLAN_DISPLAY[currentPlanKey] ?? PLAN_DISPLAY.free
  const authenticatedUserId = user.id ?? user._id
  const isProjectOwnedByUser = (project) =>
    project.ownerId != null &&
    authenticatedUserId != null &&
    String(project.ownerId) === String(authenticatedUserId)
  const myProjects = projects.filter(isProjectOwnedByUser)
  const sharedProjects = projects.filter(
    (project) => !isProjectOwnedByUser(project),
  )

  return (
    <main className="min-h-screen bg-slate-950 px-6 text-slate-100">
      <div className="mx-auto max-w-4xl py-12">
        <section className="rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h1 className="text-2xl font-semibold">Dashboard</h1>
              <p className="mt-2 text-slate-400">
                Welcome, {user.name}
              </p>
              <p className="text-sm text-slate-500">{user.email}</p>
            </div>

            <button
              type="button"
              disabled={isLoggingOut}
              onClick={handleLogout}
              className="rounded-md bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoggingOut ? 'Logging out...' : 'Logout'}
            </button>
            <Link
              className="rounded-md border border-slate-700 px-4 py-2 text-center text-sm font-medium text-blue-400 hover:border-blue-500 hover:text-blue-300"
              to="/subscription"
            >
              Manage Subscription
            </Link>
          </div>

          {error && (
            <p role="alert" className="mt-4 text-sm text-red-400">
              {error}
            </p>
          )}
          {message && (
            <p role="status" className="mt-4 text-sm text-emerald-400">
              {message}
            </p>
          )}
        </section>

        <NotificationsPanel
          accessToken={accessToken}
          enableInvitationActions
        />

        <section className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-xl font-semibold">Current Plan</h2>
              {isLoadingSubscription ? (
                <p role="status" className="mt-2 text-sm text-slate-400">
                  Loading subscription details...
                </p>
              ) : subscriptionError ? (
                <p role="alert" className="mt-2 text-sm text-red-400">
                  {subscriptionError}
                </p>
              ) : (
                <>
                  <p className="mt-2 text-3xl font-semibold text-blue-400">
                    {currentPlanDisplay.name}
                    {subscription?.monthlyPrice && (
                      <span className="ml-2 text-base font-normal text-slate-400">
                        ${subscription.monthlyPrice.amount}/month
                      </span>
                    )}
                  </p>
                  <ul className="mt-4 space-y-1.5 text-sm text-slate-300">
                    <li>Storage limit: {currentPlanDisplay.storageLabel}</li>
                    <li>
                      Project limit: {currentPlanDisplay.projectsLabel}
                      {subscription?.projectUsage
                        ? ` (${subscription.projectUsage.current} of ${subscription.projectUsage.maximum} used)`
                        : ''}
                    </li>
                    {subscription?.subscriptionStatus && (
                      <li className="text-slate-400">
                        Status: {subscription.subscriptionStatus}
                      </li>
                    )}
                  </ul>
                </>
              )}
            </div>

            <Link
              to="/subscription"
              className="w-fit rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
            >
              {currentPlanKey === 'premium'
                ? 'Manage Subscription'
                : 'Upgrade Plan'}
            </Link>
          </div>
        </section>

        <section className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <h2 className="text-xl font-semibold">Storage Usage</h2>

          {isLoadingStorage ? (
            <p role="status" className="mt-4 text-sm text-slate-400">
              Loading storage usage...
            </p>
          ) : storageError ? (
            <p role="alert" className="mt-4 text-sm text-red-400">
              {storageError}
            </p>
          ) : (
            <>
              <div className="mt-4 flex justify-between text-sm text-slate-300">
                <span>
                  {(storageUsage.storageUsed / (1024 * 1024)).toFixed(1)} MB
                  used
                </span>
                <span>
                  {(storageUsage.storageLimit / (1024 * 1024)).toFixed(1)} MB
                  total
                </span>
              </div>
              <div className="mt-3 h-3 overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full rounded-full bg-blue-500"
                  style={{
                    width: `${Math.min(
                      100,
                      storageUsage.storageLimit > 0
                        ? (storageUsage.storageUsed /
                            storageUsage.storageLimit) *
                            100
                        : 0,
                    )}%`,
                  }}
                />
              </div>
              <p className="mt-3 text-sm text-slate-400">
                {Math.max(
                  0,
                  (storageUsage.storageLimit -
                    storageUsage.storageUsed) /
                    (1024 * 1024),
                ).toFixed(1)}{' '}
                MB remaining
              </p>
            </>
          )}
        </section>

        <section className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <h2 className="text-xl font-semibold">Create Project</h2>

          <form className="mt-4 space-y-4" onSubmit={handleCreateProject}>
            <label className="block text-sm">
              Project name
              <input
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-blue-500"
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
                required
                maxLength={80}
              />
            </label>

            <label className="block text-sm">
              Description
              <textarea
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-blue-500"
                value={projectDescription}
                onChange={(event) =>
                  setProjectDescription(event.target.value)
                }
                rows={3}
              />
            </label>

            <button
              type="submit"
              disabled={isCreating}
              className="rounded-md bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isCreating ? 'Creating...' : 'Create Project'}
            </button>
          </form>
        </section>

        <section className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <h2 className="text-xl font-semibold">My Projects</h2>

          {isLoadingProjects ? (
            <p className="mt-4 text-sm text-slate-400">
              Loading projects...
            </p>
          ) : myProjects.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              No projects yet.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {myProjects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  isOwner={isProjectOwnedByUser(project)}
                  accessToken={accessToken}
                  uploadingProjectId={uploadingProjectId}
                  uploadMessages={uploadMessages}
                  uploadErrors={uploadErrors}
                  onUpload={handleUpload}
                  fileRefreshVersion={
                    fileRefreshVersions[project.id] ?? 0
                  }
                  onFileDeleted={handleFileDeleted}
                  onStorageChanged={refreshStorage}
                />
              ))}
            </div>
          )}
        </section>

        <section className="mt-6 rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <h2 className="text-xl font-semibold">Shared With Me</h2>

          {isLoadingProjects ? (
            <p className="mt-4 text-sm text-slate-400">
              Loading shared projects...
            </p>
          ) : sharedProjects.length === 0 ? (
            <p className="mt-4 text-sm text-slate-400">
              No projects have been shared with you.
            </p>
          ) : (
            <div className="mt-4 space-y-3">
              {sharedProjects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  isOwner={false}
                  accessToken={accessToken}
                  uploadingProjectId={uploadingProjectId}
                  uploadMessages={uploadMessages}
                  uploadErrors={uploadErrors}
                  onUpload={handleUpload}
                  fileRefreshVersion={
                    fileRefreshVersions[project.id] ?? 0
                  }
                  onFileDeleted={handleFileDeleted}
                  onStorageChanged={refreshStorage}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  )
}

export default Dashboard
