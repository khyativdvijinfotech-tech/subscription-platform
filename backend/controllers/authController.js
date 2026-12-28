import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'
import User from '../models/User.js'

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const bcryptSaltRounds = 12
const bcryptMaxBytes = 72

const createAccessToken = (user) =>
  jwt.sign(
    { role: user.role },
    process.env.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: '15m',
      subject: user.id,
    },
  )

const createRefreshToken = (user) =>
  jwt.sign(
    { role: user.role },
    process.env.REFRESH_TOKEN_SECRET,
    {
      algorithm: 'HS256',
      audience: 'refresh',
      expiresIn: '7d',
      jwtid: randomUUID(),
      subject: user.id,
    },
  )

const getRefreshTokenCookieOptions = () => {
  const isProduction = process.env.NODE_ENV === 'production'

  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    path: '/api/auth',
  }
}

const setRefreshTokenCookie = (res, refreshToken) => {
  res.cookie('refreshToken', refreshToken, {
    ...getRefreshTokenCookieOptions(),
    maxAge: 7 * 24 * 60 * 60 * 1000,
  })
}

const clearRefreshTokenCookie = (res) => {
  res.clearCookie('refreshToken', getRefreshTokenCookieOptions())
}

const getRefreshTokenFromCookie = (req) => {
  const cookieHeader = req.headers?.cookie

  if (!cookieHeader) {
    return undefined
  }

  for (const cookie of cookieHeader.split(';')) {
    const separatorIndex = cookie.indexOf('=')

    if (separatorIndex === -1) {
      continue
    }

    const name = cookie.slice(0, separatorIndex).trim()

    if (name === 'refreshToken') {
      const value = cookie.slice(separatorIndex + 1).trim()

      try {
        return decodeURIComponent(value)
      } catch {
        return undefined
      }
    }
  }

  return undefined
}

export const getStorageUsage = async (req, res) => {
  let user

  try {
    user = await User.findById(req.auth.userId).select(
      'storageUsed storageLimit',
    )
  } catch (error) {
    console.error('Unable to fetch storage usage:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch storage usage.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  return res.status(200).json({
    success: true,
    data: {
      storageUsed: user.storageUsed,
      storageLimit: user.storageLimit,
    },
  })
}

export const loginUser = async (req, res) => {
  const body = req.body

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: 'Request body must be a JSON object.',
    })
  }

  const { email, password } = body

  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({
      success: false,
      message: 'Email and password are required.',
    })
  }

  const normalizedEmail = email.trim().toLowerCase()

  if (
    normalizedEmail.length > 254 ||
    !emailPattern.test(normalizedEmail) ||
    Buffer.byteLength(password, 'utf8') > bcryptMaxBytes
  ) {
    return res.status(400).json({
      success: false,
      message: 'Email or password is invalid.',
    })
  }

  const user = await User.findOne({ email: normalizedEmail }).select(
    '+password',
  )
  const passwordMatches =
    user && (await bcrypt.compare(password, user.password))

  if (!passwordMatches) {
    return res.status(401).json({
      success: false,
      message: 'Invalid email or password.',
    })
  }

  const accessToken = createAccessToken(user)
  const refreshToken = createRefreshToken(user)
  const hashedRefreshToken = await bcrypt.hash(
    refreshToken,
    bcryptSaltRounds,
  )

  user.refreshToken = hashedRefreshToken
  await user.save()
  setRefreshTokenCookie(res, refreshToken)

  return res.status(200).json({
    success: true,
    message: 'Login successful.',
    data: {
      accessToken,
      user: user.toJSON(),
    },
  })
}

