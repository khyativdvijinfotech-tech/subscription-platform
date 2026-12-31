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
  handleSubscriptionWebhook,
  upgradeSubscription,
} = await import('../controllers/subscriptionController.js')
const { PLAN_CONFIG } = await import('../config/plans.js')
const { default: User } = await import('../models/User.js')
const { default: Notification } = await import('../models/Notification.js')

const USER_ID = '507f1f77bcf86cd799439011'
const CUSTOMER_ID = 'cus_test_123'
const SUB_ID = 'sub_test_123'
const OLD_SUB_ID = 'sub_old_000'

const createMockRes = () => {
  const res = {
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
  }
  return res
}

const createSignedWebhookReq = (event) => {
  const payload = JSON.stringify(event)
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.STRIPE_WEBHOOK_SECRET,
  })

  return {
    body: Buffer.from(payload),
    get(header) {
      return header.toLowerCase() === 'stripe-signature'
        ? signature
        : undefined
    },
  }
}

const createInvoiceWebhookReq = ({
  id,
  type,
  invoiceId,
  created,
}) =>
  createSignedWebhookReq({
    id,
    type,
    created,
    data: {
      object: {
        id: invoiceId,
        customer: CUSTOMER_ID,
        subscription: SUB_ID,
        amount_paid: 500,
        currency: 'usd',
      },
    },
  })

const matchesFilter = (doc, filter) => {
  if (!filter || typeof filter !== 'object') {
    return true
  }

  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and') {
      if (!value.every((clause) => matchesFilter(doc, clause))) {
        return false
      }
      continue
    }

    if (key === '$or') {
      if (!value.some((clause) => matchesFilter(doc, clause))) {
        return false
      }
      continue
    }

    if (key === 'processedWebhookEvents') {
      if (value?.$not?.$elemMatch?.eventId) {
        const targetId = value.$not.$elemMatch.eventId
        if (
          doc.processedWebhookEvents.some(
            (e) => e.eventId === targetId,
          )
        ) {
          return false
        }
      }
      continue
    }

    if (key === 'processedWebhookEvents.eventId') {
      if (!doc.processedWebhookEvents.some((e) => e.eventId === value)) {
        return false
      }
      continue
    }

    if (key === 'processedWebhookEvents.status') {
      const targetEventId = filter['processedWebhookEvents.eventId']
      const match = doc.processedWebhookEvents.find(
        (e) =>
          (targetEventId ? e.eventId === targetEventId : true) &&
          e.status === value,
      )
      if (!match) {
        return false
      }
      continue
    }

    const docVal = doc[key]
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      if ('$exists' in value) {
        const exists = docVal !== undefined
        if (exists !== value.$exists) return false
      }
      if ('$ne' in value && docVal === value.$ne) return false
      if ('$in' in value && !value.$in.includes(docVal)) return false
      if ('$lte' in value) {
        if (docVal == null || new Date(docVal) > new Date(value.$lte)) {
          return false
        }
      }
      if ('$lt' in value) {
        if (docVal == null || new Date(docVal) >= new Date(value.$lt)) {
          return false
        }
      }
    } else if (docVal !== value) {
      return false
    }
  }

  return true
}

const applyUpdate = (doc, filter, updateOps) => {
  if (!matchesFilter(doc, filter)) {
    return { matchedCount: 0, modifiedCount: 0 }
  }

  if (updateOps.$push?.processedWebhookEvents) {
    doc.processedWebhookEvents.push(
      updateOps.$push.processedWebhookEvents,
    )
  }

  if (updateOps.$pull?.processedWebhookEvents) {
    const pull = updateOps.$pull.processedWebhookEvents
    doc.processedWebhookEvents = doc.processedWebhookEvents.filter(
      (e) => !(e.eventId === pull.eventId && e.status === pull.status),
    )
  }

  if (updateOps.$set) {
    for (const [k, v] of Object.entries(updateOps.$set)) {
      if (k.startsWith('processedWebhookEvents.$.')) {
        const field = k.replace('processedWebhookEvents.$.', '')
        const eventId = filter['processedWebhookEvents.eventId']
        const rec = doc.processedWebhookEvents.find(
          (e) => e.eventId === eventId,
        )
        if (rec) rec[field] = v
      } else {
        doc[k] = v
      }
    }
  }

  if (updateOps.$unset) {
    for (const k of Object.keys(updateOps.$unset)) {
      delete doc[k]
    }
  }

  if (updateOps.$max) {
    for (const [k, v] of Object.entries(updateOps.$max)) {
      if (!doc[k] || new Date(v) > new Date(doc[k])) {
        doc[k] = v
      }
    }
  }

  return { matchedCount: 1, modifiedCount: 1 }
}

