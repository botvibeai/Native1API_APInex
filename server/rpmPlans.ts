import { db, getSetting, id, nowIso, setSetting, tableExists } from './db.js'
import { levelSourceRef, recordLevelSpend } from './accountLevels.js'
import { tryGrantReferralReward } from './referrals.js'
import { getSiteLinks } from './siteLinks.js'
import { claimPaymentSignatureOrThrow } from './paymentSignatures.js'
import { isPayPalConfigured } from './paypal.js'
import { getEnabledCryptoWalletsPublic } from './cryptoCashier.js'
import {
  DEFAULT_RPM_CATALOG,
  MAX_RPM,
  MIN_RPM,
  RPM_PLAN_DAYS,
  isPaidRpmKey,
  type RpmCatalogPlan,
  type RpmPlanKey,
} from '../shared/rpm.js'

const CATALOG_KEY = 'rpm_catalog'

export type PublicRpmPlan = {
  key: RpmPlanKey
  rpm: number
  priceCents: number
  priceUsd: number
  enabled: boolean
  custom: boolean
  label: string
  termLabel: string | null
}

export type AccountRpm = {
  rpm: number
  planKey: RpmPlanKey
  label: string
  source: 'plan' | 'grant' | 'free'
  expiresAt: string | null
  termLabel: string | null
}

function clampRpm(value: unknown, fallback: number) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(MAX_RPM, Math.max(MIN_RPM, n))
}

function clampCents(value: unknown, fallback: number) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n) || n < 0) return fallback
  return Math.min(1_000_000, n)
}

export async function getRpmCatalog(): Promise<RpmCatalogPlan[]> {
  const raw = await getSetting(CATALOG_KEY, '')
  const byKey = new Map(DEFAULT_RPM_CATALOG.map((plan) => [plan.key, { ...plan }]))
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Array<Partial<RpmCatalogPlan>>
      if (Array.isArray(parsed)) {
        for (const row of parsed) {
          const key = row.key
          const current = key ? byKey.get(key) : undefined
          if (!current || !key) continue
          if (key === 'custom') {
            byKey.set(key, { ...current, enabled: row.enabled !== false, custom: true, priceCents: 0, rpm: 0 })
            continue
          }
          byKey.set(key, {
            ...current,
            rpm: clampRpm(row.rpm, current.rpm),
            priceCents: key === 'free' ? 0 : clampCents(row.priceCents, current.priceCents),
            enabled: row.enabled !== false,
            custom: false,
          })
        }
      }
    } catch {
      // keep defaults
    }
  }
  return DEFAULT_RPM_CATALOG.map((plan) => byKey.get(plan.key) ?? { ...plan })
}

export async function saveRpmCatalog(input: Array<Partial<RpmCatalogPlan> & { key: RpmPlanKey }>): Promise<RpmCatalogPlan[]> {
  const current = await getRpmCatalog()
  const next = current.map((plan) => {
    const patch = input.find((row) => row.key === plan.key)
    if (!patch) return plan
    if (plan.key === 'custom') return { ...plan, enabled: patch.enabled !== false, custom: true, priceCents: 0, rpm: 0 }
    if (plan.key === 'free') {
      return { ...plan, rpm: clampRpm(patch.rpm, plan.rpm), priceCents: 0, enabled: true, custom: false }
    }
    const priceCents = patch.priceCents !== undefined ? clampCents(patch.priceCents, plan.priceCents) : plan.priceCents
    if (priceCents < 1) throw new Error(`${plan.key} price must be at least $0.01`)
    return {
      ...plan,
      rpm: clampRpm(patch.rpm, plan.rpm),
      priceCents,
      enabled: patch.enabled !== false,
      custom: false,
    }
  })
  await setSetting(CATALOG_KEY, JSON.stringify(next))
  return next
}

function planTermLabel(plan: Pick<RpmCatalogPlan, 'key' | 'custom'>) {
  if (plan.custom || plan.key === 'custom') return 'Custom'
  if (plan.key === 'standard' || plan.key === 'high') return '30 Days'
  return null
}

export async function publicRpmPlans(): Promise<PublicRpmPlan[]> {
  return (await getRpmCatalog()).map((plan) => ({
    key: plan.key,
    rpm: plan.rpm,
    priceCents: plan.priceCents,
    priceUsd: Number((plan.priceCents / 100).toFixed(2)),
    enabled: plan.enabled,
    custom: plan.custom,
    label: plan.custom ? 'Custom' : `${plan.rpm} RPM`,
    termLabel: planTermLabel(plan),
  }))
}

function addDaysIso(fromMs: number, days: number) {
  return new Date(fromMs + days * 24 * 60 * 60 * 1000).toISOString()
}

