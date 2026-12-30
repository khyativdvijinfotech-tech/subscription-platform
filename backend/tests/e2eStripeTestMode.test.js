import test from 'node:test'
import assert from 'node:assert/strict'
import 'dotenv/config'
import http from 'node:http'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { connectTestDB } from '../config/db.js'
import app from '../app.js'
import User from '../models/User.js'
import Notification from '../models/Notification.js'
import Project from '../models/Project.js'
import File from '../models/File.js'
import { PLAN_CONFIG } from '../config/plans.js'
import { stripe } from '../controllers/subscriptionController.js'

const createdUserIds = []
const createdStripeCustomerIds = new Set()
const createdStripeSubscriptionIds = new Set()
let server
let baseUrl

const trackCustomerId = (customerId) => {
  if (typeof customerId === 'string' && customerId) {
    createdStripeCustomerIds.add(customerId)
  }
}

const trackSubscriptionId = (subscriptionId) => {
  if (typeof subscriptionId === 'string' && subscriptionId) {
    createdStripeSubscriptionIds.add(subscriptionId)
  }
}

const signToken = (userId) =>
  jwt.sign({ sub: userId.toString(), role: 'user' }, process.env.JWT_SECRET, {
    expiresIn: '15m',
  })

const createTempUser = async (suffix) => {
  const unique = `${Date.now()}_${suffix}_${Math.random().toString(36).slice(2, 7)}`
  const user = await User.create({
    name: `E2E Test ${suffix}`,
    email: `e2e_${unique}@example.com`,
    password: 'Password123!',
    role: 'user',
    plan: 'free',
    storageLimit: PLAN_CONFIG.free.storageLimitBytes,
  })
  createdUserIds.push(user._id)
  return user
}

const attachTestPaymentMethod = async (customerId, pmToken) => {
  const pm = await stripe.paymentMethods.attach(pmToken, {
    customer: customerId,
  })
  await stripe.customers.update(customerId, {
    invoice_settings: {
      default_payment_method: pm.id,
    },
  })
  return pm.id
}

const getReturnUrl = () =>
  `${(process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '')}/subscription/success`

const confirmSetupIntentWithCard = async (setupIntentId, paymentMethod) => {
  const intent = await stripe.setupIntents.retrieve(setupIntentId)
  const params = { payment_method: paymentMethod }
  if (intent.automatic_payment_methods?.enabled) {
    params.return_url = getReturnUrl()
  }
  return stripe.setupIntents.confirm(setupIntentId, params)
}

const confirmPaymentIntentWithCard = async (paymentIntentId, paymentMethod) => {
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId)
  const params = { payment_method: paymentMethod }
  if (intent.automatic_payment_methods?.enabled) {
    params.return_url = getReturnUrl()
  }
  return stripe.paymentIntents.confirm(paymentIntentId, params)
}

const extractIntentIdFromSecret = (clientSecret, expectedPrefix) => {
  assert.equal(typeof clientSecret, 'string')
  assert.ok(clientSecret.startsWith(expectedPrefix))
  const separatorIndex = clientSecret.indexOf('_secret_')
  assert.ok(separatorIndex > expectedPrefix.length)
  return clientSecret.slice(0, separatorIndex)
}

const apiRequest = async (method, path, token, body) => {
  const headers = {}
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const json = await response.json()
  return { status: response.status, body: json }
}

const sendSignedWebhook = async (event) => {
  const payload = JSON.stringify(event)
  const signature = stripe.webhooks.generateTestHeaderString({
    payload,
    secret: process.env.STRIPE_WEBHOOK_SECRET,
  })
  const response = await fetch(`${baseUrl}/api/subscriptions/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'stripe-signature': signature,
    },
    body: payload,
  })
  const json = await response.json()
  return { status: response.status, body: json }
}

test.before(async () => {
  await connectTestDB()
  assert.ok(
    process.env.STRIPE_SECRET_KEY?.startsWith('sk_test_'),
    'Must use Stripe Test Mode key',
  )
  assert.ok(
    process.env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_'),
    'Must configure Stripe test webhook secret',
  )
  assert.ok(process.env.JWT_SECRET, 'Must configure JWT_SECRET')
  assert.ok(
    process.env.STRIPE_MONTHLY_PRICE_ID,
    'Must configure STRIPE_MONTHLY_PRICE_ID',
  )
  assert.ok(
    process.env.STRIPE_PREMIUM_PRICE_ID,
    'Must configure STRIPE_PREMIUM_PRICE_ID',
  )

  server = http.createServer(app)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  baseUrl = `http://127.0.0.1:${port}`
})

