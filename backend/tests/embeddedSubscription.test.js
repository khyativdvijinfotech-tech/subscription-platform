import test from 'node:test'
import assert from 'node:assert/strict'

process.env.STRIPE_SECRET_KEY =
  process.env.STRIPE_SECRET_KEY || 'sk_test_mock_key'
process.env.STRIPE_MONTHLY_PRICE_ID =
  process.env.STRIPE_MONTHLY_PRICE_ID || 'price_monthly_5'
process.env.STRIPE_PREMIUM_PRICE_ID =
  process.env.STRIPE_PREMIUM_PRICE_ID || 'price_premium_10'

const {
  createEmbeddedSubscription,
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

const runWithMocks = async (
  { user, customerCreate, customerUpdate, subscriptionCreate, updateOne },
  fn,
) => {
  const originalFindById = User.findById
  const originalUpdateOne = User.updateOne
  const originalCustomerCreate = stripe.customers.create
  const originalCustomerUpdate = stripe.customers.update
  const originalSubscriptionCreate = stripe.subscriptions.create
  const updateCalls = []

  User.findById = async (id) => {
    assert.equal(id, USER_ID)
    return user
  }
  User.updateOne = async (...args) => {
    updateCalls.push(args)
    return updateOne ? updateOne(...args) : { matchedCount: 1 }
  }

  if (customerCreate) {
    stripe.customers.create = customerCreate
  }
  if (customerUpdate) {
    stripe.customers.update = customerUpdate
  }
  stripe.subscriptions.create = subscriptionCreate

  try {
    const res = createMockRes()
    await createEmbeddedSubscription(
      { auth: { userId: USER_ID }, body: { targetPlan: 'monthly' } },
      res,
    )
    await fn(res, updateCalls)
  } finally {
    User.findById = originalFindById
    User.updateOne = originalUpdateOne
    stripe.customers.create = originalCustomerCreate
    stripe.customers.update = originalCustomerUpdate
    stripe.subscriptions.create = originalSubscriptionCreate
  }
}

test('creates a Monthly trial for the existing customer and returns its SetupIntent secret', async () => {
  let subscriptionParams
  let customerUpdateParams

  await runWithMocks(
    {
      user: {
        _id: USER_ID,
        email: 'monthly@example.test',
        name: 'Monthly User',
        stripeCustomerId: 'cus_existing_monthly',
        subscriptionStatus: 'inactive',
      },
      customerUpdate: async (customerId, params) => {
        assert.equal(customerId, 'cus_existing_monthly')
        customerUpdateParams = params
      },
      subscriptionCreate: async (params) => {
        subscriptionParams = params
        return {
          id: 'sub_monthly_embedded',
          status: 'trialing',
          pending_setup_intent: {
            client_secret: 'seti_monthly_secret',
          },
        }
      },
    },
    (res, updateCalls) => {
      assert.equal(res.statusCode, 200)
      assert.deepEqual(res.body.data, {
        clientSecret: 'seti_monthly_secret',
        intentType: 'setup',
        subscriptionId: 'sub_monthly_embedded',
        plan: 'monthly',
        subscriptionStatus: 'trialing',
      })
      assert.deepEqual(subscriptionParams, {
        customer: 'cus_existing_monthly',
        items: [{ price: process.env.STRIPE_MONTHLY_PRICE_ID }],
        payment_behavior: 'default_incomplete',
        payment_settings: {
          save_default_payment_method: 'on_subscription',
        },
        metadata: { userId: USER_ID },
        expand: ['pending_setup_intent'],
        trial_period_days: 3,
      })
      assert.deepEqual(customerUpdateParams, {
        metadata: { userId: USER_ID },
      })
      assert.deepEqual(updateCalls, [
        [
          { _id: USER_ID, stripeCustomerId: 'cus_existing_monthly' },
          { $set: { stripeSubscriptionId: 'sub_monthly_embedded' } },
        ],
      ])
      assert.equal(
        Object.hasOwn(updateCalls[0][1].$set, 'plan'),
        false,
      )
      assert.equal(
        Object.hasOwn(updateCalls[0][1].$set, 'subscriptionStatus'),
        false,
      )
    },
  )
})

test('creates Premium without a trial and returns the invoice PaymentIntent secret', async () => {
  const originalFindById = User.findById
  const originalUpdateOne = User.updateOne
  const originalCustomerCreate = stripe.customers.create
  const originalCustomerUpdate = stripe.customers.update
  const originalSubscriptionCreate = stripe.subscriptions.create
  const updateCalls = []
  let subscriptionParams
  let customerCreateParams

  User.findById = async () => ({
    _id: USER_ID,
    email: 'premium@example.test',
    name: 'Premium User',
    subscriptionStatus: 'inactive',
  })
  User.updateOne = async (...args) => {
    updateCalls.push(args)
    return { matchedCount: 1 }
  }
  stripe.customers.create = async (params) => {
    customerCreateParams = params
    return { id: 'cus_new_premium' }
  }
  stripe.customers.update = async () => {
    assert.fail('Expected a new Stripe customer')
  }
  stripe.subscriptions.create = async (params) => {
    subscriptionParams = params
    return {
      id: 'sub_premium_embedded',
      status: 'incomplete',
      latest_invoice: {
        confirmation_secret: {
          client_secret: 'pi_premium_secret',
        },
      },
    }
  }

  try {
    const res = createMockRes()
    await createEmbeddedSubscription(
      { auth: { userId: USER_ID }, body: { targetPlan: 'premium' } },
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.body.data, {
      clientSecret: 'pi_premium_secret',
      intentType: 'payment',
      subscriptionId: 'sub_premium_embedded',
      plan: 'premium',
      subscriptionStatus: 'incomplete',
    })
    assert.deepEqual(customerCreateParams, {
      email: 'premium@example.test',
      name: 'Premium User',
      metadata: { userId: USER_ID },
    })
    assert.deepEqual(subscriptionParams, {
      customer: 'cus_new_premium',
      items: [{ price: process.env.STRIPE_PREMIUM_PRICE_ID }],
      payment_behavior: 'default_incomplete',
      payment_settings: {
        save_default_payment_method: 'on_subscription',
      },
      metadata: { userId: USER_ID },
      expand: ['latest_invoice.confirmation_secret'],
    })
    assert.deepEqual(updateCalls, [
      [
        { _id: USER_ID },
        { $set: { stripeCustomerId: 'cus_new_premium' } },
      ],
      [
        { _id: USER_ID, stripeCustomerId: 'cus_new_premium' },
        { $set: { stripeSubscriptionId: 'sub_premium_embedded' } },
      ],
    ])
    assert.equal(
      Object.hasOwn(updateCalls[1][1].$set, 'plan'),
      false,
    )
    assert.equal(
      Object.hasOwn(updateCalls[1][1].$set, 'subscriptionStatus'),
      false,
    )
  } finally {
    User.findById = originalFindById
    User.updateOne = originalUpdateOne
    stripe.customers.create = originalCustomerCreate
    stripe.customers.update = originalCustomerUpdate
    stripe.subscriptions.create = originalSubscriptionCreate
  }
})
