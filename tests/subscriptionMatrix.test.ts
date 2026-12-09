import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dbPath = join(tmpdir(), `gateway-sub-matrix-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`)
mkdirSync(tmpdir(), { recursive: true })
process.env.DB_PATH = dbPath

const { db } = await import('../server/db.ts')
try {
  await db.exec(`ALTER TABLE users ADD COLUMN restricted_tokens INTEGER NOT NULL DEFAULT 0`)
} catch {
  // Already exists in schema
}
const {
  activateSubscription,
  consumeFreeTierTokens,
  expireDueSubscriptions,
  freeTierExhaustedMessage,
  getActiveSubscription,
  getFreeTierAccess,
  purchaseSubscriptionWithBalance,
  revokeActiveSubscription,
  updateSubscriptionSettings,
} = await import('../server/subscriptions.ts')
const { InsufficientBalanceError } = await import('../server/wallet.ts')

async function seed(id: string, balance = 0) {
  const at = new Date().toISOString()
  await db.prepare(
    `INSERT INTO users (id,name,email,plan,status,balance_cents,balance_tokens,requests,created_at)
     VALUES (?,?,?,'free','active',0,?,0,?)`,
  ).run(id, id, `${id}@example.invalid`, balance, at)
}

function sub(id: string) {
  return db.prepare(`SELECT status, expires_at, token_limit, tokens_used, plan_key FROM user_subscriptions WHERE user_id = ? ORDER BY created_at DESC`).all(id)
}

test('wallet purchase grants the plan, charges dollars, and leaves the daily bucket untouched', async () => {
  await seed('buy_ok', 5_000_000)
  const result = await purchaseSubscriptionWithBalance({ userId: 'buy_ok', planKey: 'day1' })
  assert.equal(result.credited, true)
  assert.equal(result.extended, false)
  assert.equal(result.amountUsd, 5)
  assert.equal(result.access.mode, 'subscription')
  assert.equal(result.access.remaining, 500_000_000)
  assert.ok(Date.parse(result.subscription.expiresAt ?? '') > Date.now() + 2 * 86400000)
  const wallet = await db.prepare(`SELECT balance_tokens FROM users WHERE id = 'buy_ok'`).get() as { balance_tokens: number }
  assert.equal(wallet.balance_tokens, 0)
  const daily = await db.prepare(`SELECT COUNT(*) AS n FROM free_tier_usage WHERE user_id = 'buy_ok'`).get() as { n: number }
  assert.equal(daily.n, 0)
})

test('a second wallet purchase extends time and adds a fresh allowance without resetting usage', async () => {
  await db.prepare(`UPDATE users SET balance_tokens = balance_tokens + 10000000 WHERE id = 'buy_ok'`).run()
  await consumeFreeTierTokens('buy_ok', 40_000_000)
  const again = await purchaseSubscriptionWithBalance({ userId: 'buy_ok', planKey: 'day7' })
  assert.equal(again.extended, true)
  assert.equal(again.subscription.planLabel, '10 days')
  assert.equal(again.subscription.tokenLimit, 1_600_000_000)
  const access = await getFreeTierAccess('buy_ok')
  assert.equal(access.used, 40_000_000)
  assert.equal(access.remaining, 1_560_000_000)
  assert.equal(access.allowed, true)
  const rows = await sub('buy_ok')
  assert.equal(rows.length, 1)
})

test('buying with an empty wallet refuses and does not open a subscription', async () => {
  await seed('buy_poor', 0)
  await assert.rejects(
    () => purchaseSubscriptionWithBalance({ userId: 'buy_poor', planKey: 'day1' }),
    (error: unknown) => error instanceof InsufficientBalanceError,
  )
  assert.equal(await getActiveSubscription('buy_poor'), null)
  assert.equal((await getFreeTierAccess('buy_poor')).mode, 'free')
})

test('a wallet just short of the price is refused', async () => {
  await seed('buy_short', 999_999)
  await assert.rejects(() => purchaseSubscriptionWithBalance({ userId: 'buy_short', planKey: 'day1' }))
  assert.equal(await getActiveSubscription('buy_short'), null)
})

test('disabled, unknown, and custom pack purchases are rejected', async () => {
  await seed('buy_bad', 50_000_000)
  await updateSubscriptionSettings({ plans: [{ key: 'day14', enabled: false }] })
  await assert.rejects(() => purchaseSubscriptionWithBalance({ userId: 'buy_bad', planKey: 'day14' }), /unavailable|Unknown/)
  await assert.rejects(() => purchaseSubscriptionWithBalance({ userId: 'buy_bad', planKey: 'custom' }), /Choose a subscription plan/)
  await assert.rejects(() => purchaseSubscriptionWithBalance({ userId: 'buy_bad', planKey: 'nope' as 'day1' }), /Unknown|Choose/)
  await updateSubscriptionSettings({ plans: [{ key: 'day14', enabled: true }] })
  assert.equal(await getActiveSubscription('buy_bad'), null)
})

test('exact pool exhaustion blocks while the clock is still running', async () => {
  await seed('exact')
  await activateSubscription({ userId: 'exact', planKey: 'day1', source: 'admin', grantedTokenLimit: 5_000, priceCents: 0 })
  await consumeFreeTierTokens('exact', 5_000)
  const access = await getFreeTierAccess('exact')
  assert.equal(access.allowed, false)
  assert.equal(access.remaining, 0)
  assert.equal(access.mode, 'subscription')
  assert.ok(Date.parse((await getActiveSubscription('exact'))!.expiresAt ?? '') > Date.now())
  assert.match(freeTierExhaustedMessage(access), /Subscription limit reached/)
  assert.match(freeTierExhaustedMessage(access), /\/subscriptions/)
})

