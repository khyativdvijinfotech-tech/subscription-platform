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
  getUpgradePreview,
} = await import('../controllers/subscriptionController.js')
const { PLAN_CONFIG } = await import('../config/plans.js')
const { default: User } = await import('../models/User.js')

const USER_ID = '507f1f77bcf86cd799439011'
const CUSTOMER_ID = 'cus_preview_123'
const SUB_ID = 'sub_preview_123'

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

test('getUpgradePreview returns Stripe prorated amount and billing period without modifying subscription', async () => {
  const origFindById = User.findById
  const origSubsRetrieve = stripe.subscriptions.retrieve
  const origSubsUpdate = stripe.subscriptions.update
  const origInvoicesCreatePreview = stripe.invoices.createPreview

  let previewParams
  let updateCalled = false

  User.findById = async () => ({
    _id: USER_ID,
    plan: 'monthly',
    storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
    subscriptionStatus: 'active',
    stripeCustomerId: CUSTOMER_ID,
    stripeSubscriptionId: SUB_ID,
  })
  stripe.subscriptions.retrieve = async () => ({
    id: SUB_ID,
    customer: CUSTOMER_ID,
    status: 'active',
    items: {
      data: [
        {
          id: 'si_monthly_1',
          price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
          current_period_start: 1700000000,
          current_period_end: 1702592000,
        },
      ],
    },
    pending_update: null,
  })
  stripe.subscriptions.update = async () => {
    updateCalled = true
    throw new Error('Should not update subscription during preview')
  }
  stripe.invoices.createPreview = async (params) => {
    previewParams = params
    return {
      amount_due: 250,
      currency: 'usd',
    }
  }

  try {
    const res = createMockRes()
    await getUpgradePreview({ auth: { userId: USER_ID } }, res)
    assert.equal(res.statusCode, 200)
    assert.equal(updateCalled, false)
    assert.equal(previewParams.customer, CUSTOMER_ID)
    assert.equal(previewParams.subscription, SUB_ID)
    assert.equal(
      previewParams.subscription_details.proration_behavior,
      'always_invoice',
    )
    assert.deepEqual(previewParams.subscription_details.items, [
      {
        id: 'si_monthly_1',
        price: process.env.STRIPE_PREMIUM_PRICE_ID,
      },
    ])
    assert.equal(res.body.data.amountDueCents, 250)
    assert.equal(res.body.data.amountDue, 2.5)
    assert.equal(res.body.data.currency, 'USD')
    assert.equal(
      res.body.data.billingPeriodStart.getTime(),
      1700000000 * 1000,
    )
    assert.equal(
      res.body.data.billingPeriodEnd.getTime(),
      1702592000 * 1000,
    )
    assert.equal(res.body.data.targetPlan, 'premium')
  } finally {
    User.findById = origFindById
    stripe.subscriptions.retrieve = origSubsRetrieve
    stripe.subscriptions.update = origSubsUpdate
    stripe.invoices.createPreview = origInvoicesCreatePreview
  }
})

test('getUpgradePreview supports legacy Monthly users and blocks pending upgrades', async () => {
  const origFindById = User.findById
  const origSubsRetrieve = stripe.subscriptions.retrieve
  const origInvoicesCreatePreview = stripe.invoices.createPreview

  User.findById = async () => ({
    _id: USER_ID,
    plan: 'premium',
    storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
    subscriptionStatus: 'active',
    stripeCustomerId: CUSTOMER_ID,
    stripeSubscriptionId: SUB_ID,
  })
  stripe.subscriptions.retrieve = async () => ({
    id: SUB_ID,
    customer: CUSTOMER_ID,
    status: 'active',
    items: {
      data: [
        {
          id: 'si_legacy_1',
          price: { id: process.env.STRIPE_PRICE_ID },
          current_period_start: 1700000000,
          current_period_end: 1702592000,
        },
      ],
    },
    pending_update: {
      subscription_items: [{ price: process.env.STRIPE_PREMIUM_PRICE_ID }],
    },
  })
  stripe.invoices.createPreview = async () => {
    throw new Error('Should not preview when upgrade is already pending')
  }

  try {
    const res = createMockRes()
    await getUpgradePreview({ auth: { userId: USER_ID } }, res)
    assert.equal(res.statusCode, 409)
    assert.equal(res.body.data.upgradePending, true)
  } finally {
    User.findById = origFindById
    stripe.subscriptions.retrieve = origSubsRetrieve
    stripe.invoices.createPreview = origInvoicesCreatePreview
  }
})
