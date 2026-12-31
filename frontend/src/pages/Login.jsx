import { useState } from 'react'
import { useDispatch } from 'react-redux'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { setCredentials } from '../redux/authSlice'
import apiClient, { setAccessToken } from '../services/api'

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function Login() {
  const dispatch = useDispatch()
  const location = useLocation()
  const navigate = useNavigate()
  const [form, setForm] = useState({
    email: '',
    password: '',
  })
  const [message, setMessage] = useState(
    location.state?.successMessage ?? '',
  )
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  const handleChange = (event) => {
    const { name, value } = event.target
    setForm((current) => ({ ...current, [name]: value }))
  }

  const validate = () => {
    if (!emailPattern.test(form.email.trim())) {
      return 'Please enter a valid email address.'
    }

    if (!form.password) {
      return 'Password is required.'
    }

    return ''
  }

  const handleSubmit = async (event) => {
    event.preventDefault()

    setMessage('')
    setError('')

    const validationError = validate()

    if (validationError) {
      setError(validationError)
      return
    }

    setIsSubmitting(true)

    try {
      const response = await apiClient.post('/auth/login', {
        email: form.email.trim(),
        password: form.password,
      })
      const { accessToken, user } = response.data.data

      setAccessToken(accessToken)
      dispatch(setCredentials({ accessToken, user }))
      const returnTo = location.state?.from
      navigate(
        typeof returnTo === 'string' &&
          returnTo.startsWith('/') &&
          !returnTo.startsWith('//')
          ? returnTo
          : '/dashboard',
        { replace: true },
      )
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to log in. Please try again.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="min-h-screen bg-slate-950 px-6 text-slate-100">
      <div className="mx-auto flex min-h-screen max-w-md items-center">
        <section className="w-full rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <h1 className="text-2xl font-semibold">Welcome back</h1>
          <p className="mt-2 text-sm text-slate-400">
            Log in to your account.
          </p>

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

          <form className="mt-6 space-y-4" onSubmit={handleSubmit}>
            <label className="block text-sm">
              Email
              <input
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-blue-500"
                name="email"
                type="email"
                value={form.email}
                onChange={handleChange}
                required
                autoComplete="email"
              />
            </label>

            <label className="block text-sm">
              Password
              <input
                className="mt-1 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none focus:border-blue-500"
                name="password"
                type="password"
                value={form.password}
                onChange={handleChange}
                required
                autoComplete="current-password"
              />
            </label>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full rounded-md bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? 'Logging in...' : 'Log in'}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-slate-400">
            Need an account?{' '}
            <Link
              className="text-blue-400 hover:text-blue-300"
              to="/register"
            >
              Register
            </Link>
          </p>
        </section>
      </div>
    </main>
  )
}

export default Login