const setupHarness = (initialUser = {}) => {
  const userDoc = {
    _id: USER_ID,
    name: 'Test User',
    email: 'test@example.com',
    plan: 'monthly',
    storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
    storageUsed: 0,
    stripeCustomerId: CUSTOMER_ID,
    stripeSubscriptionId: SUB_ID,
    subscriptionStatus: 'active',
    cancelAtPeriodEnd: false,
    processedWebhookEvents: [],
    ...initialUser,
  }

  const notifications = []
  const origFindById = User.findById
  const origUpdateOne = User.updateOne
  const origNotifUpdateOne = Notification.updateOne
  const origNotifExists = Notification.exists
  const origCustomersRetrieve = stripe.customers.retrieve
  const origSubsRetrieve = stripe.subscriptions.retrieve
  const origSubsUpdate = stripe.subscriptions.update

  User.findById = (id) => ({
    select: async () => (id === USER_ID ? { ...userDoc, processedWebhookEvents: [...userDoc.processedWebhookEvents] } : null),
    then: (resolve, reject) =>
      Promise.resolve(id === USER_ID ? { ...userDoc } : null).then(
        resolve,
        reject,
      ),
  })

  User.updateOne = async (filter, updateOps) =>
    applyUpdate(userDoc, filter, updateOps)

  Notification.updateOne = async (filter, updateOps) => {
    const existing = notifications.find(
      (n) =>
        n.type === filter.type &&
        (filter.invoiceId ? n.invoiceId === filter.invoiceId : n.subscriptionId === filter.subscriptionId),
    )
    if (!existing && updateOps.$setOnInsert) {
      notifications.push({ ...updateOps.$setOnInsert })
    }
    return { matchedCount: existing ? 1 : 0, modifiedCount: 0 }
  }

  Notification.exists = async (filter) =>
    notifications.some(
      (notification) =>
        notification.type === filter.type &&
        notification.invoiceId === filter.invoiceId,
    )
      ? { _id: 'notification-exists' }
      : null

  stripe.customers.retrieve = async (id) => ({
    id,
    deleted: false,
    metadata: { userId: USER_ID },
  })

  const restore = () => {
    User.findById = origFindById
    User.updateOne = origUpdateOne
    Notification.updateOne = origNotifUpdateOne
    Notification.exists = origNotifExists
    stripe.customers.retrieve = origCustomersRetrieve
    stripe.subscriptions.retrieve = origSubsRetrieve
    stripe.subscriptions.update = origSubsUpdate
  }

  return { userDoc, notifications, restore }
}

test('Payment recovery activates the user and creates a recovery notification', async () => {
  const { userDoc, notifications, restore } = setupHarness({
    subscriptionStatus: 'past_due',
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
  })
  let latestStatus = 'past_due'
  let retrieveCount = 0

  try {
    stripe.subscriptions.retrieve = async (subscriptionId) => {
      retrieveCount += 1
      assert.equal(subscriptionId, SUB_ID)
      return {
        id: SUB_ID,
        customer: CUSTOMER_ID,
        status: latestStatus,
        items: {
          data: [
            {
              id: 'si_monthly',
              price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
            },
          ],
        },
      }
    }

    const failedReq = createInvoiceWebhookReq({
      id: 'evt_recovery_failure',
      type: 'invoice.payment_failed',
      invoiceId: 'in_recovery_success',
      created: 1700000100,
    })
    const failedRes = createMockRes()
    await handleSubscriptionWebhook(failedReq, failedRes)
    assert.equal(failedRes.statusCode, 200)

    latestStatus = 'active'
    const paidReq = createInvoiceWebhookReq({
      id: 'evt_recovery_paid',
      type: 'invoice.paid',
      invoiceId: 'in_recovery_success',
      created: 1700000200,
    })
    const paidRes = createMockRes()
    await handleSubscriptionWebhook(paidReq, paidRes)

    assert.equal(paidRes.statusCode, 200)
    assert.equal(retrieveCount, 2)
    assert.equal(userDoc.subscriptionStatus, 'active')
    assert.equal(
      notifications.filter((notification) =>
        ['payment_succeeded', 'payment_recovered'].includes(
          notification.type,
        ),
      ).length,
      2,
    )
    assert.ok(
      notifications.some(
        (notification) =>
          notification.type === 'payment_recovered' &&
          notification.invoiceId === 'in_recovery_success',
      ),
    )
  } finally {
    restore()
  }
})

