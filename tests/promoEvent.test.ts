import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { formatEventTokenLabel } from '../shared/billing.ts'

const dir = mkdtempSync(join(tmpdir(), 'gateway-promo-'))
process.env.DB_PATH = join(dir, 'test.sqlite')
process.env.PROMO_EVENT_COOLDOWN_MS = '120000'

const { db, id, nowIso } = await import('../server/db.ts')
const {
  applySettledPromoCost,
  getPublicPromoEvent,
  noteQualifyingTopup,
  promoBillingPlan,
  saveAdminPromoEvent,
} = await import('../server/promoEvents.ts')

async function seedUser() {
  const userId = id('user')
  const when = nowIso()
  await db.prepare(
    `INSERT INTO users (id, name, email, plan, status, balance_cents, balance_tokens, requests, created_at)
     VALUES (?, 'Promo', ?, 'default', 'active', 0, 0, 0, ?)`,
  ).run(userId, `${userId}@example.invalid`, when)
  return userId
}

async function seedModel(modelId: string) {
  await db.prepare(
    `INSERT INTO model_catalog
      (id, provider, name, context_window, input_price_micros, output_price_micros, status, tags_json, created_at, upstream_provider, token_weight)
     VALUES (?, 'Test', ?, '1M', 0, 0, 'active', '[]', ?, 'apinex', 1.2)`,
  ).run(modelId, modelId, nowIso())
}

async function topup(userId: string, cents: number, createdAt: string, type = 'top_up') {
  await db.prepare(
    `INSERT INTO balance_transactions (id, user_id, type, amount_cents, amount_tokens, note, status, created_at)
     VALUES (?, ?, ?, ?, 0, 'test', 'completed', ?)`,
  ).run(id('txn'), userId, type, cents, createdAt)
}

const start = new Date(Date.now() - 60_000).toISOString()
const end = new Date(Date.now() + 3_600_000).toISOString()

await seedModel('kimi-k3')
await seedModel('gemini-3.8-flash')

test('token labels keep round units and full uneven numbers', () => {
  assert.equal(formatEventTokenLabel(5_000_000_000), '5B')
  assert.equal(formatEventTokenLabel(1_000_000), '1M')
  assert.equal(formatEventTokenLabel(1_562_632), '1,562,632')
})

test('only an in-window balance top-up unlocks the discount', async () => {
  await saveAdminPromoEvent({
    startsAt: start,
    endsAt: end,
    tokenLimit: 5_000_000_000,
    tokensUsed: 0,
    minTopupUsd: 5,
    models: [
      { modelId: 'kimi-k3', discountPct: 90 },
      { modelId: 'gemini-3.8-flash', discountPct: 100 },
    ],
  })
  const userId = await seedUser()
  await topup(userId, 500, new Date(Date.now() - 86_400_000).toISOString())
  await topup(userId, 500, new Date().toISOString(), 'adjustment')
  await noteQualifyingTopup(userId)
  assert.equal((await promoBillingPlan(userId, 'kimi-k3', 0.3)).discountPct, 0)

  await topup(userId, 200, new Date().toISOString())
  await noteQualifyingTopup(userId)
  assert.equal((await promoBillingPlan(userId, 'kimi-k3', 0.3)).discountPct, 0)

  await topup(userId, 300, new Date().toISOString())
  await noteQualifyingTopup(userId)
  assert.equal((await promoBillingPlan(userId, 'kimi-k3', 0.3)).discountPct, 90)
  assert.equal(await applySettledPromoCost(userId, 'kimi-k3', 1000, 335), 100)
  assert.equal(await applySettledPromoCost(userId, 'gemini-3.8-flash', 1000, 335), 0)
  assert.equal((await getPublicPromoEvent()).tokensUsed, 670)

  const other = await seedUser()
  assert.equal(await applySettledPromoCost(other, 'kimi-k3', 1000), 1000)
})

test('pool exhaustion and the end time open a two-minute pause', async () => {
  const userId = await seedUser()
  await topup(userId, 500, new Date().toISOString())
  await noteQualifyingTopup(userId)

  await saveAdminPromoEvent({
    startsAt: start,
    endsAt: end,
    tokenLimit: 1000,
    tokensUsed: 900,
    minTopupUsd: 5,
    models: [{ modelId: 'kimi-k3', discountPct: 90 }],
  })
  assert.equal(await applySettledPromoCost(userId, 'kimi-k3', 1000), 100)
  const blocked = await promoBillingPlan(userId, 'kimi-k3', 0.3)
  assert.match(blocked.block || '', /limited-time discount has ended/i)
  assert.match(blocked.block || '', /\$0\.30/)
  const paused = await getPublicPromoEvent()
  assert.equal(paused.phase, 'cooldown')
  const left = Date.parse(paused.cooldownUntil || '') - Date.now()
  assert.ok(left > 110_000 && left <= 120_000)

  await db.prepare(`UPDATE promo_events SET cooldown_until = ? WHERE id = 'current'`).run(new Date(Date.now() - 1000).toISOString())
  assert.equal((await promoBillingPlan(userId, 'kimi-k3', 0.3)).discountPct, 0)
  assert.equal(await applySettledPromoCost(userId, 'kimi-k3', 1000), 1000)
  assert.equal((await getPublicPromoEvent()).phase, 'ended')
})

test('raising the minimum keeps people who already qualified', async () => {
  await saveAdminPromoEvent({
    startsAt: start,
    endsAt: end,
    tokenLimit: 5_000_000_000,
    tokensUsed: 0,
    minTopupUsd: 5,
    models: [{ modelId: 'kimi-k3', discountPct: 90 }],
  })
  const userId = await seedUser()
  await topup(userId, 500, new Date().toISOString())
  await noteQualifyingTopup(userId)
  assert.equal((await promoBillingPlan(userId, 'kimi-k3', 0.3)).discountPct, 90)
  await saveAdminPromoEvent({
    startsAt: start,
    endsAt: end,
    tokenLimit: 5_000_000_000,
    tokensUsed: 0,
    minTopupUsd: 10,
    models: [{ modelId: 'kimi-k3', discountPct: 90 }],
  })
  assert.equal((await promoBillingPlan(userId, 'kimi-k3', 0.3)).discountPct, 90)
  const late = await seedUser()
  await topup(late, 500, new Date().toISOString())
  await noteQualifyingTopup(late)
  assert.equal((await promoBillingPlan(late, 'kimi-k3', 0.3)).discountPct, 0)
})

test('a future start shows upcoming and does not discount', async () => {
  await saveAdminPromoEvent({
    startsAt: new Date(Date.now() + 60_000).toISOString(),
    endsAt: new Date(Date.now() + 3_600_000).toISOString(),
    tokenLimit: 2_000_000,
    tokensUsed: 0,
    minTopupUsd: 5,
    models: [{ modelId: 'kimi-k3', discountPct: 50 }],
  })
  const userId = await seedUser()
  await topup(userId, 500, new Date().toISOString())
  await noteQualifyingTopup(userId)
  assert.equal((await getPublicPromoEvent()).phase, 'upcoming')
  assert.equal(await applySettledPromoCost(userId, 'kimi-k3', 400), 400)
})
