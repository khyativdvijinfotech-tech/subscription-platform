import test from 'node:test'
import assert from 'node:assert/strict'
import {
  getEffectiveTeamMemberLimit,
  getTeamMemberLimit,
} from '../config/plans.js'

test('returns the configured Free and Monthly team member limits', () => {
  assert.equal(getTeamMemberLimit('free'), 1)
  assert.equal(getTeamMemberLimit('monthly'), 8)
})

test('leaves the Premium team member limit unconfigured', () => {
  assert.equal(getTeamMemberLimit('premium'), null)
})

test('uses effective plan access for team member limits', () => {
  assert.equal(
    getEffectiveTeamMemberLimit({
      plan: 'monthly',
      subscriptionStatus: 'active',
    }),
    8,
  )

  for (const subscriptionStatus of [
    'past_due',
    'unpaid',
    'canceled',
  ]) {
    assert.equal(
      getEffectiveTeamMemberLimit({
        plan: 'premium',
        subscriptionStatus,
      }),
      1,
    )
  }
})

test('preserves the effective Monthly limit for legacy Monthly records', () => {
  assert.equal(
    getEffectiveTeamMemberLimit({
      plan: 'premium',
      storageLimit: 1073741824,
      subscriptionStatus: 'active',
    }),
    8,
  )
})