test.after(async () => {
  for (const subscriptionId of createdStripeSubscriptionIds) {
    try {
      await stripe.subscriptions.cancel(subscriptionId)
    } catch {
      // Ignore cleanup errors for already canceled/deleted test subscriptions
    }
  }
  for (const customerId of createdStripeCustomerIds) {
    try {
      await stripe.customers.del(customerId)
    } catch {
      // Ignore cleanup errors for already deleted test customers
    }
  }
  if (createdUserIds.length > 0) {
    await File.deleteMany({ user: { $in: createdUserIds } })
    await Project.deleteMany({ user: { $in: createdUserIds } })
    await Notification.deleteMany({ user: { $in: createdUserIds } })
    await User.deleteMany({ _id: { $in: createdUserIds } })
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve))
  }
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect()
  }
})

test('Scenario 1 & 6a: Embedded Monthly SetupIntent with 3-day trial, webhook activation, and trial_will_end notification', async () => {
  const user = await createTempUser('embedded_monthly_trial')
  const token = signToken(user._id)

  const initialMe = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(initialMe.status, 200)
  assert.equal(initialMe.body.data.plan, 'free')
  assert.equal(initialMe.body.data.storageLimit.bytes, PLAN_CONFIG.free.storageLimitBytes)
  assert.equal(initialMe.body.data.projectUsage.maximum, 1)

  const embeddedRes = await apiRequest('POST', '/api/subscriptions/embedded', token, {
    targetPlan: 'monthly',
  })
  assert.equal(embeddedRes.status, 200)
  assert.equal(embeddedRes.body.data.intentType, 'setup')
  assert.equal(embeddedRes.body.data.plan, 'monthly')
  assert.equal(embeddedRes.body.data.subscriptionStatus, 'trialing')
  assert.match(embeddedRes.body.data.subscriptionId, /^sub_/)

  const setupIntentId = extractIntentIdFromSecret(
    embeddedRes.body.data.clientSecret,
    'seti_',
  )
  trackSubscriptionId(embeddedRes.body.data.subscriptionId)

  const updatedUser = await User.findById(user._id)
  assert.ok(updatedUser.stripeCustomerId)
  assert.equal(updatedUser.stripeSubscriptionId, embeddedRes.body.data.subscriptionId)
  trackCustomerId(updatedUser.stripeCustomerId)

  // Subscription must stay free until webhook delivery confirms activation
  const meBeforeWebhook = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meBeforeWebhook.status, 200)
  assert.equal(meBeforeWebhook.body.data.plan, 'free')
  assert.equal(meBeforeWebhook.body.data.subscriptionStatus, 'inactive')

  const subBeforeConfirm = await stripe.subscriptions.retrieve(
    embeddedRes.body.data.subscriptionId,
    { expand: ['pending_setup_intent'] },
  )
  assert.equal(subBeforeConfirm.status, 'trialing')
  assert.ok(subBeforeConfirm.trial_end)
  assert.equal(subBeforeConfirm.pending_setup_intent?.id, setupIntentId)

  const confirmedSetup = await confirmSetupIntentWithCard(
    setupIntentId,
    'pm_card_visa',
  )
  assert.equal(confirmedSetup.status, 'succeeded')

  const subAfterConfirm = await stripe.subscriptions.retrieve(
    embeddedRes.body.data.subscriptionId,
  )
  assert.equal(subAfterConfirm.status, 'trialing')

  const createdWebhook = await sendSignedWebhook({
    id: `evt_e2e_emb_trial_created_${Date.now()}`,
    type: 'customer.subscription.created',
    created: Math.floor(Date.now() / 1000),
    data: { object: subAfterConfirm },
  })
  assert.equal(createdWebhook.status, 200)

  const meAfterTrial = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meAfterTrial.status, 200)
  assert.equal(meAfterTrial.body.data.plan, 'monthly')
  assert.equal(meAfterTrial.body.data.subscriptionStatus, 'trialing')
  assert.equal(meAfterTrial.body.data.monthlyPrice.amount, 5)
  assert.equal(meAfterTrial.body.data.storageLimit.bytes, PLAN_CONFIG.monthly.storageLimitBytes)
  assert.equal(meAfterTrial.body.data.projectUsage.maximum, 5)

  // Scenario 6a: trial_will_end notification
  const trialWillEndWebhook = await sendSignedWebhook({
    id: `evt_e2e_emb_trial_will_end_${Date.now()}`,
    type: 'customer.subscription.trial_will_end',
    created: Math.floor(Date.now() / 1000) + 1,
    data: { object: subAfterConfirm },
  })
  assert.equal(trialWillEndWebhook.status, 200)

  const notifRes = await apiRequest('GET', '/api/notifications', token)
  assert.equal(notifRes.status, 200)
  assert.ok(
    notifRes.body.data.notifications.some(
      (n) => n.type === 'subscription_expiry_reminder',
    ),
  )
})

