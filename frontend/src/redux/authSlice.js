import { createAsyncThunk, createSlice } from '@reduxjs/toolkit'
import apiClient, { setAccessToken } from '../services/api'

export const initializeAuth = createAsyncThunk(
  'auth/initialize',
  async (_, { rejectWithValue }) => {
    try {
      const response = await apiClient.post('/auth/refresh-token')
      const credentials = response.data.data

      setAccessToken(credentials.accessToken)

      return credentials
    } catch (error) {
      setAccessToken(null)
      return rejectWithValue({
        invalidSession: error.response?.status === 401,
      })
    }
  },
  {
    condition: (_, { getState }) => {
      const auth = getState().auth
      return !auth.isInitialized && !auth.isInitializing
    },
  },
)

const authSlice = createSlice({
  name: 'auth',
  initialState: {
    accessToken: null,
    user: null,
    isInitialized: false,
    isInitializing: false,
    initializationError: null,
  },
  reducers: {
    setCredentials(state, action) {
      state.accessToken = action.payload.accessToken
      state.user = action.payload.user
      state.isInitialized = true
      state.initializationError = null
    },
    clearCredentials(state) {
      state.accessToken = null
      state.user = null
      state.isInitialized = true
      state.initializationError = null
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(initializeAuth.pending, (state) => {
        state.isInitializing = true
        state.initializationError = null
      })
      .addCase(initializeAuth.fulfilled, (state, action) => {
        state.accessToken = action.payload.accessToken
        state.user = action.payload.user
        state.isInitializing = false
        state.isInitialized = true
        state.initializationError = null
      })
      .addCase(initializeAuth.rejected, (state, action) => {
        state.accessToken = null
        state.user = null
        state.isInitializing = false
        state.isInitialized =
          action.payload?.invalidSession === true
        state.initializationError =
          action.payload?.invalidSession === true
            ? null
            : 'Unable to restore your session. Please try again.'
      })
  },
})

export const { setCredentials, clearCredentials } = authSlice.actions
export default authSlice.reducer
