import { useCallback, useEffect, useRef, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import { Link, Navigate, useLocation } from 'react-router-dom'
import EmbeddedPaymentForm from '../components/EmbeddedPaymentForm'
import NotificationsPanel from '../components/NotificationsPanel'
import apiClient from '../services/api'
import { initializeAuth } from '../redux/authSlice'

const MAX_SUCCESS_POLL_ATTEMPTS = 5
const SUCCESS_POLL_INTERVAL_MS = 2000

const PLAN_CARDS = [
  {
    id: 'free',
    name: 'Free',
    priceLabel: '$0',
    storageLabel: '100 MB',
    projectsLabel: '1 project',
    trialLabel: 'No trial needed',
    description: 'Free includes 100 MB storage and 1 project.',
  },
  {
    id: 'monthly',
    name: 'Monthly',
    priceLabel: '$5/month',
    storageLabel: '1 GB',
    projectsLabel: '5 projects',
    trialLabel: '3-day free trial',
    description: 'Monthly includes 1 GB storage and up to 5 projects.',
  },
  {
    id: 'premium',
    name: 'Premium',
    priceLabel: '$10/month',
    storageLabel: '5 GB',
    projectsLabel: '10 projects',
    trialLabel: 'No free trial',
    description: 'Premium includes 5 GB storage and up to 10 projects.',
  },
]

const isConfirmedSubscription = (data) =>
  (data?.plan === 'monthly' || data?.plan === 'premium') &&
  (data?.subscriptionStatus === 'trialing' ||
    data?.subscriptionStatus === 'active')

const isConfirmedPlan = (data, targetPlan) =>
  data?.plan === targetPlan &&
  (targetPlan === 'monthly'
    ? data?.subscriptionStatus === 'trialing' ||
      data?.subscriptionStatus === 'active'
    : data?.subscriptionStatus === 'active')

const formatStorage = (bytes) => {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const formatDate = (date) =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(date))

const formatCurrency = (amount, currency = 'USD') =>
  new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
  }).format(amount)

