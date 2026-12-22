import {
  CRYPTO_ASSET_META,
  CRYPTO_INVOICE_TTL_MS,
  buildExplorerTxUrl,
  chainScopedSignatureKey,
  defaultCryptoWallets,
  getCryptoAssetMeta,
  isCryptoAssetKey,
  isValidCryptoTxHash,
  isValidWalletAddressForChain,
  normalizeCryptoTxHash,
  type CryptoAssetKey,
  type CryptoAssetMeta,
  type CryptoWalletConfig,
} from '../shared/cryptoWallets.js'
import { TOKENS_PER_USD, formatUsdExact, tokensFromUsdCents } from '../shared/billing.js'
import { isOpenPaymentStatus, normalizePaymentUiStatus, paymentStatusLabel } from '../shared/paymentStatus.js'
import { isPaidRpmKey, RPM_PLAN_DAYS, type RpmPlanKey } from '../shared/rpm.js'
import { isSubscriptionPlanKey, type SubscriptionPlanKey } from '../shared/subscriptions.js'
import { levelSourceRef, recordLevelSpend } from './accountLevels.js'
import { validateCentsAmount, validatePaymentAmount } from './crypto.js'
import { db, getMinTopupCents, getSetting, id, nowIso, setSetting, tableExists } from './db.js'
import { claimPaymentSignatureOrThrow, findSignatureClaim, signatureConflict } from './paymentSignatures.js'
import { applyCombinedTopupBonus } from './promoBonus.js'
import { noteQualifyingTopup } from './promoEvents.js'
import { tryGrantReferralReward } from './referrals.js'
import { getRpmCatalog } from './rpmPlans.js'
import { formatRawAmount, usdToRawAmount } from './solanaPrices.js'
import { applyOfferCents, consumeSubscriptionOffer, getActiveSubscriptionOffer } from './subscriptionOffers.js'
import { activateSubscription, getSubscriptionPlan } from './subscriptions.js'
import { logUserActivity } from './userActivityLog.js'
import {
  findMatchingIncomingTransferOnChain,
  getCryptoAssetUsdPrice,
  verifyCryptoTransactionOnChain,
} from './cryptoVerify.js'

const SETTINGS_KEY = 'crypto_wallets_v1'
const AUTO_POLL_COOLDOWN_MS = 4_000
const lastAutoPollAt = new Map<string, number>()

export type CryptoFlow = 'topup' | 'subscription' | 'rpm'

export type PublicCryptoWallet = {
  key: CryptoAssetKey
  token: CryptoAssetMeta['token']
  network: string
  networkFull: string
  chain: CryptoAssetMeta['chain']
  address: string
  decimals: number
  displayDecimals: number
  accentColor: string
  stablecoin: boolean
}

export type CryptoCashierInvoice = {
  id: string
  orderId: string
  flow: CryptoFlow
  title: string
  planKey?: string | null
  assetKey: CryptoAssetKey
  token: string
  network: string
  networkFull: string
  chain: CryptoAssetMeta['chain']
  address: string
  amountCents: number
  amountUsd: number
  payAmount: string
  expectedRawAmount: string
  priceUsd: number
  txHash: string | null
  explorerUrl: string | null
  senderNote: string | null
  status: string
  statusLabel: string
  uiStatus: ReturnType<typeof normalizePaymentUiStatus>
  confirming: boolean
  credited: boolean
  createdAt: string
  expiresAt: string
}

type StoredWalletPatch = {
  key?: string
  enabled?: boolean
  address?: string
}

export async function getCryptoWallets(): Promise<CryptoWalletConfig[]> {
  const defaults = defaultCryptoWallets()
  const raw = await getSetting(SETTINGS_KEY, '')
  if (!raw) return defaults
  try {
    const parsed = JSON.parse(raw) as StoredWalletPatch[]
    if (!Array.isArray(parsed)) return defaults
    const byKey = new Map(
      parsed
        .filter((item) => item && typeof item.key === 'string')
        .map((item) => [String(item.key).toLowerCase(), item]),
    )
    return defaults.map((def) => {
      const saved = byKey.get(def.key)
      if (!saved) return def
      const addr = typeof saved.address === 'string' && saved.address.trim() ? saved.address.trim() : def.defaultAddress
      return {
        ...def,
        enabled: saved.enabled !== false && Boolean(addr),
        address: addr,
      }
    })
  } catch {
    return defaults
  }
}