test('Payment recovery restores Premium plan and storage from the active Stripe price', async () => {
  const { userDoc, restore } = setupHarness({
    subscriptionStatus: 'past_due',
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
  })
  let latestStatus = 'past_due'

  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: latestStatus,
      items: {
        data: [
          {
            id: 'si_premium',
            price: { id: process.env.STRIPE_PREMIUM_PRICE_ID },
          },
        ],
      },
    })

    const failedRes = createMockRes()
    await handleSubscriptionWebhook(
      createInvoiceWebhookReq({
        id: 'evt_premium_recovery_failure',
        type: 'invoice.payment_failed',
        invoiceId: 'in_premium_recovery',
        created: 1700000250,
      }),
      failedRes,
    )
    assert.equal(failedRes.statusCode, 200)

    latestStatus = 'active'
    const paidRes = createMockRes()
    await handleSubscriptionWebhook(
      createInvoiceWebhookReq({
        id: 'evt_premium_recovery_paid',
        type: 'invoice.paid',
        invoiceId: 'in_premium_recovery',
        created: 1700000260,
      }),
      paidRes,
    )

    assert.equal(paidRes.statusCode, 200)
    assert.equal(userDoc.subscriptionStatus, 'active')
    assert.equal(userDoc.plan, 'premium')
    assert.equal(
      userDoc.storageLimit,
      PLAN_CONFIG.premium.storageLimitBytes,
    )
  } finally {
    restore()
  }
})

test('A paid Monthly invoice maps its configured Stripe price to Monthly', async () => {
  const { userDoc, restore } = setupHarness({
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
    subscriptionStatus: 'inactive',
  })

  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      items: {
        data: [
          {
            id: 'si_monthly',
            price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
          },
        ],
      },
    })

    const res = createMockRes()
    await handleSubscriptionWebhook(
      createSignedWebhookReq({
        id: 'evt_monthly_invoice_paid',
        type: 'invoice.paid',
        created: 1700000270,
        data: {
          object: {
            id: 'in_monthly_paid',
            customer: CUSTOMER_ID,
            subscription: SUB_ID,
            amount_paid: 500,
            currency: 'usd',
            lines: {
              data: [
                {
                  price: {
                    id: process.env.STRIPE_MONTHLY_PRICE_ID,
                  },
                },
              ],
            },
          },
        },
      }),
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(userDoc.plan, 'monthly')
    assert.equal(
      userDoc.storageLimit,
      PLAN_CONFIG.monthly.storageLimitBytes,
    )
  } finally {
    restore()
  }
})

test('An active Monthly subscription update keeps the Monthly plan', async () => {
  const { userDoc, restore } = setupHarness({
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
    stripeSubscriptionId: undefined,
    subscriptionStatus: 'inactive',
  })

  try {
    const res = createMockRes()
    await handleSubscriptionWebhook(
      createSignedWebhookReq({
        id: 'evt_monthly_subscription_updated',
        type: 'customer.subscription.updated',
        created: 1700000280,
        data: {
          object: {
            id: SUB_ID,
            customer: CUSTOMER_ID,
            status: 'active',
            metadata: { userId: USER_ID },
            items: {
              data: [
                {
                  id: 'si_monthly',
                  price: {
                    id: process.env.STRIPE_MONTHLY_PRICE_ID,
                  },
                },
              ],
            },
          },
        },
      }),
      res,
    )

    assert.equal(res.statusCode, 200)
    assert.equal(userDoc.plan, 'monthly')
    assert.equal(
      userDoc.storageLimit,
      PLAN_CONFIG.monthly.storageLimitBytes,
    )
  } finally {
    restore()
  }
})

