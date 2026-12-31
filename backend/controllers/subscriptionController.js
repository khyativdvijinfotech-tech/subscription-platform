import Stripe from 'stripe'
import Notification from '../models/Notification.js'
import Project from '../models/Project.js'
import User from '../models/User.js'
import {
  getEffectivePlanConfig,
  getPlanConfig,
  PLAN_CONFIG,
} from '../config/plans.js'

export const stripe = new Stripe(process.env.STRIPE_SECRET_KEY)

const FREE_STORAGE_LIMIT = PLAN_CONFIG.free.storageLimitBytes

const supportedSubscriptionStatuses = new Set([
  'active',
  'trialing',
  'past_due',
  'canceled',
  'unpaid',
  'incomplete',
  'incomplete_expired',
  'paused',
])

const getStringId = (value) =>
  typeof value === 'string'
    ? value
    : typeof value?.id === 'string'
      ? value.id
      : undefined

const getMetadataUserId = (metadata) =>
  typeof metadata?.userId === 'string' &&
  metadata.userId.trim() !== ''
    ? metadata.userId.trim()
    : undefined

const resolveUserId = (candidates) => {
  const userIds = candidates
    .filter(
      (userId) =>
        typeof userId === 'string' && userId.trim() !== '',
    )
    .map((userId) => userId.trim())

  if (userIds.length === 0) {
    throw new Error('Unable to identify the Stripe user.')
  }

  if (new Set(userIds).size !== 1) {
    throw new Error('Stripe user mapping is inconsistent.')
  }

  return userIds[0]
}

const retrieveCustomer = async (customerId) => {
  const customer = await stripe.customers.retrieve(customerId)

  if (customer.deleted) {
    throw new Error('Stripe customer has been deleted.')
  }

  return customer
}

const retrieveSubscription = async (subscriptionId) => {
  const subscription =
    await stripe.subscriptions.retrieve(subscriptionId)

  if (!subscription || subscription.deleted) {
    throw new Error('Stripe subscription is unavailable.')
  }

  return subscription
}

const isInvoiceEvent = (event) =>
  event?.type === 'invoice.paid' ||
  event?.type === 'invoice.payment_failed'

const getInvoiceSubscriptionId = (invoice) =>
  getStringId(invoice?.parent?.subscription_details?.subscription) ??
  getStringId(invoice?.subscription)

const resolveWebhookUser = async (event) => {
  let customerId
  let candidates
  let subscription

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object
    customerId = getStringId(session.customer)

    if (!customerId) {
      throw new Error('Checkout session has no Stripe customer.')
    }

    const subscriptionId = getStringId(session.subscription)

    if (!subscriptionId) {
      throw new Error('Checkout session has no Stripe subscription.')
    }

    subscription = await retrieveSubscription(subscriptionId)
    const customer = await retrieveCustomer(customerId)

    candidates = [
      getMetadataUserId(customer.metadata),
      session.client_reference_id,
      getMetadataUserId(session.metadata),
      getMetadataUserId(subscription.metadata),
    ]
  } else if (isInvoiceEvent(event)) {
    const invoice = event.data.object
    customerId = getStringId(invoice.customer)

    if (!customerId) {
      throw new Error('Invoice has no Stripe customer.')
    }

    const subscriptionId = getInvoiceSubscriptionId(invoice)

    if (!subscriptionId) {
      throw new Error('Invoice has no Stripe subscription.')
    }

    subscription = await retrieveSubscription(subscriptionId)
    const subscriptionCustomerId = getStringId(
      subscription.customer,
    )

    if (
      !subscriptionCustomerId ||
      subscriptionCustomerId !== customerId
    ) {
      throw new Error(
        'Stripe subscription does not belong to the invoice customer.',
      )
    }

    const customer = await retrieveCustomer(customerId)

    candidates = [
      getMetadataUserId(customer.metadata),
      getMetadataUserId(
        invoice.parent?.subscription_details?.metadata,
      ),
      getMetadataUserId(invoice.subscription_details?.metadata),
      getMetadataUserId(subscription.metadata),
    ]
  } else {
    subscription = event.data.object
    customerId = getStringId(subscription.customer)

    if (!customerId) {
      throw new Error('Subscription has no Stripe customer.')
    }

    const customer = await retrieveCustomer(customerId)

    candidates = [
      getMetadataUserId(customer.metadata),
      getMetadataUserId(subscription.metadata),
    ]
  }

  const userId = resolveUserId(candidates)
  const user = await User.findById(userId).select(
    '+processedWebhookEvents',
  )

  if (!user) {
    throw new Error('Mapped user was not found.')
  }

  if (user.stripeCustomerId !== customerId) {
    throw new Error('Stripe customer does not belong to the user.')
  }

  return { user, subscription }
}

const claimWebhookEvent = async (user, eventId) => {
  const claimResult = await User.updateOne(
    {
      _id: user._id,
      processedWebhookEvents: {
        $not: {
          $elemMatch: {
            eventId,
          },
        },
      },
    },
    {
      $push: {
        processedWebhookEvents: {
          eventId,
          status: 'processing',
        },
      },
    },
  )

  if (claimResult.modifiedCount === 1) {
    return 'claimed'
  }

  const eventRecord = user.processedWebhookEvents.find(
    (record) => record.eventId === eventId,
  )

  if (eventRecord?.status === 'processed') {
    return 'processed'
  }

  if (eventRecord?.status === 'processing') {
    throw new Error('Webhook event is already being processed.')
  }

  throw new Error('Unable to claim webhook event.')
}

const releaseWebhookEvent = async (userId, eventId) => {
  await User.updateOne(
    {
      _id: userId,
      'processedWebhookEvents.eventId': eventId,
      'processedWebhookEvents.status': 'processing',
    },
    {
      $pull: {
        processedWebhookEvents: {
          eventId,
          status: 'processing',
        },
      },
    },
  )
}

const getTrialEndDate = (subscription) => {
  if (
    typeof subscription?.trial_end === 'number' &&
    Number.isFinite(subscription.trial_end) &&
    subscription.trial_end > 0
  ) {
    return new Date(subscription.trial_end * 1000)
  }

  return null
}

const getEventCreatedAt = (event) => {
  if (
    typeof event?.created === 'number' &&
    Number.isFinite(event.created) &&
    event.created > 0
  ) {
    return new Date(event.created * 1000)
  }

  return null
}

const isTrialStartEvent = (event, subscription) =>
  event?.type === 'customer.subscription.created' &&
  subscription?.status === 'trialing'