export async function saveCryptoWallets(
  input: Array<{ key: string; enabled?: boolean; address?: string }>,
  actorEmail: string,
): Promise<CryptoWalletConfig[]> {
  const current = await getCryptoWallets()
  const next: CryptoWalletConfig[] = current.map((existing) => {
    const patch = input.find((row) => String(row?.key ?? '').toLowerCase() === existing.key)
    if (!patch) return existing
    const address = String(patch.address ?? existing.address).trim()
    const enabled = patch.enabled !== false
    if (enabled || address.length > 0) {
      if (!isValidWalletAddressForChain(existing.chain, address)) {
        throw new Error(`Invalid ${existing.networkFull} wallet address for ${existing.token}`)
      }
    }
    return {
      ...existing,
      enabled,
      address,
    }
  })

  const payload = next.map((row) => ({
    key: row.key,
    enabled: row.enabled,
    address: row.address,
  }))
  await setSetting(SETTINGS_KEY, JSON.stringify(payload))

  try {
    await db
      .prepare(
        `INSERT INTO audit_logs (id, actor_email, action, target, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id('audit'),
        actorEmail,
        'settings.crypto_wallets_updated',
        SETTINGS_KEY,
        JSON.stringify(payload),
        nowIso(),
      )
  } catch {
    // non-fatal if audit table unavailable in isolated test
  }

  return next
}

export async function getEnabledCryptoWalletsPublic(): Promise<PublicCryptoWallet[]> {
  const wallets = await getCryptoWallets()
  return wallets
    .filter((w) => w.enabled && isValidWalletAddressForChain(w.chain, w.address))
    .map((w) => ({
      key: w.key,
      token: w.token,
      network: w.network,
      networkFull: w.networkFull,
      chain: w.chain,
      address: w.address,
      decimals: w.decimals,
      displayDecimals: w.displayDecimals,
      accentColor: w.accentColor,
      stablecoin: w.stablecoin,
    }))
}

async function resolveEnabledWallet(assetKey: string): Promise<CryptoWalletConfig> {
  if (!isCryptoAssetKey(assetKey)) {
    throw new Error('Unsupported cryptocurrency selected')
  }
  const wallets = await getCryptoWallets()
  const wallet = wallets.find((w) => w.key === assetKey)
  if (!wallet || !wallet.enabled || !isValidWalletAddressForChain(wallet.chain, wallet.address)) {
    throw new Error('This cryptocurrency is currently unavailable')
  }
  return wallet
}

async function getActiveQuotedRawSet(address: string, assetKey: CryptoAssetKey): Promise<Set<string>> {
  const used = new Set<string>()
  const now = nowIso()
  try {
    const rows = (await db
      .prepare(
        `SELECT expected_raw_amount FROM crypto_payments
         WHERE provider = 'crypto' AND pay_currency = ? AND pay_address = ?
           AND credited_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
         UNION ALL
         SELECT expected_raw_amount FROM subscription_payments
         WHERE provider = 'crypto' AND asset = ? AND treasury = ?
           AND credited_at IS NULL AND (expires_at IS NULL OR expires_at > ?)
         UNION ALL
         SELECT expected_raw_amount FROM rpm_payments
         WHERE provider = 'crypto' AND asset = ? AND treasury = ?
           AND credited_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`,
      )
      .all(assetKey, address, now, assetKey, address, now, assetKey, address, now)) as Array<{
      expected_raw_amount: string | null
    }>
    for (const r of rows) {
      if (r.expected_raw_amount) used.add(r.expected_raw_amount)
    }
  } catch {
    // ignore
  }
  return used
}

async function allocateUniqueCryptoQuote(
  wallet: CryptoWalletConfig,
  amountCents: number,
  fetchImpl = fetch,
): Promise<{ priceUsd: number; expectedRaw: bigint; payAmount: string }> {
  const price = await getCryptoAssetUsdPrice(wallet.key, fetchImpl)
  const amountUsd = amountCents / 100
  const baseRaw = usdToRawAmount(amountUsd, price.usd, wallet.decimals)
  const stepUnit = 10n ** BigInt(Math.max(0, wallet.decimals - wallet.displayDecimals))
  // Align base down cleanly to displayDecimals precision
  const alignedBase = (baseRaw / stepUnit) * stepUnit
  const used = await getActiveQuotedRawSet(wallet.address, wallet.key)

  // Subtract 1..9899 micro-display steps (~$0.0001..$0.0099 discount on stablecoins) so
  // concurrent invoices at the same USD amount never collide on the same shared address.
  const seed = Math.floor(Math.random() * 9_000) + 100
  for (let attempt = 0; attempt < 250; attempt += 1) {
    const offsetSteps = BigInt(((seed + attempt * 37) % 9_800) + 50)
    const subtract = offsetSteps * stepUnit
    const candidate =
      alignedBase > subtract + stepUnit * 100n ? alignedBase - subtract : alignedBase + BigInt(attempt + 1) * stepUnit
    const rawStr = candidate.toString()
    if (!used.has(rawStr)) {
      return {
        priceUsd: price.usd,
        expectedRaw: candidate,
        payAmount: formatRawAmount(candidate, wallet.decimals, wallet.displayDecimals),
      }
    }
  }

  const fallbackRaw = alignedBase + stepUnit
  return {
    priceUsd: price.usd,
    expectedRaw: fallbackRaw,
    payAmount: formatRawAmount(fallbackRaw, wallet.decimals, wallet.displayDecimals),
  }
}

export async function createCryptoTopupInvoice(
  input: { userId: string; amountDollars: unknown; asset: string },
  fetchImpl = fetch,
): Promise<CryptoCashierInvoice> {
  const wallet = await resolveEnabledWallet(input.asset)
  const minTopupCents = await getMinTopupCents()
  const amountDollars = validatePaymentAmount(input.amountDollars, {
    min: minTopupCents / 100,
    max: 100_000,
    fieldName: 'Top-up amount',
  })
  const amountCents = validateCentsAmount(Math.round(amountDollars * 100), minTopupCents, 10_000_000)

  const quote = await allocateUniqueCryptoQuote(wallet, amountCents, fetchImpl)
  const paymentId = id('pay')
  const orderId = `topup_${paymentId.replace(/^pay_/, '')}`
  const createdAt = nowIso()
  const expiresAt = new Date(Date.now() + CRYPTO_INVOICE_TTL_MS).toISOString()

  await db
    .prepare(
      `INSERT INTO crypto_payments
        (id, user_id, provider, amount_cents, currency, status, invoice_id, invoice_url,
         pay_currency, pay_amount, order_id, raw_status, pay_address, pay_network,
         expected_raw_amount, token_contract, price_usd, expires_at, created_at, updated_at)
       VALUES (?, ?, 'crypto', ?, 'USD', 'waiting', ?, NULL, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      paymentId,
      input.userId,
      amountCents,
      orderId,
      wallet.key,
      quote.payAmount,
      orderId,
      wallet.address,
      wallet.networkFull,
      quote.expectedRaw.toString(),
      wallet.contract,
      quote.priceUsd,
      expiresAt,
      createdAt,
      createdAt,
    )

  await logUserActivity({
    action: 'billing.invoice',
    userId: input.userId,
    target: paymentId,
    meta: { provider: 'crypto', asset: wallet.key, amountCents, orderId, payAmount: quote.payAmount },
  })

  return {
    id: paymentId,
    orderId,
    flow: 'topup',
    title: `Balance top-up ${formatUsdExact(amountCents / 100)}`,
    planKey: null,
    assetKey: wallet.key,
    token: wallet.token,
    network: wallet.network,
    networkFull: wallet.networkFull,
    chain: wallet.chain,
    address: wallet.address,
    amountCents,
    amountUsd: amountCents / 100,
    payAmount: quote.payAmount,
    expectedRawAmount: quote.expectedRaw.toString(),
    priceUsd: quote.priceUsd,
    txHash: null,
    explorerUrl: null,
    senderNote: null,
    status: 'waiting',
    statusLabel: paymentStatusLabel('waiting'),
    uiStatus: 'pending',
    confirming: false,
    credited: false,
    createdAt,
    expiresAt,
  }
}

export async function createCryptoSubscriptionInvoice(
  input: { userId: string; planKey: string; asset: string },
  fetchImpl = fetch,
): Promise<CryptoCashierInvoice> {
  const wallet = await resolveEnabledWallet(input.asset)
  if (!isSubscriptionPlanKey(input.planKey) || input.planKey === 'custom') {
    throw new Error('Choose a valid subscription plan')
  }
  const plan = await getSubscriptionPlan(input.planKey as SubscriptionPlanKey)
  if (!plan || !plan.enabled) {
    throw new Error('This subscription plan is unavailable')
  }
  const listCents = Math.max(0, Math.round(plan.priceCents))
  const offer = await getActiveSubscriptionOffer(input.userId)
  const amountCents = applyOfferCents(listCents, offer)
  if (amountCents < 1) {
    throw new Error('Invalid subscription plan price')
  }

  const quote = await allocateUniqueCryptoQuote(wallet, amountCents, fetchImpl)
  const paymentId = id('spay')
  const orderId = `sub_${paymentId.replace(/^spay_/, '')}`
  const createdAt = nowIso()
  const expiresAt = new Date(Date.now() + CRYPTO_INVOICE_TTL_MS).toISOString()

  await db
    .prepare(
      `INSERT INTO subscription_payments
        (id, user_id, plan_key, amount_cents, asset, status, order_id, invoice_id,
         expected_raw_amount, token_mint, price_usd, treasury, pay_amount, raw_status,
         provider, plan_days, plan_kind, plan_token_limit, pay_network, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, 'waiting', 'crypto', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      paymentId,
      input.userId,
      plan.key,
      amountCents,
      wallet.key,
      orderId,
      orderId,
      quote.expectedRaw.toString(),
      wallet.contract,
      quote.priceUsd,
      wallet.address,
      quote.payAmount,
      plan.days,
      plan.kind,
      plan.kind === 'unlimited' ? 0 : plan.tokenLimit,
      wallet.networkFull,
      expiresAt,
      createdAt,
      createdAt,
    )

  return {
    id: paymentId,
    orderId,
    flow: 'subscription',
    title: `${plan.label} Subscription`,
    planKey: plan.key,
    assetKey: wallet.key,
    token: wallet.token,
    network: wallet.network,
    networkFull: wallet.networkFull,
    chain: wallet.chain,
    address: wallet.address,
    amountCents,
    amountUsd: amountCents / 100,
    payAmount: quote.payAmount,
    expectedRawAmount: quote.expectedRaw.toString(),
    priceUsd: quote.priceUsd,
    txHash: null,
    explorerUrl: null,
    senderNote: null,
    status: 'waiting',
    statusLabel: paymentStatusLabel('waiting'),
    uiStatus: 'pending',
    confirming: false,
    credited: false,
    createdAt,
    expiresAt,
  }
}

export async function createCryptoRpmInvoice(
  input: { userId: string; planKey: string; asset: string },
  fetchImpl = fetch,
): Promise<CryptoCashierInvoice> {
  const wallet = await resolveEnabledWallet(input.asset)
  if (!isPaidRpmKey(input.planKey)) {
    throw new Error('Choose a valid paid RPM plan')
  }
  const catalog = await getRpmCatalog()
  const plan = catalog.find((p) => p.key === (input.planKey as RpmPlanKey))
  if (!plan || !plan.enabled || plan.priceCents < 1) {
    throw new Error('This RPM plan is unavailable')
  }

  const quote = await allocateUniqueCryptoQuote(wallet, plan.priceCents, fetchImpl)
  const paymentId = id('rpmpay')
  const orderId = `rpm_${paymentId.replace(/^rpmpay_/, '')}`
  const createdAt = nowIso()
  const expiresAt = new Date(Date.now() + CRYPTO_INVOICE_TTL_MS).toISOString()

  await db
    .prepare(
      `INSERT INTO rpm_payments
        (id, user_id, plan_key, rpm, amount_cents, status, order_id, invoice_id,
         expected_raw_amount, token_mint, price_usd, treasury, pay_amount, raw_status,
         provider, asset, pay_network, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?, ?, ?, 'waiting', 'crypto', ?, ?, ?, ?, ?)`,
    )
    .run(
      paymentId,
      input.userId,
      plan.key,
      plan.rpm,
      plan.priceCents,
      orderId,
      orderId,
      quote.expectedRaw.toString(),
      wallet.contract,
      quote.priceUsd,
      wallet.address,
      quote.payAmount,
      wallet.key,
      wallet.networkFull,
      expiresAt,
      createdAt,
      createdAt,
    )

  return {
    id: paymentId,
    orderId,
    flow: 'rpm',
    title: `${plan.rpm} RPM Upgrade (30 Days)`,
    planKey: plan.key,
    assetKey: wallet.key,
    token: wallet.token,
    network: wallet.network,
    networkFull: wallet.networkFull,
    chain: wallet.chain,
    address: wallet.address,
    amountCents: plan.priceCents,
    amountUsd: plan.priceCents / 100,
    payAmount: quote.payAmount,
    expectedRawAmount: quote.expectedRaw.toString(),
    priceUsd: quote.priceUsd,
    txHash: null,
    explorerUrl: null,
    senderNote: null,
    status: 'waiting',
    statusLabel: paymentStatusLabel('waiting'),
    uiStatus: 'pending',
    confirming: false,
    credited: false,
    createdAt,
    expiresAt,
  }
}

async function creditCryptoTopupOrder(input: {
  paymentId: string
  scopedSignature: string
  rawTxHash?: string | null
  actuallyPaid?: string | null
}) {
  const outcome = await db.transaction(async () => {
    const fresh = (await db
      .prepare(
        `SELECT id, user_id, amount_cents, pay_currency, pay_network, credited_at, credited_usd_cents
         FROM crypto_payments WHERE id = ?`,
      )
      .get(input.paymentId)) as
      | {
          id: string
          user_id: string
          amount_cents: number
          pay_currency: string | null
          pay_network: string | null
          credited_at: string | null
          credited_usd_cents: number | null
        }
      | undefined
    if (!fresh) throw new Error('Payment not found')
    if (fresh.credited_at) {
      return {
        already: true as const,
        userId: fresh.user_id,
        amountCents: fresh.amount_cents,
        creditedCents: fresh.credited_usd_cents ?? fresh.amount_cents,
      }
    }

    await claimPaymentSignatureOrThrow({
      signature: input.scopedSignature,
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
             raw_status = 'finished',
             payment_id = COALESCE(NULLIF(?, ''), payment_id),
             actually_paid = COALESCE(?, actually_paid),
             credited_usd_cents = ?,
             credited_at = ?,
             updated_at = ?
         WHERE id = ? AND credited_at IS NULL`,
      )
      .run(input.rawTxHash ?? '', input.actuallyPaid ?? null, creditedUsdCents, when, when, fresh.id)

    if (updated.changes !== 1) {
      return {
        already: true as const,
        userId: fresh.user_id,
        amountCents: fresh.amount_cents,
        creditedCents: creditedUsdCents,
      }
    }

    await db.prepare(`UPDATE users SET balance_tokens = balance_tokens + ? WHERE id = ?`).run(
      bonus.tokens,
      fresh.user_id,
    )

    const meta = getCryptoAssetMeta(fresh.pay_currency)
    const label = meta ? `${meta.token} · ${meta.network}` : 'Crypto'
    const note =
      bonus.promoBonusPct > 0
        ? `${label} top-up · +${formatUsdExact(fresh.amount_cents / 100)} (+${bonus.promoBonusPct}% promo bonus = ${formatUsdExact(creditedUsdCents / 100)})`
        : `${label} top-up · +${formatUsdExact(fresh.amount_cents / 100)}`

    await db
      .prepare(
        `INSERT INTO balance_transactions
          (id, user_id, type, amount_cents, amount_tokens, note, status, created_at)
         VALUES (?, ?, 'top_up', ?, ?, ?, 'completed', ?)`,
      )
      .run(id('txn'), fresh.user_id, creditedUsdCents, bonus.tokens, note, when)

    return {
      already: false as const,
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
        paymentId: input.paymentId,
        amountCents: outcome.amountCents,
      })
    } catch (error) {
      console.error('[referral] grant on crypto topup failed', error)
    }
    try {
      await recordLevelSpend({
        userId: outcome.userId,
        amountCents: outcome.amountCents,
        sourceRef: levelSourceRef('topup', input.paymentId),
      })
    } catch (error) {
      console.error('[levels] crypto topup credit failed', error)
    }
  }

  return outcome
}