test('Duplicate invoice.paid events create only one recovery notification', async () => {
  const { notifications, restore } = setupHarness({
    subscriptionStatus: 'past_due',
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
  })
  let latestStatus = 'past_due'

  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: latestStatus,
      items: {
        data: [
          {
            id: 'si_monthly',
            price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
          },
        ],
      },
    })

    const failedRes = createMockRes()
    await handleSubscriptionWebhook(
      createInvoiceWebhookReq({
        id: 'evt_duplicate_recovery_failure',
        type: 'invoice.payment_failed',
        invoiceId: 'in_recovery_duplicate',
        created: 1700000300,
      }),
      failedRes,
    )
    assert.equal(failedRes.statusCode, 200)

    latestStatus = 'active'
    for (const [id, created] of [
      ['evt_duplicate_recovery_paid_a', 1700000310],
      ['evt_duplicate_recovery_paid_b', 1700000320],
    ]) {
      const res = createMockRes()
      await handleSubscriptionWebhook(
        createInvoiceWebhookReq({
          id,
          type: 'invoice.paid',
          invoiceId: 'in_recovery_duplicate',
          created,
        }),
        res,
      )
      assert.equal(res.statusCode, 200)
    }

    assert.equal(
      notifications.filter(
        (notification) =>
          notification.type === 'payment_succeeded',
      ).length,
      1,
    )
    assert.equal(
      notifications.filter(
        (notification) =>
          notification.type === 'payment_recovered',
      ).length,
      1,
    )
  } finally {
    restore()
  }
})

test('A paid invoice does not recover payment when Stripe subscription is not active', async () => {
  const { userDoc, notifications, restore } = setupHarness({
    subscriptionStatus: 'past_due',
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
  })

  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'past_due',
      items: {
        data: [
          {
            id: 'si_monthly',
            price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
          },
        ],
      },
    })

    const failedRes = createMockRes()
    await handleSubscriptionWebhook(
      createInvoiceWebhookReq({
        id: 'evt_inactive_recovery_failure',
        type: 'invoice.payment_failed',
        invoiceId: 'in_recovery_inactive',
        created: 1700000400,
      }),
      failedRes,
    )
    assert.equal(failedRes.statusCode, 200)

    const paidRes = createMockRes()
    await handleSubscriptionWebhook(
      createInvoiceWebhookReq({
        id: 'evt_inactive_recovery_paid',
        type: 'invoice.paid',
        invoiceId: 'in_recovery_inactive',
        created: 1700000410,
      }),
      paidRes,
    )

    assert.equal(paidRes.statusCode, 200)
    assert.equal(userDoc.subscriptionStatus, 'past_due')
    assert.equal(
      notifications.some(
        (notification) =>
          notification.type === 'payment_recovered',
      ),
      false,
    )
    assert.equal(
      notifications.some(
        (notification) =>
          notification.type === 'payment_succeeded',
      ),
      false,
    )
  } finally {
    restore()
  }
})

