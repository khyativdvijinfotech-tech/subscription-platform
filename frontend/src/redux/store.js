import { configureStore } from '@reduxjs/toolkit'
import authReducer, {
  clearCredentials,
  setCredentials,
} from './authSlice'
import { setAuthStateHandler } from '../services/api'

const store = configureStore({
  reducer: {
    auth: authReducer,
  },
})

setAuthStateHandler((credentials) => {
  if (credentials) {
    store.dispatch(setCredentials(credentials))
    return
  }

  store.dispatch(clearCredentials())
})

export default store