function Subscription() {
  const dispatch = useDispatch()
  const location = useLocation()
  const {
    accessToken,
    user,
    isInitialized,
    initializationError,
  } = useSelector((state) => state.auth)
  const [subscription, setSubscription] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [isStartingEmbeddedPayment, setIsStartingEmbeddedPayment] =
    useState(false)
  const [startingTargetPlan, setStartingTargetPlan] = useState(null)
  const [embeddedPayment, setEmbeddedPayment] = useState(null)
  const [isEmbeddedPaymentVisible, setIsEmbeddedPaymentVisible] =
    useState(false)
  const [embeddedPaymentStatus, setEmbeddedPaymentStatus] =
    useState('idle')
  const [embeddedPaymentPlan, setEmbeddedPaymentPlan] = useState(null)
  const [isOpeningPortal, setIsOpeningPortal] = useState(false)
  const [isLoadingPreview, setIsLoadingPreview] = useState(false)
  const [upgradePreview, setUpgradePreview] = useState(null)
  const [isUpgrading, setIsUpgrading] = useState(false)
  const [isUpgradePending, setIsUpgradePending] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [isRefreshingStatus, setIsRefreshingStatus] = useState(false)
  const [checkoutConfirmation, setCheckoutConfirmation] = useState('idle')
  const checkoutRequestInProgress = useRef(false)
  const previewRequestInProgress = useRef(false)
  const upgradeRequestInProgress = useRef(false)
  const cancellationRequestInProgress = useRef(false)
  const portalRequestInProgress = useRef(false)

  const isSuccessReturn = location.pathname === '/subscription/success'
  const isCancelReturn = location.pathname === '/subscription/cancel'
  const hasSessionId = new URLSearchParams(location.search).has('session_id')

  const fetchSubscription = useCallback(async ({ silent = false } = {}) => {
    if (silent) {
      setIsRefreshingStatus(true)
    } else {
      setIsLoading(true)
    }
    setError('')

    try {
      const response = await apiClient.get('/subscriptions/me', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      })
      const nextSubscription = response.data.data
      setSubscription(nextSubscription)

      if (isSuccessReturn) {
        setCheckoutConfirmation(
          isConfirmedSubscription(nextSubscription)
            ? 'confirmed'
            : 'pending',
        )
      }
      return nextSubscription
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to load subscription details.',
      )
      return null
    } finally {
      setIsLoading(false)
      setIsRefreshingStatus(false)
    }
  }, [accessToken, isSuccessReturn])

  const handlePaymentStatusChange = useCallback(async () => {
    const nextSubscription = await fetchSubscription({ silent: true })

    if (
      embeddedPaymentStatus === 'pending' &&
      embeddedPaymentPlan &&
      isConfirmedPlan(nextSubscription, embeddedPaymentPlan)
    ) {
      setEmbeddedPaymentStatus('confirmed')
      setEmbeddedPaymentPlan(null)
      setMessage(
        `Your ${embeddedPaymentPlan} subscription is confirmed by the backend.`,
      )
    }
  }, [embeddedPaymentPlan, embeddedPaymentStatus, fetchSubscription])

  useEffect(() => {
    if (!accessToken || !user) {
      return
    }

    let isActive = true
    let retryTimer

    const loadSubscription = async (attempt = 0) => {
      if (isSuccessReturn && attempt === 0) {
        setCheckoutConfirmation('checking')
      }

      try {
        const response = await apiClient.get('/subscriptions/me', {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        })

        if (!isActive) {
          return
        }

        const nextSubscription = response.data.data
        setSubscription(nextSubscription)
        setIsLoading(false)

        if (!isSuccessReturn) {
          return
        }

        if (isConfirmedSubscription(nextSubscription)) {
          setCheckoutConfirmation('confirmed')
          return
        }

        if (attempt < MAX_SUCCESS_POLL_ATTEMPTS) {
          setCheckoutConfirmation('checking')
          retryTimer = window.setTimeout(() => {
            loadSubscription(attempt + 1)
          }, SUCCESS_POLL_INTERVAL_MS)
        } else {
          setCheckoutConfirmation('pending')
        }
      } catch (requestError) {
        if (isActive) {
          setError(
            requestError.response?.data?.message ??
              'Unable to load subscription details.',
          )
          setIsLoading(false)

          if (isSuccessReturn) {
            setCheckoutConfirmation('pending')
          }
        }
      }
    }

    loadSubscription()

    return () => {
      isActive = false
      if (retryTimer) {
        window.clearTimeout(retryTimer)
      }
    }
  }, [accessToken, isSuccessReturn, user])

  if (!isInitialized) {
    if (initializationError) {
      return (
        <main className="min-h-screen bg-slate-950 px-6 text-slate-100">
          <div className="mx-auto max-w-md py-12">
            <p role="alert" className="text-sm text-red-400">
              {initializationError}
            </p>
            <button
              type="button"
              className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium"
              onClick={() => dispatch(initializeAuth())}
            >
              Try again
            </button>
          </div>
        </main>
      )
    }

    return (
      <main className="min-h-screen bg-slate-950 text-slate-100">
        <p className="p-6 text-sm text-slate-400">
          Restoring session...
        </p>
      </main>
    )
  }

  if (!accessToken || !user) {
    return <Navigate to="/login" replace />
  }

  const handleStartEmbeddedPayment = async (targetPlan) => {
    if (
      isStartingEmbeddedPayment ||
      embeddedPayment ||
      embeddedPaymentStatus === 'checking' ||
      embeddedPaymentStatus === 'pending' ||
      checkoutRequestInProgress.current
    ) {
      return
    }

    if (!import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY) {
      setError(
        'Stripe is not configured. Set VITE_STRIPE_PUBLISHABLE_KEY and reload this page.',
      )
      return
    }

    checkoutRequestInProgress.current = true
    setIsStartingEmbeddedPayment(true)
    setStartingTargetPlan(targetPlan)
    setError('')
    setMessage('')

    try {
      const response = await apiClient.post(
        '/subscriptions/embedded',
        { targetPlan },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )
      const paymentData = response.data?.data
      const expectedIntentType =
        targetPlan === 'monthly' ? 'setup' : 'payment'

      if (
        typeof paymentData?.clientSecret !== 'string' ||
        paymentData.clientSecret === '' ||
        paymentData.intentType !== expectedIntentType
      ) {
        throw new Error(
          'Stripe payment confirmation details were not returned.',
        )
      }

      setEmbeddedPayment({
        clientSecret: paymentData.clientSecret,
        intentType: paymentData.intentType,
        plan: paymentData.plan,
        subscriptionId: paymentData.subscriptionId,
      })
      setEmbeddedPaymentPlan(targetPlan)
      setEmbeddedPaymentStatus('ready')
      setIsEmbeddedPaymentVisible(true)
    } catch (requestError) {
      const status = requestError.response?.status
      const responseData = requestError.response?.data

      if (status === 409 && responseData?.data?.upgradeRequired) {
        setError(
          responseData?.message ??
            'An active or trialing subscription already exists. Please use Upgrade to Premium instead.',
        )
        await fetchSubscription({ silent: true })
      } else {
        setError(
          responseData?.message ??
            requestError.message ??
            'Unable to start subscription payment.',
        )
      }

    } finally {
      setIsStartingEmbeddedPayment(false)
      setStartingTargetPlan(null)
      checkoutRequestInProgress.current = false
    }
  }

  const handleCancelEmbeddedPayment = () => {
    setIsEmbeddedPaymentVisible(false)
    setEmbeddedPaymentStatus('cancelled')
    setMessage(
      'The payment form was closed. This does not cancel the Stripe subscription; reopen the form to continue or refresh status.',
    )
  }

  const handleEmbeddedPaymentConfirmed = async () => {
    if (!embeddedPayment) {
      return
    }

    const targetPlan = embeddedPayment.plan
    setIsEmbeddedPaymentVisible(false)
    setEmbeddedPayment(null)
    setEmbeddedPaymentStatus('checking')
    setEmbeddedPaymentPlan(targetPlan)
    setError('')
    setMessage(
      'Payment details submitted. Waiting for the backend to confirm your subscription.',
    )

    for (
      let attempt = 0;
      attempt <= MAX_SUCCESS_POLL_ATTEMPTS;
      attempt += 1
    ) {
      const nextSubscription = await fetchSubscription({ silent: true })

      if (isConfirmedPlan(nextSubscription, targetPlan)) {
        setEmbeddedPaymentStatus('confirmed')
        setEmbeddedPaymentPlan(null)
        setMessage(
          `Your ${targetPlan} subscription is confirmed by the backend.`,
        )
        return
      }

      if (attempt < MAX_SUCCESS_POLL_ATTEMPTS) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, SUCCESS_POLL_INTERVAL_MS),
        )
      }
    }

    setEmbeddedPaymentStatus('pending')
    setMessage(
      'Payment was submitted, but subscription confirmation is still pending. Refresh status in a moment.',
    )
  }

  const handleUpdatePaymentMethod = async () => {
    if (isOpeningPortal || portalRequestInProgress.current) {
      return
    }

    portalRequestInProgress.current = true
    setIsOpeningPortal(true)
    setError('')
    setMessage('')

    try {
      const response = await apiClient.post(
        '/subscriptions/portal',
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )
      const portalUrl = response.data?.data?.url

      if (!portalUrl) {
        throw new Error('Stripe Customer Portal URL was not returned.')
      }

      window.location.assign(portalUrl)
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to open payment method settings.',
      )
    } finally {
      setIsOpeningPortal(false)
      portalRequestInProgress.current = false
    }
  }

  const handleLoadUpgradePreview = async () => {
    if (
      plan === 'premium' ||
      isLoadingPreview ||
      isUpgradePending ||
      previewRequestInProgress.current
    ) {
      return
    }

    previewRequestInProgress.current = true
    setIsLoadingPreview(true)
    setError('')
    setMessage('')

    try {
      const response = await apiClient.get(
        '/subscriptions/upgrade-preview',
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setUpgradePreview(response.data.data)
    } catch (requestError) {
      const status = requestError.response?.status
      const responseData = requestError.response?.data

      if (status === 409 && responseData?.data?.upgradePending) {
        setIsUpgradePending(true)
        setUpgradePreview(null)
        setError(
          responseData?.message ??
            'A Premium upgrade is already pending payment.',
        )
        await fetchSubscription({ silent: true })
      } else if (status === 409 && responseData?.data?.upgradeRequired) {
        setUpgradePreview(null)
        setError(
          responseData?.message ??
            'An active subscription already exists. Please refresh your subscription status.',
        )
        await fetchSubscription({ silent: true })
      } else {
        setError(
          responseData?.message ??
            'Unable to calculate upgrade preview.',
        )
      }
    } finally {
      setIsLoadingPreview(false)
      previewRequestInProgress.current = false
    }
  }

  const handleUpgradeToPremium = async () => {
    if (
      plan === 'premium' ||
      isUpgrading ||
      isUpgradePending ||
      upgradeRequestInProgress.current
    ) {
      return
    }

    upgradeRequestInProgress.current = true
    setIsUpgrading(true)
    setError('')
    setMessage('')

    try {
      const response = await apiClient.post(
        '/subscriptions/upgrade',
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setMessage(
        response.data?.message ??
          'Premium upgrade submitted. Payment confirmation is pending.',
      )
      setUpgradePreview(null)
      if (response.data?.data?.upgradePending) {
        setIsUpgradePending(true)
      }
      await fetchSubscription({ silent: true })
    } catch (requestError) {
      const status = requestError.response?.status
      const responseData = requestError.response?.data

      if (status === 409 && responseData?.data?.upgradePending) {
        setIsUpgradePending(true)
        setError(
          responseData?.message ??
            'A Premium upgrade is already pending payment.',
        )
        await fetchSubscription({ silent: true })
      } else if (status === 409 && responseData?.data?.upgradeRequired) {
        setError(
          responseData?.message ??
            'An active subscription already exists. Please refresh your subscription status.',
        )
        await fetchSubscription({ silent: true })
      } else {
        setError(
          responseData?.message ?? 'Unable to upgrade subscription.',
        )
      }
    } finally {
      setIsUpgrading(false)
      upgradeRequestInProgress.current = false
    }
  }

  const handleCancel = async () => {
    if (
      isCancelling ||
      cancellationRequestInProgress.current ||
      !window.confirm(
        'Cancel your Premium subscription? Premium access continues until the current billing period ends.',
      )
    ) {
      return
    }

    cancellationRequestInProgress.current = true
    setIsCancelling(true)
    setError('')
    setMessage('')

    try {
      const response = await apiClient.post(
        '/subscriptions/cancel',
        {},
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        },
      )

      setMessage(response.data.message)
      await fetchSubscription()
    } catch (requestError) {
      setError(
        requestError.response?.data?.message ??
          'Unable to cancel subscription.',
      )
    } finally {
      setIsCancelling(false)
      cancellationRequestInProgress.current = false
    }
  }

  const plan = subscription?.plan ?? 'free'
  const currentPlanCard =
    PLAN_CARDS.find((card) => card.id === plan) ?? PLAN_CARDS[0]
  const isPaidPlan = plan === 'monthly' || plan === 'premium'
  const isActiveMonthly =
    plan === 'monthly' &&
    subscription?.subscriptionStatus === 'active'
  const cancellationScheduled =
    subscription?.cancellationScheduled === true
  const isTrialing = subscription?.subscriptionStatus === 'trialing'

  return (
    <main className="min-h-screen bg-slate-950 px-6 text-slate-100">
      <div className="mx-auto max-w-4xl py-12">
        <div className="mb-6 flex items-center justify-between">
          <Link
            className="text-sm text-blue-400 hover:text-blue-300"
            to="/dashboard"
          >
            Back to Dashboard
          </Link>
          <span className="text-sm text-slate-500">
            {user.email}
          </span>
        </div>

        <section className="rounded-xl border border-slate-800 bg-slate-900 p-6 shadow-xl">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h1 className="text-2xl font-semibold">
              Subscription Management
            </h1>
            {!isLoading && (
              <button
                type="button"
                disabled={isRefreshingStatus}
                onClick={() => fetchSubscription({ silent: true })}
                className="w-fit rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isRefreshingStatus ? 'Refreshing...' : 'Refresh status'}
              </button>
            )}
          </div>

          {message && (
            <p role="status" className="mt-4 text-sm text-emerald-400">
              {message}
            </p>
          )}

          {isSuccessReturn && (
            <div
              role="status"
              className={`mt-4 rounded-lg border p-4 ${
                checkoutConfirmation === 'confirmed'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                  : 'border-amber-500/40 bg-amber-500/10 text-amber-200'
              }`}
            >
              <p className="text-sm font-semibold">
                {checkoutConfirmation === 'confirmed'
                  ? isTrialing
                    ? 'Your 3-day free trial is active'
                    : `Your ${currentPlanCard.name} subscription is active`
                  : checkoutConfirmation === 'checking'
                    ? 'Confirming your subscription with Stripe...'
                    : 'Subscription request received — awaiting webhook confirmation'}
              </p>
              <p className="mt-1 text-sm opacity-90">
                {checkoutConfirmation === 'confirmed'
                  ? `You now have ${currentPlanCard.name} access with ${currentPlanCard.storageLabel} storage and up to ${currentPlanCard.projectsLabel}.`
                  : checkoutConfirmation === 'checking'
                    ? 'Checking the backend until Stripe confirms your subscription status.'
                    : hasSessionId
                      ? 'Your Stripe return was received, but subscription confirmation is still pending. Click Refresh status in a moment.'
                      : 'Stripe webhook confirmation is required before subscription access is activated.'}
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                <Link
                  to="/dashboard"
                  className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
                >
                  Go to Dashboard
                </Link>
                <Link
                  to="/subscription"
                  className="rounded-md border border-slate-600 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-slate-400"
                >
                  View Subscription
                </Link>
              </div>
            </div>
          )}

          {isCancelReturn && (
            <div
              role="status"
              className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-amber-200"
            >
              <p className="text-sm font-semibold">
                Checkout canceled
              </p>
              <p className="mt-1 text-sm opacity-90">
                No payment was made and no changes were applied to your
                subscription. You can restart checkout anytime below.
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                <Link
                  to="/dashboard"
                  className="rounded-md border border-slate-600 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-slate-400"
                >
                  Back to Dashboard
                </Link>
                <Link
                  to="/subscription"
                  className="rounded-md border border-slate-600 px-3 py-1.5 text-xs font-medium text-slate-100 hover:border-slate-400"
                >
                  Return to Subscription
                </Link>
              </div>
            </div>
          )}

          {(embeddedPayment || embeddedPaymentStatus !== 'idle') && (
            <div className="mt-4 rounded-lg border border-blue-500/40 bg-blue-500/10 p-4">
              <p className="text-sm font-semibold text-blue-200">
                {embeddedPaymentStatus === 'confirmed'
                  ? 'Subscription confirmed'
                  : embeddedPaymentStatus === 'checking'
                    ? 'Confirming subscription'
                    : embeddedPaymentStatus === 'pending'
                      ? 'Subscription confirmation pending'
                      : embeddedPaymentStatus === 'cancelled'
                        ? 'Payment form closed'
                        : `Complete ${PLAN_CARDS.find(
                            (card) =>
                              card.id ===
                              (embeddedPayment?.plan ??
                                embeddedPaymentPlan),
                          )?.name ?? ''} subscription`}
              </p>
              {embeddedPayment && isEmbeddedPaymentVisible ? (
                <EmbeddedPaymentForm
                  clientSecret={embeddedPayment.clientSecret}
                  intentType={embeddedPayment.intentType}
                  plan={embeddedPayment.plan}
                  onCancel={handleCancelEmbeddedPayment}
                  onConfirmed={handleEmbeddedPaymentConfirmed}
                />
              ) : (
                <div className="mt-2">
                  <p className="text-sm text-slate-300">
                    {embeddedPaymentStatus === 'cancelled'
                      ? 'This does not cancel the Stripe subscription. Reopen the payment form to continue.'
                      : embeddedPaymentStatus === 'checking'
                        ? 'Payment details were submitted. Waiting for webhook-confirmed subscription status...'
                        : embeddedPaymentStatus === 'pending'
                          ? 'The backend has not confirmed the subscription yet. Paid access remains controlled by backend status.'
                          : 'Your subscription status is confirmed by the backend.'}
                  </p>
                  {embeddedPaymentStatus === 'cancelled' &&
                    embeddedPayment && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsEmbeddedPaymentVisible(true)
                          setEmbeddedPaymentStatus('ready')
                          setMessage('')
                        }}
                        className="mt-3 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
                      >
                        Resume payment
                      </button>
                    )}
                  {embeddedPaymentStatus === 'pending' && (
                    <button
                      type="button"
                      disabled={isRefreshingStatus}
                      onClick={handlePaymentStatusChange}
                      className="mt-3 rounded-md border border-blue-400/50 px-4 py-2 text-sm font-medium text-blue-100 hover:border-blue-300 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isRefreshingStatus
                        ? 'Refreshing status...'
                        : 'Refresh status'}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 text-sm text-red-400">
              {error}
            </p>
          )}

          {isLoading ? (
            <p role="status" className="mt-6 text-sm text-slate-400">
              Loading subscription details...
            </p>
          ) : !subscription ? (
            <p className="mt-6 text-sm text-slate-400">
              No subscription information available.
            </p>
          ) : (
            <>
              <div className="mt-6 grid gap-6 md:grid-cols-2">
                <div>
                  <p className="text-sm text-slate-400">Current plan</p>
                  <p className="mt-1 text-3xl font-semibold">
                    {currentPlanCard.name}
                  </p>
                  <p className="mt-2 text-sm text-slate-400">
                    Status:{' '}
                    {subscription.subscriptionStatus === 'past_due'
                      ? 'Past Due'
                      : subscription.subscriptionStatus}
                  </p>
                  {subscription.subscriptionStatus === 'past_due' && (
                    <div
                      role="alert"
                      className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-200"
                    >
                      <p className="font-semibold">Past Due</p>
                      <p className="mt-1">
                        Your latest payment was unsuccessful. Update your
                        payment method to restore subscription access.
                      </p>
                    </div>
                  )}
                  <p className="mt-1 text-sm text-slate-400">
                    Cancellation:{' '}
                    {cancellationScheduled ? 'Scheduled' : 'Not scheduled'}
                  </p>
                  {isPaidPlan && subscription.subscriptionEndDate && (
                    <p className="mt-1 text-sm text-slate-400">
                      {currentPlanCard.name} Access Until:{' '}
                      {formatDate(subscription.subscriptionEndDate)}
                    </p>
                  )}
                  <p className="mt-1 text-sm text-slate-400">
                    Monthly price: $
                    {subscription.monthlyPrice.amount}/month
                  </p>
                  {subscription.hasStripeCustomer && (
                    <button
                      type="button"
                      disabled={isOpeningPortal}
                      onClick={handleUpdatePaymentMethod}
                      className="mt-4 rounded-md border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isOpeningPortal
                        ? 'Opening Stripe Portal...'
                        : 'Update Payment Method'}
                    </button>
                  )}
                  {subscription.subscriptionEndDate && (
                    <p className="mt-1 text-sm text-slate-400">
                      Subscription end date:{' '}
                      {formatDate(subscription.subscriptionEndDate)}
                    </p>
                  )}
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950 p-4">
                  <p className="text-sm text-slate-400">Storage usage</p>
                  <p className="mt-2 text-lg font-medium">
                    {formatStorage(subscription.storageUsed.bytes)} of{' '}
                    {formatStorage(subscription.storageLimit.bytes)}
                  </p>
                  <div className="mt-3 h-3 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full rounded-full bg-blue-500"
                      style={{
                        width: `${Math.min(
                          100,
                          subscription.storageUsagePercentage,
                        )}%`,
                      }}
                    />
                  </div>
                  <p className="mt-2 text-sm text-slate-400">
                    {formatStorage(
                      subscription.remainingStorage.bytes,
                    )}{' '}
                    remaining
                  </p>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950 p-4">
                  <p className="text-sm text-slate-400">Projects</p>
                  <p className="mt-2 text-lg font-medium">
                    {subscription.projectUsage.current} of{' '}
                    {subscription.projectUsage.maximum} used
                  </p>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950 p-4">
                  <p className="text-sm text-slate-400">Plan details</p>
                  <p className="mt-2 text-sm text-slate-300">
                    {currentPlanCard.description}
                  </p>
                </div>
              </div>

              <div className="mt-6">
                <h2 className="text-sm font-medium text-slate-400">
                  Available Plans
                </h2>
                <div className="mt-3 grid gap-4 md:grid-cols-3">
                  {PLAN_CARDS.map((card) => {
                    const isCurrent = card.id === currentPlanCard.id

                    return (
                      <div
                        key={card.id}
                        aria-current={isCurrent ? 'true' : undefined}
                        className={`rounded-xl border p-5 transition-colors ${
                          isCurrent
                            ? 'border-blue-500 bg-blue-500/10 ring-1 ring-blue-500/40'
                            : 'border-slate-800 bg-slate-950'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-lg font-semibold text-slate-100">
                            {card.name}
                          </h3>
                          {isCurrent && (
                            <span className="rounded-full bg-blue-600 px-2.5 py-0.5 text-xs font-medium text-white">
                              Current Plan
                            </span>
                          )}
                        </div>
                        <p className="mt-2 text-2xl font-bold text-white">
                          {card.priceLabel}
                        </p>
                        <ul className="mt-4 space-y-1.5 text-sm text-slate-300">
                          <li>{card.storageLabel} storage</li>
                          <li>{card.projectsLabel}</li>
                          <li>{card.trialLabel}</li>
                        </ul>
                        {plan === 'free' &&
                          (card.id === 'monthly' ||
                            card.id === 'premium') && (
                            <button
                              type="button"
                              disabled={
                                isStartingEmbeddedPayment ||
                                Boolean(embeddedPayment) ||
                                embeddedPaymentStatus === 'checking' ||
                                embeddedPaymentStatus === 'pending'
                              }
                              onClick={() =>
                                handleStartEmbeddedPayment(card.id)
                              }
                              className="mt-5 w-full rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {startingTargetPlan === card.id
                                ? 'Preparing payment...'
                                : card.id === 'monthly'
                                  ? 'Start Monthly Plan'
                                  : 'Start Premium Plan'}
                            </button>
                          )}
                        {isActiveMonthly && card.id === 'premium' && (
                          <div className="mt-5">
                            {upgradePreview ? (
                              <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 p-3 text-sm">
                                <p className="font-medium text-blue-200">
                                  Prorated charge today:{' '}
                                  {formatCurrency(
                                    upgradePreview.amountDue,
                                    upgradePreview.currency,
                                  )}
                                </p>
                                {upgradePreview.billingPeriodEnd && (
                                  <p className="mt-1 text-xs text-slate-300">
                                    Covers upgrade through{' '}
                                    {formatDate(
                                      upgradePreview.billingPeriodEnd,
                                    )}
                                  </p>
                                )}
                                <div className="mt-3 flex flex-col gap-2">
                                  <button
                                    type="button"
                                    disabled={isUpgrading || isUpgradePending}
                                    onClick={handleUpgradeToPremium}
                                    className="w-full rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                                  >
                                    {isUpgrading
                                      ? 'Upgrading to Premium...'
                                      : 'Confirm Upgrade'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isUpgrading}
                                    onClick={() => setUpgradePreview(null)}
                                    className="w-full rounded-md border border-slate-700 px-4 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={
                                  isLoadingPreview ||
                                  isUpgrading ||
                                  isUpgradePending
                                }
                                onClick={handleLoadUpgradePreview}
                                className="w-full rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {isLoadingPreview
                                  ? 'Calculating prorated price...'
                                  : isUpgradePending
                                    ? 'Upgrade Pending Payment'
                                    : 'Upgrade to Premium'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}

          {!isLoading && subscription && isPaidPlan && (
            <div className="mt-6 border-t border-slate-800 pt-6">
              {cancellationScheduled && (
                <>
                  <p
                    role="status"
                    className="text-sm font-medium text-emerald-400"
                  >
                    Cancellation Scheduled
                  </p>
                  {subscription.subscriptionEndDate && (
                    <p className="mt-2 text-sm text-slate-400">
                      {currentPlanCard.name} access available until{' '}
                      {formatDate(subscription.subscriptionEndDate)}
                    </p>
                  )}
                </>
              )}
              {!cancellationScheduled && (
                <>
                  <p className="text-sm text-slate-400">
                    {currentPlanCard.name} access continues until the current
                    billing period ends after cancellation.
                  </p>
                  <button
                    type="button"
                    disabled={isCancelling}
                    onClick={handleCancel}
                    className="mt-4 rounded-md bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {isCancelling
                      ? 'Scheduling cancellation...'
                      : 'Cancel Subscription'}
                  </button>
                </>
              )}
            </div>
          )}
        </section>

        <NotificationsPanel
          accessToken={accessToken}
          onPaymentStatusChange={handlePaymentStatusChange}
          refreshIntervalMs={subscription?.hasStripeCustomer ? 10000 : 0}
        />
      </div>
    </main>
  )
}

export default Subscription
