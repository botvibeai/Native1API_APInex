import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dbPath = join(
  tmpdir(),
  `gateway-paypal-test-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`,
)
mkdirSync(tmpdir(), { recursive: true })
process.env.DB_PATH = dbPath
process.env.PAYPAL_ENV = 'sandbox'
process.env.PAYPAL_CLIENT_ID = 'test_client_id_sandbox'
process.env.PAYPAL_CLIENT_SECRET = 'test_client_secret_sandbox'
process.env.PAYPAL_WEBHOOK_ID = 'test_webhook_id_sandbox'
process.env.SITE_URL = 'https://native1api.com'

const { db } = await import('../server/db.ts')
const {
  clearPayPalTokenCache,
  createPayPalTopup,
  captureAndCreditTopup,
  createPayPalSubscriptionPurchase,
  captureAndCreditSubscription,
  createPayPalRpmPurchase,
  captureAndCreditRpm,
  cancelUnpaidPayPalOrder,
  creditPayPalTopupOrder,
  paypalBaseUrl,
  paypalEnv,
  processPayPalWebhookEvent,
  verifyPayPalWebhookSignature,
  resolvePayPalReturnOrigin,
} = await import('../server/paypal.ts')
const { TOKENS_PER_USD } = await import('../shared/billing.ts')
const { getAccountRpm, userRpmState } = await import('../server/rpmPlans.ts')
const { getActiveSubscription, getFreeTierAccess, purchaseSubscriptionWithBalance } = await import('../server/subscriptions.ts')
const { grantSubscriptionOffer } = await import('../server/subscriptionOffers.ts')
const { PaymentSignatureConflictError } = await import('../server/paymentSignatures.ts')

async function seedCustomer(userId: string, balanceTokens = 0) {
  await db.prepare(`DELETE FROM crypto_payments WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM subscription_payments WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM rpm_payments WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM balance_transactions WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM user_subscriptions WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM user_subscription_offers WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM users WHERE id = ?`).run(userId)
  await db.prepare(
    `INSERT INTO users (id, name, email, plan, status, balance_cents, balance_tokens, requests, rpm_plan, created_at)
     VALUES (?, ?, ?, 'default', 'active', 0, ?, 0, 'free', datetime('now'))`,
  ).run(userId, userId, `${userId}@example.invalid`, balanceTokens)
}

let globalOrderCounter = 0