const buildTrialStartFilter = (
  userId,
  eventId,
  subscription,
  eventCreatedAt,
) => {
  const conditions = []

  if (eventCreatedAt) {
    conditions.push({
      $or: [
        { lastSubscriptionEventCreatedAt: { $exists: false } },
        { lastSubscriptionEventCreatedAt: null },
        { lastSubscriptionEventCreatedAt: { $lte: eventCreatedAt } },
      ],
    })
  }

  const reusableStatuses = [
    'inactive',
    'incomplete',
    'canceled',
    'incomplete_expired',
  ]

  const differentSubscriptionClause = eventCreatedAt
    ? {
        $or: [
          {
            stripeSubscriptionId: { $ne: subscription.id },
            lastSubscriptionEventCreatedAt: { $lt: eventCreatedAt },
          },
          {
            stripeSubscriptionId: { $ne: subscription.id },
            subscriptionStatus: { $in: reusableStatuses },
          },
        ],
      }
    : {
        stripeSubscriptionId: { $ne: subscription.id },
        subscriptionStatus: { $in: reusableStatuses },
      }

  conditions.push({
    $or: [
      {
        stripeSubscriptionId: subscription.id,
        subscriptionStatus: {
          $in: ['inactive', 'incomplete', 'trialing'],
        },
      },
      differentSubscriptionClause,
    ],
  })

  return {
    _id: userId,
    'processedWebhookEvents.eventId': eventId,
    'processedWebhookEvents.status': 'processing',
    $and: conditions,
  }
}

const completeWebhookEvent = async (
  userId,
  eventId,
  subscription,
  eventCreatedAt,
) => {
  if (subscription) {
    const subscriptionStatus = subscription.status

    if (!supportedSubscriptionStatuses.has(subscriptionStatus)) {
      throw new Error(
        `Unsupported Stripe subscription status: ${subscriptionStatus}`,
      )
    }

    const hasPremiumAccess =
      subscriptionStatus === 'active' ||
      subscriptionStatus === 'trialing'
    const plan = hasPremiumAccess
      ? getPlanForSubscription(subscription)
      : 'free'

    const update = {
      stripeSubscriptionId: subscription.id,
      subscriptionStatus,
      plan,
      storageLimit: PLAN_CONFIG[plan].storageLimitBytes,
      subscriptionEndDate: getSubscriptionEndDate(subscription),
    }

    const updateOps = {
      $set: update,
    }

    if (eventCreatedAt) {
      updateOps.$max = {
        lastSubscriptionEventCreatedAt: eventCreatedAt,
      }
    }

    const guardedResult = await User.updateOne(
      buildInvoiceEventFilter(
        userId,
        eventId,
        subscription.id,
        eventCreatedAt,
      ),
      updateOps,
    )

    if (guardedResult.matchedCount === 0) {
      await completeWebhookEvent(userId, eventId)
      return
    }
  }

  const updateResult = await User.updateOne(
    {
      _id: userId,
      'processedWebhookEvents.eventId': eventId,
      'processedWebhookEvents.status': 'processing',
    },
    {
      $set: {
        'processedWebhookEvents.$.status': 'processed',
        'processedWebhookEvents.$.processedAt': new Date(),
      },
    },
  )

  if (updateResult.modifiedCount !== 1) {
    throw new Error('Unable to finalize webhook event.')
  }
}

const completePendingUpdateWebhookEvent = async (
  userId,
  eventId,
) => {
  const updateResult = await User.updateOne(
    {
      _id: userId,
      'processedWebhookEvents.eventId': eventId,
      'processedWebhookEvents.status': 'processing',
    },
    {
      $set: {
        'processedWebhookEvents.$.status': 'processed',
        'processedWebhookEvents.$.processedAt': new Date(),
      },
    },
  )

  if (updateResult.modifiedCount !== 1) {
    throw new Error('Unable to finalize pending update webhook event.')
  }
}

const completeTrialStartWebhookEvent = async (
  userId,
  eventId,
  subscription,
  eventCreatedAt,
) => {
  const plan = getPlanForSubscription(subscription)
  const trialEndDate = getTrialEndDate(subscription)
  const subscriptionEndDate =
    getSubscriptionEndDate(subscription) ?? trialEndDate

  const updateOps = {
    $set: {
      'processedWebhookEvents.$.status': 'processed',
      'processedWebhookEvents.$.processedAt': new Date(),
      stripeSubscriptionId: subscription.id,
      subscriptionStatus: 'trialing',
      plan,
      storageLimit: PLAN_CONFIG[plan].storageLimitBytes,
      trialEndDate,
      subscriptionEndDate,
    },
  }

  if (eventCreatedAt) {
    updateOps.$max = {
      lastSubscriptionEventCreatedAt: eventCreatedAt,
    }
  }

  const updateResult = await User.updateOne(
    buildTrialStartFilter(
      userId,
      eventId,
      subscription,
      eventCreatedAt,
    ),
    updateOps,
  )

  if (updateResult.modifiedCount === 1) {
    return 'applied'
  }

  await completeWebhookEvent(userId, eventId)
  return 'ignored_stale'
}

const createTrialEndingNotification = async (
  userId,
  subscriptionId,
  trialEndDate,
  subscription,
) => {
  const formattedDate = trialEndDate
    ? trialEndDate.toISOString().slice(0, 10)
    : null
  const isCanceling = subscription?.cancel_at_period_end === true
  const message = formattedDate
    ? isCanceling
      ? `Your Premium trial ends on ${formattedDate}. Your subscription is scheduled to cancel at the end of the trial.`
      : `Your Premium trial ends on ${formattedDate}. Your subscription will renew automatically unless canceled before then.`
    : isCanceling
      ? 'Your Premium trial is ending soon. Your subscription is scheduled to cancel at the end of the trial.'
      : 'Your Premium trial is ending soon. Your subscription will renew automatically unless canceled before then.'

  try {
    await Notification.updateOne(
      {
        subscriptionId,
        type: 'subscription_expiry_reminder',
      },
      {
        $setOnInsert: {
          user: userId,
          type: 'subscription_expiry_reminder',
          message,
          subscriptionId,
          isRead: false,
        },
      },
      {
        upsert: true,
      },
    )
  } catch (error) {
    if (error?.code === 11000) {
      return
    }

    throw error
  }
}

const completeTrialWillEndWebhookEvent = async (
  userId,
  eventId,
  subscription,
  subscriptionId,
  eventCreatedAt,
) => {
  if (subscription?.status !== 'trialing') {
    await completeWebhookEvent(userId, eventId)
    return 'ignored_non_trialing'
  }

  const trialEndDate = getTrialEndDate(subscription)
  const plan = getPlanForSubscription(subscription)
  const setFields = {
    stripeSubscriptionId: subscriptionId,
    subscriptionStatus: 'trialing',
    plan,
    storageLimit: PLAN_CONFIG[plan].storageLimitBytes,
  }

  if (trialEndDate) {
    setFields.trialEndDate = trialEndDate
  }

  const updateOps = {
    $set: setFields,
  }

  if (eventCreatedAt) {
    updateOps.$max = {
      lastSubscriptionEventCreatedAt: eventCreatedAt,
    }
  }

  const updateResult = await User.updateOne(
    {
      _id: userId,
      'processedWebhookEvents.eventId': eventId,
      'processedWebhookEvents.status': 'processing',
      $or: [
        { stripeSubscriptionId: { $exists: false } },
        { stripeSubscriptionId: null },
        { stripeSubscriptionId: subscriptionId },
      ],
      subscriptionStatus: {
        $in: ['inactive', 'incomplete', 'trialing'],
      },
    },
    updateOps,
  )

  if (updateResult.matchedCount === 0) {
    await completeWebhookEvent(userId, eventId)
    return 'ignored_stale_or_other_subscription'
  }

  await createTrialEndingNotification(
    userId,
    subscriptionId,
    trialEndDate,
    subscription,
  )
  await completeWebhookEvent(userId, eventId)
  return 'notified'
}