async function creditCryptoSubscriptionOrder(input: {
  paymentId: string
  scopedSignature: string
  rawTxHash?: string | null
}) {
  const outcome = await db.transaction(async () => {
    const fresh = (await db
      .prepare(`SELECT * FROM subscription_payments WHERE id = ?`)
      .get(input.paymentId)) as
      | {
          id: string
          user_id: string
          plan_key: string
          amount_cents: number
          credited_at: string | null
          subscription_id: string | null
          plan_days: number | null
          plan_kind: string | null
          plan_token_limit: number | null
        }
      | undefined
    if (!fresh) throw new Error('Payment not found')
    if (fresh.credited_at) {
      return { already: true as const, userId: fresh.user_id, amountCents: fresh.amount_cents }
    }

    await claimPaymentSignatureOrThrow({
      signature: input.scopedSignature,
      flow: 'subscription',
      paymentId: fresh.id,
      userId: fresh.user_id,
    })

    const activated = await activateSubscription({
      userId: fresh.user_id,
      planKey: fresh.plan_key,
      source: 'purchase',
      sourceRef: `crypto:${fresh.id}`,
      priceCents: fresh.amount_cents,
      grantedDays: fresh.plan_days,
      grantedKind: fresh.plan_kind,
      grantedTokenLimit: fresh.plan_token_limit,
    })

    await consumeSubscriptionOffer(fresh.user_id)

    const when = nowIso()
    await db
      .prepare(
        `UPDATE subscription_payments
         SET status = 'finished',
             raw_status = 'finished',
             payment_id = COALESCE(NULLIF(?, ''), payment_id),
             credited_at = ?,
             subscription_id = ?,
             updated_at = ?
         WHERE id = ? AND credited_at IS NULL`,
      )
      .run(input.rawTxHash ?? '', when, activated.subscription.id, when, fresh.id)

    return { already: false as const, userId: fresh.user_id, amountCents: fresh.amount_cents }
  })()

  if (!outcome.already) {
    try {
      await tryGrantReferralReward({
        userId: outcome.userId,
        paymentId: input.paymentId,
        amountCents: outcome.amountCents,
      })
    } catch (error) {
      console.error('[referral] grant on crypto subscription failed', error)
    }
    try {
      await recordLevelSpend({
        userId: outcome.userId,
        amountCents: outcome.amountCents,
        sourceRef: levelSourceRef('tokens', input.paymentId),
      })
    } catch (error) {
      console.error('[levels] crypto subscription credit failed', error)
    }
  }

  return outcome
}

