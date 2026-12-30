import test from 'node:test'
import assert from 'node:assert/strict'

process.env.STRIPE_SECRET_KEY =
  process.env.STRIPE_SECRET_KEY || 'sk_test_mock_key'
process.env.STRIPE_WEBHOOK_SECRET =
  process.env.STRIPE_WEBHOOK_SECRET || 'whsec_test_secret'
process.env.STRIPE_PRICE_ID =
  process.env.STRIPE_PRICE_ID || 'price_legacy_monthly'
process.env.STRIPE_MONTHLY_PRICE_ID =
  process.env.STRIPE_MONTHLY_PRICE_ID || 'price_monthly_5'
process.env.STRIPE_PREMIUM_PRICE_ID =
  process.env.STRIPE_PREMIUM_PRICE_ID || 'price_premium_10'

const {
  stripe,
  getSubscriptionDetails,
} = await import('../controllers/subscriptionController.js')
const { PLAN_CONFIG } = await import('../config/plans.js')
const { default: User } = await import('../models/User.js')
const { default: Project } = await import('../models/Project.js')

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

const runWithUser = async (userOverrides, projectCount, fn) => {
  const origFindById = User.findById
  const origCountDocuments = Project.countDocuments
  const origSubsRetrieve = stripe.subscriptions.retrieve

  const user = {
    _id: USER_ID,
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
    storageUsed: 1024 * 1024,
    subscriptionStatus: 'inactive',
    cancelAtPeriodEnd: false,
    subscriptionEndDate: null,
    ...userOverrides,
  }

  User.findById = async (id) => (id === USER_ID ? user : null)
  Project.countDocuments = async () => projectCount
  stripe.subscriptions.retrieve = async () => ({
    id: user.stripeSubscriptionId,
    customer: user.stripeCustomerId,
    cancel_at_period_end: user.cancelAtPeriodEnd,
    current_period_end: 1800000000,
    items: {
      data: [{ price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }],
    },
  })

  try {
    const res = createMockRes()
    await getSubscriptionDetails({ auth: { userId: USER_ID } }, res)
    await fn(res)
  } finally {
    User.findById = origFindById
    Project.countDocuments = origCountDocuments
    stripe.subscriptions.retrieve = origSubsRetrieve
  }
}

test('getSubscriptionDetails returns Free plan limits and usage', async () => {
  await runWithUser(
    {
      plan: 'free',
      storageLimit: PLAN_CONFIG.free.storageLimitBytes,
      storageUsed: 50 * 1024 * 1024,
      subscriptionStatus: 'inactive',
    },
    1,
    (res) => {
      assert.equal(res.statusCode, 200)
      const data = res.body.data
      assert.equal(data.plan, 'free')
      assert.deepEqual(data.monthlyPrice, { amount: 0, currency: 'USD' })
      assert.equal(data.storageLimit.bytes, PLAN_CONFIG.free.storageLimitBytes)
      assert.equal(data.storageLimit.mb, 100)
      assert.equal(data.storageUsed.bytes, 50 * 1024 * 1024)
      assert.equal(data.remainingStorage.bytes, 50 * 1024 * 1024)
      assert.equal(data.storageUsagePercentage, 50)
      assert.deepEqual(data.projectUsage, { current: 1, maximum: 1 })
      assert.equal(data.cancellationScheduled, false)
      assert.equal(data.subscriptionEndDate, null)
    },
  )
})