const buildInvoiceEventFilter = (
  userId,
  eventId,
  subscriptionId,
  eventCreatedAt,
) => {
  const conditions = []

  if (eventCreatedAt) {
    conditions.push({
      $or: [
        { lastSubscriptionEventCreatedAt: { $exists: false } },
        { lastSubscriptionEventCreatedAt: null },
        { lastSubscriptionEventCreatedAt: { $lte: eventCreatedAt } },
      ],
    })
  }

  const reusableStatuses = [
    'inactive',
    'incomplete',
    'canceled',
    'incomplete_expired',
  ]

  const differentSubscriptionClause = eventCreatedAt
    ? {
        $or: [
          {
            stripeSubscriptionId: { $ne: subscriptionId },
            lastSubscriptionEventCreatedAt: { $lt: eventCreatedAt },
          },
          {
            stripeSubscriptionId: { $ne: subscriptionId },
            subscriptionStatus: { $in: reusableStatuses },
          },
        ],
      }
    : {
        stripeSubscriptionId: { $ne: subscriptionId },
        subscriptionStatus: { $in: reusableStatuses },
      }

  conditions.push({
    $or: [
      { stripeSubscriptionId: { $exists: false } },
      { stripeSubscriptionId: null },
      { stripeSubscriptionId: subscriptionId },
      differentSubscriptionClause,
    ],
  })

  return {
    _id: userId,
    'processedWebhookEvents.eventId': eventId,
    'processedWebhookEvents.status': 'processing',
    $and: conditions,
  }
}

const formatPaymentAmount = (invoice) => {
  const amountPaid = invoice?.amount_paid

  if (
    typeof amountPaid === 'number' &&
    Number.isFinite(amountPaid) &&
    amountPaid > 0
  ) {
    const dollars = amountPaid / 100
    const formatted = Number.isInteger(dollars)
      ? dollars.toString()
      : dollars.toFixed(2)
    const currency =
      typeof invoice?.currency === 'string'
        ? invoice.currency.toUpperCase()
        : 'USD'

    return currency === 'USD'
      ? `$${formatted}`
      : `${formatted} ${currency}`
  }

  return '$5'
}

const createPaymentSucceededNotification = async (
  userId,
  subscriptionId,
  eventId,
  invoice,
  subscriptionEndDate,
) => {
  const invoiceId = getStringId(invoice?.id) ?? eventId
  const amountLabel = formatPaymentAmount(invoice)
  const formattedEndDate = subscriptionEndDate
    ? subscriptionEndDate.toISOString().slice(0, 10)
    : null
  const message = formattedEndDate
    ? `Payment of ${amountLabel} received. Your Premium subscription is active until ${formattedEndDate}.`
    : `Payment of ${amountLabel} received. Your Premium subscription is active.`

  try {
    await Notification.updateOne(
      {
        invoiceId,
        type: 'payment_succeeded',
      },
      {
        $setOnInsert: {
          user: userId,
          type: 'payment_succeeded',
          message,
          subscriptionId,
          invoiceId,
          isRead: false,
        },
      },
      {
        upsert: true,
      },
    )
  } catch (error) {
    if (error?.code === 11000) {
      return
    }

    throw error
  }
}

const createPaymentFailedNotification = async (
  userId,
  subscriptionId,
  eventId,
  invoice,
) => {
  const invoiceId = getStringId(invoice?.id) ?? eventId

  try {
    await Notification.updateOne(
      {
        invoiceId,
        type: 'payment_failed',
      },
      {
        $setOnInsert: {
          user: userId,
          type: 'payment_failed',
          message:
            'Your subscription payment could not be processed. Please update your payment method.',
          subscriptionId,
          invoiceId,
          isRead: false,
        },
      },
      {
        upsert: true,
      },
    )
  } catch (error) {
    if (error?.code === 11000) {
      return
    }

    throw error
  }
}

const createPaymentRecoveredNotification = async (
  userId,
  subscriptionId,
  eventId,
  invoice,
) => {
  const invoiceId = getStringId(invoice?.id) ?? eventId
  const failedNotification = await Notification.exists({
    invoiceId,
    type: 'payment_failed',
  })

  if (!failedNotification) {
    return
  }

  try {
    await Notification.updateOne(
      {
        invoiceId,
        type: 'payment_recovered',
      },
      {
        $setOnInsert: {
          user: userId,
          type: 'payment_recovered',
          message:
            'Your payment was recovered. Your subscription is active again.',
          subscriptionId,
          invoiceId,
          isRead: false,
        },
      },
      {
        upsert: true,
      },
    )
  } catch (error) {
    if (error?.code === 11000) {
      return
    }

    throw error
  }
}

const completeInvoiceWebhookEvent = async (
  eventType,
  userId,
  eventId,
  subscription,
  subscriptionId,
  eventCreatedAt,
  invoice,
) => {
  const subscriptionStatus = subscription.status

  if (eventType === 'invoice.paid' && subscriptionStatus !== 'active') {
    await completeWebhookEvent(userId, eventId)
    return 'ignored_non_active'
  }

  if (!supportedSubscriptionStatuses.has(subscriptionStatus)) {
    throw new Error(
      `Unsupported Stripe subscription status: ${subscriptionStatus}`,
    )
  }

  const isPaidInvoice = eventType === 'invoice.paid'
  const isPaymentFailed = eventType === 'invoice.payment_failed'
  const skipActiveStateSync =
    isPaymentFailed && subscriptionStatus === 'active'
  const hasPremiumAccess =
    subscriptionStatus === 'active' ||
    subscriptionStatus === 'trialing'
  const isPremiumPriceSubscription =
    hasPremiumPrice(subscription)
  const subscriptionPlan = hasPremiumAccess
    ? getPlanForSubscription(subscription)
    : 'free'
  const isPendingPremiumUpgrade =
    hasPendingPremiumUpdate(subscription)
  const isPremiumUpgradeInvoice =
    isPaidInvoice &&
    getInvoiceSubscriptionId(invoice) === subscriptionId &&
    hasPremiumPriceOnInvoice(invoice) &&
    (isPremiumPriceSubscription || isPendingPremiumUpgrade)
  const subscriptionEndDate = getSubscriptionEndDate(subscription)

  const setFields = {
    stripeSubscriptionId: subscriptionId,
  }

  if (!skipActiveStateSync) {
    setFields.subscriptionStatus = subscriptionStatus

    if (
      isPremiumUpgradeInvoice ||
      (isPaidInvoice && isPremiumPriceSubscription)
    ) {
      setFields.plan = 'premium'
      setFields.storageLimit = PLAN_CONFIG.premium.storageLimitBytes
    } else if (
      !isPremiumPriceSubscription &&
      !isPendingPremiumUpgrade
    ) {
      setFields.plan = subscriptionPlan
      setFields.storageLimit =
        PLAN_CONFIG[subscriptionPlan].storageLimitBytes
    }
  }

  if (!isPaidInvoice) {
    setFields['processedWebhookEvents.$.status'] = 'processed'
    setFields['processedWebhookEvents.$.processedAt'] = new Date()
  }

  if (subscriptionEndDate && !skipActiveStateSync) {
    setFields.subscriptionEndDate = subscriptionEndDate
  }

  const updateOps = {
    $set: setFields,
  }

  if (eventCreatedAt) {
    updateOps.$max = {
      lastSubscriptionEventCreatedAt: eventCreatedAt,
    }
  }

  const updateResult = await User.updateOne(
    buildInvoiceEventFilter(
      userId,
      eventId,
      subscriptionId,
      eventCreatedAt,
    ),
    updateOps,
  )

  if (updateResult.matchedCount === 0) {
    await completeWebhookEvent(userId, eventId)
    return 'ignored_stale_or_other_subscription'
  }

  if (isPaidInvoice) {
    await createPaymentSucceededNotification(
      userId,
      subscriptionId,
      eventId,
      invoice,
      subscriptionEndDate,
    )
    await createPaymentRecoveredNotification(
      userId,
      subscriptionId,
      eventId,
      invoice,
    )
    await completeWebhookEvent(userId, eventId)
  } else if (isPaymentFailed) {
    await createPaymentFailedNotification(
      userId,
      subscriptionId,
      eventId,
      invoice,
    )
  }

  return 'applied'
}

