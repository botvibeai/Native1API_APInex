import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import { useCustomer } from '../auth/CustomerContext'
import { CryptoAssetSelector, CryptoCashier } from '../components/CryptoCashier'
import { useToast } from '../components/Toast'
import {
  userApi,
  type CryptoCashierInvoice,
  type CryptoWalletOption,
  type SubscriptionPlanOption,
  type SubscriptionsResponse,
} from '../auth/userApi'
import { formatFullTokenCount, formatTokenCount, formatUsdExact, tokensFromUsd, usdFromTokens } from '../../shared/billing'
import { isTopLevelWindow, sanitizePayPalCheckoutUrl } from '../lib/safePayPalUrl'

import './Subscriptions.css'

function formatCountdown(expiresAt: string, now: number) {
  const left = Math.max(0, Date.parse(expiresAt) - now)
  const total = Math.floor(left / 1000)
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (days > 0) return `${days}d ${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
}

function money(usd: number) {
  return Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`
}

function allowance(plan: SubscriptionPlanOption) {
  if (plan.kind === 'unlimited') return 'Unlimited'
  return formatTokenCount(plan.tokenLimit ?? 0)
}

export function Subscriptions() {
  const { user, refresh } = useCustomer()
  const { toast } = useToast()
  const [data, setData] = useState<SubscriptionsResponse | null>(null)
  const [selected, setSelected] = useState('')
  const [payMethod, setPayMethod] = useState<'crypto' | 'paypal' | 'balance'>('crypto')
  const [selectedAsset, setSelectedAsset] = useState<CryptoWalletOption['key']>('usdt_tron')
  const [activeCryptoInvoice, setActiveCryptoInvoice] = useState<CryptoCashierInvoice | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [pendingCheckoutUrl, setPendingCheckoutUrl] = useState<string | null>(null)
  const [watchId, setWatchId] = useState<string | null>(null)
  const [watchToken, setWatchToken] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const load = useCallback(async () => {
    const next = await userApi.subscriptions()
    setData(next)
    return next
  }, [])

  useEffect(() => {
    let cancelled = false
    load()
      .then((next) => {
        if (cancelled) return
        const featured = next.plans?.find((plan) => plan.isFeatured) ?? next.plans?.[0]
        if (featured) setSelected(featured.key)
        const firstCrypto = next.cryptoAssets?.[0]
        if (firstCrypto) {
          setSelectedAsset(firstCrypto.key)
          setPayMethod('crypto')
        } else if (next.paypalEnabled || next.payMethods?.includes('paypal')) {
          setPayMethod('paypal')
        } else {
          setPayMethod('balance')
        }
      })
      .catch((reason) => {
        if (!cancelled) toast(reason instanceof Error ? reason.message : 'Could not load subscriptions', 'error')
      })
    return () => {
      cancelled = true
    }
  }, [load, toast])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const spay = params.get('spay')
    const token = params.get('token') || undefined
    const canceled = params.get('canceled') === '1'
    if (!spay) return

    window.history.replaceState({}, '', '/subscriptions')

    if (canceled) {
      void userApi.cancelSubscription(spay).catch(() => undefined)
      toast('Payment canceled', 'info')
      setBanner('Checkout canceled. Your subscription is unchanged.')
      setPendingCheckoutUrl(null)
      setWatchId(null)
      return
    }

    setWatchId(spay)
    setWatchToken(token ?? null)
    setPendingCheckoutUrl(null)
    setBanner('Confirming PayPal payment and activating subscription…')

    userApi
      .captureSubscription(spay, token)
      .then((res) => {
        if (res.credited) {
          toast('Subscription activated')
          setBanner('Subscription activated!')
          setWatchId(null)
          setWatchToken(null)
          void load()
          void refresh()
        }
      })
      .catch((reason) => {
        const msg = reason instanceof Error ? reason.message : 'Could not capture PayPal payment'
        setBanner(msg)
        toast(msg, 'error')
        setWatchId(null)
        setWatchToken(null)
      })
  }, [load, refresh, toast])

  useEffect(() => {
    if (!watchId) {
      if (pollRef.current) clearInterval(pollRef.current)
      pollRef.current = null
      return
    }
    let inFlight = false
    const tick = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const status = await userApi.subscriptionPaymentStatus(watchId, watchToken ?? undefined)
        if (status.credited) {
          toast('Subscription activated')
          setBanner('Subscription activated!')
          setPendingCheckoutUrl(null)
          setWatchId(null)
          setWatchToken(null)
          void load()
          void refresh()
          return
        }
        if (status.status === 'failed' || status.status === 'expired') {
          setBanner('Payment did not complete. Please try again.')
          setPendingCheckoutUrl(null)
          setWatchId(null)
          setWatchToken(null)
        }
      } catch {
        // keep polling quietly
      } finally {
        inFlight = false
      }
    }
    pollRef.current = setInterval(() => {
      void tick()
    }, 2000)
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [load, refresh, toast, watchId, watchToken])

  const plans = data?.plans ?? []
  const access = data?.access ?? null
  const plan = useMemo(() => {
    const list = data?.plans ?? []
    return list.find((item) => item.key === selected) ?? list[0] ?? null
  }, [data?.plans, selected])
  const subscribed = access?.mode === 'subscription'
  const offerActive = Boolean(data?.offer && Date.parse(data.offer.expiresAt) > now)
  const cryptoAssets = useMemo(() => data?.cryptoAssets ?? [], [data?.cryptoAssets])
  const cryptoEnabled = Boolean(data?.cryptoEnabled && cryptoAssets.length > 0)
  const paypalEnabled = Boolean(data?.paypalEnabled || data?.payMethods?.includes('paypal'))
  const walletUsd = usdFromTokens(user.balanceTokens)
  const enoughBalance = Boolean(plan && Math.floor(user.balanceTokens) >= tokensFromUsd(plan.priceUsd))

  const handlePurchase = async () => {
    if (!plan || submitting) return
    if (payMethod === 'crypto') {
      if (!cryptoEnabled) {
        toast('Crypto payments are currently unavailable', 'error')
        return
      }
      setSubmitting(true)
      setPendingCheckoutUrl(null)
      try {
        const res = await userApi.createCryptoSubscription(plan.key, selectedAsset)
        setActiveCryptoInvoice(res.invoice)
        setBanner(null)
      } catch (reason) {
        const msg = reason instanceof Error ? reason.message : 'Could not create crypto invoice'
        toast(msg, 'error')
        setBanner(msg)
      } finally {
        setSubmitting(false)
      }
      return
    }
    if (payMethod === 'paypal' && !paypalEnabled) {
      toast('PayPal is not configured on this server', 'error')
      return
    }
    if (payMethod === 'balance' && !enoughBalance) {
      toast('Insufficient USD balance. Please top up first.', 'error')
      return
    }
    setSubmitting(true)
    setPendingCheckoutUrl(null)
    try {
      const res = await userApi.createSubscriptionPurchase({
        plan: plan.key,
        method: payMethod,
      })
      if (res.credited) {
        toast('Subscription activated')
        setBanner(`${plan.label} subscription activated using your USD balance.`)
        void load()
        void refresh()
        return
      }
      const safeUrl = sanitizePayPalCheckoutUrl(res.invoiceUrl)
      if (!safeUrl) {
        throw new Error('Invalid PayPal checkout URL')
      }
      setWatchId(res.paymentId)
      setWatchToken(null)
      setPendingCheckoutUrl(safeUrl)
      setBanner(`PayPal order created for ${plan.label}. Complete approval in PayPal.`)
      if (isTopLevelWindow()) {
        window.location.assign(safeUrl)
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Could not complete purchase'
      toast(msg, 'error')
      setBanner(msg)
    } finally {
      setSubmitting(false)
    }
  }

  const handleCheckStatus = async () => {
    if (!watchId) return
    try {
      const res = await userApi.captureSubscription(watchId, watchToken ?? undefined)
      if (res.credited) {
        toast('Subscription activated')
        setBanner('Subscription activated!')
        setPendingCheckoutUrl(null)
        setWatchId(null)
        setWatchToken(null)
        void load()
        void refresh()
      } else {
        setBanner('Payment has not been approved in PayPal yet.')
      }
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Could not check payment status', 'error')
    }
  }

  return (
    <div className="page subscriptions-page">
      <div className="studio-hero-header">
        <div className="studio-hero-title-group">
          <h1>Subscriptions</h1>
          <p>
            A timed token pool for the <strong>Free</strong> models. Paid models still bill the USD wallet.
          </p>
        </div>
      </div>

      {banner ? (
        <div className="subs-banner" role="status">
          <span className="billing-banner-dot" />
          <strong>Status</strong>
          <span>{banner}</span>
        </div>
      ) : null}

      <section className="subs-status" aria-label="Current allowance">
        <div>
          <span className="subs-kicker">{subscribed ? 'Active plan' : 'Daily free'}</span>
          <h2>{access?.planLabel ?? 'FREE'}</h2>
          <p>
            {subscribed && access?.expiresAt
              ? `Expires in ${formatCountdown(access.expiresAt, now)}`
              : `Resets in ${access?.resetsAt ? formatCountdown(access.resetsAt, now) : '—'}`}
          </p>
        </div>
        <strong>
          {access?.unlimited ? 'Unlimited' : `${formatTokenCount(access?.remaining ?? 0)} left`}
        </strong>
      </section>

      {activeCryptoInvoice ? (
        <CryptoCashier
          invoice={activeCryptoInvoice}
          onBack={() => setActiveCryptoInvoice(null)}
          onInvoiceUpdated={setActiveCryptoInvoice}
          onCredited={(inv) => {
            setBanner(`${inv.title} activated!`)
            void load()
            void refresh()
          }}
        />
      ) : (
        <>
          <section className="subs-plan-grid" aria-label="Subscription plans">
            {plans.map((item) => {
              const active = item.key === (plan?.key ?? '')
              return (
                <button
                  key={item.key}
                  type="button"
                  className={`subs-plan ${active ? 'is-selected' : ''} ${item.isFeatured ? 'is-featured' : ''}`}
                  onClick={() => setSelected(item.key)}
                >
                  <span className="subs-plan-top">
                    <em>{item.days} day{item.days === 1 ? '' : 's'}</em>
                    {item.isFeatured ? <span className="subs-pill">Best value</span> : null}
                  </span>
                  <b>{allowance(item)}</b>
                  <span className="subs-plan-price">
                    {offerActive && (item.listPriceUsd ?? 0) > item.priceUsd ? (
                      <s>{money(item.listPriceUsd ?? item.priceUsd)}</s>
                    ) : null}
                    {money(item.priceUsd)}
                  </span>
                  <small>
                    {item.kind === 'unlimited'
                      ? 'No token cap for the period'
                      : `${formatFullTokenCount(item.tokenLimit ?? 0)} tokens`}
                  </small>
                </button>
              )
            })}
          </section>

          {offerActive && data?.offer ? (
            <div className="promo-boost-banner" role="status">
              <span>
                <strong>Subscription discount active</strong>: {data.offer.label} on subscription plans.
              </span>
              <small>Ends in {formatCountdown(data.offer.expiresAt, now)}</small>
            </div>
          ) : null}

          {data?.promoBoost && data.promoBoost.bonusPct > 0 ? (
            <div className="promo-boost-banner" role="status">
              <span>
                <strong>Promo bonus active</strong>: +{data.promoBoost.bonusPct}% tokens on the next subscription.
              </span>
              <small>Ends in {formatCountdown(data.promoBoost.expiresAt, now)}</small>
            </div>
          ) : null}

          <section className="card subs-pay" aria-labelledby="subs-pay-heading">
            <h2 id="subs-pay-heading">Payment</h2>
            <div className="subs-pay-summary">
              <span>
                {plan ? `${plan.days} day${plan.days === 1 ? '' : 's'} · ${allowance(plan)}` : 'Select a plan'}
              </span>
              <strong>{plan ? money(plan.priceUsd) : '—'}</strong>
            </div>
            <div className="method-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
              <button
                type="button"
                className={`method-card ${payMethod === 'crypto' ? 'is-active' : ''}`}
                disabled={!cryptoEnabled || submitting}
                onClick={() => setPayMethod('crypto')}
              >
                <div className="method-info">
                  <span className="rpm-method-title">Crypto</span>
                  <small>
                    {cryptoEnabled
                      ? 'Token & network · USDT, USDC, SOL, TRX'
                      : 'No crypto wallets enabled'}
                  </small>
                </div>
                {payMethod === 'crypto' && cryptoEnabled ? <span className="method-active-dot" /> : null}
              </button>

              <button
                type="button"
                className={`method-card ${payMethod === 'paypal' ? 'is-active' : ''}`}
                disabled={!paypalEnabled || submitting}
                onClick={() => setPayMethod('paypal')}
              >
                <div className="method-info">
                  <span className="rpm-method-title">PayPal (USD)</span>
                  <small>
                    {paypalEnabled
                      ? 'Instant activation upon PayPal approval'
                      : 'PayPal checkout is not configured'}
                  </small>
                </div>
                {payMethod === 'paypal' && paypalEnabled ? <span className="method-active-dot" /> : null}
              </button>

              <button
                type="button"
                className={`method-card ${payMethod === 'balance' ? 'is-active' : ''}`}
                disabled={submitting}
                onClick={() => setPayMethod('balance')}
              >
                <div className="method-info">
                  <span className="rpm-method-title">USD Balance ({formatUsdExact(walletUsd)})</span>
                  <small>
                    {enoughBalance
                      ? 'Pay directly from your wallet balance'
                      : 'Top up your wallet to pay with balance'}
                  </small>
                </div>
                {payMethod === 'balance' ? <span className="method-active-dot" /> : null}
              </button>
            </div>

            {payMethod === 'crypto' && cryptoEnabled ? (
              <CryptoAssetSelector
                assets={cryptoAssets}
                selectedKey={selectedAsset}
                onSelect={setSelectedAsset}
              />
            ) : null}

            {payMethod === 'balance' && plan && !enoughBalance ? (
              <p className="subs-warn" style={{ margin: 0 }}>
                Your USD balance ({formatUsdExact(walletUsd)}) is below {money(plan.priceUsd)}.{' '}
                <Link to="/billing" style={{ color: '#c9a8ff', textDecoration: 'underline' }}>
                  Top up wallet
                </Link>
                {' '}or choose Crypto / PayPal.
              </p>
            ) : null}

            <button
              className="btn btn-primary btn-lg pay-btn"
              type="button"
              disabled={
                !plan ||
                submitting ||
                (payMethod === 'crypto' && !cryptoEnabled) ||
                (payMethod === 'paypal' && !paypalEnabled) ||
                (payMethod === 'balance' && !enoughBalance)
              }
              onClick={() => void handlePurchase()}
            >
              {submitting
                ? payMethod === 'balance'
                  ? 'Activating…'
                  : payMethod === 'crypto'
                    ? 'Opening Crypto Cashier…'
                    : 'Creating PayPal Order…'
                : !plan
                  ? 'Select a Plan'
                  : payMethod === 'crypto'
                    ? `Continue to pay ${money(plan.priceUsd)}`
                    : payMethod === 'balance'
                      ? `Pay ${money(plan.priceUsd)} from Balance`
                      : `Pay ${money(plan.priceUsd)} with PayPal`}
            </button>

            {pendingCheckoutUrl ? (
              <div className="promo-topup-bonus" role="region" aria-label="PayPal checkout link" style={{ marginTop: 0 }}>
                <div className="promo-bonus-copy" style={{ width: '100%' }}>
                  <span>
                    <strong>PayPal order ready</strong>: If PayPal did not open automatically, continue using the link below.
                  </span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', marginTop: '12px' }}>
                    <a
                      href={pendingCheckoutUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-primary"
                    >
                      Open PayPal Checkout
                    </a>
                    {watchId ? (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void handleCheckStatus()}
                      >
                        Check Payment Status
                      </button>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}
          </section>
        </>
      )}
    </div>
  )
}
