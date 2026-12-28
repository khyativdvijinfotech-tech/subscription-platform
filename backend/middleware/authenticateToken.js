import jwt from 'jsonwebtoken'

export const authenticateToken = (req, res, next) => {
  const authorization = req.get('authorization') ?? ''
  const [scheme, token, ...extraParts] = authorization.trim().split(/\s+/)

  if (
    scheme?.toLowerCase() !== 'bearer' ||
    !token ||
    extraParts.length > 0
  ) {
    return res.status(401).json({
      success: false,
      message: 'Authentication required. Use a Bearer token.',
    })
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'],
    })

    if (
      typeof payload !== 'object' ||
      typeof payload.sub !== 'string' ||
      (payload.role !== 'admin' && payload.role !== 'user')
    ) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired authentication token.',
      })
    }

    req.auth = {
      userId: payload.sub,
      role: payload.role,
    }

    return next()
  } catch {
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired authentication token.',
    })
  }
}
