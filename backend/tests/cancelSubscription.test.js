import test from 'node:test'
import assert from 'node:assert/strict'

process.env.STRIPE_SECRET_KEY = 'sk_test_mock_key'
process.env.STRIPE_MONTHLY_PRICE_ID = 'price_monthly_cancel_test'
process.env.STRIPE_PREMIUM_PRICE_ID = 'price_premium_cancel_test'

const {
  cancelSubscription,
  stripe,
} = await import('../controllers/subscriptionController.js')
const { default: User } = await import('../models/User.js')

const USER_ID = '507f1f77bcf86cd799439011'
const CUSTOMER_ID = 'cus_cancel_test'
const SUBSCRIPTION_ID = 'sub_cancel_test'
const CURRENT_PERIOD_END = 1800000000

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

const runCancellation = async ({
  userOverrides = {},
  subscriptionOverrides = {},
  retrieveSubscription,
  updateSubscription,
  updateUser,
} = {}) => {
  const originalFindById = User.findById
  const originalUpdateOne = User.updateOne
  const originalRetrieve = stripe.subscriptions.retrieve
  const originalUpdate = stripe.subscriptions.update
  const retrieveCalls = []
  const updateCalls = []
  const userUpdateCalls = []
  const user = {
    _id: USER_ID,
    stripeCustomerId: CUSTOMER_ID,
    stripeSubscriptionId: SUBSCRIPTION_ID,
    ...userOverrides,
  }
  const subscription = {
    id: SUBSCRIPTION_ID,
    customer: CUSTOMER_ID,
    status: 'active',
    cancel_at_period_end: false,
    current_period_end: CURRENT_PERIOD_END,
    items: {
      data: [
        {
          price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
        },
      ],
    },
    ...subscriptionOverrides,
  }

  User.findById = async (id) => {
    assert.equal(id, USER_ID)
    return user
  }
  User.updateOne = async (...args) => {
    userUpdateCalls.push(args)
    return updateUser
      ? updateUser(...args)
      : { matchedCount: 1 }
  }
  stripe.subscriptions.retrieve = async (...args) => {
    retrieveCalls.push(args)
    if (retrieveSubscription) {
      return retrieveSubscription(...args)
    }
    return subscription
  }
  stripe.subscriptions.update = async (...args) => {
    updateCalls.push(args)
    if (updateSubscription) {
      return updateSubscription(...args)
    }
    return {
      ...subscription,
      cancel_at_period_end: true,
    }
  }

  try {
    const res = createMockRes()
    await cancelSubscription(
      { auth: { userId: USER_ID } },
      res,
    )
    return {
      res,
      retrieveCalls,
      updateCalls,
      userUpdateCalls,
    }
  } finally {
    User.findById = originalFindById
    User.updateOne = originalUpdateOne
    stripe.subscriptions.retrieve = originalRetrieve
    stripe.subscriptions.update = originalUpdate
  }
}

test('schedules cancellation of an active subscription at period end', async () => {
  const {
    res,
    retrieveCalls,
    updateCalls,
    userUpdateCalls,
  } = await runCancellation()

  assert.equal(res.statusCode, 200)
  assert.equal(res.body.success, true)
  assert.equal(res.body.data.cancellationScheduled, true)
  assert.equal(
    res.body.data.subscriptionEndDate.getTime(),
    CURRENT_PERIOD_END * 1000,
  )
  assert.deepEqual(retrieveCalls, [[SUBSCRIPTION_ID]])
  assert.deepEqual(updateCalls, [
    [SUBSCRIPTION_ID, { cancel_at_period_end: true }],
  ])
  assert.deepEqual(userUpdateCalls, [
    [
      { _id: USER_ID, stripeSubscriptionId: SUBSCRIPTION_ID },
      {
        $set: {
          cancelAtPeriodEnd: true,
          subscriptionEndDate: new Date(CURRENT_PERIOD_END * 1000),
        },
      },
    ],
  ])
})

test('rejects a subscription whose cancellation is already scheduled', async () => {
  const { res, updateCalls, userUpdateCalls } =
    await runCancellation({
      subscriptionOverrides: { cancel_at_period_end: true },
    })

  assert.equal(res.statusCode, 409)
  assert.equal(res.body.message, 'Subscription cancellation is already scheduled.')
  assert.deepEqual(updateCalls, [])
  assert.deepEqual(userUpdateCalls, [])
})

test('rejects an already canceled Stripe subscription', async () => {
  const { res, updateCalls, userUpdateCalls } =
    await runCancellation({
      subscriptionOverrides: { status: 'canceled' },
    })

  assert.equal(res.statusCode, 409)
  assert.equal(res.body.message, 'The Stripe subscription is not active.')
  assert.deepEqual(updateCalls, [])
  assert.deepEqual(userUpdateCalls, [])
})

test('rejects cancellation when the user has no stored subscription', async () => {
  const { res, retrieveCalls, updateCalls, userUpdateCalls } =
    await runCancellation({
      userOverrides: { stripeSubscriptionId: null },
    })

  assert.equal(res.statusCode, 409)
  assert.equal(res.body.message, 'No active Stripe subscription was found.')
  assert.deepEqual(retrieveCalls, [])
  assert.deepEqual(updateCalls, [])
  assert.deepEqual(userUpdateCalls, [])
})

test('returns an error when Stripe cannot retrieve the subscription', async () => {
  const { res, updateCalls, userUpdateCalls } =
    await runCancellation({
      retrieveSubscription: async () => {
        throw new Error('Stripe retrieve failed')
      },
    })

  assert.equal(res.statusCode, 500)
  assert.equal(res.body.message, 'Unable to retrieve Stripe subscription.')
  assert.deepEqual(updateCalls, [])
  assert.deepEqual(userUpdateCalls, [])
})

test('returns an error when Stripe cannot schedule cancellation', async () => {
  const { res, userUpdateCalls } = await runCancellation({
    updateSubscription: async () => {
      throw new Error('Stripe update failed')
    },
  })

  assert.equal(res.statusCode, 500)
  assert.equal(
    res.body.message,
    'Unable to schedule subscription cancellation.',
  )
  assert.deepEqual(userUpdateCalls, [])
})