test('getSubscriptionDetails returns Monthly plan limits, price, and billing dates', async () => {
  await runWithUser(
    {
      plan: 'monthly',
      storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
      storageUsed: 256 * 1024 * 1024,
      subscriptionStatus: 'active',
      stripeCustomerId: 'cus_123',
      stripeSubscriptionId: 'sub_123',
      cancelAtPeriodEnd: true,
    },
    3,
    (res) => {
      assert.equal(res.statusCode, 200)
      const data = res.body.data
      assert.equal(data.plan, 'monthly')
      assert.equal(data.subscriptionStatus, 'active')
      assert.deepEqual(data.monthlyPrice, { amount: 5, currency: 'USD' })
      assert.equal(data.storageLimit.bytes, PLAN_CONFIG.monthly.storageLimitBytes)
      assert.equal(data.storageLimit.gb, 1)
      assert.deepEqual(data.projectUsage, { current: 3, maximum: 5 })
      assert.equal(data.cancellationScheduled, true)
      assert.equal(
        data.subscriptionEndDate.getTime(),
        new Date(1800000000 * 1000).getTime(),
      )
    },
  )
})

test('getSubscriptionDetails displays legacy plan=premium with 1 GB storageLimit as Monthly', async () => {
  const endDate = new Date('2027-01-15T00:00:00.000Z')
  await runWithUser(
    {
      plan: 'premium',
      storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
      storageUsed: 512 * 1024 * 1024,
      subscriptionStatus: 'trialing',
      cancelAtPeriodEnd: false,
      subscriptionEndDate: endDate,
    },
    4,
    (res) => {
      assert.equal(res.statusCode, 200)
      const data = res.body.data
      assert.equal(data.plan, 'monthly')
      assert.equal(data.subscriptionStatus, 'trialing')
      assert.deepEqual(data.monthlyPrice, { amount: 5, currency: 'USD' })
      assert.equal(data.storageLimit.bytes, PLAN_CONFIG.monthly.storageLimitBytes)
      assert.equal(data.storageLimit.gb, 1)
      assert.deepEqual(data.projectUsage, { current: 4, maximum: 5 })
      assert.equal(data.cancellationScheduled, false)
      assert.equal(data.subscriptionEndDate, endDate)
    },
  )
})

test('getSubscriptionDetails returns Premium plan limits and price for 5 GB users', async () => {
  const endDate = new Date('2027-02-01T00:00:00.000Z')
  await runWithUser(
    {
      plan: 'premium',
      storageLimit: PLAN_CONFIG.premium.storageLimitBytes,
      storageUsed: 1024 * 1024 * 1024,
      subscriptionStatus: 'active',
      cancelAtPeriodEnd: false,
      subscriptionEndDate: endDate,
    },
    7,
    (res) => {
      assert.equal(res.statusCode, 200)
      const data = res.body.data
      assert.equal(data.plan, 'premium')
      assert.equal(data.subscriptionStatus, 'active')
      assert.deepEqual(data.monthlyPrice, { amount: 10, currency: 'USD' })
      assert.equal(data.storageLimit.bytes, PLAN_CONFIG.premium.storageLimitBytes)
      assert.equal(data.storageLimit.gb, 5)
      assert.equal(data.storageUsed.gb, 1)
      assert.equal(data.remainingStorage.gb, 4)
      assert.equal(data.storageUsagePercentage, 20)
      assert.deepEqual(data.projectUsage, { current: 7, maximum: 10 })
      assert.equal(data.cancellationScheduled, false)
      assert.equal(data.subscriptionEndDate, endDate)
    },
  )
})

test('getSubscriptionDetails ignores stale Premium plan for past_due users', async () => {
  const storageUsed = 200 * 1024 * 1024

  await runWithUser(
    {
      plan: 'premium',
      storageLimit: PLAN_CONFIG.premium.storageLimitBytes,
      storageUsed,
      subscriptionStatus: 'past_due',
    },
    8,
    (res) => {
      assert.equal(res.statusCode, 200)
      const data = res.body.data
      assert.equal(data.plan, 'free')
      assert.equal(data.subscriptionStatus, 'past_due')
      assert.equal(data.storageLimit.bytes, PLAN_CONFIG.free.storageLimitBytes)
      assert.equal(data.storageUsed.bytes, storageUsed)
      assert.equal(data.remainingStorage.bytes, 0)
      assert.deepEqual(data.projectUsage, { current: 8, maximum: 1 })
    },
  )
})