test('Scenario 2: Embedded Premium PaymentIntent and webhook-driven subscription activation', async () => {
  const user = await createTempUser('embedded_premium_pi')
  const token = signToken(user._id)

  const embeddedRes = await apiRequest('POST', '/api/subscriptions/embedded', token, {
    targetPlan: 'premium',
  })
  assert.equal(embeddedRes.status, 200)
  assert.equal(embeddedRes.body.data.intentType, 'payment')
  assert.equal(embeddedRes.body.data.plan, 'premium')
  assert.equal(embeddedRes.body.data.subscriptionStatus, 'incomplete')
  assert.match(embeddedRes.body.data.subscriptionId, /^sub_/)

  const paymentIntentId = extractIntentIdFromSecret(
    embeddedRes.body.data.clientSecret,
    'pi_',
  )
  trackSubscriptionId(embeddedRes.body.data.subscriptionId)

  const updatedUser = await User.findById(user._id)
  assert.ok(updatedUser.stripeCustomerId)
  assert.equal(updatedUser.stripeSubscriptionId, embeddedRes.body.data.subscriptionId)
  trackCustomerId(updatedUser.stripeCustomerId)

  const incompleteSub = await stripe.subscriptions.retrieve(
    embeddedRes.body.data.subscriptionId,
  )
  assert.equal(incompleteSub.status, 'incomplete')
  assert.equal(incompleteSub.trial_end, null)

  // Delivering subscription.created while incomplete must NOT activate Premium
  const createdBeforePaymentWebhook = await sendSignedWebhook({
    id: `evt_e2e_emb_prem_created_${Date.now()}`,
    type: 'customer.subscription.created',
    created: Math.floor(Date.now() / 1000),
    data: { object: incompleteSub },
  })
  assert.equal(createdBeforePaymentWebhook.status, 200)

  const meBeforePayment = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meBeforePayment.status, 200)
  assert.equal(meBeforePayment.body.data.plan, 'free')
  assert.equal(meBeforePayment.body.data.storageLimit.bytes, PLAN_CONFIG.free.storageLimitBytes)

  const confirmedPayment = await confirmPaymentIntentWithCard(
    paymentIntentId,
    'pm_card_visa',
  )
  assert.equal(confirmedPayment.status, 'succeeded')

  const activeSub = await stripe.subscriptions.retrieve(
    embeddedRes.body.data.subscriptionId,
    { expand: ['latest_invoice'] },
  )
  assert.equal(activeSub.status, 'active')
  assert.equal(activeSub.trial_end, null)
  assert.equal(activeSub.latest_invoice.status, 'paid')

  const paidWebhook = await sendSignedWebhook({
    id: `evt_e2e_emb_prem_paid_${Date.now()}`,
    type: 'invoice.paid',
    created: Math.floor(Date.now() / 1000) + 1,
    data: { object: activeSub.latest_invoice },
  })
  assert.equal(paidWebhook.status, 200)

  const meAfterActivation = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meAfterActivation.status, 200)
  assert.equal(meAfterActivation.body.data.plan, 'premium')
  assert.equal(meAfterActivation.body.data.subscriptionStatus, 'active')
  assert.equal(meAfterActivation.body.data.monthlyPrice.amount, 10)
  assert.equal(meAfterActivation.body.data.storageLimit.bytes, PLAN_CONFIG.premium.storageLimitBytes)
  assert.equal(meAfterActivation.body.data.projectUsage.maximum, 10)

  const notifRes = await apiRequest('GET', '/api/notifications', token)
  assert.equal(notifRes.status, 200)
  assert.ok(
    notifRes.body.data.notifications.some(
      (n) => n.type === 'payment_succeeded',
    ),
  )
})

