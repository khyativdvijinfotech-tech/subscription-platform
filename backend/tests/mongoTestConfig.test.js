import test from 'node:test'
import assert from 'node:assert/strict'
import mongoose from 'mongoose'
import connectDB, {
  connectTestDB,
  parseMongoUri,
  resolveSafeTestMongoUri,
  validateTestMongoUri,
} from '../config/db.js'

const APP_URI =
  'mongodb+srv://appuser:secret@cluster0.example.mongodb.net/subscription_platform'

test('parseMongoUri parses standard, SRV, and multi-host URIs', () => {
  const srv = parseMongoUri(`${APP_URI}?retryWrites=true`)
  assert.equal(srv.scheme, 'mongodb+srv')
  assert.deepEqual(srv.hosts, ['cluster0.example.mongodb.net'])
  assert.equal(srv.dbName, 'subscription_platform')

  const multi = parseMongoUri(
    'mongodb://user:pass@host1:27017,host2:27017/subscription_platform_test?replicaSet=rs0',
  )
  assert.equal(multi.scheme, 'mongodb')
  assert.deepEqual(multi.hosts, ['host1:27017', 'host2:27017'])
  assert.equal(multi.dbName, 'subscription_platform_test')
})

test('rejects missing or blank MONGO_TEST_URI without falling back to MONGO_URI', () => {
  assert.throws(
    () => resolveSafeTestMongoUri({ MONGO_URI: APP_URI }),
    /MONGO_TEST_URI is required.*never|Refusing to fall back to MONGO_URI/i,
  )
  assert.throws(
    () => resolveSafeTestMongoUri({ MONGO_URI: APP_URI, MONGO_TEST_URI: '   ' }),
    /MONGO_TEST_URI is required/i,
  )
})

test('rejects placeholder and invalid MONGO_TEST_URI values', () => {
  assert.throws(
    () =>
      validateTestMongoUri(
        'mongodb://<username>:<password>@<cluster-host>/subscription_platform_test',
        APP_URI,
      ),
    /placeholder/i,
  )
  assert.throws(
    () =>
      validateTestMongoUri(
        'mongodb://user:your_password@cluster.example.net/subscription_platform_test',
        APP_URI,
      ),
    /placeholder/i,
  )
  assert.throws(
    () => validateTestMongoUri('https://example.com/subscription_platform_test', APP_URI),
    /Invalid MONGO_TEST_URI/i,
  )
})

test('rejects missing database name, reserved system DBs, and non-test/prod DB names', () => {
  assert.throws(
    () => validateTestMongoUri('mongodb://127.0.0.1:27017/', APP_URI),
    /explicitly include a dedicated test database name/i,
  )
  assert.throws(
    () => validateTestMongoUri('mongodb://127.0.0.1:27017?retryWrites=true', APP_URI),
    /explicitly include a dedicated test database name/i,
  )
  for (const reserved of ['admin', 'local', 'config']) {
    assert.throws(
      () => validateTestMongoUri(`mongodb://127.0.0.1:27017/${reserved}`, APP_URI),
      /reserved MongoDB system database/i,
    )
  }
  assert.throws(
    () => validateTestMongoUri('mongodb://127.0.0.1:27017/subscription_prod_test', APP_URI),
    /production database/i,
  )
  assert.throws(
    () => validateTestMongoUri('mongodb://127.0.0.1:27017/my_app_db', APP_URI),
    /must clearly indicate a test database/i,
  )
})

test('rejects MONGO_TEST_URI pointing to the same URI or database as MONGO_URI', () => {
  assert.throws(
    () => validateTestMongoUri(APP_URI, APP_URI),
    /must not be identical to MONGO_URI/i,
  )
  assert.throws(
    () =>
      validateTestMongoUri(
        'mongodb+srv://other:pass@cluster0.example.mongodb.net/subscription_platform?retryWrites=true',
        APP_URI,
      ),
    /must clearly indicate a test database|must be separate from MONGO_URI/i,
  )
  assert.throws(
    () =>
      validateTestMongoUri(
        'mongodb://127.0.0.1:27017/test',
        'mongodb://127.0.0.1:27017',
      ),
    /must be separate from MONGO_URI database "test"/i,
  )
})

test('accepts a dedicated test database separate from MONGO_URI', () => {
  const localTest = resolveSafeTestMongoUri({
    MONGO_URI: APP_URI,
    MONGO_TEST_URI: 'mongodb://127.0.0.1:27017/subscription_platform_test',
  })
  assert.equal(localTest.dbName, 'subscription_platform_test')

  const atlasTest = resolveSafeTestMongoUri({
    MONGO_URI: APP_URI,
    MONGO_TEST_URI:
      'mongodb+srv://appuser:secret@cluster0.example.mongodb.net/subscription_platform_e2e?retryWrites=true',
  })
  assert.equal(atlasTest.dbName, 'subscription_platform_e2e')
})

test('connectTestDB never calls mongoose.connect when MONGO_TEST_URI is missing or unsafe', async () => {
  const originalConnect = mongoose.connect
  let connectCalls = 0
  mongoose.connect = async () => {
    connectCalls += 1
    throw new Error('mongoose.connect must not be called for unsafe test config')
  }

  try {
    await assert.rejects(
      () => connectTestDB({ MONGO_URI: APP_URI }),
      /MONGO_TEST_URI is required/i,
    )
    assert.equal(connectCalls, 0)
  } finally {
    mongoose.connect = originalConnect
  }
})

test('connectDB for application uses MONGO_URI and ignores MONGO_TEST_URI', async () => {
  const originalConnect = mongoose.connect
  const originalMongoUri = process.env.MONGO_URI
  const originalMongoTestUri = process.env.MONGO_TEST_URI
  const originalLog = console.log
  const connectedUris = []

  process.env.MONGO_URI = APP_URI
  process.env.MONGO_TEST_URI = 'mongodb://127.0.0.1:27017/subscription_platform_test'
  console.log = () => {}
  mongoose.connect = async (uri) => {
    connectedUris.push(uri)
    return { connection: { host: 'mock-host' } }
  }

  try {
    await connectDB()
    assert.deepEqual(connectedUris, [APP_URI])
  } finally {
    mongoose.connect = originalConnect
    console.log = originalLog
    if (originalMongoUri === undefined) {
      delete process.env.MONGO_URI
    } else {
      process.env.MONGO_URI = originalMongoUri
    }
    if (originalMongoTestUri === undefined) {
      delete process.env.MONGO_TEST_URI
    } else {
      process.env.MONGO_TEST_URI = originalMongoTestUri
    }
  }
})
