import { useMemo, useState } from 'react'
import {
  Elements,
  PaymentElement,
  useElements,
  useStripe,
} from '@stripe/react-stripe-js'
import { loadStripe } from '@stripe/stripe-js'

const publishableKey = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY
const stripePromise = publishableKey
  ? loadStripe(publishableKey)
  : null

function PaymentConfirmationForm({
  intentType,
  plan,
  onCancel,
  onConfirmed,
}) {
  const stripe = useStripe()
  const elements = useElements()
  const [isProcessing, setIsProcessing] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (event) => {
    event.preventDefault()

    if (!stripe || !elements || isProcessing) {
      return
    }

    setIsProcessing(true)
    setError('')

    try {
      const confirmationParams = {
        elements,
        confirmParams: {
          return_url: new URL(
            '/subscription/success?embedded=1',
            window.location.origin,
          ).toString(),
        },
        redirect: 'if_required',
      }
      const result =
        intentType === 'setup'
          ? await stripe.confirmSetup(confirmationParams)
          : await stripe.confirmPayment(confirmationParams)

      if (result.error) {
        setError(
          result.error.message ??
            'Unable to confirm your payment details.',
        )
        return
      }

      onConfirmed()
    } catch (confirmationError) {
      setError(
        confirmationError.message ??
          'Unable to confirm your payment details.',
      )
    } finally {
      setIsProcessing(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="mt-4">
      <PaymentElement />
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-400">
          {error}
        </p>
      )}
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="submit"
          disabled={!stripe || !elements || isProcessing}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isProcessing
            ? 'Confirming...'
            : plan === 'monthly'
              ? 'Start 3-day trial'
              : 'Pay and subscribe'}
        </button>
        <button
          type="button"
          disabled={isProcessing}
          onClick={onCancel}
          className="rounded-md border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
        >
          Cancel payment
        </button>
      </div>
    </form>
  )
}

function EmbeddedPaymentForm({
  clientSecret,
  intentType,
  plan,
  onCancel,
  onConfirmed,
}) {
  const options = useMemo(
    () => ({
      clientSecret,
      appearance: {
        theme: 'night',
      },
    }),
    [clientSecret],
  )

  if (!stripePromise) {
    return (
      <p role="alert" className="mt-4 text-sm text-red-400">
        Stripe is not configured. Set VITE_STRIPE_PUBLISHABLE_KEY and
        reload this page.
      </p>
    )
  }

  return (
    <Elements stripe={stripePromise} options={options}>
      <PaymentConfirmationForm
        intentType={intentType}
        plan={plan}
        onCancel={onCancel}
        onConfirmed={onConfirmed}
      />
    </Elements>
  )
}

export default EmbeddedPaymentForm
