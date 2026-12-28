import axios from 'axios'

const configuredApiBaseUrl =
  import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.DEV
    ? 'http://localhost:5000/api'
    : 'https://subscription-platform-uo86.onrender.com/api')
const apiBaseUrl = configuredApiBaseUrl
  .replace(/\/+$/, '')
  .replace(/(?:\/api)+$/i, '')

const apiClient = axios.create({
  baseURL: `${apiBaseUrl}/api`,
  withCredentials: true,
})

let authStateHandler
let refreshPromise

export const setAuthStateHandler = (handler) => {
  authStateHandler = handler
}

export const setAccessToken = (accessToken) => {
  if (accessToken) {
    apiClient.defaults.headers.common.Authorization =
      `Bearer ${accessToken}`
    return
  }

  delete apiClient.defaults.headers.common.Authorization
}

const refreshAccessToken = () => {
  if (!refreshPromise) {
    refreshPromise = apiClient
      .post('/auth/refresh-token')
      .then((response) => {
        const credentials = response.data.data

        setAccessToken(credentials.accessToken)
        authStateHandler?.(credentials)

        return credentials.accessToken
      })
      .catch((error) => {
        if (error.response?.status === 401) {
          setAccessToken(null)
          authStateHandler?.(null)
        }

        throw error
      })
      .finally(() => {
        refreshPromise = null
      })
  }

  return refreshPromise
}

const authEndpoints = new Set([
  '/auth/login',
  '/auth/register',
  '/auth/logout',
  '/auth/refresh-token',
])

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config

    if (
      !config ||
      config._retry ||
      authEndpoints.has(config.url) ||
      error.response?.status !== 401
    ) {
      return Promise.reject(error)
    }

    config._retry = true

    try {
      const accessToken = await refreshAccessToken()

      config.headers = config.headers ?? {}
      config.headers.Authorization = `Bearer ${accessToken}`

      return apiClient(config)
    } catch (refreshError) {
      return Promise.reject(refreshError)
    }
  },
)

export default apiClient
