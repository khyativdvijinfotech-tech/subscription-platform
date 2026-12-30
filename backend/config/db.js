import mongoose from 'mongoose'

const RESERVED_SYSTEM_DBS = new Set(['admin', 'local', 'config'])
const PLACEHOLDER_PATTERNS = [
  /<[^>]+>/,
  /\byour_[a-z0-9_]+\b/i,
  /\bplaceholder\b/i,
  /\bchangeme\b/i,
]
const TEST_DB_NAME_PATTERN = /(test|e2e)/i
const PROD_DB_NAME_PATTERN = /(?:^|[-_])prod(?:uction)?(?:$|[-_])/i

export const parseMongoUri = (rawUri) => {
  if (typeof rawUri !== 'string') {
    throw new Error('MongoDB URI must be a non-empty string.')
  }

  const trimmed = rawUri.trim()
  if (!trimmed) {
    throw new Error('MongoDB URI must be a non-empty string.')
  }

  const schemeEnd = trimmed.indexOf('://')
  if (schemeEnd === -1) {
    throw new Error('MongoDB URI must start with mongodb:// or mongodb+srv://.')
  }

  const scheme = trimmed.slice(0, schemeEnd).toLowerCase()
  if (scheme !== 'mongodb' && scheme !== 'mongodb+srv') {
    throw new Error('MongoDB URI must start with mongodb:// or mongodb+srv://.')
  }

  const rest = trimmed.slice(schemeEnd + 3)
  const slashIndex = rest.indexOf('/')
  const queryIndex = rest.indexOf('?')

  let authority = ''
  let rawDbName = ''

  if (queryIndex !== -1 && (slashIndex === -1 || queryIndex < slashIndex)) {
    authority = rest.slice(0, queryIndex)
  } else if (slashIndex !== -1) {
    authority = rest.slice(0, slashIndex)
    const afterSlash = rest.slice(slashIndex + 1)
    const qInAfter = afterSlash.indexOf('?')
    rawDbName = qInAfter === -1 ? afterSlash : afterSlash.slice(0, qInAfter)
    if (rawDbName.includes('/')) {
      throw new Error('MongoDB URI database path must not contain nested slashes.')
    }
  } else {
    authority = rest
  }

  const atIndex = authority.lastIndexOf('@')
  const hostsPart = atIndex === -1 ? authority : authority.slice(atIndex + 1)
  const hosts = hostsPart
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)

  if (hosts.length === 0) {
    throw new Error('MongoDB URI must include at least one host.')
  }

  const dbName = rawDbName ? decodeURIComponent(rawDbName).trim() : ''

  return {
    uri: trimmed,
    scheme,
    hosts,
    dbName,
  }
}

export const validateTestMongoUri = (testUri, appUri) => {
  if (typeof testUri !== 'string' || !testUri.trim()) {
    throw new Error(
      'MONGO_TEST_URI is required for E2E tests. Refusing to fall back to MONGO_URI.',
    )
  }

  const trimmedTestUri = testUri.trim()

  if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmedTestUri))) {
    throw new Error(
      'MONGO_TEST_URI contains an unconfigured placeholder value. Provide a dedicated test MongoDB URI.',
    )
  }

  let parsedTest
  try {
    parsedTest = parseMongoUri(trimmedTestUri)
  } catch (error) {
    throw new Error(`Invalid MONGO_TEST_URI: ${error.message}`)
  }

  if (!parsedTest.dbName) {
    throw new Error(
      'MONGO_TEST_URI must explicitly include a dedicated test database name in its path.',
    )
  }

  const normalizedTestDb = parsedTest.dbName.toLowerCase()

  if (typeof appUri === 'string' && appUri.trim()) {
    const trimmedAppUri = appUri.trim()
    if (trimmedTestUri === trimmedAppUri) {
      throw new Error(
        'MONGO_TEST_URI must not be identical to MONGO_URI.',
      )
    }

    try {
      const parsedApp = parseMongoUri(trimmedAppUri)
      const effectiveAppDb = (parsedApp.dbName || 'test').toLowerCase()

      if (normalizedTestDb === effectiveAppDb) {
        throw new Error(
          `MONGO_TEST_URI database "${parsedTest.dbName}" must be separate from MONGO_URI database "${parsedApp.dbName || 'test'}".`,
        )
      }
    } catch (error) {
      if (error.message.startsWith('MONGO_TEST_URI')) {
        throw error
      }
      // If MONGO_URI itself cannot be parsed, exact URI equality was already checked above.
    }
  }

  if (RESERVED_SYSTEM_DBS.has(normalizedTestDb)) {
    throw new Error(
      `MONGO_TEST_URI cannot target reserved MongoDB system database "${parsedTest.dbName}".`,
    )
  }

  if (PROD_DB_NAME_PATTERN.test(parsedTest.dbName)) {
    throw new Error(
      `MONGO_TEST_URI database "${parsedTest.dbName}" looks like a production database and is unsafe for E2E tests.`,
    )
  }

  if (!TEST_DB_NAME_PATTERN.test(parsedTest.dbName)) {
    throw new Error(
      `MONGO_TEST_URI database "${parsedTest.dbName}" must clearly indicate a test database (contain "test" or "e2e").`,
    )
  }

  return parsedTest
}

export const resolveSafeTestMongoUri = (env = process.env) => {
  return validateTestMongoUri(env?.MONGO_TEST_URI, env?.MONGO_URI)
}

export const connectTestDB = async (env = process.env) => {
  const { uri, dbName } = resolveSafeTestMongoUri(env)

  if (mongoose.connection.readyState !== 0) {
    const activeDbName = mongoose.connection.name
    if (activeDbName !== dbName) {
      throw new Error(
        `Refusing to run E2E tests: Mongoose is already connected to "${activeDbName}", expected test database "${dbName}".`,
      )
    }
    return mongoose.connection
  }

  const connection = await mongoose.connect(uri)
  const connectedDbName = connection.connection.name

  if (connectedDbName !== dbName) {
    await mongoose.disconnect()
    throw new Error(
      `Refusing to run E2E tests: connected database "${connectedDbName}" does not match expected test database "${dbName}".`,
    )
  }

  return connection
}

const connectDB = async () => {
  try {
    const connection = await mongoose.connect(process.env.MONGO_URI)
    console.log(`MongoDB connected: ${connection.connection.host}`)
  } catch (error) {
    console.error('MongoDB connection failed:', error.message)
    process.exit(1)
  }
}

export default connectDB