function extendExpiresAt(current: string | null | undefined, days = RPM_PLAN_DAYS) {
  const currentMs = current ? Date.parse(current) : NaN
  const base = Number.isFinite(currentMs) && currentMs > Date.now() ? currentMs : Date.now()
  return addDaysIso(base, days)
}

export async function ensureRpmSchema() {
  // Schema is created idempotently during bootstrap (src/db/index.ts & server/db.ts).
}

type RpmPaymentRow = {
  id: string
  user_id: string
  plan_key: string
  rpm: number
  amount_cents: number
  status: string
  order_id: string
  payment_id: string | null
  pay_amount: string | null
  invoice_url: string | null
  credited_at: string | null
}

function planLabel(plan: Pick<RpmCatalogPlan, 'key' | 'rpm' | 'custom'>) {
  return plan.custom || plan.key === 'custom' ? 'Custom' : `${plan.rpm} RPM`
}

export async function getUserRpmPlanKey(userId: string): Promise<RpmPlanKey> {
  if (!(await tableExists('users'))) return 'free'
  const row = (await db.prepare(`SELECT rpm_plan FROM users WHERE id = ?`).get(userId)) as { rpm_plan: string | null } | undefined
  const key = row?.rpm_plan
  if (key === 'standard' || key === 'high' || key === 'custom' || key === 'free') return key
  return 'free'
}

async function expireRpmIfDue(userId: string) {
  if (!(await tableExists('users'))) return
  const row = (await db.prepare(`SELECT rpm_plan, rpm_expires_at FROM users WHERE id = ?`).get(userId)) as
    | { rpm_plan: string | null; rpm_expires_at: string | null }
    | undefined
  if (!row) return
  const expiresMs = row.rpm_expires_at ? Date.parse(row.rpm_expires_at) : NaN
  const planExpired =
    (row.rpm_plan === 'standard' || row.rpm_plan === 'high') &&
    Number.isFinite(expiresMs) &&
    expiresMs <= Date.now()
  if (planExpired) {
    await db.prepare(`UPDATE users SET rpm_plan = 'free', rpm_expires_at = NULL WHERE id = ?`).run(userId)
  }
  if (!(await tableExists('rpm_grants'))) return
  const grant = (await db.prepare(`SELECT expires_at FROM rpm_grants WHERE user_id = ?`).get(userId)) as
    | { expires_at: string | null }
    | undefined
  const grantMs = grant?.expires_at ? Date.parse(grant.expires_at) : NaN
  if (grant && Number.isFinite(grantMs) && grantMs <= Date.now()) {
    await db.prepare(`DELETE FROM rpm_grants WHERE user_id = ?`).run(userId)
  }
}

export async function getAccountRpm(userId: string): Promise<AccountRpm> {
  await expireRpmIfDue(userId)
  const catalog = await getRpmCatalog()
  const grant = (await tableExists('rpm_grants'))
    ? ((await db.prepare(`SELECT rpm, expires_at FROM rpm_grants WHERE user_id = ?`).get(userId)) as
        | { rpm: number; expires_at: string | null }
        | undefined)
    : undefined
  const user = (await tableExists('users'))
    ? ((await db.prepare(`SELECT rpm_expires_at FROM users WHERE id = ?`).get(userId)) as
        | { rpm_expires_at: string | null }
        | undefined)
    : undefined
  const planKey = await getUserRpmPlanKey(userId)
  const plan = catalog.find((row) => row.key === planKey) ?? catalog[0]
  if (grant && Number.isFinite(grant.rpm) && grant.rpm > 0) {
    return {
      rpm: clampRpm(grant.rpm, plan?.rpm ?? 5),
      planKey,
      label: `Custom · ${clampRpm(grant.rpm, plan?.rpm ?? 5)} RPM`,
      source: 'grant',
      expiresAt: grant.expires_at,
      termLabel: 'Custom',
    }
  }
  if (!plan || plan.key === 'free' || plan.key === 'custom') {
    const free = catalog.find((row) => row.key === 'free') ?? catalog[0]
    return { rpm: free.rpm, planKey: 'free', label: `${free.rpm} RPM`, source: 'free', expiresAt: null, termLabel: null }
  }
  return {
    rpm: plan.rpm,
    planKey: plan.key,
    label: planLabel(plan),
    source: 'plan',
    expiresAt: user?.rpm_expires_at ?? null,
    termLabel: planTermLabel(plan),
  }
}

export async function userRpmState(userId: string) {
  const [account, grant, cryptoAssets] = await Promise.all([
    getAccountRpm(userId),
    (await tableExists('rpm_grants'))
      ? ((await db.prepare(`SELECT rpm, note, expires_at FROM rpm_grants WHERE user_id = ?`).get(userId)) as
          | { rpm: number; note: string | null; expires_at: string | null }
          | undefined)
      : Promise.resolve(undefined),
    getEnabledCryptoWalletsPublic().catch(() => []),
  ])
  return {
    ...account,
    supportUrl: (await getSiteLinks()).telegramSupport,
    cryptoEnabled: cryptoAssets.length > 0,
    cryptoAssets,
    paypalEnabled: isPayPalConfigured(),
    grantRpm: grant?.rpm ?? null,
    grantExpiresAt: grant?.expires_at ?? null,
    plans: await publicRpmPlans(),
  }
}