test('Scenario 2b: Embedded Premium payment failure and recovery via webhooks', async () => {
  const user = await createTempUser('embedded_failure_recovery')
  const token = signToken(user._id)

  const embeddedRes = await apiRequest('POST', '/api/subscriptions/embedded', token, {
    targetPlan: 'premium',
  })
  assert.equal(embeddedRes.status, 200)
  assert.equal(embeddedRes.body.data.intentType, 'payment')

  const paymentIntentId = extractIntentIdFromSecret(
    embeddedRes.body.data.clientSecret,
    'pi_',
  )
  trackSubscriptionId(embeddedRes.body.data.subscriptionId)

  const updatedUser = await User.findById(user._id)
  trackCustomerId(updatedUser.stripeCustomerId)

  let declineError = null
  try {
    await confirmPaymentIntentWithCard(paymentIntentId, 'pm_card_chargeDeclined')
  } catch (error) {
    declineError = error
  }
  assert.ok(declineError, 'Expected card decline error on initial confirmation')
  assert.equal(declineError.code, 'card_declined')

  const failedSub = await stripe.subscriptions.retrieve(
    embeddedRes.body.data.subscriptionId,
    { expand: ['latest_invoice'] },
  )
  assert.equal(failedSub.status, 'incomplete')
  assert.notEqual(failedSub.latest_invoice.status, 'paid')

  const failedWebhook = await sendSignedWebhook({
    id: `evt_e2e_emb_fail_${Date.now()}`,
    type: 'invoice.payment_failed',
    created: Math.floor(Date.now() / 1000),
    data: { object: failedSub.latest_invoice },
  })
  assert.equal(failedWebhook.status, 200)

  const meAfterFailure = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meAfterFailure.status, 200)
  assert.equal(meAfterFailure.body.data.plan, 'free')
  assert.equal(meAfterFailure.body.data.subscriptionStatus, 'incomplete')
  assert.equal(meAfterFailure.body.data.storageLimit.bytes, PLAN_CONFIG.free.storageLimitBytes)
  assert.equal(meAfterFailure.body.data.projectUsage.maximum, 1)

  const notifAfterFailure = await apiRequest('GET', '/api/notifications', token)
  assert.equal(notifAfterFailure.status, 200)
  assert.ok(
    notifAfterFailure.body.data.notifications.some(
      (n) => n.type === 'payment_failed',
    ),
  )

  // Recover payment on the same PaymentIntent with a valid card
  const recoveredPayment = await confirmPaymentIntentWithCard(
    paymentIntentId,
    'pm_card_visa',
  )
  assert.equal(recoveredPayment.status, 'succeeded')

  const recoveredSub = await stripe.subscriptions.retrieve(
    embeddedRes.body.data.subscriptionId,
    { expand: ['latest_invoice'] },
  )
  assert.equal(recoveredSub.status, 'active')
  assert.equal(recoveredSub.latest_invoice.status, 'paid')

  const recoveredWebhook = await sendSignedWebhook({
    id: `evt_e2e_emb_recover_${Date.now()}`,
    type: 'invoice.paid',
    created: Math.floor(Date.now() / 1000) + 1,
    data: { object: recoveredSub.latest_invoice },
  })
  assert.equal(recoveredWebhook.status, 200)

  const meAfterRecovery = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meAfterRecovery.status, 200)
  assert.equal(meAfterRecovery.body.data.plan, 'premium')
  assert.equal(meAfterRecovery.body.data.subscriptionStatus, 'active')
  assert.equal(meAfterRecovery.body.data.monthlyPrice.amount, 10)
  assert.equal(meAfterRecovery.body.data.storageLimit.bytes, PLAN_CONFIG.premium.storageLimitBytes)
  assert.equal(meAfterRecovery.body.data.projectUsage.maximum, 10)

  const notifAfterRecovery = await apiRequest('GET', '/api/notifications', token)
  assert.equal(notifAfterRecovery.status, 200)
  const recoveryTypes = notifAfterRecovery.body.data.notifications.map((n) => n.type)
  assert.ok(recoveryTypes.includes('payment_failed'))
  assert.ok(recoveryTypes.includes('payment_recovered'))
  assert.ok(recoveryTypes.includes('payment_succeeded'))
})