test('1. Pending upgrades do not grant Premium early on subscription.updated or pending_update_applied', async () => {
  const { userDoc, restore } = setupHarness()
  try {
    let updatePayload
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      items: { data: [{ id: 'si_monthly', price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }] },
      pending_update: null,
    })
    stripe.subscriptions.update = async (_id, payload) => {
      updatePayload = payload
      return {
        id: SUB_ID,
        customer: CUSTOMER_ID,
        status: 'active',
        pending_update: {
          subscription_items: [{ price: process.env.STRIPE_PREMIUM_PRICE_ID }],
        },
      }
    }

    const upgradeRes = createMockRes()
    await upgradeSubscription({ auth: { userId: USER_ID } }, upgradeRes)
    assert.equal(upgradeRes.statusCode, 200)
    assert.equal(upgradeRes.body.data.upgradePending, true)
    assert.equal(updatePayload.payment_behavior, 'pending_if_incomplete')
    assert.equal(updatePayload.proration_behavior, 'always_invoice')
    assert.equal(userDoc.plan, 'monthly')
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.monthly.storageLimitBytes)

    // customer.subscription.updated with pending_update must not grant Premium
    const subUpdatedReq = createSignedWebhookReq({
      id: 'evt_sub_updated_pending',
      type: 'customer.subscription.updated',
      created: 1700000100,
      data: {
        object: {
          id: SUB_ID,
          customer: CUSTOMER_ID,
          status: 'active',
          metadata: { userId: USER_ID },
          items: { data: [{ id: 'si_monthly', price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }] },
          pending_update: {
            subscription_items: [{ price: process.env.STRIPE_PREMIUM_PRICE_ID }],
          },
        },
      },
    })
    const res1 = createMockRes()
    await handleSubscriptionWebhook(subUpdatedReq, res1)
    assert.equal(res1.statusCode, 200)
    assert.equal(userDoc.plan, 'monthly')
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.monthly.storageLimitBytes)
  } finally {
    restore()
  }
})

test('2 & 5. pending_update_applied before invoice.paid does not block invoice.paid, and invoice.paid confirms Premium', async () => {
  const { userDoc, notifications, restore } = setupHarness()
  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      metadata: { userId: USER_ID },
      items: {
        data: [
          {
            id: 'si_premium',
            price: { id: process.env.STRIPE_PREMIUM_PRICE_ID },
            current_period_end: 1800000000,
          },
        ],
      },
      pending_update: null,
    })

    // pending_update_applied arrives with newer timestamp BEFORE invoice.paid
    const appliedReq = createSignedWebhookReq({
      id: 'evt_pending_applied_1',
      type: 'customer.subscription.pending_update_applied',
      created: 1700000201,
      data: {
        object: {
          id: SUB_ID,
          customer: CUSTOMER_ID,
          status: 'active',
          metadata: { userId: USER_ID },
          items: {
            data: [{ id: 'si_premium', price: { id: process.env.STRIPE_PREMIUM_PRICE_ID } }],
          },
        },
      },
    })
    const resApplied = createMockRes()
    await handleSubscriptionWebhook(appliedReq, resApplied)
    assert.equal(resApplied.statusCode, 200)
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.monthly.storageLimitBytes)

    // Now delayed invoice.paid (with standard line.price format) arrives
    const paidReq = createSignedWebhookReq({
      id: 'evt_invoice_paid_upgrade',
      type: 'invoice.paid',
      created: 1700000200,
      data: {
        object: {
          id: 'in_upgrade_123',
          customer: CUSTOMER_ID,
          subscription: SUB_ID,
          amount_paid: 500,
          currency: 'usd',
          lines: {
            data: [{ price: { id: process.env.STRIPE_PREMIUM_PRICE_ID } }],
          },
        },
      },
    })
    const resPaid = createMockRes()
    await handleSubscriptionWebhook(paidReq, resPaid)
    assert.equal(resPaid.statusCode, 200)
    assert.equal(userDoc.plan, 'premium')
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.premium.storageLimitBytes)
    assert.equal(notifications.length, 1)

    // Duplicate invoice.paid is idempotent
    const resDup = createMockRes()
    await handleSubscriptionWebhook(paidReq, resDup)
    assert.equal(resDup.statusCode, 200)
    assert.equal(notifications.length, 1)
  } finally {
    restore()
  }
})

test('2b. Non-upgrade Monthly invoice.paid during pending upgrade does not grant Premium', async () => {
  const { userDoc, restore } = setupHarness()
  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      metadata: { userId: USER_ID },
      items: {
        data: [{ id: 'si_monthly', price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }],
      },
      pending_update: {
        subscription_items: [{ price: process.env.STRIPE_PREMIUM_PRICE_ID }],
      },
    })

    const monthlyPaidReq = createSignedWebhookReq({
      id: 'evt_invoice_paid_monthly',
      type: 'invoice.paid',
      created: 1700000300,
      data: {
        object: {
          id: 'in_monthly_123',
          customer: CUSTOMER_ID,
          subscription: SUB_ID,
          amount_paid: 500,
          currency: 'usd',
          lines: {
            data: [{ price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }],
          },
        },
      },
    })
    const res = createMockRes()
    await handleSubscriptionWebhook(monthlyPaidReq, res)
    assert.equal(res.statusCode, 200)
    assert.equal(userDoc.plan, 'monthly')
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.monthly.storageLimitBytes)
  } finally {
    restore()
  }
})