export async function setUserRpmGrant(userId: string, rpm: number | null, note?: string | null) {
  if (rpm == null || rpm <= 0) {
    await db.prepare(`DELETE FROM rpm_grants WHERE user_id = ?`).run(userId)
    return null
  }
  const next = clampRpm(rpm, 5)
  const now = nowIso()
  const current = (await db.prepare(`SELECT expires_at FROM rpm_grants WHERE user_id = ?`).get(userId)) as
    | { expires_at: string | null }
    | undefined
  const expiresAt = extendExpiresAt(current?.expires_at)
  await db.prepare(
    `INSERT INTO rpm_grants (user_id, rpm, note, updated_at, expires_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET rpm = excluded.rpm, note = excluded.note, updated_at = excluded.updated_at, expires_at = excluded.expires_at`,
  ).run(userId, next, note ?? null, now, expiresAt)
  return next
}

async function activatePurchasedPlan(userId: string, planKey: RpmPlanKey) {
  const current = (await db.prepare(`SELECT rpm_plan, rpm_expires_at FROM users WHERE id = ?`).get(userId)) as
    | { rpm_plan: string | null; rpm_expires_at: string | null }
    | undefined
  const extendFrom = current?.rpm_plan === planKey ? current.rpm_expires_at : null
  const expiresAt = extendExpiresAt(extendFrom)
  await db.prepare(`UPDATE users SET rpm_plan = ?, rpm_expires_at = ? WHERE id = ?`).run(planKey, expiresAt, userId)
  await db.prepare(`DELETE FROM rpm_grants WHERE user_id = ?`).run(userId)
}

export async function upgradeUserRpm(
  userId: string,
  options: {
    rpm: number
    days?: number
    amountCents?: number
    provider?: string
    paymentId?: string
    orderId?: string
  },
) {
  const user = (await db.prepare(`SELECT id, email FROM users WHERE id = ?`).get(userId)) as
    | { id: string; email: string | null }
    | undefined
  if (!user) throw new Error(`User not found: ${userId}`)

  const rpm = Number(options.rpm) >= 60 ? 60 : 30
  const planKey: RpmPlanKey = rpm >= 60 ? 'high' : 'standard'
  const days = options.days && options.days > 0 ? options.days : RPM_PLAN_DAYS
  const amountCents = options.amountCents ?? (rpm >= 60 ? 2120 : 1080)
  const now = nowIso()

  const current = (await db.prepare(`SELECT rpm_plan, rpm_expires_at FROM users WHERE id = ?`).get(userId)) as
    | { rpm_plan: string | null; rpm_expires_at: string | null }
    | undefined
  const extendFrom = current?.rpm_plan === planKey ? current.rpm_expires_at : null
  const expiresAt = extendExpiresAt(extendFrom, days)

  await db.transaction(async () => {
    await db.prepare(`UPDATE users SET rpm_plan = ?, rpm_expires_at = ? WHERE id = ?`).run(planKey, expiresAt, userId)
    await db.prepare(`DELETE FROM rpm_grants WHERE user_id = ?`).run(userId)

    const paymentId = id('rpmpay')
    const orderId =
      options.orderId ||
      (options.paymentId ? `card_${options.paymentId}` : `rpm_card_${paymentId.slice(-12)}`)

    await db.prepare(
      `INSERT INTO rpm_payments
        (id, user_id, plan_key, rpm, amount_cents, status, order_id, payment_id, pay_amount, invoice_url, raw_status, credited_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'finished', ?, ?, ?, NULL, 'succeeded', ?, ?, ?)
       ON CONFLICT(order_id) DO UPDATE SET
         status = 'finished',
         payment_id = COALESCE(excluded.payment_id, rpm_payments.payment_id),
         credited_at = COALESCE(rpm_payments.credited_at, excluded.credited_at),
         updated_at = excluded.updated_at`,
    ).run(
      paymentId,
      userId,
      planKey,
      rpm,
      amountCents,
      orderId,
      options.paymentId ?? null,
      (amountCents / 100).toFixed(2),
      now,
      now,
      now,
    )

    try {
      await recordLevelSpend({
        userId,
        amountCents,
        sourceRef: levelSourceRef('rpm', paymentId),
      })
    } catch (err) {
      console.error('[levels] rpm card level spend failed:', err)
    }

    try {
      await tryGrantReferralReward({
        userId,
        paymentId,
        amountCents,
      })
    } catch (err) {
      console.error('[referrals] rpm card reward failed:', err)
    }
  })()

  return { ok: true, rpm, expiresAt, planKey }
}