test('overshoot never reports a negative remainder and still bills the subscription, not the daily bucket', async () => {
  await consumeFreeTierTokens('exact', 9_000)
  const access = await getFreeTierAccess('exact')
  assert.equal(access.remaining, 0)
  assert.equal(access.used, 14_000)
  const daily = await db.prepare(`SELECT COUNT(*) AS n FROM free_tier_usage WHERE user_id = 'exact'`).get() as { n: number }
  assert.equal(daily.n, 0)
})

test('zero and negative consumption do not change the pool', async () => {
  const before = (await getFreeTierAccess('exact')).used
  await consumeFreeTierTokens('exact', 0)
  await consumeFreeTierTokens('exact', -20)
  assert.equal((await getFreeTierAccess('exact')).used, before)
})

test('an expired subscription falls back to a clean daily allowance even if the pool was spent', async () => {
  await db.prepare(`UPDATE user_subscriptions SET expires_at = ? WHERE user_id = 'exact'`).run(new Date(Date.now() - 1000).toISOString())
  assert.equal(await expireDueSubscriptions(), 1)
  const access = await getFreeTierAccess('exact')
  assert.equal(access.mode, 'free')
  assert.equal(access.used, 0)
  assert.equal(access.remaining, 10_000_000)
  assert.equal(access.allowed, true)
  assert.equal(await getActiveSubscription('exact'), null)
})

test('a subscription that expires one second ago is not active, one hour ahead is', async () => {
  await seed('clock')
  await activateSubscription({ userId: 'clock', planKey: 'day1', source: 'admin', priceCents: 0 })
  await db.prepare(`UPDATE user_subscriptions SET expires_at = ? WHERE user_id = 'clock'`).run(new Date(Date.now() + 3600_000).toISOString())
  assert.equal((await getFreeTierAccess('clock')).mode, 'subscription')
  await db.prepare(`UPDATE user_subscriptions SET expires_at = ? WHERE user_id = 'clock'`).run(new Date(Date.now() - 1000).toISOString())
  await expireDueSubscriptions()
  assert.equal((await getFreeTierAccess('clock')).mode, 'free')
})

test('buying after expiry starts a fresh pool and does not inherit old usage', async () => {
  await seed('rebuy', 5_000_000)
  await activateSubscription({ userId: 'rebuy', planKey: 'day1', source: 'admin', priceCents: 0 })
  await consumeFreeTierTokens('rebuy', 12_000)
  await db.prepare(`UPDATE user_subscriptions SET expires_at = ? WHERE user_id = 'rebuy'`).run(new Date(Date.now() - 1000).toISOString())
  await expireDueSubscriptions()
  const bought = await purchaseSubscriptionWithBalance({ userId: 'rebuy', planKey: 'day1' })
  assert.equal(bought.extended, false)
  assert.equal(bought.access.used, 0)
  assert.equal(bought.access.remaining, 500_000_000)
})

test('revoke returns the user to the daily bucket and a second revoke is a no-op', async () => {
  await seed('revoke_me')
  await activateSubscription({ userId: 'revoke_me', planKey: 'day30', source: 'admin', priceCents: 0 })
  assert.equal((await revokeActiveSubscription('revoke_me')).revoked, true)
  assert.equal((await getFreeTierAccess('revoke_me')).mode, 'free')
  assert.equal((await revokeActiveSubscription('revoke_me')).revoked, false)
})

test('unlimited stays allowed after a huge spend and ignores the token cap', async () => {
  await seed('unlim')
  await updateSubscriptionSettings({ plans: [{ key: 'day30', kind: 'unlimited', tokenLimit: 1 }] })
  await activateSubscription({ userId: 'unlim', planKey: 'day30', source: 'purchase', priceCents: 3000 })
  await consumeFreeTierTokens('unlim', 9_000_000_000)
  const access = await getFreeTierAccess('unlim')
  assert.equal(access.unlimited, true)
  assert.equal(access.allowed, true)
  assert.equal(access.remaining, null)
  assert.equal(access.limit, null)
  await updateSubscriptionSettings({ plans: [{ key: 'day30', kind: 'custom', tokenLimit: 5_000_000_000 }] })
})

test('one user subscription never leaks into another account', async () => {
  await seed('a')
  await seed('b')
  await activateSubscription({ userId: 'a', planKey: 'day7', source: 'admin', priceCents: 0 })
  await consumeFreeTierTokens('a', 3_000_000)
  assert.equal((await getFreeTierAccess('b')).mode, 'free')
  assert.equal((await getFreeTierAccess('b')).used, 0)
  assert.equal((await getFreeTierAccess('a')).used, 3_000_000)
})

test('daily usage from yesterday does not block today after a subscription ends', async () => {
  await seed('rollover')
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10)
  await db.prepare(
    `INSERT INTO free_tier_usage (user_id, period_key, tokens_used, updated_at) VALUES ('rollover', ?, 10000000, ?)`,
  ).run(yesterday, new Date().toISOString())
  await activateSubscription({ userId: 'rollover', planKey: 'day1', source: 'admin', priceCents: 0 })
  await db.prepare(`UPDATE user_subscriptions SET expires_at = ? WHERE user_id = 'rollover'`).run(new Date(Date.now() - 1000).toISOString())
  await expireDueSubscriptions()
  const access = await getFreeTierAccess('rollover')
  assert.equal(access.mode, 'free')
  assert.equal(access.used, 0)
  assert.equal(access.allowed, true)
})
