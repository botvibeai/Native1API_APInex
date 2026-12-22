import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCustomer } from '../auth/CustomerContext'
import { CryptoAssetSelector, CryptoCashier } from '../components/CryptoCashier'
import {
  userApi,
  type CryptoCashierInvoice,
  type CryptoWalletOption,
  type RpmState,
} from '../auth/userApi'
import { useToast } from '../components/Toast'
import { lockPageScroll } from '../lib/scrollLock'
import { isTopLevelWindow, sanitizePayPalCheckoutUrl } from '../lib/safePayPalUrl'
import { type RpmCatalogPlan } from '../../shared/rpm'
import './Rpm.css'

function formatPrice(cents: number) {
  const dollars = cents / 100
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`
}

function formatUntil(iso: string | null | undefined) {
  if (!iso) return null
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function Rpm() {
  const { refresh } = useCustomer()
  const { toast } = useToast()
  const [data, setData] = useState<RpmState | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [watchId, setWatchId] = useState<string | null>(null)
  const [watchToken, setWatchToken] = useState<string | null>(null)
  const [checkoutPlan, setCheckoutPlan] = useState<RpmCatalogPlan | null>(null)
  const [payMethod, setPayMethod] = useState<'crypto' | 'paypal'>('crypto')
  const [selectedAsset, setSelectedAsset] = useState<CryptoWalletOption['key']>('usdt_tron')
  const [activeCryptoInvoice, setActiveCryptoInvoice] = useState<CryptoCashierInvoice | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [pendingCheckoutUrl, setPendingCheckoutUrl] = useState<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const load = useCallback(async () => {
    const next = await userApi.rpm()
    setData(next)
    return next
  }, [])

  useEffect(() => {
    let cancelled = false
    load()
      .then((next) => {
        if (cancelled) return
        const firstCrypto = next.cryptoAssets?.[0]
        if (firstCrypto) {
          setSelectedAsset(firstCrypto.key)
          setPayMethod('crypto')
        } else if (next.paypalEnabled) {
          setPayMethod('paypal')
        }
      })
      .catch((reason) => {
        if (!cancelled) toast(reason instanceof Error ? reason.message : 'Could not load RPM plans', 'error')
      })
    return () => {
      cancelled = true
    }
  }, [load, toast])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const paymentId = params.get('rpay')
    const token = params.get('token') || undefined
    if (!paymentId) return

    window.history.replaceState({}, '', '/rpm')

    if (params.get('canceled') === '1') {
      void userApi.cancelRpm(paymentId).catch(() => undefined)
      setBanner('Checkout canceled. Your current RPM is unchanged.')
      toast('Payment canceled', 'info')
      setPendingCheckoutUrl(null)
      setWatchId(null)
      return
    }

    setWatchId(paymentId)
    setWatchToken(token ?? null)
    setPendingCheckoutUrl(null)
    setBanner('Confirming PayPal payment and activating RPM…')

    userApi
      .captureRpm(paymentId, token)
      .then((res) => {
        if (res.credited) {
          setBanner(`Active. Your account is now at ${res.rpm.rpm} requests per minute.`)
          toast(`${res.rpm.rpm} RPM is active`)
          setData(res.rpm)
          setWatchId(null)
          setWatchToken(null)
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
  }, [refresh, toast])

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
        const status = await userApi.rpmPaymentStatus(watchId, watchToken ?? undefined)
        if (status.credited) {
          setBanner(`Active. Your account is now at ${status.rpm.rpm} requests per minute.`)
          toast(`${status.rpm.rpm} RPM is active`)
          setData(status.rpm)
          setPendingCheckoutUrl(null)
          setWatchId(null)
          setWatchToken(null)
          setCheckoutPlan(null)
          void refresh()
          return
        }
        if (status.status === 'failed' || status.status === 'expired') {
          setBanner('Payment did not complete. You can try again.')
          setPendingCheckoutUrl(null)
          setWatchId(null)
          setWatchToken(null)
          return
        }
        setBanner('Waiting for PayPal confirmation…')
      } catch {
        // keep polling
      } finally {
        inFlight = false
      }
    }
    pollRef.current = setInterval(() => void tick(), 2000)
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [refresh, toast, watchId, watchToken])

  useEffect(() => {
    if (!checkoutPlan) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCheckoutPlan(null)
        setPendingCheckoutUrl(null)
        setActiveCryptoInvoice(null)
      }
    }
    document.addEventListener('keydown', onKey)
    const unlock = lockPageScroll()
    return () => {
      document.removeEventListener('keydown', onKey)
      unlock()
    }
  }, [checkoutPlan])

  const cryptoAssets = useMemo(() => data?.cryptoAssets ?? [], [data?.cryptoAssets])
  const cryptoEnabled = Boolean(data?.cryptoEnabled && cryptoAssets.length > 0)
  const paypalEnabled = data?.paypalEnabled ?? true
  const plans = data?.plans ?? []
  const activeKey = data?.source === 'grant' ? 'custom' : (data?.planKey ?? 'free')

  const handleRpmPay = async () => {
    if (!checkoutPlan || submitting) return

    if (payMethod === 'crypto') {
      if (!cryptoEnabled) {
        toast('Crypto payments are currently unavailable', 'error')
        return
      }
      setSubmitting(true)
      setPendingCheckoutUrl(null)
      try {
        const res = await userApi.createCryptoRpm(checkoutPlan.key, selectedAsset)
        setActiveCryptoInvoice(res.invoice)
      } catch (reason) {
        const msg = reason instanceof Error ? reason.message : 'Could not create crypto invoice'
        toast(msg, 'error')
        setBanner(msg)
      } finally {
        setSubmitting(false)
      }
      return
    }

    if (!paypalEnabled) return
    setSubmitting(true)
    setPendingCheckoutUrl(null)
    try {
      const res = await userApi.purchaseRpm(checkoutPlan.key)
      const safeUrl = sanitizePayPalCheckoutUrl(res.invoiceUrl)
      if (!safeUrl) {
        throw new Error('Invalid PayPal checkout URL')
      }
      setWatchId(res.paymentId)
      setWatchToken(null)
      setPendingCheckoutUrl(safeUrl)
      setBanner(`PayPal order created for ${res.rpm} RPM. Complete approval in PayPal.`)
      if (isTopLevelWindow()) {
        window.location.assign(safeUrl)
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Could not start PayPal checkout'
      toast(msg, 'error')
      setBanner(msg)
    } finally {
      setSubmitting(false)
    }
  }

  const handleCheckStatus = async () => {
    if (!watchId) return
    try {
      const res = await userApi.captureRpm(watchId, watchToken ?? undefined)
      if (res.credited) {
        setBanner(`Active. Your account is now at ${res.rpm.rpm} requests per minute.`)
        toast(`${res.rpm.rpm} RPM is active`)
        setData(res.rpm)
        setPendingCheckoutUrl(null)
        setWatchId(null)
        setWatchToken(null)
        setCheckoutPlan(null)
        void refresh()
      } else {
        setBanner('Payment has not been approved in PayPal yet.')
      }
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Could not verify payment status', 'error')
    }
  }

  const closeModal = () => {
    setCheckoutPlan(null)
    setPendingCheckoutUrl(null)
    setActiveCryptoInvoice(null)
  }

  return (
    <div className="page rpm-page">
      <div className="studio-hero-header">
        <div className="studio-hero-title-group">
          <h1>RPM</h1>
          <p>
            Requests per minute for this account. One plan covers every API key. Pay with Crypto or PayPal.
          </p>
        </div>
        {data ? (
          <div className="rpm-current">
            <span>Current</span>
            <strong>{data.rpm} RPM</strong>
            {data.source !== 'free' && data.expiresAt ? (
              <small>until {formatUntil(data.expiresAt)} UTC</small>
            ) : null}
          </div>
        ) : null}
      </div>

      {banner ? (
        <div className="subs-banner" role="status">
          <span className="billing-banner-dot" />
          <strong>Status</strong>
          <span>{banner}</span>
        </div>
      ) : null}

      <div className="rpm-grid">
        {plans.map((plan) => {
          const active = activeKey === plan.key
          const priceLabel = plan.custom ? 'Support' : plan.priceCents <= 0 ? 'FREE' : formatPrice(plan.priceCents)
          return (
            <article key={plan.key} className={`rpm-card ${active ? 'is-active' : ''} ${plan.custom ? 'is-custom' : ''}`}>
              <div className="rpm-card-top">
                <span className="rpm-card-kicker">
                  {plan.custom ? 'Custom' : plan.termLabel || (plan.key === 'free' ? 'Included' : 'Paid plan')}
                </span>
                {active ? <span className="rpm-pill">Active</span> : null}
              </div>
              <h2>{plan.custom ? 'Custom' : `${plan.rpm} RPM`}</h2>
              <p>
                {plan.custom
                  ? 'A custom ceiling set on this account by support.'
                  : plan.key === 'free'
                    ? 'On every account from the start. Enough to try a model and run short loops.'
                    : `${plan.rpm} requests per minute for 30 days, shared across every active API key on this account.`}
              </p>
              {active && data?.expiresAt && plan.key !== 'free' ? (
                <p className="rpm-card-until">Until {formatUntil(data.expiresAt)} UTC</p>
              ) : null}
              <div className="rpm-card-foot">
                {plan.custom ? (
                  <a
                    className="btn btn-secondary rpm-btn"
                    href={data?.supportUrl || undefined}
                    target="_blank"
                    rel="noreferrer"
                    aria-disabled={!data?.supportUrl}
                    onClick={(event) => {
                      if (!data?.supportUrl) event.preventDefault()
                    }}
                  >
                    Contact support
                  </a>
                ) : plan.priceCents <= 0 ? (
                  <button className="btn btn-secondary rpm-btn" type="button" disabled>
                    {active ? 'Active' : 'Included'}
                  </button>
                ) : (
                  <button
                    className={`btn rpm-btn ${active ? 'btn-secondary' : 'btn-primary'}`}
                    type="button"
                    disabled={active || !plan.enabled}
                    onClick={() => {
                      setPendingCheckoutUrl(null)
                      setActiveCryptoInvoice(null)
                      setCheckoutPlan(plan)
                    }}
                  >
                    {active ? 'Active' : `BUY (${priceLabel})`}
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>

      {checkoutPlan ? createPortal(
        <div className="rpm-modal-root" role="dialog" aria-modal="true" aria-labelledby="rpm-modal-title">
          <button
            className="rpm-modal-backdrop"
            type="button"
            aria-label="Close dialog"
            onClick={closeModal}
          />
          <div className={`rpm-modal-panel ${activeCryptoInvoice ? 'is-cashier' : ''}`}>
            <div className="rpm-modal-header">
              <h2 id="rpm-modal-title">
                {activeCryptoInvoice ? 'Complete crypto payment' : `Upgrade to ${checkoutPlan.rpm} RPM`}
              </h2>
              <button
                className="btn btn-ghost btn-icon modal-close"
                type="button"
                aria-label="Close"
                onClick={closeModal}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            {activeCryptoInvoice ? (
              <CryptoCashier
                invoice={activeCryptoInvoice}
                onBack={() => setActiveCryptoInvoice(null)}
                onInvoiceUpdated={setActiveCryptoInvoice}
                onCredited={(_inv, extras) => {
                  if (extras.rpm) {
                    setData(extras.rpm)
                    setBanner(`Active. Your account is now at ${extras.rpm.rpm} requests per minute.`)
                  } else {
                    void load()
                    setBanner('RPM upgrade activated!')
                  }
                  void refresh()
                }}
              />
            ) : (
              <>
                <p className="rpm-modal-desc">
                  Get {checkoutPlan.rpm} requests per minute for 30 days, active across all API keys on your account.
                </p>

                <div className="rpm-modal-methods">
                  <button
                    type="button"
                    className={`rpm-method-btn ${payMethod === 'crypto' ? 'is-active' : ''}`}
                    disabled={!cryptoEnabled || submitting}
                    onClick={() => setPayMethod('crypto')}
                  >
                    <div className="rpm-method-top">
                      <span className="rpm-method-title">Crypto</span>
                      <span className="rpm-method-price">${(checkoutPlan.priceCents / 100).toFixed(2)} USD</span>
                    </div>
                    <span className="rpm-method-note">
                      {cryptoEnabled
                        ? 'USDT, USDC, SOL, or TRX direct settlement'
                        : 'Crypto checkout is currently disabled'}
                    </span>
                  </button>

                  <button
                    type="button"
                    className={`rpm-method-btn ${payMethod === 'paypal' ? 'is-active' : ''}`}
                    disabled={!paypalEnabled || submitting}
                    onClick={() => setPayMethod('paypal')}
                  >
                    <div className="rpm-method-top">
                      <span className="rpm-method-title">PayPal (USD)</span>
                      <span className="rpm-method-price">${(checkoutPlan.priceCents / 100).toFixed(2)} USD</span>
                    </div>
                    <span className="rpm-method-note">
                      {paypalEnabled
                        ? 'Instant 30-day RPM activation upon PayPal approval'
                        : 'PayPal credentials are not configured'}
                    </span>
                  </button>
                </div>

                {payMethod === 'crypto' && cryptoEnabled ? (
                  <CryptoAssetSelector
                    assets={cryptoAssets}
                    selectedKey={selectedAsset}
                    onSelect={setSelectedAsset}
                    compact
                  />
                ) : null}

                <div className="rpm-pay-action" style={{ display: 'grid', gap: '10px' }}>
                  <button
                    id="rpm-pay-btn"
                    className="btn btn-primary rpm-pay-submit"
                    type="button"
                    disabled={
                      submitting ||
                      (payMethod === 'crypto' && !cryptoEnabled) ||
                      (payMethod === 'paypal' && !paypalEnabled)
                    }
                    onClick={() => void handleRpmPay()}
                  >
                    {submitting
                      ? payMethod === 'crypto'
                        ? 'Opening Crypto Cashier…'
                        : 'Creating PayPal Order…'
                      : payMethod === 'crypto'
                        ? !cryptoEnabled
                          ? 'Crypto Unavailable'
                          : `Continue to pay $${(checkoutPlan.priceCents / 100).toFixed(2)}`
                        : !paypalEnabled
                          ? 'PayPal Unavailable'
                          : `Pay $${(checkoutPlan.priceCents / 100).toFixed(2)} with PayPal`}
                  </button>

                  {pendingCheckoutUrl ? (
                    <div style={{ display: 'grid', gap: '8px' }}>
                      <a
                        href={pendingCheckoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-secondary rpm-pay-submit"
                      >
                        Open PayPal Checkout
                      </a>
                      {watchId ? (
                        <button
                          type="button"
                          className="btn btn-ghost rpm-pay-submit"
                          onClick={() => void handleCheckStatus()}
                        >
                          Check Payment Status
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </div>,
        document.body,
      ) : null}
    </div>
  )
}
