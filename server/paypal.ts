import type { FastifyRequest } from 'fastify'
import { db, getMinTopupCents, id, nowIso } from './db.js'
import { validateCentsAmount, validatePaymentAmount } from './crypto.js'
import { claimPaymentSignatureOrThrow } from './paymentSignatures.js'
import { applyCombinedTopupBonus } from './promoBonus.js'
import { noteQualifyingTopup } from './promoEvents.js'
import { tryGrantReferralReward } from './referrals.js'
import { levelSourceRef, recordLevelSpend } from './accountLevels.js'
import { activateSubscription, getSubscriptionPlan } from './subscriptions.js'
import { applyOfferCents, consumeSubscriptionOffer, getActiveSubscriptionOffer } from './subscriptionOffers.js'
import { creditRpmCryptoOrder, getRpmCatalog } from './rpmPlans.js'
import { logUserActivity } from './userActivityLog.js'
import { TOKENS_PER_USD, formatUsdExact, tokensFromUsdCents } from '../shared/billing.js'
import { siteName, siteUrl } from '../shared/brand.js'
import { isSubscriptionPlanKey, type SubscriptionPlanKey } from '../shared/subscriptions.js'
import { isPaidRpmKey, type RpmPlanKey } from '../shared/rpm.js'

export type PayPalEnv = 'sandbox' | 'live'

type FetchLike = typeof fetch

export function paypalEnv(): PayPalEnv {
  return process.env.PAYPAL_ENV?.trim().toLowerCase() === 'live' ? 'live' : 'sandbox'
}

export function paypalBaseUrl(): string {
  return paypalEnv() === 'live'
    ? 'https://api-m.paypal.com'
    : 'https://api-m.sandbox.paypal.com'
}

export function paypalClientId(): string {
  return process.env.PAYPAL_CLIENT_ID?.trim() ?? ''
}

export function paypalClientSecret(): string {
  return process.env.PAYPAL_CLIENT_SECRET?.trim() ?? ''
}

export function paypalWebhookId(): string {
  return process.env.PAYPAL_WEBHOOK_ID?.trim() ?? ''
}

export function isPayPalConfigured(): boolean {
  return Boolean(paypalClientId() && paypalClientSecret())
}

const ALLOWED_LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])
const ALLOWED_PROD_HOSTS = new Set(['native1api.com', 'www.native1api.com', 'admin.native1api.com'])

function isTrustedReturnOrigin(candidate: string): boolean {
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    if (ALLOWED_PROD_HOSTS.has(host)) return true
    if (host.endsWith('.run.app') && parsed.protocol === 'https:') return true
    if (ALLOWED_LOCAL_HOSTS.has(host)) return true
    const configuredSite = new URL(siteUrl())
    if (host === configuredSite.hostname.toLowerCase()) return true
    const corsOrigins = (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim().replace(/\/+$/, '').toLowerCase())
      .filter(Boolean)
    return corsOrigins.includes(parsed.origin.toLowerCase())
  } catch {
    return false
  }
}

export function resolvePayPalReturnOrigin(request?: Pick<FastifyRequest, 'headers'>): string {
  if (request?.headers) {
    const originHeader = typeof request.headers.origin === 'string' ? request.headers.origin.trim() : ''
    if (originHeader && isTrustedReturnOrigin(originHeader)) {
      return originHeader.replace(/\/+$/, '')
    }
    const refererHeader = typeof request.headers.referer === 'string' ? request.headers.referer.trim() : ''
    if (refererHeader) {
      try {
        const refOrigin = new URL(refererHeader).origin
        if (isTrustedReturnOrigin(refOrigin)) return refOrigin.replace(/\/+$/, '')
      } catch {
        /* ignore invalid referer */
      }
    }
    const xfHost = String(request.headers['x-forwarded-host'] ?? request.headers.host ?? '')
      .split(',')[0]
      ?.trim()
    const xfProto = String(request.headers['x-forwarded-proto'] ?? '')
      .split(',')[0]
      ?.trim() || (xfHost.startsWith('localhost') || xfHost.startsWith('127.0.0.1') ? 'http' : 'https')
    if (xfHost) {
      const hostOrigin = `${xfProto}://${xfHost}`
      if (isTrustedReturnOrigin(hostOrigin)) return hostOrigin.replace(/\/+$/, '')
    }
  }
  return siteUrl()
}

let cachedToken: {
  cacheKey: string
  token: string
  expiresAtMs: number
} | null = null

export function clearPayPalTokenCache() {
  cachedToken = null
}