function makeMockPayPalFetch(options?: {
  captureAmountValue?: string
  captureCurrency?: string
  verifyStatus?: string
  captureStatusCode?: number
  captureIssue?: string
}) {
  let lastOrderPayload: any = null

  const fetchMock: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/v1/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'mock_pp_token', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    if (url.endsWith('/v2/checkout/orders')) {
      globalOrderCounter += 1
      lastOrderPayload = init?.body ? JSON.parse(String(init.body)) : null
      const ppOrderId = `PP_ORDER_${globalOrderCounter}`
      return new Response(
        JSON.stringify({
          id: ppOrderId,
          status: 'CREATED',
          links: [
            { rel: 'self', href: `https://api-m.sandbox.paypal.com/v2/checkout/orders/${ppOrderId}` },
            { rel: 'approve', href: `https://www.sandbox.paypal.com/checkoutnow?token=${ppOrderId}` },
          ],
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const captureMatch = url.match(/\/v2\/checkout\/orders\/([^/]+)\/capture$/)
    if (captureMatch) {
      const ppOrderId = decodeURIComponent(captureMatch[1])
      if (options?.captureStatusCode && options.captureStatusCode >= 400) {
        return new Response(
          JSON.stringify({
            name: 'UNPROCESSABLE_ENTITY',
            details: [{ issue: options.captureIssue ?? 'CAPTURE_FAILED', description: 'Capture failed' }],
          }),
          { status: options.captureStatusCode, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const unit = lastOrderPayload?.purchase_units?.[0]
      return new Response(
        JSON.stringify({
          id: ppOrderId,
          status: 'COMPLETED',
          purchase_units: [
            {
              reference_id: unit?.reference_id,
              custom_id: unit?.custom_id,
              invoice_id: unit?.invoice_id,
              payments: {
                captures: [
                  {
                    id: `CAP_${ppOrderId}`,
                    status: 'COMPLETED',
                    custom_id: unit?.custom_id,
                    invoice_id: unit?.invoice_id,
                    amount: {
                      currency_code: options?.captureCurrency ?? unit?.amount?.currency_code ?? 'USD',
                      value: options?.captureAmountValue ?? unit?.amount?.value ?? '5.00',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const getOrderMatch = url.match(/\/v2\/checkout\/orders\/([^/]+)$/)
    if (getOrderMatch) {
      const ppOrderId = decodeURIComponent(getOrderMatch[1])
      const unit = lastOrderPayload?.purchase_units?.[0]
      return new Response(
        JSON.stringify({
          id: ppOrderId,
          status: 'COMPLETED',
          purchase_units: [
            {
              reference_id: unit?.reference_id,
              custom_id: unit?.custom_id,
              invoice_id: unit?.invoice_id,
              payments: {
                captures: [
                  {
                    id: `CAP_${ppOrderId}`,
                    status: 'COMPLETED',
                    custom_id: unit?.custom_id,
                    invoice_id: unit?.invoice_id,
                    amount: {
                      currency_code: options?.captureCurrency ?? unit?.amount?.currency_code ?? 'USD',
                      value: options?.captureAmountValue ?? unit?.amount?.value ?? '5.00',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    if (url.endsWith('/v1/notifications/verify-webhook-signature')) {
      return new Response(
        JSON.stringify({ verification_status: options?.verifyStatus ?? 'SUCCESS' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    return new Response('{}', { status: 404 })
  }) as typeof fetch

  return { fetchMock, getLastOrderPayload: () => lastOrderPayload }
}

test('resolvePayPalReturnOrigin accepts trusted hosts and rejects untrusted origins', () => {
  assert.equal(
    resolvePayPalReturnOrigin({ headers: { origin: 'https://native1api.com' } }),
    'https://native1api.com',
  )
  assert.equal(
    resolvePayPalReturnOrigin({ headers: { origin: 'https://preview-abc.run.app' } }),
    'https://preview-abc.run.app',
  )
  assert.equal(
    resolvePayPalReturnOrigin({ headers: { origin: 'https://evil.attacker.invalid' } }),
    'https://native1api.com',
  )
})

test('top-up creates PayPal USD order, captures once, credits balance_tokens + ledger, and prevents double credit', async () => {
  clearPayPalTokenCache()
  await seedCustomer('u_pp_topup')
  const { fetchMock, getLastOrderPayload } = makeMockPayPalFetch()

  const created = await createPayPalTopup(
    { userId: 'u_pp_topup', amountDollars: 10, origin: 'https://native1api.com' },
    fetchMock,
  )
  assert.equal(created.ok, true)
  assert.equal(created.amountCents, 1000)
  assert.ok(created.invoiceUrl.startsWith('https://www.sandbox.paypal.com/'))
  const sent = getLastOrderPayload()
  assert.equal(sent.purchase_units[0].amount.currency_code, 'USD')
  assert.equal(sent.purchase_units[0].amount.value, '10.00')
  assert.ok(sent.application_context.return_url.startsWith('https://native1api.com/billing?payment='))

  const cap1 = await captureAndCreditTopup(created.paymentId, 'u_pp_topup', created.invoiceId, fetchMock)
  assert.equal(cap1.credited, true)
  assert.equal(cap1.already, false)

  // Capture a second time: idempotent, no double credit
  const cap2 = await captureAndCreditTopup(created.paymentId, 'u_pp_topup', created.invoiceId, fetchMock)
  assert.equal(cap2.credited, true)
  assert.equal(cap2.already, true)

  const user = await db.prepare(`SELECT balance_tokens FROM users WHERE id = 'u_pp_topup'`).get() as { balance_tokens: number }
  assert.equal(user.balance_tokens, 10 * TOKENS_PER_USD)

  const txns = await db
    .prepare(`SELECT type, amount_cents, amount_tokens FROM balance_transactions WHERE user_id = 'u_pp_topup'`)
    .all() as Array<{ type: string; amount_cents: number; amount_tokens: number }>
  assert.equal(txns.length, 1)
  assert.equal(txns[0].type, 'top_up')
  assert.equal(txns[0].amount_cents, 1000)
  assert.equal(txns[0].amount_tokens, 10 * TOKENS_PER_USD)
})

test('rejects paid amount mismatch and currency mismatch on PayPal capture', async () => {
  clearPayPalTokenCache()
  await seedCustomer('u_pp_mismatch')
  const { fetchMock } = makeMockPayPalFetch({ captureAmountValue: '1.00' })

  const created = await createPayPalTopup(
    { userId: 'u_pp_mismatch', amountDollars: 20, origin: 'https://native1api.com' },
    fetchMock,
  )

  await assert.rejects(
    () => captureAndCreditTopup(created.paymentId, 'u_pp_mismatch', created.invoiceId, fetchMock),
    /amount mismatch/i,
  )

  const eurMock = makeMockPayPalFetch({ captureCurrency: 'EUR' })
  await assert.rejects(
    async () =>
      await creditPayPalTopupOrder({
        idOrOrderId: created.paymentId,
        captureId: 'CAP_EUR_TEST',
        paidCents: 2000,
        currency: 'EUR',
      }),
    /Unsupported PayPal currency/,
  )
  void eurMock
})

test('subscription checkout applies single-use offer, captures via PayPal, activates tier, and consumes offer', async () => {
  clearPayPalTokenCache()
  await seedCustomer('u_pp_sub')
  await grantSubscriptionOffer({
    userId: 'u_pp_sub',
    promoId: 'promo_pp_test',
    mode: 'percent',
    value: 50,
    unit: 'hours',
    amount: 24,
  })
  const { fetchMock } = makeMockPayPalFetch()

  const created = await createPayPalSubscriptionPurchase(
    { userId: 'u_pp_sub', planKey: 'day7', origin: 'https://native1api.com' },
    fetchMock,
  )
  assert.equal(created.provider, 'paypal')
  assert.equal(created.amountCents, 500) // $10.00 * 50% off = $5.00

  const captured = await captureAndCreditSubscription(created.paymentId, 'u_pp_sub', created.invoiceId, fetchMock)
  assert.equal(captured.credited, true)
  assert.equal(captured.already, false)

  const active = await getActiveSubscription('u_pp_sub')
  assert.ok(active)
  assert.equal(active.planKey, 'day7')
  const access = await getFreeTierAccess('u_pp_sub')
  assert.equal(access.mode, 'subscription')

  // Offer should be deleted/consumed on credit
  const offerRow = await db
    .prepare(`SELECT user_id FROM user_subscription_offers WHERE user_id = 'u_pp_sub'`)
    .get()
  assert.equal(offerRow, undefined)
})

test('subscription balance checkout deducts wallet balance and activates plan immediately', async () => {
  await seedCustomer('u_bal_sub', 10 * TOKENS_PER_USD)
  const result = await purchaseSubscriptionWithBalance({ userId: 'u_bal_sub', planKey: 'day1' })
  assert.equal(result.credited, true)
  assert.equal(result.provider, 'balance')
  assert.equal(result.amountCents, 500)

  const user = await db.prepare(`SELECT balance_tokens FROM users WHERE id = 'u_bal_sub'`).get() as { balance_tokens: number }
  assert.equal(user.balance_tokens, 5 * TOKENS_PER_USD)
  assert.equal((await getFreeTierAccess('u_bal_sub')).mode, 'subscription')
})

test('RPM checkout creates order from catalog price, upgrades to 30/60 RPM, and handles ORDER_ALREADY_CAPTURED', async () => {
  clearPayPalTokenCache()
  await seedCustomer('u_pp_rpm')
  const { fetchMock } = makeMockPayPalFetch()

  const created = await createPayPalRpmPurchase(
    { userId: 'u_pp_rpm', planKey: 'high', origin: 'https://native1api.com' },
    fetchMock,
  )
  assert.equal(created.rpm, 60)
  assert.equal(created.amountUsd, 20)

  // Simulate PayPal returning 422 ORDER_ALREADY_CAPTURED on capture retry -> falls back to GET order
  const alreadyCapturedFetch = makeMockPayPalFetch({
    captureStatusCode: 422,
    captureIssue: 'ORDER_ALREADY_CAPTURED',
    captureAmountValue: '20.00',
  }).fetchMock

  const cap = await captureAndCreditRpm(created.paymentId, 'u_pp_rpm', created.invoiceId, alreadyCapturedFetch)
  assert.equal(cap.credited, true)

  const rpmState = await getAccountRpm('u_pp_rpm')
  assert.equal(rpmState.rpm, 60)
  assert.equal(rpmState.planKey, 'high')
  assert.equal((await userRpmState('u_pp_rpm')).paypalEnabled, true)
})

test('anti-replay rejects reusing same PayPal capture ID across different payment flows', async () => {
  clearPayPalTokenCache()
  await seedCustomer('u_pp_replay')
  const { fetchMock } = makeMockPayPalFetch()

  const topup = await createPayPalTopup(
    { userId: 'u_pp_replay', amountDollars: 5, origin: 'https://native1api.com' },
    fetchMock,
  )
  await captureAndCreditTopup(topup.paymentId, 'u_pp_replay', topup.invoiceId, fetchMock)

  const topup2 = await createPayPalTopup(
    { userId: 'u_pp_replay', amountDollars: 5, origin: 'https://native1api.com' },
    fetchMock,
  )

  await assert.rejects(
    async () =>
      await creditPayPalTopupOrder({
        idOrOrderId: topup2.paymentId,
        captureId: `CAP_${topup.invoiceId}`,
        paidCents: 500,
        currency: 'USD',
      }),
    PaymentSignatureConflictError,
  )
})

test('webhook signature verification fails without headers/bad signature and PAYMENT.CAPTURE.COMPLETED credits cleanly', async () => {
  clearPayPalTokenCache()
  await seedCustomer('u_pp_hook')
  const { fetchMock } = makeMockPayPalFetch({ verifyStatus: 'SUCCESS' })

  const missingHeaders = await verifyPayPalWebhookSignature(
    { headers: {}, webhookEvent: { event_type: 'PAYMENT.CAPTURE.COMPLETED' } },
    fetchMock,
  )
  assert.equal(missingHeaders.verified, false)

  const badSigFetch = makeMockPayPalFetch({ verifyStatus: 'FAILURE' }).fetchMock
  const validHeaders = {
    'paypal-auth-algo': 'SHA256withRSA',
    'paypal-cert-url': 'https://api.sandbox.paypal.com/v1/notifications/certs/CERT',
    'paypal-transmission-id': 'trans_123',
    'paypal-transmission-sig': 'sig_abc',
    'paypal-transmission-time': new Date().toISOString(),
  }
  const badVerify = await verifyPayPalWebhookSignature(
    { headers: validHeaders, webhookEvent: { event_type: 'PAYMENT.CAPTURE.COMPLETED' } },
    badSigFetch,
  )
  assert.equal(badVerify.verified, false)

  const okVerify = await verifyPayPalWebhookSignature(
    { headers: validHeaders, webhookEvent: { event_type: 'PAYMENT.CAPTURE.COMPLETED' } },
    fetchMock,
  )
  assert.equal(okVerify.verified, true)

  const created = await createPayPalTopup(
    { userId: 'u_pp_hook', amountDollars: 15, origin: 'https://native1api.com' },
    fetchMock,
  )

  const webhookResult = await processPayPalWebhookEvent({
    id: 'WH_EVT_1',
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: {
      id: 'CAP_WEBHOOK_15USD',
      custom_id: created.orderId,
      amount: { currency_code: 'USD', value: '15.00' },
      supplementary_data: { related_ids: { order_id: created.invoiceId } },
    },
  })
  assert.equal(webhookResult.handled, true)
  assert.equal(webhookResult.action, 'credited_topup')

  const user = await db.prepare(`SELECT balance_tokens FROM users WHERE id = 'u_pp_hook'`).get() as { balance_tokens: number }
  assert.equal(user.balance_tokens, 15 * TOKENS_PER_USD)

  // Canceling an unpaid order marks it failed; canceling a credited order leaves it finished
  const unpaid = await createPayPalTopup(
    { userId: 'u_pp_hook', amountDollars: 5, origin: 'https://native1api.com' },
    fetchMock,
  )
  await cancelUnpaidPayPalOrder({ flow: 'topup', paymentId: unpaid.paymentId, userId: 'u_pp_hook' })
  await cancelUnpaidPayPalOrder({ flow: 'topup', paymentId: created.paymentId, userId: 'u_pp_hook' })

  const unpaidRow = await db.prepare(`SELECT status FROM crypto_payments WHERE id = ?`).get(unpaid.paymentId) as { status: string }
  const paidRow = await db.prepare(`SELECT status, credited_at FROM crypto_payments WHERE id = ?`).get(created.paymentId) as {
    status: string
    credited_at: string | null
  }
  assert.equal(unpaidRow.status, 'failed')
  assert.equal(paidRow.status, 'finished')
  assert.ok(paidRow.credited_at)
})

test('PAYPAL_ENV=live routes requests to https://api-m.paypal.com', () => {
  const prev = process.env.PAYPAL_ENV
  try {
    process.env.PAYPAL_ENV = 'live'
    assert.equal(paypalEnv(), 'live')
    assert.equal(paypalBaseUrl(), 'https://api-m.paypal.com')

    process.env.PAYPAL_ENV = 'sandbox'
    assert.equal(paypalEnv(), 'sandbox')
    assert.equal(paypalBaseUrl(), 'https://api-m.sandbox.paypal.com')
  } finally {
    process.env.PAYPAL_ENV = prev
  }
})