test('Scenario 3, 5 & 6b/6c: Monthly -> Premium preview & upgrade, payment_succeeded, cancel & expiry', async () => {
  const user = await createTempUser('monthly_to_premium')
  const token = signToken(user._id)

  const customer = await stripe.customers.create({
    email: user.email,
    name: user.name,
    metadata: { userId: user._id.toString() },
  })
  trackCustomerId(customer.id)
  await User.updateOne({ _id: user._id }, { $set: { stripeCustomerId: customer.id } })
  await attachTestPaymentMethod(customer.id, 'pm_card_visa')

  const sub = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price: process.env.STRIPE_MONTHLY_PRICE_ID }],
    metadata: { userId: user._id.toString() },
    expand: ['latest_invoice'],
  })
  trackSubscriptionId(sub.id)
  const originalPeriodEnd = sub.items.data[0].current_period_end

  await sendSignedWebhook({
    id: `evt_e2e_m2p_init_${Date.now()}`,
    type: 'invoice.paid',
    created: Math.floor(Date.now() / 1000),
    data: { object: sub.latest_invoice },
  })

  // Preview proration
  const previewRes = await apiRequest('GET', '/api/subscriptions/upgrade-preview', token)
  assert.equal(previewRes.status, 200)
  assert.ok(previewRes.body.data.amountDueCents > 0)
  assert.equal(previewRes.body.data.currency, 'USD')
  assert.ok(previewRes.body.data.billingPeriodEnd)

  // Confirm upgrade
  const upgradeRes = await apiRequest('POST', '/api/subscriptions/upgrade', token, {})
  assert.equal(upgradeRes.status, 200)
  assert.equal(upgradeRes.body.data.upgradePending, true)

  const upgradedSub = await stripe.subscriptions.retrieve(sub.id, {
    expand: ['latest_invoice'],
  })
  assert.equal(upgradedSub.items.data[0].price.id, process.env.STRIPE_PREMIUM_PRICE_ID)
  assert.equal(upgradedSub.items.data[0].current_period_end, originalPeriodEnd)

  // Deliver invoice.paid webhook for upgrade
  const upgradePaidWebhook = await sendSignedWebhook({
    id: `evt_e2e_m2p_paid_${Date.now()}`,
    type: 'invoice.paid',
    created: Math.floor(Date.now() / 1000) + 1,
    data: { object: upgradedSub.latest_invoice },
  })
  assert.equal(upgradePaidWebhook.status, 200)

  const meUpgraded = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meUpgraded.status, 200)
  assert.equal(meUpgraded.body.data.plan, 'premium')
  assert.equal(meUpgraded.body.data.monthlyPrice.amount, 10)
  assert.equal(meUpgraded.body.data.storageLimit.bytes, PLAN_CONFIG.premium.storageLimitBytes)
  assert.equal(meUpgraded.body.data.projectUsage.maximum, 10)

  // Scenario 5: Cancel & expiry
  const cancelRes = await apiRequest('POST', '/api/subscriptions/cancel', token, {})
  assert.equal(cancelRes.status, 200)
  assert.equal(cancelRes.body.data.cancellationScheduled, true)

  const canceledSub = await stripe.subscriptions.cancel(sub.id)
  const deletedWebhook = await sendSignedWebhook({
    id: `evt_e2e_deleted_${Date.now()}`,
    type: 'customer.subscription.deleted',
    created: Math.floor(Date.now() / 1000) + 2,
    data: { object: canceledSub },
  })
  assert.equal(deletedWebhook.status, 200)

  const meAfterExpiry = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meAfterExpiry.status, 200)
  assert.equal(meAfterExpiry.body.data.plan, 'free')
  assert.equal(meAfterExpiry.body.data.subscriptionStatus, 'canceled')
  assert.equal(meAfterExpiry.body.data.storageLimit.bytes, PLAN_CONFIG.free.storageLimitBytes)
  assert.equal(meAfterExpiry.body.data.projectUsage.maximum, 1)

  // Scenario 6b & 6c: payment_succeeded and subscription_expired notifications
  const notifRes = await apiRequest('GET', '/api/notifications', token)
  assert.equal(notifRes.status, 200)
  const types = notifRes.body.data.notifications.map((n) => n.type)
  assert.ok(types.includes('payment_succeeded'))
  assert.ok(types.includes('subscription_expired'))
})