const createSubscriptionExpiredNotification = async (
  userId,
  subscriptionId,
) => {
  try {
    await Notification.updateOne(
      {
        subscriptionId,
        type: 'subscription_expired',
      },
      {
        $setOnInsert: {
          user: userId,
          type: 'subscription_expired',
          message:
            'Your Premium subscription has ended. Your account has been moved to the Free plan.',
          subscriptionId,
          isRead: false,
        },
      },
      {
        upsert: true,
      },
    )
  } catch (error) {
    if (error?.code === 11000) {
      return
    }

    throw error
  }
}

const buildSubscriptionLifecycleFilter = (
  userId,
  eventId,
  subscriptionId,
  eventCreatedAt,
  isDeleted,
) => {
  const conditions = []

  if (eventCreatedAt) {
    conditions.push({
      $or: [
        { lastSubscriptionEventCreatedAt: { $exists: false } },
        { lastSubscriptionEventCreatedAt: null },
        { lastSubscriptionEventCreatedAt: { $lte: eventCreatedAt } },
      ],
    })
  }

  if (isDeleted) {
    conditions.push({
      $or: [
        { stripeSubscriptionId: { $exists: false } },
        { stripeSubscriptionId: null },
        { stripeSubscriptionId: subscriptionId },
      ],
    })
  } else {
    const reusableStatuses = [
      'inactive',
      'incomplete',
      'canceled',
      'incomplete_expired',
    ]

    const differentSubscriptionClause = eventCreatedAt
      ? {
          $or: [
            {
              stripeSubscriptionId: { $ne: subscriptionId },
              lastSubscriptionEventCreatedAt: { $lt: eventCreatedAt },
            },
            {
              stripeSubscriptionId: { $ne: subscriptionId },
              subscriptionStatus: { $in: reusableStatuses },
            },
          ],
        }
      : {
          stripeSubscriptionId: { $ne: subscriptionId },
          subscriptionStatus: { $in: reusableStatuses },
        }

    conditions.push({
      $or: [
        { stripeSubscriptionId: { $exists: false } },
        { stripeSubscriptionId: null },
        { stripeSubscriptionId: subscriptionId },
        differentSubscriptionClause,
      ],
    })
  }

  return {
    _id: userId,
    'processedWebhookEvents.eventId': eventId,
    'processedWebhookEvents.status': 'processing',
    $and: conditions,
  }
}

const completeSubscriptionLifecycleWebhookEvent = async (
  eventType,
  userId,
  eventId,
  subscription,
  subscriptionId,
  eventCreatedAt,
) => {
  const isDeleted = eventType === 'customer.subscription.deleted'
  const subscriptionStatus = isDeleted
    ? 'canceled'
    : subscription.status

  if (!supportedSubscriptionStatuses.has(subscriptionStatus)) {
    throw new Error(
      `Unsupported Stripe subscription status: ${subscriptionStatus}`,
    )
  }

  const hasPremiumAccess =
    !isDeleted &&
    (subscriptionStatus === 'active' ||
      subscriptionStatus === 'trialing')
  const isTerminalExpiry =
    isDeleted ||
    subscriptionStatus === 'canceled' ||
    subscriptionStatus === 'incomplete_expired'
  const subscriptionEndDate = getSubscriptionEndDate(subscription)
  const plan = hasPremiumAccess
    ? getPlanForSubscription(subscription)
    : 'free'

  const setFields = {
    subscriptionStatus,
    plan,
    storageLimit: PLAN_CONFIG[plan].storageLimitBytes,
    cancelAtPeriodEnd: isDeleted
      ? false
      : subscription.cancel_at_period_end === true,
  }

  if (subscriptionEndDate) {
    setFields.subscriptionEndDate = subscriptionEndDate
  }

  if (!isDeleted) {
    setFields.stripeSubscriptionId = subscriptionId
  }

  if (!isTerminalExpiry) {
    setFields['processedWebhookEvents.$.status'] = 'processed'
    setFields['processedWebhookEvents.$.processedAt'] = new Date()
  }

  const updateOps = {
    $set: setFields,
  }

  if (isDeleted) {
    updateOps.$unset = {
      stripeSubscriptionId: '',
    }
  }

  if (eventCreatedAt) {
    updateOps.$max = {
      lastSubscriptionEventCreatedAt: eventCreatedAt,
    }
  }

  const updateResult = await User.updateOne(
    buildSubscriptionLifecycleFilter(
      userId,
      eventId,
      subscriptionId,
      eventCreatedAt,
      isDeleted,
    ),
    updateOps,
  )

  if (updateResult.matchedCount === 0) {
    await completeWebhookEvent(userId, eventId)
    return 'ignored_stale_or_other_subscription'
  }

  if (isTerminalExpiry) {
    await createSubscriptionExpiredNotification(
      userId,
      subscriptionId,
    )
    await completeWebhookEvent(userId, eventId)
  }

  return isTerminalExpiry ? 'expired' : 'updated'
}

const getConfiguredPriceIds = () =>
  [
    process.env.STRIPE_PRICE_ID,
    process.env.STRIPE_MONTHLY_PRICE_ID,
    process.env.STRIPE_PREMIUM_PRICE_ID,
  ].filter(Boolean)

const getPlanForPriceId = (priceId) => {
  if (priceId && priceId === process.env.STRIPE_PREMIUM_PRICE_ID) {
    return 'premium'
  }

  if (
    priceId &&
    (priceId === process.env.STRIPE_MONTHLY_PRICE_ID ||
      priceId === process.env.STRIPE_PRICE_ID)
  ) {
    return 'monthly'
  }

  return null
}

const getPlanForSubscription = (subscription) => {
  const plans = (subscription.items?.data ?? [])
    .map((subscriptionItem) =>
      getPlanForPriceId(subscriptionItem.price?.id),
    )
    .filter(Boolean)
  const plan = plans.includes('premium')
    ? 'premium'
    : plans.find((configuredPlan) => configuredPlan === 'monthly')

  if (!plan) {
    throw new Error(
      'Stripe subscription does not contain a configured plan price.',
    )
  }

  return plan
}

