export const PLAN_CONFIG = Object.freeze({
  free: Object.freeze({
    id: 'free',
    price: 0,
    currency: 'USD',
    storageLimitBytes: 104857600,
    projectLimit: 1,
    teamMemberLimit: 1,
    trialDays: 0,
  }),
  monthly: Object.freeze({
    id: 'monthly',
    price: 5,
    currency: 'USD',
    storageLimitBytes: 1073741824,
    projectLimit: 5,
    teamMemberLimit: 8,
    trialDays: 3,
  }),
  premium: Object.freeze({
    id: 'premium',
    price: 10,
    currency: 'USD',
    storageLimitBytes: 5368709120,
    projectLimit: 10,
    teamMemberLimit: null,
    trialDays: 0,
  }),
})

export const PLAN_NAMES = Object.freeze(Object.keys(PLAN_CONFIG))

export const getPlanConfig = (
  plan,
  storageLimitBytes,
) => {
  const config = PLAN_CONFIG[plan] ?? PLAN_CONFIG.free

  if (
    plan === 'premium' &&
    storageLimitBytes === PLAN_CONFIG.monthly.storageLimitBytes
  ) {
    return Object.freeze({
      ...PLAN_CONFIG.monthly,
      id: 'premium',
    })
  }

  return config
}

export const getEffectivePlanConfig = (user) => {
  const hasPremiumAccess =
    user?.subscriptionStatus === 'active' ||
    user?.subscriptionStatus === 'trialing'

  return hasPremiumAccess
    ? getPlanConfig(user.plan, user.storageLimit)
    : PLAN_CONFIG.free
}

export const getTeamMemberLimit = (plan) =>
  getPlanConfig(plan).teamMemberLimit

export const getEffectiveTeamMemberLimit = (user) => {
  const planConfig = getEffectivePlanConfig(user)
  const plan =
    planConfig.id === 'premium' &&
    user?.storageLimit === PLAN_CONFIG.monthly.storageLimitBytes
      ? 'monthly'
      : planConfig.id

  return getTeamMemberLimit(plan)
}
