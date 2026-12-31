import { useDispatch, useSelector } from 'react-redux'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import Dashboard from '../pages/Dashboard'
import Login from '../pages/Login'
import Register from '../pages/Register'
import Subscription from '../pages/Subscription'
import TeamInvitation from '../pages/TeamInvitation'
import { initializeAuth } from '../redux/authSlice'

function RootRedirect() {
  const dispatch = useDispatch()
  const { accessToken, user, isInitialized, initializationError } =
    useSelector((state) => state.auth)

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

  return (
    <Navigate
      to={accessToken && user ? '/dashboard' : '/login'}
      replace
    />
  )
}

function AppRoutes() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<RootRedirect />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route
          path="/team-invitations/accept"
          element={<TeamInvitation />}
        />
        <Route path="/subscription" element={<Subscription />} />
        <Route
          path="/subscription/success"
          element={<Subscription />}
        />
        <Route
          path="/subscription/cancel"
          element={<Subscription />}
        />
      </Routes>
    </BrowserRouter>
  )
}

export default AppRoutes