async function creditCryptoRpmOrder(input: {
  paymentId: string
  scopedSignature: string
  rawTxHash?: string | null
}) {
  const outcome = await db.transaction(async () => {
    const fresh = (await db
      .prepare(`SELECT * FROM rpm_payments WHERE id = ?`)
      .get(input.paymentId)) as
      | {
          id: string
          user_id: string
          plan_key: string
          rpm: number
          amount_cents: number
          credited_at: string | null
        }
      | undefined
    if (!fresh) throw new Error('Payment not found')
    if (fresh.credited_at) {
      return { already: true as const, userId: fresh.user_id, amountCents: fresh.amount_cents }
    }

    await claimPaymentSignatureOrThrow({
      signature: input.scopedSignature,
      flow: 'rpm',
      paymentId: fresh.id,
      userId: fresh.user_id,
    })

    const current = (await db
      .prepare(`SELECT rpm_plan, rpm_expires_at FROM users WHERE id = ?`)
      .get(fresh.user_id)) as { rpm_plan: string | null; rpm_expires_at: string | null } | undefined
    const currentMs = current?.rpm_expires_at ? Date.parse(current.rpm_expires_at) : NaN
    const baseMs =
      current?.rpm_plan === fresh.plan_key && Number.isFinite(currentMs) && currentMs > Date.now()
        ? currentMs
        : Date.now()
    const expiresAt = new Date(baseMs + RPM_PLAN_DAYS * 24 * 60 * 60 * 1000).toISOString()

    await db
      .prepare(`UPDATE users SET rpm_plan = ?, rpm_expires_at = ? WHERE id = ?`)
      .run(fresh.plan_key, expiresAt, fresh.user_id)
    await db.prepare(`DELETE FROM rpm_grants WHERE user_id = ?`).run(fresh.user_id)

    const when = nowIso()
    await db
      .prepare(
        `UPDATE rpm_payments
         SET status = 'finished',
             raw_status = 'finished',
             payment_id = COALESCE(NULLIF(?, ''), payment_id),
             credited_at = ?,
             updated_at = ?
         WHERE id = ? AND credited_at IS NULL`,
      )
      .run(input.rawTxHash ?? '', when, when, fresh.id)

    return { already: false as const, userId: fresh.user_id, amountCents: fresh.amount_cents }
  })()

  if (!outcome.already) {
    try {
      await tryGrantReferralReward({
        userId: outcome.userId,
        paymentId: input.paymentId,
        amountCents: outcome.amountCents,
      })
    } catch (error) {
      console.error('[referral] grant on crypto rpm failed', error)
    }
    try {
      await recordLevelSpend({
        userId: outcome.userId,
        amountCents: outcome.amountCents,
        sourceRef: levelSourceRef('rpm', input.paymentId),
      })
    } catch (error) {
      console.error('[levels] crypto rpm credit failed', error)
    }
  }

  return outcome
}