export async function getPayPalAccessToken(fetchImpl: FetchLike = fetch): Promise<string> {
  const clientId = paypalClientId()
  const clientSecret = paypalClientSecret()
  if (!clientId || !clientSecret) {
    throw new Error('PayPal is not configured')
  }
  const baseUrl = paypalBaseUrl()
  const cacheKey = `${baseUrl}:${clientId}`
  if (cachedToken && cachedToken.cacheKey === cacheKey && Date.now() < cachedToken.expiresAtMs) {
    return cachedToken.token
  }

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  const response = await fetchImpl(`${baseUrl}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: 'grant_type=client_credentials',
  })

  const data = (await response.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    error_description?: string
    error?: string
  }
  if (!response.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Could not authenticate with PayPal')
  }

  const ttlMs = Math.max(60, Number(data.expires_in ?? 300) - 60) * 1000
  cachedToken = {
    cacheKey,
    token: data.access_token,
    expiresAtMs: Date.now() + ttlMs,
  }
  return data.access_token
}

type PayPalOrderResponse = {
  id?: string
  status?: string
  name?: string
  message?: string
  details?: Array<{ issue?: string; description?: string }>
  links?: Array<{ href?: string; rel?: string; method?: string }>
  purchase_units?: Array<{
    reference_id?: string
    custom_id?: string
    invoice_id?: string
    amount?: { currency_code?: string; value?: string }
    payments?: {
      captures?: Array<{
        id?: string
        status?: string
        custom_id?: string
        invoice_id?: string
        amount?: { currency_code?: string; value?: string }
      }>
    }
  }>
}

export async function createPayPalOrder(
  input: {
    orderId: string
    amountCents: number
    description: string
    returnUrl: string
    cancelUrl: string
  },
  fetchImpl: FetchLike = fetch,
) {
  const accessToken = await getPayPalAccessToken(fetchImpl)
  const value = (input.amountCents / 100).toFixed(2)

  const response = await fetchImpl(`${paypalBaseUrl()}/v2/checkout/orders`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'PayPal-Request-Id': input.orderId,
    },
    body: JSON.stringify({
      intent: 'CAPTURE',
      purchase_units: [
        {
          reference_id: input.orderId,
          custom_id: input.orderId,
          invoice_id: input.orderId,
          description: input.description.slice(0, 127),
          amount: {
            currency_code: 'USD',
            value,
          },
        },
      ],
      application_context: {
        brand_name: siteName().slice(0, 127),
        landing_page: 'NO_PREFERENCE',
        user_action: 'PAY_NOW',
        return_url: input.returnUrl,
        cancel_url: input.cancelUrl,
      },
    }),
  })

  const data = (await response.json().catch(() => ({}))) as PayPalOrderResponse
  if (!response.ok || !data.id) {
    const detail = data.details?.[0]?.description || data.message
    throw new Error(detail || 'Failed to create PayPal order')
  }

  const approveUrl =
    data.links?.find((link) => link.rel === 'payer-action')?.href ||
    data.links?.find((link) => link.rel === 'approve')?.href ||
    ''
  if (!approveUrl) {
    throw new Error('PayPal did not return an approval URL')
  }

  return {
    id: data.id,
    status: data.status ?? 'CREATED',
    approveUrl,
  }
}

export type CapturedPayPalOrder = {
  paypalOrderId: string
  captureId: string
  status: string
  amountCents: number
  currency: string
  orderId: string | null
}

function parseCompletedPayPalOrder(data: PayPalOrderResponse, fallbackOrderId: string): CapturedPayPalOrder | null {
  const unit = data.purchase_units?.[0]
  const captures = unit?.payments?.captures ?? []
  const completedCapture = captures.find((c) => c.status === 'COMPLETED')
  if (!completedCapture?.id) return null

  const currency = String(completedCapture.amount?.currency_code ?? unit?.amount?.currency_code ?? '').toUpperCase()
  const rawVal = Number(completedCapture.amount?.value ?? unit?.amount?.value ?? 0)
  const amountCents = Number.isFinite(rawVal) ? Math.round(rawVal * 100) : 0
  const orderId =
    completedCapture.custom_id ||
    completedCapture.invoice_id ||
    unit?.custom_id ||
    unit?.invoice_id ||
    unit?.reference_id ||
    null

  return {
    paypalOrderId: data.id || fallbackOrderId,
    captureId: completedCapture.id,
    status: completedCapture.status || data.status || 'COMPLETED',
    amountCents,
    currency,
    orderId,
  }
}

export async function getPayPalOrder(paypalOrderId: string, fetchImpl: FetchLike = fetch): Promise<PayPalOrderResponse> {
  const accessToken = await getPayPalAccessToken(fetchImpl)
  const response = await fetchImpl(`${paypalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
    },
  })
  const data = (await response.json().catch(() => ({}))) as PayPalOrderResponse
  if (!response.ok || !data.id) {
    throw new Error(data.details?.[0]?.description || data.message || 'Could not retrieve PayPal order')
  }
  return data
}