export async function createRpmCryptoPurchase(_input: {
  userId: string
  planKey: string
}) {
  throw new Error('Crypto payments are currently disabled')
}

export type CreditRpmResult =
  | {
      ok: true
      already: true
      userId: string
      planKey: string
      rpm: number
      amountCents: number
      orderId: string
      label?: string
    }
  | {
      ok: true
      already: false
      userId: string
      planKey: string
      rpm: number
      amountCents: number
      label: string
      orderId: string
      payAmount: string | null
    }

export async function creditRpmCryptoOrder(orderId: string, npPaymentId?: string | null): Promise<CreditRpmResult | null> {
  if (!(await tableExists('rpm_payments'))) return null
  const payment = (await db.prepare(`SELECT * FROM rpm_payments WHERE order_id = ?`).get(orderId)) as RpmPaymentRow | undefined
  if (!payment) return null
  if (payment.credited_at) {
    return { ok: true as const, already: true as const, userId: payment.user_id, planKey: payment.plan_key, rpm: payment.rpm, amountCents: payment.amount_cents, orderId, label: `${payment.rpm} RPM` }
  }
  const planKey = payment.plan_key
  if (!isPaidRpmKey(planKey)) return null

  const now = nowIso()
  const credited = await db.transaction(async () => {
    const fresh = (await db.prepare(`SELECT credited_at, payment_id FROM rpm_payments WHERE id = ?`).get(payment.id)) as { credited_at: string | null; payment_id: string | null } | undefined
    if (!fresh || fresh.credited_at) return false

    const signature = (npPaymentId ?? fresh.payment_id ?? '').trim()
    if (signature) {
      await claimPaymentSignatureOrThrow({
        signature,
        flow: 'rpm',
        paymentId: payment.id,
        userId: payment.user_id,
      })
    }

    const upd = await db.prepare(
      `UPDATE rpm_payments
       SET status = 'finished', payment_id = COALESCE(?, payment_id), credited_at = ?, updated_at = ?
       WHERE id = ? AND credited_at IS NULL`,
    ).run(npPaymentId ?? null, now, now, payment.id)
    if (upd.changes !== 1) return false
    await activatePurchasedPlan(payment.user_id, planKey)
    return true
  })()

  if (credited) {
    try {
      await recordLevelSpend({
        userId: payment.user_id,
        amountCents: payment.amount_cents,
        sourceRef: levelSourceRef('rpm', payment.id),
      })
    } catch (error) {
      console.error('[levels] rpm purchase credit failed', error)
    }

    try {
      await tryGrantReferralReward({
        userId: payment.user_id,
        paymentId: payment.id,
        amountCents: payment.amount_cents,
      })
    } catch (error) {
      console.error('[referrals] rpm crypto reward failed', error)
    }
  }

  if (!credited) {
    return { ok: true as const, already: true as const, userId: payment.user_id, planKey: payment.plan_key, rpm: payment.rpm, amountCents: payment.amount_cents, orderId, label: `${payment.rpm} RPM` }
  }
  return {
    ok: true as const,
    already: false as const,
    userId: payment.user_id,
    planKey: payment.plan_key,
    rpm: payment.rpm,
    amountCents: payment.amount_cents,
    label: `${payment.rpm} RPM`,
    orderId: payment.order_id,
    payAmount: payment.pay_amount,
  }
}

export async function getRpmPaymentPublic(paymentId: string, userId: string) {
  if (!(await tableExists('rpm_payments'))) return null
  const payment = (await db.prepare(`SELECT * FROM rpm_payments WHERE id = ?`).get(paymentId)) as RpmPaymentRow | undefined
  if (!payment || payment.user_id !== userId) return null
  return {
    id: payment.id,
    planKey: payment.plan_key,
    rpm: payment.rpm,
    amountCents: payment.amount_cents,
    status: payment.status,
    credited: Boolean(payment.credited_at),
    invoiceUrl: payment.invoice_url,
  }
}

export async function adminRpmUser(userId: string) {
  const account = await getAccountRpm(userId)
  const grant = (await tableExists('rpm_grants'))
    ? ((await db.prepare(`SELECT rpm, note, updated_at, expires_at FROM rpm_grants WHERE user_id = ?`).get(userId)) as
        | { rpm: number; note: string | null; updated_at: string; expires_at: string | null }
        | undefined)
    : undefined
  return {
    planKey: await getUserRpmPlanKey(userId),
    rpm: account.rpm,
    label: account.label,
    expiresAt: account.expiresAt,
    grantRpm: grant?.rpm ?? null,
    grantNote: grant?.note ?? null,
    grantExpiresAt: grant?.expires_at ?? null,
  }
}