async function creditCryptoFlowOrder(input: {
  flow: CryptoFlow
  paymentId: string
  scopedSignature: string
  rawTxHash?: string | null
  actuallyPaid?: string | null
}) {
  if (input.flow === 'topup') {
    return creditCryptoTopupOrder(input)
  }
  if (input.flow === 'subscription') {
    return creditCryptoSubscriptionOrder(input)
  }
  return creditCryptoRpmOrder(input)
}

type RawInvoiceRow = {
  id: string
  user_id: string
  order_id: string
  provider: string | null
  amount_cents: number
  asset_key: string | null
  address: string | null
  pay_amount: string | null
  expected_raw_amount: string | null
  price_usd: number | null
  payment_id: string | null
  sender_note: string | null
  status: string
  credited_at: string | null
  expires_at: string | null
  created_at: string
  plan_key?: string | null
  rpm?: number | null
}

async function loadInvoiceRow(flow: CryptoFlow, paymentId: string): Promise<RawInvoiceRow | null> {
  if (flow === 'topup') {
    const row = (await db
      .prepare(
        `SELECT id, user_id, order_id, provider, amount_cents, pay_currency AS asset_key,
                pay_address AS address, pay_amount, expected_raw_amount, price_usd,
                payment_id, sender_note, status, credited_at, expires_at, created_at
         FROM crypto_payments WHERE id = ? OR order_id = ? LIMIT 1`,
      )
      .get(paymentId, paymentId)) as RawInvoiceRow | undefined
    return row ?? null
  }
  if (flow === 'subscription') {
    const row = (await db
      .prepare(
        `SELECT id, user_id, order_id, provider, amount_cents, asset AS asset_key,
                treasury AS address, pay_amount, expected_raw_amount, price_usd,
                payment_id, sender_note, status, credited_at, expires_at, created_at, plan_key
         FROM subscription_payments WHERE id = ? OR order_id = ? LIMIT 1`,
      )
      .get(paymentId, paymentId)) as RawInvoiceRow | undefined
    return row ?? null
  }
  const row = (await db
    .prepare(
      `SELECT id, user_id, order_id, provider, amount_cents, asset AS asset_key,
              treasury AS address, pay_amount, expected_raw_amount, price_usd,
              payment_id, sender_note, status, credited_at, expires_at, created_at, plan_key, rpm
       FROM rpm_payments WHERE id = ? OR order_id = ? LIMIT 1`,
    )
    .get(paymentId, paymentId)) as RawInvoiceRow | undefined
  return row ?? null
}