const hasPremiumPrice = (subscription) =>
  Boolean(process.env.STRIPE_PREMIUM_PRICE_ID) &&
  (subscription.items?.data?.some(
    (item) =>
      item.price?.id === process.env.STRIPE_PREMIUM_PRICE_ID,
  ) ?? false)

const hasPendingPremiumUpdate = (subscription) =>
  Boolean(process.env.STRIPE_PREMIUM_PRICE_ID) &&
  (subscription.pending_update?.subscription_items?.some(
    (item) =>
      getStringId(item.price) ===
      process.env.STRIPE_PREMIUM_PRICE_ID,
  ) ??
    false)

const getInvoiceLinePriceId = (line) =>
  getStringId(line?.pricing?.price_details?.price) ??
  getStringId(line?.price) ??
  getStringId(line?.plan)

const hasPremiumPriceOnInvoice = (invoice) =>
  Boolean(process.env.STRIPE_PREMIUM_PRICE_ID) &&
  (invoice?.lines?.data?.some(
    (line) =>
      getInvoiceLinePriceId(line) ===
      process.env.STRIPE_PREMIUM_PRICE_ID,
  ) ??
    false)

const hasConfiguredPrice = (subscription) => {
  const configuredPriceIds = getConfiguredPriceIds()

  return (
    subscription.items?.data?.some((item) =>
      configuredPriceIds.includes(item.price?.id),
    ) ?? false
  )
}

const getSubscriptionEndDate = (subscription) => {
  const configuredItem = subscription.items?.data?.find(
    (item) =>
      getConfiguredPriceIds().includes(item.price?.id),
  )
  const endTimestamp =
    configuredItem?.current_period_end ??
    subscription.current_period_end

  return typeof endTimestamp === 'number'
    ? new Date(endTimestamp * 1000)
    : null
}

const processSubscriptionWebhookEvent = async (event) => {
  if (
    event.type !== 'checkout.session.completed' &&
    event.type !== 'customer.subscription.created' &&
    event.type !== 'customer.subscription.updated' &&
    event.type !== 'customer.subscription.trial_will_end' &&
    event.type !== 'customer.subscription.deleted' &&
    event.type !==
      'customer.subscription.pending_update_applied' &&
    event.type !==
      'customer.subscription.pending_update_expired' &&
    !isInvoiceEvent(event)
  ) {
    return
  }

  if (isInvoiceEvent(event) && !getInvoiceSubscriptionId(event.data.object)) {
    return
  }

  const { user, subscription } = await resolveWebhookUser(event)
  const claimStatus = await claimWebhookEvent(user, event.id)

  if (claimStatus === 'processed') {
    return
  }

  try {
    if (!hasConfiguredPrice(subscription)) {
      await completeWebhookEvent(user._id, event.id)
      return
    }

    const eventCreatedAt = getEventCreatedAt(event)

    if (
      event.type ===
        'customer.subscription.pending_update_applied' ||
      event.type ===
        'customer.subscription.pending_update_expired'
    ) {
      await completePendingUpdateWebhookEvent(
        user._id,
        event.id,
      )
      return
    }

    const isConfirmedPremium =
      user.plan === 'premium' &&
      user.storageLimit === PLAN_CONFIG.premium.storageLimitBytes

    const isPendingPremiumUpgrade =
      hasPendingPremiumUpdate(subscription)

    if (
      (hasPremiumPrice(subscription) ||
        isPendingPremiumUpgrade) &&
      (event.type === 'checkout.session.completed' ||
        event.type === 'customer.subscription.created' ||
        event.type === 'customer.subscription.trial_will_end' ||
        event.type ===
          'customer.subscription.pending_update_applied' ||
        event.type ===
          'customer.subscription.pending_update_expired' ||
        (event.type === 'customer.subscription.updated' &&
          !isConfirmedPremium &&
          subscription.status !== 'past_due'))
    ) {
      await completeWebhookEvent(user._id, event.id)
      return
    }

    if (isInvoiceEvent(event)) {
      const subscriptionId = getStringId(subscription.id)
      const subscriptionCustomerId = getStringId(
        subscription.customer,
      )

      if (!subscriptionId) {
        throw new Error('Subscription has no Stripe ID.')
      }

      if (
        !subscriptionCustomerId ||
        subscriptionCustomerId !== user.stripeCustomerId
      ) {
        throw new Error(
          'Stripe subscription does not belong to the user.',
        )
      }

      await completeInvoiceWebhookEvent(
        event.type,
        user._id,
        event.id,
        subscription,
        subscriptionId,
        eventCreatedAt,
        event.data.object,
      )
      return
    }

    if (event.type === 'customer.subscription.trial_will_end') {
      const subscriptionId = getStringId(subscription.id)
      const subscriptionCustomerId = getStringId(
        subscription.customer,
      )

      if (!subscriptionId) {
        throw new Error('Subscription has no Stripe ID.')
      }

      if (
        !subscriptionCustomerId ||
        subscriptionCustomerId !== user.stripeCustomerId
      ) {
        throw new Error(
          'Stripe subscription does not belong to the user.',
        )
      }

      await completeTrialWillEndWebhookEvent(
        user._id,
        event.id,
        subscription,
        subscriptionId,
        eventCreatedAt,
      )
      return
    }

    if (isTrialStartEvent(event, subscription)) {
      const subscriptionId = getStringId(subscription.id)
      const subscriptionCustomerId = getStringId(
        subscription.customer,
      )

      if (!subscriptionId) {
        throw new Error('Subscription has no Stripe ID.')
      }

      if (
        !subscriptionCustomerId ||
        subscriptionCustomerId !== user.stripeCustomerId
      ) {
        throw new Error(
          'Stripe subscription does not belong to the user.',
        )
      }

      await completeTrialStartWebhookEvent(
        user._id,
        event.id,
        subscription,
        eventCreatedAt,
      )
      return
    }

    if (
      event.type === 'customer.subscription.updated' ||
      event.type === 'customer.subscription.deleted'
    ) {
      const subscriptionId = getStringId(subscription.id)
      const subscriptionCustomerId = getStringId(
        subscription.customer,
      )

      if (!subscriptionId) {
        throw new Error('Subscription has no Stripe ID.')
      }

      if (
        !subscriptionCustomerId ||
        subscriptionCustomerId !== user.stripeCustomerId
      ) {
        throw new Error(
          'Stripe subscription does not belong to the user.',
        )
      }

      await completeSubscriptionLifecycleWebhookEvent(
        event.type,
        user._id,
        event.id,
        subscription,
        subscriptionId,
        eventCreatedAt,
      )
      return
    }

    await completeWebhookEvent(
      user._id,
      event.id,
      subscription,
      eventCreatedAt,
    )
  } catch (error) {
    try {
      await releaseWebhookEvent(user._id, event.id)
    } catch (releaseError) {
      console.error(
        'Unable to release failed webhook event:',
        releaseError,
      )
    }

    throw error
  }
}