test('3 & 4. Failed upgrade payment and pending_update_expired preserve Monthly access', async () => {
  const { userDoc, restore } = setupHarness()
  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      metadata: { userId: USER_ID },
      items: {
        data: [{ id: 'si_monthly', price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }],
      },
      pending_update: {
        subscription_items: [{ price: process.env.STRIPE_PREMIUM_PRICE_ID }],
      },
    })

    const failedReq = createSignedWebhookReq({
      id: 'evt_invoice_failed_upgrade',
      type: 'invoice.payment_failed',
      created: 1700000400,
      data: {
        object: {
          id: 'in_failed_123',
          customer: CUSTOMER_ID,
          subscription: SUB_ID,
        },
      },
    })
    const resFailed = createMockRes()
    await handleSubscriptionWebhook(failedReq, resFailed)
    assert.equal(resFailed.statusCode, 200)
    assert.equal(userDoc.subscriptionStatus, 'active')
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.monthly.storageLimitBytes)

    // Pending update expires
    const expiredReq = createSignedWebhookReq({
      id: 'evt_pending_expired_1',
      type: 'customer.subscription.pending_update_expired',
      created: 1700080000,
      data: {
        object: {
          id: SUB_ID,
          customer: CUSTOMER_ID,
          status: 'active',
          metadata: { userId: USER_ID },
          items: {
            data: [{ id: 'si_monthly', price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }],
          },
          pending_update: null,
        },
      },
    })
    const resExpired = createMockRes()
    await handleSubscriptionWebhook(expiredReq, resExpired)
    assert.equal(resExpired.statusCode, 200)
    assert.equal(userDoc.subscriptionStatus, 'active')
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.monthly.storageLimitBytes)
  } finally {
    restore()
  }
})

test('3c. Failed invoice notifies once and does not reactivate a past_due subscription', async () => {
  const { userDoc, notifications, restore } = setupHarness({
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
    subscriptionStatus: 'past_due',
  })

  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      items: {
        data: [
          {
            id: 'si_monthly',
            price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
          },
        ],
      },
    })

    for (const [eventId, created] of [
      ['evt_invoice_failed_first', 1700000450],
      ['evt_invoice_failed_retry', 1700000460],
    ]) {
      const req = createSignedWebhookReq({
        id: eventId,
        type: 'invoice.payment_failed',
        created,
        data: {
          object: {
            id: 'in_failed_once',
            customer: CUSTOMER_ID,
            subscription: SUB_ID,
          },
        },
      })
      const res = createMockRes()
      await handleSubscriptionWebhook(req, res)
      assert.equal(res.statusCode, 200)
    }

    assert.equal(userDoc.subscriptionStatus, 'past_due')
    assert.equal(notifications.length, 1)
    assert.equal(notifications[0].type, 'payment_failed')
    assert.equal(notifications[0].invoiceId, 'in_failed_once')
    assert.equal(notifications[0].subscriptionId, SUB_ID)
  } finally {
    restore()
  }
})

test('3d. Subscription updated to past_due is applied during a pending upgrade', async () => {
  const { userDoc, restore } = setupHarness()

  try {
    const req = createSignedWebhookReq({
      id: 'evt_subscription_past_due_pending_upgrade',
      type: 'customer.subscription.updated',
      created: 1700000470,
      data: {
        object: {
          id: SUB_ID,
          customer: CUSTOMER_ID,
          status: 'past_due',
          metadata: { userId: USER_ID },
          items: {
            data: [
              {
                id: 'si_monthly',
                price: { id: process.env.STRIPE_MONTHLY_PRICE_ID },
              },
            ],
          },
          pending_update: {
            subscription_items: [
              { price: process.env.STRIPE_PREMIUM_PRICE_ID },
            ],
          },
        },
      },
    })
    const res = createMockRes()

    await handleSubscriptionWebhook(req, res)

    assert.equal(res.statusCode, 200)
    assert.equal(userDoc.subscriptionStatus, 'past_due')
  } finally {
    restore()
  }
})