function tableForFlow(flow: CryptoFlow): string {
  if (flow === 'topup') return 'crypto_payments'
  if (flow === 'subscription') return 'subscription_payments'
  return 'rpm_payments'
}

function formatCashierInvoice(flow: CryptoFlow, row: RawInvoiceRow): CryptoCashierInvoice | null {
  const meta = getCryptoAssetMeta(row.asset_key)
  if (!meta) return null
  const effectiveStatus = row.credited_at ? 'finished' : row.status
  const uiStatus = normalizePaymentUiStatus(effectiveStatus)
  const expiresAt =
    row.expires_at ?? new Date(Date.parse(row.created_at) + CRYPTO_INVOICE_TTL_MS).toISOString()
  const title =
    flow === 'topup'
      ? `Balance top-up ${formatUsdExact(row.amount_cents / 100)}`
      : flow === 'subscription'
        ? `${row.plan_key?.toUpperCase() ?? 'Free-Model'} Subscription`
        : `${row.rpm ?? ''} RPM Upgrade (30 Days)`.trim()
  return {
    id: row.id,
    orderId: row.order_id,
    flow,
    title,
    planKey: row.plan_key ?? null,
    assetKey: meta.key,
    token: meta.token,
    network: meta.network,
    networkFull: meta.networkFull,
    chain: meta.chain,
    address: row.address ?? meta.defaultAddress,
    amountCents: row.amount_cents,
    amountUsd: row.amount_cents / 100,
    payAmount: row.pay_amount ?? '0',
    expectedRawAmount: row.expected_raw_amount ?? '0',
    priceUsd: row.price_usd ?? 1,
    txHash: row.payment_id,
    explorerUrl: buildExplorerTxUrl(meta.key, row.payment_id),
    senderNote: row.sender_note ?? null,
    status: effectiveStatus,
    statusLabel: paymentStatusLabel(effectiveStatus),
    uiStatus,
    confirming: !row.credited_at && uiStatus === 'confirming',
    credited: Boolean(row.credited_at),
    createdAt: row.created_at,
    expiresAt,
  }
}

export async function getCryptoInvoiceState(
  input: { flow: CryptoFlow; paymentId: string; userId: string; checkOnChain?: boolean },
  fetchImpl = fetch,
): Promise<CryptoCashierInvoice | null> {
  let row = await loadInvoiceRow(input.flow, input.paymentId)
  if (!row || row.user_id !== input.userId || row.provider !== 'crypto') return null
  const meta = getCryptoAssetMeta(row.asset_key)
  if (!meta) return null

  const expiresAt =
    row.expires_at ?? new Date(Date.parse(row.created_at) + CRYPTO_INVOICE_TTL_MS).toISOString()

  if (!row.credited_at && row.status === 'waiting' && Date.now() >= Date.parse(expiresAt)) {
    const table = tableForFlow(input.flow)
    await db
      .prepare(`UPDATE ${table} SET status = 'expired', raw_status = 'expired', updated_at = ? WHERE id = ? AND credited_at IS NULL`)
      .run(nowIso(), row.id)
    row = (await loadInvoiceRow(input.flow, row.id)) ?? row
  }

  const shouldCheck =
    input.checkOnChain !== false &&
    !row.credited_at &&
    isOpenPaymentStatus(row.status) &&
    Boolean(row.address) &&
    Boolean(row.expected_raw_amount)

  if (shouldCheck) {
    const lastPoll = lastAutoPollAt.get(row.id) ?? 0
    if (Date.now() - lastPoll >= AUTO_POLL_COOLDOWN_MS || fetchImpl !== fetch) {
      lastAutoPollAt.set(row.id, Date.now())
      const expectedRaw = BigInt(row.expected_raw_amount!)
      if (row.payment_id && isValidCryptoTxHash(meta.chain, row.payment_id)) {
        const outcome = await verifyCryptoTransactionOnChain(
          {
            assetKey: meta.key,
            txHash: row.payment_id,
            destinationAddress: row.address!,
            expectedRawAmount: expectedRaw,
            createdAtIso: row.created_at,
          },
          fetchImpl,
        )
        if (outcome.status === 'confirmed') {
          const scopedSig = chainScopedSignatureKey(meta.chain, outcome.txHash)
          const conflict = await signatureConflict(scopedSig, row.id)
          if (!conflict) {
            await creditCryptoFlowOrder({
              flow: input.flow,
              paymentId: row.id,
              scopedSignature: scopedSig,
              rawTxHash: outcome.txHash,
              actuallyPaid: formatRawAmount(outcome.receivedRaw, meta.decimals, meta.displayDecimals),
            })
            row = (await loadInvoiceRow(input.flow, row.id)) ?? row
          }
        }
      } else {
        const match = await findMatchingIncomingTransferOnChain(
          {
            assetKey: meta.key,
            destinationAddress: row.address!,
            expectedRawAmount: expectedRaw,
            createdAtIso: row.created_at,
            isAlreadyClaimedTx: async (hash) => {
              const claim = await findSignatureClaim(chainScopedSignatureKey(meta.chain, hash))
              return Boolean(claim)
            },
          },
          fetchImpl,
        )
        if (match) {
          const scopedSig = chainScopedSignatureKey(meta.chain, match.txHash)
          const conflict = await signatureConflict(scopedSig, row.id)
          if (!conflict) {
            await creditCryptoFlowOrder({
              flow: input.flow,
              paymentId: row.id,
              scopedSignature: scopedSig,
              rawTxHash: match.txHash,
              actuallyPaid: formatRawAmount(match.receivedRaw, meta.decimals, meta.displayDecimals),
            })
            row = (await loadInvoiceRow(input.flow, row.id)) ?? row
          }
        }
      }
    }
  }

  return formatCashierInvoice(input.flow, row)
}