export const handleSubscriptionWebhook = async (req, res) => {
  const signature = req.get('stripe-signature')

  if (!signature) {
    return res.status(400).json({
      success: false,
      message: 'Missing Stripe signature.',
    })
  }

  let event

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET,
    )
  } catch (error) {
    console.error('Invalid Stripe webhook signature:', error.message)

    return res.status(400).json({
      success: false,
      message: 'Invalid Stripe signature.',
    })
  }

  try {
    await processSubscriptionWebhookEvent(event)
  } catch (error) {
    console.error(
      `Unable to process Stripe webhook event ${event.id}:`,
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to process Stripe webhook event.',
    })
  }

  console.log(`Verified Stripe webhook event: ${event.type}`)

  return res.status(200).json({
    success: true,
    received: true,
  })
}

export const getSubscriptionDetails = async (req, res) => {
  let user

  try {
    user = await User.findById(req.auth.userId)
  } catch (error) {
    console.error('Unable to fetch subscription details:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch subscription details.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  let projectCount

  try {
    projectCount = await Project.countDocuments({
      user: req.auth.userId,
    })
  } catch (error) {
    console.error('Unable to fetch project usage:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch project usage.',
    })
  }

  const planConfig = getEffectivePlanConfig(user)
  const plan =
    planConfig.id === 'premium' &&
    user.storageLimit === PLAN_CONFIG.monthly.storageLimitBytes
      ? PLAN_CONFIG.monthly.id
      : planConfig.id
  const storageLimitBytes = planConfig.storageLimitBytes
  const storageUsedBytes = Math.max(
    0,
    Number(user.storageUsed) || 0,
  )
  const remainingStorageBytes = Math.max(
    0,
    storageLimitBytes - storageUsedBytes,
  )
  const storageUsagePercentage =
    storageLimitBytes > 0
      ? (storageUsedBytes / storageLimitBytes) * 100
      : 0

  let stripeSubscription

  if (
    user.stripeSubscriptionId &&
    user.subscriptionStatus !== 'canceled' &&
    user.subscriptionStatus !== 'incomplete_expired'
  ) {
    try {
      stripeSubscription = await retrieveSubscription(
        user.stripeSubscriptionId,
      )
    } catch (error) {
      if (
        error?.message === 'Stripe subscription is unavailable.' ||
        error?.code === 'resource_missing'
      ) {
        stripeSubscription = undefined
      } else {
        console.error(
          'Unable to fetch Stripe subscription details:',
          error,
        )

        return res.status(500).json({
          success: false,
          message: 'Unable to fetch subscription details.',
        })
      }
    }

    if (stripeSubscription) {
      const customerId = getStringId(stripeSubscription.customer)

      if (
        !customerId ||
        customerId !== user.stripeCustomerId ||
        !hasConfiguredPrice(stripeSubscription)
      ) {
        return res.status(409).json({
          success: false,
          message: 'The Stripe subscription is not valid for this user.',
        })
      }
    }
  }

  const cancellationScheduled = stripeSubscription
    ? stripeSubscription.cancel_at_period_end === true
    : user.cancelAtPeriodEnd === true
  const subscriptionEndDate = stripeSubscription
    ? getSubscriptionEndDate(stripeSubscription)
    : user.subscriptionEndDate ?? null

  return res.status(200).json({
    success: true,
    data: {
      plan,
      subscriptionStatus: user.subscriptionStatus,
      hasStripeCustomer: Boolean(user.stripeCustomerId),
      monthlyPrice: {
        amount: planConfig.price,
        currency: planConfig.currency,
      },
      storageLimit: {
        bytes: storageLimitBytes,
        mb: storageLimitBytes / (1024 * 1024),
        gb: storageLimitBytes / (1024 * 1024 * 1024),
      },
      storageUsed: {
        bytes: storageUsedBytes,
        mb: storageUsedBytes / (1024 * 1024),
        gb: storageUsedBytes / (1024 * 1024 * 1024),
      },
      remainingStorage: {
        bytes: remainingStorageBytes,
        mb: remainingStorageBytes / (1024 * 1024),
        gb: remainingStorageBytes / (1024 * 1024 * 1024),
      },
      storageUsagePercentage,
      projectUsage: {
        current: projectCount,
        maximum: planConfig.projectLimit,
      },
      cancellationScheduled,
      subscriptionEndDate,
    },
  })
}

export const createCustomerPortalSession = async (req, res) => {
  let user

  try {
    user = await User.findById(req.auth.userId)
  } catch (error) {
    console.error(
      'Unable to fetch user for Customer Portal:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to open payment method settings.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  if (!user.stripeCustomerId) {
    return res.status(409).json({
      success: false,
      message: 'No Stripe customer is associated with this account.',
    })
  }

  const frontendUrl = process.env.FRONTEND_URL

  if (!frontendUrl) {
    console.error(
      'FRONTEND_URL is not configured for the Stripe Customer Portal.',
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to open payment method settings.',
    })
  }

  let returnUrl

  try {
    const frontendOrigin = new URL(frontendUrl)
    if (
      frontendOrigin.protocol !== 'http:' &&
      frontendOrigin.protocol !== 'https:'
    ) {
      throw new Error('FRONTEND_URL must use HTTP or HTTPS.')
    }

    returnUrl = new URL('/subscription', frontendOrigin).toString()
  } catch (error) {
    console.error(
      'FRONTEND_URL is invalid for the Stripe Customer Portal:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to open payment method settings.',
    })
  }

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: returnUrl,
    })

    if (typeof session.url !== 'string' || session.url === '') {
      throw new Error('Stripe Customer Portal URL was not returned.')
    }

    return res.status(200).json({
      success: true,
      data: {
        url: session.url,
      },
    })
  } catch (error) {
    console.error(
      'Unable to create Stripe Customer Portal session:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to open payment method settings.',
    })
  }
}

export const cancelSubscription = async (req, res) => {
  let user

  try {
    user = await User.findById(req.auth.userId)
  } catch (error) {
    console.error('Unable to fetch user for cancellation:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch subscription.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  if (!user.stripeSubscriptionId) {
    return res.status(409).json({
      success: false,
      message: 'No active Stripe subscription was found.',
    })
  }

  let subscription

  try {
    subscription = await retrieveSubscription(
      user.stripeSubscriptionId,
    )
  } catch (error) {
    console.error('Unable to retrieve Stripe subscription:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to retrieve Stripe subscription.',
    })
  }

  const customerId = getStringId(subscription.customer)

  if (
    !customerId ||
    customerId !== user.stripeCustomerId ||
    !hasConfiguredPrice(subscription)
  ) {
    return res.status(409).json({
      success: false,
      message: 'The Stripe subscription is not valid for this user.',
    })
  }

  if (
    subscription.status !== 'active' &&
    subscription.status !== 'trialing'
  ) {
    return res.status(409).json({
      success: false,
      message: 'The Stripe subscription is not active.',
    })
  }

  if (subscription.cancel_at_period_end) {
    return res.status(409).json({
      success: false,
      message: 'Subscription cancellation is already scheduled.',
    })
  }

  let updatedSubscription

  try {
    updatedSubscription = await stripe.subscriptions.update(
      user.stripeSubscriptionId,
      {
        cancel_at_period_end: true,
      },
    )
  } catch (error) {
    console.error('Unable to cancel Stripe subscription:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to schedule subscription cancellation.',
    })
  }

  const subscriptionEndDate = getSubscriptionEndDate(
    updatedSubscription,
  )

  const cancelUpdate = {
    cancelAtPeriodEnd: true,
  }

  if (subscriptionEndDate) {
    cancelUpdate.subscriptionEndDate = subscriptionEndDate
  }

  try {
    await User.updateOne(
      {
        _id: req.auth.userId,
        stripeSubscriptionId: user.stripeSubscriptionId,
      },
      {
        $set: cancelUpdate,
      },
    )
  } catch (error) {
    console.error(
      'Unable to persist subscription cancellation state:',
      error,
    )
  }

  return res.status(200).json({
    success: true,
    message:
      'Subscription cancellation scheduled. Premium access remains active until the current billing period ends.',
    data: {
      cancellationScheduled: true,
      subscriptionEndDate,
    },
  })
}

