import test from 'node:test'
import assert from 'node:assert/strict'

process.env.STRIPE_SECRET_KEY =
  process.env.STRIPE_SECRET_KEY || 'sk_test_mock_key'

const {
  createCustomerPortalSession,
  stripe,
} = await import('../controllers/subscriptionController.js')
const { default: User } = await import('../models/User.js')

const USER_ID = '507f1f77bcf86cd799439011'

const createMockRes = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code
    return this
  },
  json(payload) {
    this.body = payload
    return this
  },
})

test('creates a portal session for the authenticated user Stripe customer', async () => {
  const originalFindById = User.findById
  const originalCreate = stripe.billingPortal.sessions.create
  const originalFrontendUrl = process.env.FRONTEND_URL
  let sessionParams

  process.env.FRONTEND_URL = 'https://subscription.example.test/base/'
  User.findById = async (id) => {
    assert.equal(id, USER_ID)
    return { stripeCustomerId: 'cus_existing_123' }
  }
  stripe.billingPortal.sessions.create = async (params) => {
    sessionParams = params
    return { url: 'https://billing.stripe.com/session/test' }
  }

  try {
    const res = createMockRes()
    await createCustomerPortalSession(
      {
        auth: { userId: USER_ID },
        body: { return_url: 'https://untrusted.example' },
      },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(
      sessionParams.customer,
      'cus_existing_123',
    )
    assert.equal(
      sessionParams.return_url,
      'https://subscription.example.test/subscription',
    )
    assert.equal(
      res.body.data.url,
      'https://billing.stripe.com/session/test',
    )
  } finally {
    User.findById = originalFindById
    stripe.billingPortal.sessions.create = originalCreate
    if (originalFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL
    } else {
      process.env.FRONTEND_URL = originalFrontendUrl
    }
  }
})

test('requires a stored Stripe customer before creating a portal session', async () => {
  const originalFindById = User.findById
  const originalCreate = stripe.billingPortal.sessions.create
  let stripeCalled = false

  User.findById = async () => ({ stripeCustomerId: null })
  stripe.billingPortal.sessions.create = async () => {
    stripeCalled = true
    return { url: 'https://billing.stripe.com/session/test' }
  }

  try {
    const res = createMockRes()
    await createCustomerPortalSession(
      { auth: { userId: USER_ID } },
      res,
    )

    assert.equal(res.statusCode, 409)
    assert.equal(stripeCalled, false)
  } finally {
    User.findById = originalFindById
    stripe.billingPortal.sessions.create = originalCreate
  }
})