export async function submitCryptoInvoiceTx(
  input: {
    flow: CryptoFlow
    paymentId: string
    userId: string
    txHash: string
    senderNote?: string
  },
  fetchImpl = fetch,
): Promise<{
  credited: boolean
  confirming: boolean
  message: string
  invoice: CryptoCashierInvoice
}> {
  let row = await loadInvoiceRow(input.flow, input.paymentId)
  if (!row || row.user_id !== input.userId || row.provider !== 'crypto') {
    throw new Error('Crypto invoice not found')
  }
  const meta = getCryptoAssetMeta(row.asset_key)
  if (!meta) throw new Error('Invalid crypto asset')

  if (row.credited_at) {
    const formatted = formatCashierInvoice(input.flow, row)!
    return {
      credited: true,
      confirming: false,
      message: 'Payment already verified and credited.',
      invoice: formatted,
    }
  }

  if (normalizePaymentUiStatus(row.status) === 'failed') {
    throw new Error('This invoice was closed or rejected. Please create a new invoice.')
  }

  if (!isValidCryptoTxHash(meta.chain, input.txHash)) {
    throw new Error(`Invalid ${meta.networkFull} transaction hash / signature format`)
  }

  const normalizedHash = normalizeCryptoTxHash(meta.chain, input.txHash)
  const scopedSig = chainScopedSignatureKey(meta.chain, normalizedHash)
  const conflict = await signatureConflict(scopedSig, row.id)
  if (conflict) {
    throw new Error('This transaction hash has already been used for another payment')
  }

  const cleanNote = String(input.senderNote ?? '').trim().slice(0, 240) || null
  const table = tableForFlow(input.flow)
  await db
    .prepare(
      `UPDATE ${table}
       SET payment_id = ?, sender_note = COALESCE(?, sender_note),
           status = 'confirming', raw_status = 'submitted', updated_at = ?
       WHERE id = ? AND credited_at IS NULL`,
    )
    .run(normalizedHash, cleanNote, nowIso(), row.id)

  const expectedRaw = BigInt(row.expected_raw_amount ?? '1')
  const check = await verifyCryptoTransactionOnChain(
    {
      assetKey: meta.key,
      txHash: normalizedHash,
      destinationAddress: row.address ?? meta.defaultAddress,
      expectedRawAmount: expectedRaw,
      createdAtIso: row.created_at,
    },
    fetchImpl,
  )

  if (check.status === 'invalid') {
    // Keep TX stored as confirming only if user wants admin review? Reject blatant mismatches immediately
    throw new Error(check.reason)
  }

  if (check.status === 'confirmed') {
    await creditCryptoFlowOrder({
      flow: input.flow,
      paymentId: row.id,
      scopedSignature: scopedSig,
      rawTxHash: check.txHash,
      actuallyPaid: formatRawAmount(check.receivedRaw, meta.decimals, meta.displayDecimals),
    })
    row = (await loadInvoiceRow(input.flow, row.id)) ?? row
    return {
      credited: true,
      confirming: false,
      message: 'On-chain transfer verified and credited.',
      invoice: formatCashierInvoice(input.flow, row)!,
    }
  }

  row = (await loadInvoiceRow(input.flow, row.id)) ?? row
  return {
    credited: false,
    confirming: true,
    message: `${check.reason}. Saved for auto-confirmation & admin review.`,
    invoice: formatCashierInvoice(input.flow, row)!,
  }
}

export type AdminCryptoOrderRow = {
  id: string
  orderId: string
  flow: CryptoFlow
  userId: string
  userEmail: string
  amountCents: number
  amountUsd: number
  assetKey: string
  token: string
  network: string
  address: string
  payAmount: string
  txHash: string | null
  explorerUrl: string | null
  senderNote: string | null
  status: string
  uiStatus: string
  creditedAt: string | null
  createdAt: string
}