export const getUpgradePreview = async (req, res) => {
  let user

  try {
    user = await User.findById(req.auth.userId)
  } catch (error) {
    console.error(
      'Unable to fetch user for upgrade preview:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch user.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  const isLegacyMonthlyPlan =
    user.plan === 'premium' &&
    user.storageLimit === PLAN_CONFIG.monthly.storageLimitBytes
  const isMonthlyPlan =
    user.plan === 'monthly' || isLegacyMonthlyPlan

  if (
    !isMonthlyPlan ||
    user.subscriptionStatus !== 'active' ||
    !user.stripeSubscriptionId
  ) {
    return res.status(409).json({
      success: false,
      message:
        'Only users with an active Monthly subscription can preview an upgrade.',
    })
  }

  let subscription

  try {
    subscription = await retrieveSubscription(
      user.stripeSubscriptionId,
    )
  } catch (error) {
    console.error(
      'Unable to retrieve Stripe subscription for upgrade preview:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to retrieve Stripe subscription.',
    })
  }

  const customerId = getStringId(subscription.customer)

  if (
    subscription.status !== 'active' ||
    !customerId ||
    customerId !== user.stripeCustomerId
  ) {
    return res.status(409).json({
      success: false,
      message:
        'The existing Stripe subscription is not an active Monthly subscription.',
    })
  }

  const monthlyPriceIds = [
    process.env.STRIPE_MONTHLY_PRICE_ID,
    process.env.STRIPE_PRICE_ID,
  ].filter(
    (priceId) =>
      Boolean(priceId) &&
      priceId !== process.env.STRIPE_PREMIUM_PRICE_ID,
  )

  const monthlyItem = subscription.items?.data?.find((item) =>
    monthlyPriceIds.includes(item.price?.id),
  )

  if (!monthlyItem?.id) {
    return res.status(409).json({
      success: false,
      message:
        'The existing Stripe subscription does not contain the Monthly price.',
    })
  }

  if (hasPendingPremiumUpdate(subscription)) {
    return res.status(409).json({
      success: false,
      message: 'A Premium upgrade is already pending payment.',
      data: {
        upgradePending: true,
      },
    })
  }

  let previewInvoice

  try {
    previewInvoice = await stripe.invoices.createPreview({
      customer: user.stripeCustomerId,
      subscription: user.stripeSubscriptionId,
      subscription_details: {
        items: [
          {
            id: monthlyItem.id,
            price: process.env.STRIPE_PREMIUM_PRICE_ID,
          },
        ],
        proration_behavior: 'always_invoice',
      },
    })
  } catch (error) {
    console.error(
      'Unable to preview Stripe subscription upgrade:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to calculate upgrade preview.',
    })
  }

  const amountDueCents =
    typeof previewInvoice?.amount_due === 'number' &&
    Number.isFinite(previewInvoice.amount_due)
      ? previewInvoice.amount_due
      : 0
  const currency =
    typeof previewInvoice?.currency === 'string'
      ? previewInvoice.currency.toUpperCase()
      : 'USD'
  const periodStartTimestamp =
    monthlyItem.current_period_start ??
    subscription.current_period_start
  const billingPeriodStart =
    typeof periodStartTimestamp === 'number'
      ? new Date(periodStartTimestamp * 1000)
      : null
  const billingPeriodEnd = getSubscriptionEndDate(subscription)

  return res.status(200).json({
    success: true,
    data: {
      amountDueCents,
      amountDue: amountDueCents / 100,
      currency,
      billingPeriodStart,
      billingPeriodEnd,
      targetPlan: 'premium',
    },
  })
}

export const upgradeSubscription = async (req, res) => {
  let user

  try {
    user = await User.findById(req.auth.userId)
  } catch (error) {
    console.error(
      'Unable to fetch user for subscription upgrade:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch user.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  const isLegacyMonthlyPlan =
    user.plan === 'premium' &&
    user.storageLimit === PLAN_CONFIG.monthly.storageLimitBytes
  const isMonthlyPlan =
    user.plan === 'monthly' || isLegacyMonthlyPlan

  if (
    !isMonthlyPlan ||
    user.subscriptionStatus !== 'active' ||
    !user.stripeSubscriptionId
  ) {
    return res.status(409).json({
      success: false,
      message:
        'Only users with an active Monthly subscription can upgrade.',
    })
  }

  let subscription

  try {
    subscription = await retrieveSubscription(
      user.stripeSubscriptionId,
    )
  } catch (error) {
    console.error(
      'Unable to retrieve Stripe subscription for upgrade:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to retrieve Stripe subscription.',
    })
  }

  const customerId = getStringId(subscription.customer)

  if (
    subscription.status !== 'active' ||
    !customerId ||
    customerId !== user.stripeCustomerId
  ) {
    return res.status(409).json({
      success: false,
      message:
        'The existing Stripe subscription is not an active Monthly subscription.',
    })
  }

  const monthlyPriceIds = [
    process.env.STRIPE_MONTHLY_PRICE_ID,
    process.env.STRIPE_PRICE_ID,
  ].filter(
    (priceId) =>
      Boolean(priceId) &&
      priceId !== process.env.STRIPE_PREMIUM_PRICE_ID,
  )

  const monthlyItem = subscription.items?.data?.find((item) =>
    monthlyPriceIds.includes(item.price?.id),
  )

  if (!monthlyItem?.id) {
    return res.status(409).json({
      success: false,
      message:
        'The existing Stripe subscription does not contain the Monthly price.',
    })
  }

  if (hasPendingPremiumUpdate(subscription)) {
    return res.status(409).json({
      success: false,
      message:
        'A Premium upgrade is already pending payment.',
      data: {
        upgradePending: true,
      },
    })
  }

  let updatedSubscription

  try {
    updatedSubscription = await stripe.subscriptions.update(
      user.stripeSubscriptionId,
      {
        items: [
          {
            id: monthlyItem.id,
            price: process.env.STRIPE_PREMIUM_PRICE_ID,
          },
        ],
        payment_behavior: 'pending_if_incomplete',
        proration_behavior: 'always_invoice',
      },
    )
  } catch (error) {
    console.error(
      'Unable to upgrade Stripe subscription:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to upgrade subscription.',
    })
  }

  return res.status(200).json({
    success: true,
    message:
      'Premium upgrade submitted. Payment confirmation is pending.',
    data: {
      upgradePending: true,
      subscriptionId: updatedSubscription.id,
      targetPlan: 'premium',
    },
  })
}