test('Scenario 4: Failed upgrade payment preserves Monthly access and handles pending_update', async () => {
  const user = await createTempUser('failed_upgrade')
  const token = signToken(user._id)

  const customer = await stripe.customers.create({
    email: user.email,
    name: user.name,
    metadata: { userId: user._id.toString() },
  })
  trackCustomerId(customer.id)
  await User.updateOne({ _id: user._id }, { $set: { stripeCustomerId: customer.id } })
  await attachTestPaymentMethod(customer.id, 'pm_card_visa')

  const sub = await stripe.subscriptions.create({
    customer: customer.id,
    items: [{ price: process.env.STRIPE_MONTHLY_PRICE_ID }],
    metadata: { userId: user._id.toString() },
    expand: ['latest_invoice'],
  })
  trackSubscriptionId(sub.id)

  await sendSignedWebhook({
    id: `evt_e2e_fail_init_${Date.now()}`,
    type: 'invoice.paid',
    created: Math.floor(Date.now() / 1000),
    data: { object: sub.latest_invoice },
  })

  // Switch default payment method to one that requires authentication / fails charge on invoice
  await attachTestPaymentMethod(customer.id, 'pm_card_authenticationRequired')

  const upgradeRes = await apiRequest('POST', '/api/subscriptions/upgrade', token, {})
  assert.equal(upgradeRes.status, 200)
  assert.equal(upgradeRes.body.data.upgradePending, true)

  const pendingSub = await stripe.subscriptions.retrieve(sub.id, {
    expand: ['latest_invoice'],
  })
  assert.equal(pendingSub.status, 'active')
  assert.ok(pendingSub.pending_update)

  const failedWebhook = await sendSignedWebhook({
    id: `evt_e2e_inv_failed_${Date.now()}`,
    type: 'invoice.payment_failed',
    created: Math.floor(Date.now() / 1000) + 1,
    data: { object: pendingSub.latest_invoice },
  })
  assert.equal(failedWebhook.status, 200)

  const expiredPendingWebhook = await sendSignedWebhook({
    id: `evt_e2e_pending_exp_${Date.now()}`,
    type: 'customer.subscription.pending_update_expired',
    created: Math.floor(Date.now() / 1000) + 2,
    data: { object: pendingSub },
  })
  assert.equal(expiredPendingWebhook.status, 200)

  const meAfterFailure = await apiRequest('GET', '/api/subscriptions/me', token)
  assert.equal(meAfterFailure.status, 200)
  assert.equal(meAfterFailure.body.data.plan, 'monthly')
  assert.equal(meAfterFailure.body.data.subscriptionStatus, 'active')
  assert.equal(meAfterFailure.body.data.storageLimit.bytes, PLAN_CONFIG.monthly.storageLimitBytes)
  assert.equal(meAfterFailure.body.data.projectUsage.maximum, 5)
})