export async function capturePayPalOrder(
  paypalOrderId: string,
  fetchImpl: FetchLike = fetch,
): Promise<{ captured: true; order: CapturedPayPalOrder } | { captured: false; status: string }> {
  const accessToken = await getPayPalAccessToken(fetchImpl)
  const response = await fetchImpl(
    `${paypalBaseUrl()}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: '{}',
    },
  )

  const data = (await response.json().catch(() => ({}))) as PayPalOrderResponse
  if (response.ok) {
    const parsed = parseCompletedPayPalOrder(data, paypalOrderId)
    if (parsed) return { captured: true, order: parsed }
    return { captured: false, status: data.status || 'PENDING' }
  }

  const issue = data.details?.[0]?.issue ?? ''
  if (response.status === 422 && issue === 'ORDER_ALREADY_CAPTURED') {
    const existing = await getPayPalOrder(paypalOrderId, fetchImpl)
    const parsed = parseCompletedPayPalOrder(existing, paypalOrderId)
    if (parsed) return { captured: true, order: parsed }
    return { captured: false, status: existing.status || 'COMPLETED' }
  }

  if (response.status === 422 && issue === 'ORDER_NOT_APPROVED') {
    return { captured: false, status: 'CREATED' }
  }

  throw new Error(data.details?.[0]?.description || data.message || 'PayPal capture failed')
}

export async function verifyPayPalWebhookSignature(
  input: {
    headers: Record<string, string | string[] | undefined>
    webhookEvent: unknown
  },
  fetchImpl: FetchLike = fetch,
): Promise<{ verified: boolean; reason?: string }> {
  const webhookId = paypalWebhookId()
  if (!webhookId) {
    return { verified: false, reason: 'PAYPAL_WEBHOOK_ID is not configured' }
  }

  const h = (name: string) => {
    const raw = input.headers[name] ?? input.headers[name.toLowerCase()]
    return (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? ''
  }

  const authAlgo = h('paypal-auth-algo')
  const certUrl = h('paypal-cert-url')
  const transmissionId = h('paypal-transmission-id')
  const transmissionSig = h('paypal-transmission-sig')
  const transmissionTime = h('paypal-transmission-time')

  if (!authAlgo || !certUrl || !transmissionId || !transmissionSig || !transmissionTime) {
    return { verified: false, reason: 'Missing PayPal webhook signature headers' }
  }

  const accessToken = await getPayPalAccessToken(fetchImpl)
  const response = await fetchImpl(`${paypalBaseUrl()}/v1/notifications/verify-webhook-signature`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      auth_algo: authAlgo,
      cert_url: certUrl,
      transmission_id: transmissionId,
      transmission_sig: transmissionSig,
      transmission_time: transmissionTime,
      webhook_id: webhookId,
      webhook_event: input.webhookEvent,
    }),
  })

  const data = (await response.json().catch(() => ({}))) as { verification_status?: string }
  if (!response.ok || data.verification_status !== 'SUCCESS') {
    return { verified: false, reason: data.verification_status || 'Signature verification failed' }
  }
  return { verified: true }
}

type TopupRow = {
  id: string
  user_id: string
  provider: string
  amount_cents: number
  currency: string
  status: string
  invoice_id: string | null
  invoice_url: string | null
  payment_id: string | null
  order_id: string
  raw_status: string | null
  credited_at: string | null
  credited_usd_cents: number | null
}

export async function createPayPalTopup(
  input: {
    userId: string
    amountDollars: unknown
    origin: string
  },
  fetchImpl: FetchLike = fetch,
) {
  if (!isPayPalConfigured()) {
    throw new Error('PayPal is not configured on this server')
  }
  const minTopupCents = await getMinTopupCents()
  const amountDollars = validatePaymentAmount(input.amountDollars, {
    min: minTopupCents / 100,
    max: 100_000,
    fieldName: 'Top-up amount',
  })
  const amountCents = validateCentsAmount(Math.round(amountDollars * 100), minTopupCents, 10_000_000)

  const paymentId = id('pay')
  const orderId = `topup_${paymentId.replace(/^pay_/, '')}`
  const returnUrl = `${input.origin}/billing?payment=${encodeURIComponent(paymentId)}&paid=1`
  const cancelUrl = `${input.origin}/billing?payment=${encodeURIComponent(paymentId)}&canceled=1`

  const ppOrder = await createPayPalOrder(
    {
      orderId,
      amountCents,
      description: `${siteName()} Wallet Top-Up ($${(amountCents / 100).toFixed(2)} USD)`,
      returnUrl,
      cancelUrl,
    },
    fetchImpl,
  )

  const now = nowIso()
  await db.prepare(
    `INSERT INTO crypto_payments
      (id, user_id, provider, amount_cents, currency, status, invoice_id, invoice_url, pay_currency, pay_amount, order_id, raw_status, created_at, updated_at)
     VALUES (?, ?, 'paypal', ?, 'USD', 'created', ?, ?, 'USD', ?, ?, ?, ?, ?)`,
  ).run(
    paymentId,
    input.userId,
    amountCents,
    ppOrder.id,
    ppOrder.approveUrl,
    (amountCents / 100).toFixed(2),
    orderId,
    ppOrder.status,
    now,
    now,
  )

  await logUserActivity({
    action: 'billing.invoice',
    userId: input.userId,
    target: paymentId,
    meta: { provider: 'paypal', amountCents, orderId, paypalOrderId: ppOrder.id },
  })

  return {
    ok: true as const,
    paymentId,
    orderId,
    invoiceId: ppOrder.id,
    invoiceUrl: ppOrder.approveUrl,
    amountCents,
  }
}

export async function createPayPalSubscriptionPurchase(
  input: {
    userId: string
    planKey: SubscriptionPlanKey
    origin: string
  },
  fetchImpl: FetchLike = fetch,
) {
  if (!isPayPalConfigured()) {
    throw new Error('PayPal is not configured on this server')
  }
  if (input.planKey === 'custom' || !isSubscriptionPlanKey(input.planKey)) {
    throw new Error('Choose a valid subscription plan')
  }
  const plan = await getSubscriptionPlan(input.planKey)
  if (!plan || !plan.enabled) {
    throw new Error('This subscription plan is unavailable')
  }
  const listCents = Math.max(0, Math.round(plan.priceCents))
  const offer = await getActiveSubscriptionOffer(input.userId)
  const amountCents = applyOfferCents(listCents, offer)
  if (amountCents < 1) {
    throw new Error('Invalid subscription plan price')
  }

  const paymentId = id('spay')
  const orderId = `sub_${paymentId.replace(/^spay_/, '')}`
  const returnUrl = `${input.origin}/subscriptions?spay=${encodeURIComponent(paymentId)}&paid=1`
  const cancelUrl = `${input.origin}/subscriptions?spay=${encodeURIComponent(paymentId)}&canceled=1`

  const ppOrder = await createPayPalOrder(
    {
      orderId,
      amountCents,
      description: `${siteName()} ${plan.label} Free-Model Subscription`,
      returnUrl,
      cancelUrl,
    },
    fetchImpl,
  )

  const now = nowIso()
  await db.prepare(
    `INSERT INTO subscription_payments
      (id, user_id, plan_key, amount_cents, asset, status, order_id, invoice_id, price_usd, pay_amount, raw_status, provider, plan_days, plan_kind, plan_token_limit, invoice_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'USD', 'created', ?, ?, ?, ?, ?, 'paypal', ?, ?, ?, ?, ?, ?)`,
  ).run(
    paymentId,
    input.userId,
    plan.key,
    amountCents,
    orderId,
    ppOrder.id,
    amountCents / 100,
    (amountCents / 100).toFixed(2),
    ppOrder.status,
    plan.days,
    plan.kind,
    plan.kind === 'unlimited' ? 0 : plan.tokenLimit,
    ppOrder.approveUrl,
    now,
    now,
  )

  return {
    paymentId,
    orderId,
    planKey: plan.key,
    planLabel: plan.label,
    days: plan.days,
    kind: plan.kind,
    tokenLimit: plan.kind === 'unlimited' ? null : plan.tokenLimit,
    amountUsd: amountCents / 100,
    amountCents,
    invoiceUrl: ppOrder.approveUrl,
    invoiceId: ppOrder.id,
    provider: 'paypal' as const,
  }
}

export async function createPayPalRpmPurchase(
  input: {
    userId: string
    planKey: string
    origin: string
  },
  fetchImpl: FetchLike = fetch,
) {
  if (!isPayPalConfigured()) {
    throw new Error('PayPal is not configured on this server')
  }
  if (!isPaidRpmKey(input.planKey)) {
    throw new Error('Choose a valid paid RPM plan')
  }
  const catalog = await getRpmCatalog()
  const plan = catalog.find((p) => p.key === (input.planKey as RpmPlanKey))
  if (!plan || !plan.enabled || plan.priceCents < 1) {
    throw new Error('This RPM plan is unavailable')
  }

  const paymentId = id('rpmpay')
  const orderId = `rpm_${paymentId.replace(/^rpmpay_/, '')}`
  const returnUrl = `${input.origin}/rpm?rpay=${encodeURIComponent(paymentId)}&paid=1`
  const cancelUrl = `${input.origin}/rpm?rpay=${encodeURIComponent(paymentId)}&canceled=1`

  const ppOrder = await createPayPalOrder(
    {
      orderId,
      amountCents: plan.priceCents,
      description: `${siteName()} ${plan.rpm} RPM Upgrade (30 Days)`,
      returnUrl,
      cancelUrl,
    },
    fetchImpl,
  )

  const now = nowIso()
  await db.prepare(
    `INSERT INTO rpm_payments
      (id, user_id, plan_key, rpm, amount_cents, status, order_id, invoice_id, price_usd, pay_amount, invoice_url, raw_status, provider, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'created', ?, ?, ?, ?, ?, ?, 'paypal', ?, ?)`,
  ).run(
    paymentId,
    input.userId,
    plan.key,
    plan.rpm,
    plan.priceCents,
    orderId,
    ppOrder.id,
    plan.priceCents / 100,
    (plan.priceCents / 100).toFixed(2),
    ppOrder.approveUrl,
    ppOrder.status,
    now,
    now,
  )

  return {
    paymentId,
    orderId,
    invoiceId: ppOrder.id,
    invoiceUrl: ppOrder.approveUrl,
    amountUsd: plan.priceCents / 100,
    rpm: plan.rpm,
    label: `${plan.rpm} RPM`,
  }
}

export async function creditPayPalTopupOrder(input: {
  idOrOrderId: string
  captureId: string
  paidCents?: number
  currency?: string
}) {
  const captureId = input.captureId.trim()
  if (!captureId) throw new Error('PayPal capture ID is required')
  if (input.currency && input.currency.toUpperCase() !== 'USD') {
    throw new Error(`Unsupported PayPal currency: ${input.currency}`)
  }

  const lookup = (await db
    .prepare(
      `SELECT id, user_id, provider, amount_cents, currency, status, invoice_id, invoice_url, payment_id, order_id, raw_status, credited_at, credited_usd_cents
       FROM crypto_payments
       WHERE id = ? OR order_id = ? OR invoice_id = ?
       LIMIT 1`,
    )
    .get(input.idOrOrderId, input.idOrOrderId, input.idOrOrderId)) as TopupRow | undefined

  if (!lookup) return null
  if (input.paidCents != null && input.paidCents !== lookup.amount_cents) {
    throw new Error(`PayPal amount mismatch: expected ${lookup.amount_cents} cents, got ${input.paidCents}`)
  }

  const outcome = await db.transaction(async () => {
    const fresh = (await db
      .prepare(
        `SELECT id, user_id, amount_cents, order_id, credited_at, credited_usd_cents
         FROM crypto_payments WHERE id = ?`,
      )
      .get(lookup.id)) as
      | { id: string; user_id: string; amount_cents: number; order_id: string; credited_at: string | null; credited_usd_cents: number | null }
      | undefined
    if (!fresh) throw new Error('Payment missing')
    if (fresh.credited_at) {
      return {
        ok: true as const,
        already: true as const,
        paymentId: fresh.id,
        userId: fresh.user_id,
        amountCents: fresh.amount_cents,
        creditedCents: fresh.credited_usd_cents ?? fresh.amount_cents,
      }
    }

    await claimPaymentSignatureOrThrow({
      signature: captureId,
      flow: 'topup',
      paymentId: fresh.id,
      userId: fresh.user_id,
    })

    const baseTokens = tokensFromUsdCents(fresh.amount_cents)
    const bonus = await applyCombinedTopupBonus(fresh.user_id, baseTokens)
    const creditedUsdCents = Math.max(fresh.amount_cents, Math.round((bonus.tokens / TOKENS_PER_USD) * 100))
    const when = nowIso()

    const updated = await db
      .prepare(
        `UPDATE crypto_payments
         SET status = 'finished',
             raw_status = 'COMPLETED',
             payment_id = COALESCE(payment_id, ?),
             credited_at = ?,
             credited_usd_cents = ?,
             updated_at = ?
         WHERE id = ? AND credited_at IS NULL`,
      )
      .run(captureId, when, creditedUsdCents, when, fresh.id)

    if (updated.changes !== 1) {
      return {
        ok: true as const,
        already: true as const,
        paymentId: fresh.id,
        userId: fresh.user_id,
        amountCents: fresh.amount_cents,
        creditedCents: creditedUsdCents,
      }
    }

    await db.prepare(`UPDATE users SET balance_tokens = balance_tokens + ? WHERE id = ?`).run(
      bonus.tokens,
      fresh.user_id,
    )

    const note =
      bonus.promoBonusPct > 0
        ? `PayPal top-up · +${formatUsdExact(fresh.amount_cents / 100)} (+${bonus.promoBonusPct}% promo bonus = ${formatUsdExact(creditedUsdCents / 100)})`
        : `PayPal top-up · +${formatUsdExact(fresh.amount_cents / 100)}`

    await db.prepare(
      `INSERT INTO balance_transactions
        (id, user_id, type, amount_cents, amount_tokens, note, status, created_at)
       VALUES (?, ?, 'top_up', ?, ?, ?, 'completed', ?)`,
    ).run(id('txn'), fresh.user_id, creditedUsdCents, bonus.tokens, note, when)

    return {
      ok: true as const,
      already: false as const,
      paymentId: fresh.id,
      userId: fresh.user_id,
      amountCents: fresh.amount_cents,
      creditedCents: creditedUsdCents,
    }
  })()

  if (!outcome.already) {
    try {
      await noteQualifyingTopup(outcome.userId)
    } catch (error) {
      console.error('[promo-event] noteQualifyingTopup failed', error)
    }
    try {
      await tryGrantReferralReward({
        userId: outcome.userId,
        paymentId: outcome.paymentId,
        amountCents: outcome.amountCents,
      })
    } catch (error) {
      console.error('[referral] grant on PayPal topup failed', error)
    }
    try {
      await recordLevelSpend({
        userId: outcome.userId,
        amountCents: outcome.amountCents,
        sourceRef: levelSourceRef('topup', outcome.paymentId),
      })
    } catch (error) {
      console.error('[levels] PayPal topup credit failed', error)
    }
  }

  return outcome
}

export async function creditPayPalSubscriptionOrder(input: {
  idOrOrderId: string
  captureId: string
  paidCents?: number
  currency?: string
}) {
  const captureId = input.captureId.trim()
  if (!captureId) throw new Error('PayPal capture ID is required')
  if (input.currency && input.currency.toUpperCase() !== 'USD') {
    throw new Error(`Unsupported PayPal currency: ${input.currency}`)
  }

  const lookup = (await db
    .prepare(
      `SELECT * FROM subscription_payments
       WHERE id = ? OR order_id = ? OR invoice_id = ?
       LIMIT 1`,
    )
    .get(input.idOrOrderId, input.idOrOrderId, input.idOrOrderId)) as
    | {
        id: string
        user_id: string
        plan_key: string
        amount_cents: number
        order_id: string
        credited_at: string | null
        subscription_id: string | null
        plan_days: number | null
        plan_kind: string | null
        plan_token_limit: number | null
      }
    | undefined

  if (!lookup) return null
  if (input.paidCents != null && input.paidCents !== lookup.amount_cents) {
    throw new Error(`PayPal amount mismatch: expected ${lookup.amount_cents} cents, got ${input.paidCents}`)
  }

  const outcome = await db.transaction(async () => {
    const fresh = (await db
      .prepare(`SELECT * FROM subscription_payments WHERE id = ?`)
      .get(lookup.id)) as typeof lookup | undefined
    if (!fresh) throw new Error('Payment missing')
    if (fresh.credited_at) {
      return {
        ok: true as const,
        already: true as const,
        paymentId: fresh.id,
        userId: fresh.user_id,
        amountCents: fresh.amount_cents,
        subscriptionId: fresh.subscription_id,
        planKey: fresh.plan_key,
      }
    }

    await claimPaymentSignatureOrThrow({
      signature: captureId,
      flow: 'subscription',
      paymentId: fresh.id,
      userId: fresh.user_id,
    })

    const activated = await activateSubscription({
      userId: fresh.user_id,
      planKey: fresh.plan_key,
      source: 'purchase',
      sourceRef: `paypal:${fresh.id}`,
      priceCents: fresh.amount_cents,
      grantedDays: fresh.plan_days,
      grantedKind: fresh.plan_kind,
      grantedTokenLimit: fresh.plan_token_limit,
    })

    await consumeSubscriptionOffer(fresh.user_id)

    const when = nowIso()
    await db.prepare(
      `UPDATE subscription_payments
       SET status = 'finished',
           raw_status = 'COMPLETED',
           payment_id = COALESCE(payment_id, ?),
           credited_at = ?,
           subscription_id = ?,
           updated_at = ?
       WHERE id = ? AND credited_at IS NULL`,
    ).run(captureId, when, activated.subscription.id, when, fresh.id)

    return {
      ok: true as const,
      already: false as const,
      paymentId: fresh.id,
      userId: fresh.user_id,
      amountCents: fresh.amount_cents,
      subscriptionId: activated.subscription.id,
      planKey: fresh.plan_key,
    }
  })()

  if (!outcome.already) {
    try {
      await tryGrantReferralReward({
        userId: outcome.userId,
        paymentId: outcome.paymentId,
        amountCents: outcome.amountCents,
      })
    } catch (error) {
      console.error('[referral] grant on PayPal subscription failed', error)
    }
    try {
      await recordLevelSpend({
        userId: outcome.userId,
        amountCents: outcome.amountCents,
        sourceRef: levelSourceRef('tokens', outcome.paymentId),
      })
    } catch (error) {
      console.error('[levels] PayPal subscription credit failed', error)
    }
  }

  return outcome
}

export async function creditPayPalRpmOrder(input: {
  idOrOrderId: string
  captureId: string
  paidCents?: number
  currency?: string
}) {
  const captureId = input.captureId.trim()
  if (!captureId) throw new Error('PayPal capture ID is required')
  if (input.currency && input.currency.toUpperCase() !== 'USD') {
    throw new Error(`Unsupported PayPal currency: ${input.currency}`)
  }

  const lookup = (await db
    .prepare(
      `SELECT id, order_id, amount_cents, credited_at
       FROM rpm_payments
       WHERE id = ? OR order_id = ? OR invoice_id = ?
       LIMIT 1`,
    )
    .get(input.idOrOrderId, input.idOrOrderId, input.idOrOrderId)) as
    | { id: string; order_id: string; amount_cents: number; credited_at: string | null }
    | undefined

  if (!lookup) return null
  if (input.paidCents != null && input.paidCents !== lookup.amount_cents) {
    throw new Error(`PayPal amount mismatch: expected ${lookup.amount_cents} cents, got ${input.paidCents}`)
  }

  const credited = await creditRpmCryptoOrder(lookup.order_id, captureId)
  if (!credited) return null
  if (!credited.already) {
    await db.prepare(`UPDATE rpm_payments SET raw_status = 'COMPLETED', updated_at = ? WHERE id = ?`).run(
      nowIso(),
      lookup.id,
    )
  }
  return credited
}

const inFlightCaptures = new Map<string, Promise<unknown>>()

async function withCaptureLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlightCaptures.get(key) as Promise<T> | undefined
  if (existing) return existing
  const promise = fn().finally(() => {
    inFlightCaptures.delete(key)
  })
  inFlightCaptures.set(key, promise)
  return promise
}

export async function captureAndCreditTopup(
  paymentId: string,
  userId?: string,
  paypalOrderIdOverride?: string,
  fetchImpl: FetchLike = fetch,
) {
  const row = (await db
    .prepare(`SELECT * FROM crypto_payments WHERE id = ? OR order_id = ? LIMIT 1`)
    .get(paymentId, paymentId)) as TopupRow | undefined
  if (!row || (userId && row.user_id !== userId)) {
    throw new Error('Payment not found')
  }
  if (row.credited_at) {
    return { credited: true as const, already: true as const, status: 'finished', amountCents: row.amount_cents }
  }
  const paypalOrderId = row.invoice_id
  if (!paypalOrderId) {
    throw new Error('PayPal order ID missing on payment record')
  }
  if (paypalOrderIdOverride && paypalOrderIdOverride !== paypalOrderId) {
    throw new Error('PayPal order ID mismatch')
  }

  return withCaptureLock(`topup:${row.id}`, async () => {
    const res = await capturePayPalOrder(paypalOrderId, fetchImpl)
    if (!res.captured) {
      await db.prepare(`UPDATE crypto_payments SET raw_status = ?, updated_at = ? WHERE id = ? AND credited_at IS NULL`).run(
        res.status,
        nowIso(),
        row.id,
      )
      return { credited: false as const, already: false as const, status: res.status.toLowerCase(), amountCents: row.amount_cents }
    }
    if (res.order.orderId && res.order.orderId !== row.order_id) {
      throw new Error('PayPal order reference mismatch')
    }
    const credited = await creditPayPalTopupOrder({
      idOrOrderId: row.id,
      captureId: res.order.captureId,
      paidCents: res.order.amountCents,
      currency: res.order.currency,
    })
    return {
      credited: true as const,
      already: Boolean(credited?.already),
      status: 'finished',
      amountCents: row.amount_cents,
    }
  })
}

export async function captureAndCreditSubscription(
  paymentId: string,
  userId?: string,
  paypalOrderIdOverride?: string,
  fetchImpl: FetchLike = fetch,
) {
  const row = (await db
    .prepare(`SELECT * FROM subscription_payments WHERE id = ? OR order_id = ? LIMIT 1`)
    .get(paymentId, paymentId)) as
    | { id: string; user_id: string; order_id: string; invoice_id: string | null; status: string; credited_at: string | null }
    | undefined
  if (!row || (userId && row.user_id !== userId)) {
    throw new Error('Payment not found')
  }
  if (row.credited_at) {
    return { credited: true as const, already: true as const, status: 'finished' }
  }
  const paypalOrderId = row.invoice_id
  if (!paypalOrderId) {
    throw new Error('PayPal order ID missing on subscription payment')
  }
  if (paypalOrderIdOverride && paypalOrderIdOverride !== paypalOrderId) {
    throw new Error('PayPal order ID mismatch')
  }

  return withCaptureLock(`sub:${row.id}`, async () => {
    const res = await capturePayPalOrder(paypalOrderId, fetchImpl)
    if (!res.captured) {
      await db.prepare(`UPDATE subscription_payments SET raw_status = ?, updated_at = ? WHERE id = ? AND credited_at IS NULL`).run(
        res.status,
        nowIso(),
        row.id,
      )
      return { credited: false as const, already: false as const, status: res.status.toLowerCase() }
    }
    if (res.order.orderId && res.order.orderId !== row.order_id) {
      throw new Error('PayPal order reference mismatch')
    }
    const credited = await creditPayPalSubscriptionOrder({
      idOrOrderId: row.id,
      captureId: res.order.captureId,
      paidCents: res.order.amountCents,
      currency: res.order.currency,
    })
    return {
      credited: true as const,
      already: Boolean(credited?.already),
      status: 'finished',
    }
  })
}

export async function captureAndCreditRpm(
  paymentId: string,
  userId?: string,
  paypalOrderIdOverride?: string,
  fetchImpl: FetchLike = fetch,
) {
  const row = (await db
    .prepare(`SELECT * FROM rpm_payments WHERE id = ? OR order_id = ? LIMIT 1`)
    .get(paymentId, paymentId)) as
    | { id: string; user_id: string; order_id: string; invoice_id: string | null; status: string; credited_at: string | null }
    | undefined
  if (!row || (userId && row.user_id !== userId)) {
    throw new Error('Payment not found')
  }
  if (row.credited_at) {
    return { credited: true as const, already: true as const, status: 'finished' }
  }
  const paypalOrderId = row.invoice_id
  if (!paypalOrderId) {
    throw new Error('PayPal order ID missing on RPM payment')
  }
  if (paypalOrderIdOverride && paypalOrderIdOverride !== paypalOrderId) {
    throw new Error('PayPal order ID mismatch')
  }

  return withCaptureLock(`rpm:${row.id}`, async () => {
    const res = await capturePayPalOrder(paypalOrderId, fetchImpl)
    if (!res.captured) {
      await db.prepare(`UPDATE rpm_payments SET raw_status = ?, updated_at = ? WHERE id = ? AND credited_at IS NULL`).run(
        res.status,
        nowIso(),
        row.id,
      )
      return { credited: false as const, already: false as const, status: res.status.toLowerCase() }
    }
    if (res.order.orderId && res.order.orderId !== row.order_id) {
      throw new Error('PayPal order reference mismatch')
    }
    const credited = await creditPayPalRpmOrder({
      idOrOrderId: row.id,
      captureId: res.order.captureId,
      paidCents: res.order.amountCents,
      currency: res.order.currency,
    })
    return {
      credited: true as const,
      already: Boolean(credited?.already),
      status: 'finished',
    }
  })
}

export async function markPayPalPaymentFailedByRef(idOrOrderId: string, rawStatus: string) {
  const when = nowIso()
  for (const table of ['crypto_payments', 'subscription_payments', 'rpm_payments'] as const) {
    await db.prepare(
      `UPDATE ${table}
       SET status = 'failed', raw_status = ?, updated_at = ?
       WHERE (id = ? OR order_id = ? OR invoice_id = ? OR payment_id = ?)
         AND credited_at IS NULL`,
    ).run(rawStatus, when, idOrOrderId, idOrOrderId, idOrOrderId, idOrOrderId)
  }
}

export async function cancelUnpaidPayPalOrder(input: {
  flow: 'topup' | 'subscription' | 'rpm'
  paymentId: string
  userId: string
}) {
  const table =
    input.flow === 'topup'
      ? 'crypto_payments'
      : input.flow === 'subscription'
        ? 'subscription_payments'
        : 'rpm_payments'
  const when = nowIso()
  await db.prepare(
    `UPDATE ${table}
     SET status = 'failed', raw_status = 'CANCELED', updated_at = ?
     WHERE id = ? AND user_id = ? AND credited_at IS NULL`,
  ).run(when, input.paymentId, input.userId)
}

type PayPalWebhookEventPayload = {
  id?: string
  event_type?: string
  resource?: {
    id?: string
    status?: string
    custom_id?: string
    invoice_id?: string
    amount?: { currency_code?: string; value?: string }
    purchase_units?: Array<{
      reference_id?: string
      custom_id?: string
      invoice_id?: string
    }>
    supplementary_data?: {
      related_ids?: {
        order_id?: string
        capture_id?: string
      }
    }
  }
}

async function findFlowByAnyRef(refs: Array<string | null | undefined>): Promise<{
  flow: 'topup' | 'subscription' | 'rpm'
  id: string
  orderId: string
} | null> {
  for (const rawRef of refs) {
    const ref = rawRef?.trim()
    if (!ref) continue
    const topup = (await db
      .prepare(`SELECT id, order_id FROM crypto_payments WHERE order_id = ? OR invoice_id = ? OR id = ? LIMIT 1`)
      .get(ref, ref, ref)) as { id: string; order_id: string } | undefined
    if (topup) return { flow: 'topup', id: topup.id, orderId: topup.order_id }

    const sub = (await db
      .prepare(`SELECT id, order_id FROM subscription_payments WHERE order_id = ? OR invoice_id = ? OR id = ? LIMIT 1`)
      .get(ref, ref, ref)) as { id: string; order_id: string } | undefined
    if (sub) return { flow: 'subscription', id: sub.id, orderId: sub.order_id }

    const rpm = (await db
      .prepare(`SELECT id, order_id FROM rpm_payments WHERE order_id = ? OR invoice_id = ? OR id = ? LIMIT 1`)
      .get(ref, ref, ref)) as { id: string; order_id: string } | undefined
    if (rpm) return { flow: 'rpm', id: rpm.id, orderId: rpm.order_id }
  }
  return null
}

export async function processPayPalWebhookEvent(
  event: PayPalWebhookEventPayload,
  fetchImpl: FetchLike = fetch,
): Promise<{ handled: boolean; action: string }> {
  const eventType = String(event.event_type ?? '').trim()
  const resource = event.resource ?? {}

  if (eventType === 'PAYMENT.CAPTURE.COMPLETED') {
    const captureId = String(resource.id ?? '').trim()
    if (!captureId) return { handled: false, action: 'missing_capture_id' }

    const currency = String(resource.amount?.currency_code ?? '').toUpperCase()
    const rawVal = Number(resource.amount?.value ?? 0)
    const paidCents = Number.isFinite(rawVal) && rawVal > 0 ? Math.round(rawVal * 100) : undefined

    const match = await findFlowByAnyRef([
      resource.custom_id,
      resource.invoice_id,
      resource.supplementary_data?.related_ids?.order_id,
    ])
    if (!match) return { handled: false, action: 'order_not_found' }

    if (match.flow === 'topup') {
      await creditPayPalTopupOrder({ idOrOrderId: match.id, captureId, paidCents, currency })
    } else if (match.flow === 'subscription') {
      await creditPayPalSubscriptionOrder({ idOrOrderId: match.id, captureId, paidCents, currency })
    } else {
      await creditPayPalRpmOrder({ idOrOrderId: match.id, captureId, paidCents, currency })
    }
    return { handled: true, action: `credited_${match.flow}` }
  }

  if (eventType === 'CHECKOUT.ORDER.APPROVED') {
    const paypalOrderId = String(resource.id ?? '').trim()
    const unit = resource.purchase_units?.[0]
    const match = await findFlowByAnyRef([
      paypalOrderId,
      unit?.custom_id,
      unit?.invoice_id,
      unit?.reference_id,
    ])
    if (!match) return { handled: false, action: 'order_not_found' }

    if (match.flow === 'topup') {
      await captureAndCreditTopup(match.id, undefined, paypalOrderId || undefined, fetchImpl)
    } else if (match.flow === 'subscription') {
      await captureAndCreditSubscription(match.id, undefined, paypalOrderId || undefined, fetchImpl)
    } else {
      await captureAndCreditRpm(match.id, undefined, paypalOrderId || undefined, fetchImpl)
    }
    return { handled: true, action: `captured_${match.flow}` }
  }

  if (
    eventType === 'PAYMENT.CAPTURE.DENIED' ||
    eventType === 'PAYMENT.CAPTURE.DECLINED' ||
    eventType === 'PAYMENT.CAPTURE.REFUNDED' ||
    eventType === 'PAYMENT.CAPTURE.REVERSED'
  ) {
    const refs = [
      resource.custom_id,
      resource.invoice_id,
      resource.supplementary_data?.related_ids?.order_id,
      resource.id,
    ].filter(Boolean) as string[]
    for (const ref of refs) {
      await markPayPalPaymentFailedByRef(ref, eventType)
    }
    return { handled: true, action: `marked_failed_${eventType}` }
  }

  return { handled: false, action: `ignored_${eventType || 'unknown'}` }
}