export const createEmbeddedSubscription = async (req, res) => {
  const body = req.body ?? {}

  if (typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: 'Request body must be a JSON object.',
    })
  }

  const targetPlan = body.targetPlan ?? 'monthly'

  if (targetPlan !== 'monthly' && targetPlan !== 'premium') {
    return res.status(400).json({
      success: false,
      message: 'targetPlan must be either monthly or premium.',
    })
  }

  let user

  try {
    user = await User.findById(req.auth.userId)
  } catch (error) {
    console.error(
      'Unable to fetch user for embedded subscription:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch user.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  if (
    user.subscriptionStatus === 'active' ||
    user.subscriptionStatus === 'trialing'
  ) {
    return res.status(409).json({
      success: false,
      message:
        'An active or trialing subscription already exists. An upgrade flow is required.',
      data: {
        upgradeRequired: true,
      },
    })
  }

  const priceId =
    targetPlan === 'monthly'
      ? process.env.STRIPE_MONTHLY_PRICE_ID
      : process.env.STRIPE_PREMIUM_PRICE_ID

  if (!priceId) {
    console.error(
      `Stripe price is not configured for the ${targetPlan} plan.`,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to start subscription payment.',
    })
  }

  let customerId = user.stripeCustomerId

  try {
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: user.email,
        name: user.name,
        metadata: {
          userId: req.auth.userId,
        },
      })
      customerId = customer.id

      const customerUpdate = await User.updateOne(
        { _id: req.auth.userId },
        { $set: { stripeCustomerId: customerId } },
      )

      if (customerUpdate.matchedCount !== 1) {
        throw new Error('Unable to save Stripe customer.')
      }
    } else {
      await stripe.customers.update(customerId, {
        metadata: {
          userId: req.auth.userId,
        },
      })
    }
  } catch (error) {
    console.error(
      'Unable to prepare Stripe customer for embedded subscription:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to prepare Stripe customer.',
    })
  }

  let subscription

  try {
    const subscriptionParams = {
      customer: customerId,
      items: [{ price: priceId }],
      payment_behavior: 'default_incomplete',
      payment_settings: {
        save_default_payment_method: 'on_subscription',
      },
      metadata: {
        userId: req.auth.userId,
      },
      expand:
        targetPlan === 'monthly'
          ? ['pending_setup_intent']
          : ['latest_invoice.confirmation_secret'],
    }

    if (targetPlan === 'monthly') {
      subscriptionParams.trial_period_days = 3
    }

    subscription = await stripe.subscriptions.create(
      subscriptionParams,
    )
  } catch (error) {
    console.error(
      'Unable to create Stripe embedded subscription:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to start subscription payment.',
    })
  }

  try {
    const subscriptionUpdate = await User.updateOne(
      {
        _id: req.auth.userId,
        stripeCustomerId: customerId,
      },
      {
        $set: {
          stripeSubscriptionId: subscription.id,
        },
      },
    )

    if (subscriptionUpdate.matchedCount !== 1) {
      throw new Error('Unable to save Stripe subscription.')
    }
  } catch (error) {
    console.error(
      'Unable to save Stripe subscription for embedded payment:',
      error,
    )

    return res.status(500).json({
      success: false,
      message: 'Unable to start subscription payment.',
    })
  }

  const latestInvoice =
    typeof subscription.latest_invoice === 'object' &&
    subscription.latest_invoice !== null
      ? subscription.latest_invoice
      : null
  const clientSecret =
    targetPlan === 'monthly'
      ? subscription.pending_setup_intent?.client_secret
      : latestInvoice?.confirmation_secret?.client_secret ??
        latestInvoice?.payment_intent?.client_secret

  if (typeof clientSecret !== 'string' || clientSecret === '') {
    console.error(
      `Stripe did not return a client secret for ${targetPlan} embedded subscription ${subscription.id}.`,
    )

    return res.status(502).json({
      success: false,
      message: 'Unable to prepare subscription payment confirmation.',
    })
  }

  return res.status(200).json({
    success: true,
    data: {
      clientSecret,
      intentType: targetPlan === 'monthly' ? 'setup' : 'payment',
      subscriptionId: subscription.id,
      plan: targetPlan,
      subscriptionStatus: subscription.status,
    },
  })
}

export const createSubscriptionCheckout = async (req, res) => {
  const body = req.body ?? {}

  if (typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({
      success: false,
      message: 'Request body must be a JSON object.',
    })
  }

  const targetPlan = body.targetPlan ?? 'monthly'

  if (targetPlan !== 'monthly' && targetPlan !== 'premium') {
    return res.status(400).json({
      success: false,
      message: 'targetPlan must be either monthly or premium.',
    })
  }

  let user

  try {
    user = await User.findById(req.auth.userId)
  } catch (error) {
    console.error('Unable to fetch user for subscription checkout:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to fetch user.',
    })
  }

  if (!user) {
    return res.status(404).json({
      success: false,
      message: 'User not found.',
    })
  }

  if (
    user.subscriptionStatus === 'active' ||
    user.subscriptionStatus === 'trialing'
  ) {
    return res.status(409).json({
      success: false,
      message:
        'An active or trialing subscription already exists. An upgrade flow is required.',
      data: {
        upgradeRequired: true,
      },
    })
  }

  let customerId = user.stripeCustomerId

  if (!customerId) {
    try {
      const customer = await stripe.customers.create({
        email: user.email,
        name: user.name,
        metadata: {
          userId: req.auth.userId,
        },
      })

      customerId = customer.id

      const customerUpdate = await User.updateOne(
        { _id: req.auth.userId },
        { $set: { stripeCustomerId: customerId } },
      )

      if (customerUpdate.matchedCount !== 1) {
        return res.status(500).json({
          success: false,
          message: 'Unable to save Stripe customer.',
        })
      }
    } catch (error) {
      console.error('Unable to create Stripe customer:', error)

      return res.status(500).json({
        success: false,
        message: 'Unable to create Stripe customer.',
      })
    }
  } else {
    try {
      await stripe.customers.update(customerId, {
        metadata: {
          userId: req.auth.userId,
        },
      })
    } catch (error) {
      console.error('Unable to update Stripe customer metadata:', error)

      return res.status(500).json({
        success: false,
        message: 'Unable to update Stripe customer.',
      })
    }
  }

  try {
    const frontendUrl = process.env.FRONTEND_URL.replace(/\/$/, '')
    const subscriptionData = {
      metadata: {
        userId: req.auth.userId,
      },
    }

    if (targetPlan === 'monthly') {
      subscriptionData.trial_period_days = 3
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      client_reference_id: req.auth.userId,
      payment_method_collection: 'always',
      metadata: {
        userId: req.auth.userId,
      },
      line_items: [
        {
          price:
            targetPlan === 'monthly'
              ? process.env.STRIPE_MONTHLY_PRICE_ID
              : process.env.STRIPE_PREMIUM_PRICE_ID,
          quantity: 1,
        },
      ],
      subscription_data: subscriptionData,
      success_url: `${frontendUrl}/subscription/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${frontendUrl}/subscription/cancel`,
    })

    return res.status(200).json({
      success: true,
      data: {
        url: session.url,
      },
    })
  } catch (error) {
    console.error('Unable to create Stripe checkout session:', error)

    return res.status(500).json({
      success: false,
      message: 'Unable to create subscription checkout.',
    })
  }
}