export async function listAdminCryptoPayments(limit = 40): Promise<AdminCryptoOrderRow[]> {
  const results: AdminCryptoOrderRow[] = []
  const queries: Array<{ flow: CryptoFlow; sql: string }> = [
    {
      flow: 'topup',
      sql: `SELECT p.id, p.order_id, p.user_id, u.email AS user_email, p.amount_cents,
                   p.pay_currency AS asset_key, p.pay_address AS address, p.pay_amount,
                   p.payment_id AS tx_hash, p.sender_note, p.status, p.credited_at, p.created_at
            FROM crypto_payments p
            LEFT JOIN users u ON u.id = p.user_id
            WHERE p.provider = 'crypto'
            ORDER BY p.created_at DESC LIMIT ?`,
    },
    {
      flow: 'subscription',
      sql: `SELECT p.id, p.order_id, p.user_id, u.email AS user_email, p.amount_cents,
                   p.asset AS asset_key, p.treasury AS address, p.pay_amount,
                   p.payment_id AS tx_hash, p.sender_note, p.status, p.credited_at, p.created_at
            FROM subscription_payments p
            LEFT JOIN users u ON u.id = p.user_id
            WHERE p.provider = 'crypto'
            ORDER BY p.created_at DESC LIMIT ?`,
    },
    {
      flow: 'rpm',
      sql: `SELECT p.id, p.order_id, p.user_id, u.email AS user_email, p.amount_cents,
                   p.asset AS asset_key, p.treasury AS address, p.pay_amount,
                   p.payment_id AS tx_hash, p.sender_note, p.status, p.credited_at, p.created_at
            FROM rpm_payments p
            LEFT JOIN users u ON u.id = p.user_id
            WHERE p.provider = 'crypto'
            ORDER BY p.created_at DESC LIMIT ?`,
    },
  ]

  for (const q of queries) {
    const table = tableForFlow(q.flow)
    if (!(await tableExists(table))) continue
    const rows = (await db.prepare(q.sql).all(limit)) as Array<{
      id: string
      order_id: string
      user_id: string
      user_email: string | null
      amount_cents: number
      asset_key: string | null
      address: string | null
      pay_amount: string | null
      tx_hash: string | null
      sender_note: string | null
      status: string
      credited_at: string | null
      created_at: string
    }>
    for (const r of rows) {
      const meta = getCryptoAssetMeta(r.asset_key)
      const effectiveStatus = r.credited_at ? 'finished' : r.status
      results.push({
        id: r.id,
        orderId: r.order_id,
        flow: q.flow,
        userId: r.user_id,
        userEmail: r.user_email ?? r.user_id,
        amountCents: r.amount_cents,
        amountUsd: r.amount_cents / 100,
        assetKey: meta?.key ?? (r.asset_key || 'crypto'),
        token: meta?.token ?? (r.asset_key || 'CRYPTO').toUpperCase(),
        network: meta?.network ?? 'Crypto',
        address: r.address ?? meta?.defaultAddress ?? '',
        payAmount: r.pay_amount ?? '0',
        txHash: r.tx_hash,
        explorerUrl: buildExplorerTxUrl(r.asset_key, r.tx_hash),
        senderNote: r.sender_note,
        status: effectiveStatus,
        uiStatus: normalizePaymentUiStatus(effectiveStatus),
        creditedAt: r.credited_at,
        createdAt: r.created_at,
      })
    }
  }

  return results
    .sort((a, b) => {
      const rank = (s: string) => (s === 'confirming' ? 0 : s === 'waiting' ? 1 : 2)
      const diff = rank(a.status) - rank(b.status)
      return diff !== 0 ? diff : b.createdAt.localeCompare(a.createdAt)
    })
    .slice(0, limit)
}

export async function adminReviewCryptoPayment(
  input: {
    flow: CryptoFlow
    paymentId: string
    action: 'verify' | 'approve' | 'reject'
    actorEmail: string
    reason?: string
  },
  fetchImpl = fetch,
) {
  const row = await loadInvoiceRow(input.flow, input.paymentId)
  if (!row || row.provider !== 'crypto') throw new Error('Crypto payment not found')
  const meta = getCryptoAssetMeta(row.asset_key)
  if (!meta) throw new Error('Invalid crypto asset on payment')

  if (input.action === 'reject') {
    if (row.credited_at) throw new Error('Cannot reject an already credited payment')
    const table = tableForFlow(input.flow)
    await db
      .prepare(`UPDATE ${table} SET status = 'failed', raw_status = 'rejected_by_admin', updated_at = ? WHERE id = ? AND credited_at IS NULL`)
      .run(nowIso(), row.id)
    await db
      .prepare(`INSERT INTO audit_logs (id, actor_email, action, target, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(
        id('audit'),
        input.actorEmail,
        'crypto.payment_rejected',
        row.id,
        JSON.stringify({ flow: input.flow, reason: input.reason ?? 'Rejected by admin' }),
        nowIso(),
      )
    return { ok: true as const, status: 'failed' }
  }

  if (row.credited_at) {
    return { ok: true as const, already: true as const, status: 'finished' }
  }

  if (input.action === 'verify') {
    const refreshed = await getCryptoInvoiceState(
      { flow: input.flow, paymentId: row.id, userId: row.user_id, checkOnChain: true },
      fetchImpl,
    )
    if (refreshed?.credited) {
      return { ok: true as const, credited: true as const, status: 'finished' }
    }
    throw new Error('Transfer is not confirmed on-chain yet. Use Approve only after confirming funds in your wallet.')
  }

  // action === 'approve': manual admin confirmation fallback
  const txHash = row.payment_id?.trim()
  const scopedSig =
    txHash && isValidCryptoTxHash(meta.chain, txHash)
      ? chainScopedSignatureKey(meta.chain, txHash)
      : `admin_manual:${row.id}`

  const conflict = await signatureConflict(scopedSig, row.id)
  if (conflict) {
    throw new Error('This transaction hash was already credited to another payment')
  }

  await creditCryptoFlowOrder({
    flow: input.flow,
    paymentId: row.id,
    scopedSignature: scopedSig,
    rawTxHash: txHash || `manual_${row.id}`,
  })

  await db
    .prepare(`INSERT INTO audit_logs (id, actor_email, action, target, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(
      id('audit'),
      input.actorEmail,
      'crypto.payment_approved',
      row.id,
      JSON.stringify({ flow: input.flow, txHash: txHash ?? null, amountCents: row.amount_cents }),
      nowIso(),
    )

  return { ok: true as const, credited: true as const, status: 'finished' }
}