export const refreshAccessToken = async (req, res) => {
  const refreshToken = getRefreshTokenFromCookie(req)

  if (!refreshToken) {
    return res.status(401).json({
      success: false,
      message: 'A refresh token is required.',
    })
  }

  let payload

  try {
    payload = jwt.verify(refreshToken, process.env.REFRESH_TOKEN_SECRET, {
      algorithms: ['HS256'],
      audience: 'refresh',
    })
  } catch {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired refresh token.',
    })
  }

  if (
    typeof payload !== 'object' ||
    typeof payload.sub !== 'string' ||
    payload.role !== 'admin' && payload.role !== 'user'
  ) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired refresh token.',
    })
  }

  const user = await User.findById(payload.sub).select('+refreshToken')

  if (
    !user ||
    !user.refreshToken ||
    !(await bcrypt.compare(refreshToken, user.refreshToken))
  ) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired refresh token.',
    })
  }

  const accessToken = createAccessToken(user)
  const newRefreshToken = createRefreshToken(user)
  const hashedRefreshToken = await bcrypt.hash(
    newRefreshToken,
    bcryptSaltRounds,
  )
  const rotationResult = await User.updateOne(
    {
      _id: user._id,
      refreshToken: user.refreshToken,
    },
    {
      $set: {
        refreshToken: hashedRefreshToken,
      },
    },
  )

  if (rotationResult.modifiedCount !== 1) {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired refresh token.',
    })
  }

  setRefreshTokenCookie(res, newRefreshToken)

  return res.status(200).json({
    success: true,
    message: 'Access token refreshed.',
    data: {
      accessToken,
      user: user.toJSON(),
    },
  })
}

export const logoutUser = async (req, res) => {
  const refreshToken = getRefreshTokenFromCookie(req)

  if (refreshToken) {
    let payload

    try {
      payload = jwt.verify(
        refreshToken,
        process.env.REFRESH_TOKEN_SECRET,
        {
          algorithms: ['HS256'],
          audience: 'refresh',
        },
      )
    } catch {
      payload = undefined
    }

    if (
      typeof payload === 'object' &&
      typeof payload.sub === 'string' &&
      (payload.role === 'admin' || payload.role === 'user')
    ) {
      const user = await User.findById(payload.sub).select(
        '+refreshToken',
      )

      if (
        user &&
        user.refreshToken &&
        (await bcrypt.compare(refreshToken, user.refreshToken))
      ) {
        await User.updateOne(
          {
            _id: user._id,
            refreshToken: user.refreshToken,
          },
          {
            $unset: {
              refreshToken: 1,
            },
          },
        )
      }
    }
  }

  clearRefreshTokenCookie(res)

  return res.status(200).json({
    success: true,
    message: 'Logout successful.',
  })
}

export const registerUser = async (req, res) => {
  const body = req.body

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: 'Request body must be a JSON object.',
    })
  }

  const { name, email, password } = body

  if (
    typeof name !== 'string' ||
    typeof email !== 'string' ||
    typeof password !== 'string'
  ) {
    return res.status(400).json({
      success: false,
      message: 'Name, email, and password are required.',
    })
  }

  const normalizedName = name.trim()
  const normalizedEmail = email.trim().toLowerCase()

  if (
    normalizedName.length < 2 ||
    normalizedName.length > 80
  ) {
    return res.status(400).json({
      success: false,
      message: 'Name must be between 2 and 80 characters.',
    })
  }

  if (
    normalizedEmail.length > 254 ||
    !emailPattern.test(normalizedEmail)
  ) {
    return res.status(400).json({
      success: false,
      message: 'Please provide a valid email address.',
    })
  }

  if (
    password.length < 8 ||
    Buffer.byteLength(password, 'utf8') > bcryptMaxBytes
  ) {
    return res.status(400).json({
      success: false,
      message:
        'Password must be at least 8 characters and no more than 72 UTF-8 bytes.',
    })
  }

  const existingUser = await User.findOne({ email: normalizedEmail })

  if (existingUser) {
    return res.status(409).json({
      success: false,
      message: 'An account with this email already exists.',
    })
  }

  try {
    const hashedPassword = await bcrypt.hash(password, bcryptSaltRounds)
    const user = await User.create({
      name: normalizedName,
      email: normalizedEmail,
      password: hashedPassword,
      role: 'user',
    })

    return res.status(201).json({
      success: true,
      message: 'User registered successfully.',
      data: {
        user: user.toJSON(),
      },
    })
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'An account with this email already exists.',
      })
    }

    if (error?.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: error.message,
      })
    }

    throw error
  }
}