test('5b. Delayed checkout.session.completed from older subscription does not overwrite newer Premium subscription', async () => {
  const { userDoc, restore } = setupHarness({
    plan: 'premium',
    storageLimit: PLAN_CONFIG.premium.storageLimitBytes,
    stripeSubscriptionId: SUB_ID,
    lastSubscriptionEventCreatedAt: new Date(1700001000 * 1000),
  })
  try {
    stripe.subscriptions.retrieve = async () => ({
      id: OLD_SUB_ID,
      customer: CUSTOMER_ID,
      status: 'canceled',
      metadata: { userId: USER_ID },
      items: {
        data: [{ id: 'si_old', price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }],
      },
    })

    const delayedCheckoutReq = createSignedWebhookReq({
      id: 'evt_delayed_checkout',
      type: 'checkout.session.completed',
      created: 1700000500,
      data: {
        object: {
          id: 'cs_old_123',
          customer: CUSTOMER_ID,
          subscription: OLD_SUB_ID,
          metadata: { userId: USER_ID },
        },
      },
    })
    const res = createMockRes()
    await handleSubscriptionWebhook(delayedCheckoutReq, res)
    assert.equal(res.statusCode, 200)
    assert.equal(userDoc.plan, 'premium')
    assert.equal(userDoc.storageLimit, PLAN_CONFIG.premium.storageLimitBytes)
    assert.equal(userDoc.stripeSubscriptionId, SUB_ID)
    assert.equal(userDoc.subscriptionStatus, 'active')
  } finally {
    restore()
  }
})

test('6. Monthly trial and legacy STRIPE_PRICE_ID users remain compatible', async () => {
  // 6a. Monthly trial start & trial $0 invoice.paid ignored
  const trialHarness = setupHarness({
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
    stripeSubscriptionId: undefined,
    subscriptionStatus: 'inactive',
  })
  try {
    const trialCreatedReq = createSignedWebhookReq({
      id: 'evt_trial_created',
      type: 'customer.subscription.created',
      created: 1700000600,
      data: {
        object: {
          id: SUB_ID,
          customer: CUSTOMER_ID,
          status: 'trialing',
          trial_end: 1700259800,
          metadata: { userId: USER_ID },
          items: {
            data: [{ id: 'si_monthly', price: { id: process.env.STRIPE_MONTHLY_PRICE_ID } }],
          },
        },
      },
    })
    const resTrial = createMockRes()
    await handleSubscriptionWebhook(trialCreatedReq, resTrial)
    assert.equal(resTrial.statusCode, 200)
    assert.equal(trialHarness.userDoc.subscriptionStatus, 'trialing')
    assert.equal(trialHarness.userDoc.plan, 'monthly')
    assert.equal(trialHarness.userDoc.storageLimit, PLAN_CONFIG.monthly.storageLimitBytes)
  } finally {
    trialHarness.restore()
  }

  // 6b. Legacy Monthly user (plan: 'premium', 1 GB, STRIPE_PRICE_ID) can upgrade
  const legacyHarness = setupHarness({
    plan: 'premium',
    storageLimit: PLAN_CONFIG.monthly.storageLimitBytes,
    stripeSubscriptionId: SUB_ID,
    subscriptionStatus: 'active',
  })
  try {
    stripe.subscriptions.retrieve = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      items: { data: [{ id: 'si_legacy', price: { id: process.env.STRIPE_PRICE_ID } }] },
      pending_update: null,
    })
    stripe.subscriptions.update = async () => ({
      id: SUB_ID,
      customer: CUSTOMER_ID,
      status: 'active',
      pending_update: {
        subscription_items: [{ price: process.env.STRIPE_PREMIUM_PRICE_ID }],
      },
    })

    const legacyUpgradeRes = createMockRes()
    await upgradeSubscription({ auth: { userId: USER_ID } }, legacyUpgradeRes)
    assert.equal(legacyUpgradeRes.statusCode, 200)
    assert.equal(legacyUpgradeRes.body.data.upgradePending, true)
  } finally {
    legacyHarness.restore()
  }
})
