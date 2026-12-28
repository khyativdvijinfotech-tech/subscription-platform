import axios from 'axios'

const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL,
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

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config

    if (
      !config ||
      config._retry ||
      config.url === '/auth/refresh-token' ||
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
