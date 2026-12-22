import { useCustomer } from '../auth/CustomerContext'
import { CryptoAssetSelector, CryptoCashier } from '../components/CryptoCashier'
import { useToast } from '../components/Toast'
import {
  userApi,
  type BillingConfig,
  type BillingPayment,
  type CryptoCashierInvoice,
  type CryptoWalletOption,
} from '../auth/userApi'
import { formatUsdBalance, formatUsdExact } from '../../shared/billing'
import { isTopLevelWindow, sanitizePayPalCheckoutUrl } from '../lib/safePayPalUrl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import './Billing.css'

const FALLBACK_PRESETS = [500, 1000, 2000, 5000]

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

export function Billing() {
  const { user, refresh } = useCustomer()
  const { toast } = useToast()
  const [config, setConfig] = useState<BillingConfig | null>(null)
  const [payments, setPayments] = useState<BillingPayment[]>([])
  const [amount, setAmount] = useState('')
  const [payMethod, setPayMethod] = useState<'crypto' | 'paypal'>('crypto')
  const [selectedAsset, setSelectedAsset] = useState<CryptoWalletOption['key']>('usdt_tron')
  const [activeCryptoInvoice, setActiveCryptoInvoice] = useState<CryptoCashierInvoice | null>(null)
  const [openingInvoiceId, setOpeningInvoiceId] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [pendingCheckoutUrl, setPendingCheckoutUrl] = useState<string | null>(null)
  const [watchPaymentId, setWatchPaymentId] = useState<string | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const [now, setNow] = useState(() => Date.now())

  const presets = useMemo(() => config?.presets ?? FALLBACK_PRESETS, [config])
  const minTopupDollars = useMemo(() => (config?.minTopupCents ?? 100) / 100, [config?.minTopupCents])
  const numAmount = Number(amount)
  const isAmountValid = Number.isFinite(numAmount) && numAmount >= minTopupDollars && numAmount <= 100_000
  const isAmountBelowMin = amount.trim() !== '' && Number.isFinite(numAmount) && numAmount < minTopupDollars
  const promoBonusPct = config?.promoBoost?.bonusPct ?? 0
  const promoExpiresAt = config?.promoBoost?.expiresAt ?? null
  const cryptoAssets = useMemo(() => config?.crypto?.assets ?? [], [config])
  const cryptoEnabled = Boolean(config?.crypto?.enabled && cryptoAssets.length > 0)
  const paypalEnabled = Boolean(config?.paypal?.enabled)
  const isSandbox = config?.paypal?.env === 'sandbox'
  const activeAssetOption = useMemo(
    () => cryptoAssets.find((a) => a.key === selectedAsset) ?? cryptoAssets[0] ?? null,
    [cryptoAssets, selectedAsset],
  )

  useEffect(() => {
    if (!promoExpiresAt) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [promoExpiresAt])

  const bonusUsd = promoBonusPct > 0 && isAmountValid ? Number(((numAmount * promoBonusPct) / 100).toFixed(2)) : 0
  const totalUsdToCredit = isAmountValid ? numAmount + bonusUsd : 0

  const refreshPayments = useCallback(async () => {
    const data = await userApi.billingPayments()
    setPayments(data.payments)
    return data.payments
  }, [])

  useEffect(() => {
    let cancelled = false
    userApi
      .billingConfig()
      .then((billingConfig) => {
        if (cancelled) return
        setConfig(billingConfig)
        const first = billingConfig.presets[0]
        if (first) setAmount(String(first / 100))
        const firstCrypto = billingConfig.crypto?.assets?.[0]
        if (firstCrypto) {
          setSelectedAsset(firstCrypto.key)
          setPayMethod('crypto')
        } else if (billingConfig.paypal?.enabled) {
          setPayMethod('paypal')
        }
      })
      .catch((reason) => {
        if (!cancelled) {
          toast(reason instanceof Error ? reason.message : 'Could not load billing', 'error')
        }
      })
    void refreshPayments().catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [refreshPayments, toast])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const paymentId = params.get('payment')
    const token = params.get('token') || undefined
    const paid = params.get('paid') === '1'
    const canceled = params.get('canceled') === '1'

    if (canceled || params.get('status') === 'canceled' || params.get('status') === 'failed') {
      if (paymentId) {
        void userApi.cancelTopup(paymentId).catch(() => undefined)
      }
      toast('Payment canceled', 'info')
      setBanner('Payment canceled. No funds were charged.')
      setPendingCheckoutUrl(null)
      setWatchPaymentId(null)
      window.history.replaceState({}, '', '/billing')
      void refreshPayments().catch(() => undefined)
      return
    }

    if ((paid || paymentId) && paymentId) {
      setWatchPaymentId(paymentId)
      setPendingCheckoutUrl(null)
      setBanner('Confirming PayPal payment and crediting your USD balance…')
      window.history.replaceState({}, '', '/billing')

      userApi
        .captureTopup(paymentId, token)
        .then((res) => {
          if (res.credited) {
            setBanner(`Credited +${formatUsdExact(res.amountCents / 100)} USD to your balance.`)
            toast('Balance credited', 'info')
            setWatchPaymentId(null)
            void refresh()
            void refreshPayments().catch(() => undefined)
          } else {
            setBanner('Waiting for PayPal confirmation…')
          }
        })
        .catch((reason) => {
          const msg = reason instanceof Error ? reason.message : 'Could not capture PayPal payment'
          setBanner(msg)
          toast(msg, 'error')
          setWatchPaymentId(null)
        })
    }
  }, [refresh, refreshPayments, toast])

  useEffect(() => {
    if (!watchPaymentId) {
      if (pollRef.current) {
        clearInterval(pollRef.current)
        pollRef.current = null
      }
      return
    }

    let inFlight = false
    const tick = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const list = await refreshPayments()
        const row = list.find((payment) => payment.id === watchPaymentId || payment.orderId === watchPaymentId)
        if (!row) return
        if (row.uiStatus === 'credited' || row.creditedAt) {
          setBanner(`Credited +${formatUsdExact(row.amountUsd ?? row.amountCents / 100)} USD to your balance.`)
          toast('Balance credited', 'info')
          setPendingCheckoutUrl(null)
          setWatchPaymentId(null)
          void refresh()
        } else if (row.uiStatus === 'confirming') {
          setBanner('Waiting for PayPal confirmation…')
        } else if (row.uiStatus === 'failed' || row.uiStatus === 'expired') {
          setBanner(row.statusLabel)
          setPendingCheckoutUrl(null)
          setWatchPaymentId(null)
        }
      } catch {
        // keep polling quietly
      } finally {
        inFlight = false
      }
    }

    pollRef.current = setInterval(() => {
      void tick()
    }, 2_000)
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [refresh, refreshPayments, toast, watchPaymentId])

  const handlePay = async () => {
    if (!isAmountValid || submitting) return

    if (payMethod === 'crypto') {
      if (!cryptoEnabled || !activeAssetOption) {
        toast('Crypto payments are currently unavailable', 'error')
        return
      }
      setSubmitting(true)
      setPendingCheckoutUrl(null)
      try {
        const res = await userApi.createCryptoTopup(numAmount, activeAssetOption.key)
        setActiveCryptoInvoice(res.invoice)
        setBanner(null)
        void refreshPayments().catch(() => undefined)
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
      const res = await userApi.createTopup(numAmount)
      const safeUrl = sanitizePayPalCheckoutUrl(res.invoiceUrl)
      if (!safeUrl) {
        throw new Error('Invalid PayPal checkout URL')
      }
      setWatchPaymentId(res.paymentId)
      setPendingCheckoutUrl(safeUrl)
      setBanner(`PayPal order created for ${formatUsdExact(res.amountCents / 100)}. Complete approval in PayPal.`)
      void refreshPayments().catch(() => undefined)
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

  const handleOpenCryptoInvoice = async (paymentId: string) => {
    setOpeningInvoiceId(paymentId)
    try {
      const res = await userApi.cryptoInvoiceStatus('topup', paymentId)
      setActiveCryptoInvoice(res.invoice)
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Could not load invoice', 'error')
    } finally {
      setOpeningInvoiceId(null)
    }
  }

  const handleCheckStatus = async () => {
    if (!watchPaymentId) return
    try {
      const res = await userApi.captureTopup(watchPaymentId)
      if (res.credited) {
        setBanner(`Credited +${formatUsdExact(res.amountCents / 100)} USD to your balance.`)
        toast('Balance credited', 'info')
        setPendingCheckoutUrl(null)
        setWatchPaymentId(null)
        void refresh()
        void refreshPayments().catch(() => undefined)
      } else {
        setBanner('Payment has not been approved in PayPal yet.')
      }
    } catch (reason) {
      toast(reason instanceof Error ? reason.message : 'Could not verify payment status', 'error')
    }
  }

  return (
    <div className="page billing-page">
      {banner ? (
        <div className="billing-banner" role="status">
          <span className="billing-banner-dot" />
          <strong>Payment status</strong>
          <span>{banner}</span>
        </div>
      ) : null}

      <div className={`billing-layout ${activeCryptoInvoice ? 'is-cashier' : ''}`}>
        {activeCryptoInvoice ? (
          <CryptoCashier
            invoice={activeCryptoInvoice}
            onBack={() => {
              setActiveCryptoInvoice(null)
              void refreshPayments().catch(() => undefined)
            }}
            onInvoiceUpdated={(inv) => {
              setActiveCryptoInvoice(inv)
              void refreshPayments().catch(() => undefined)
            }}
            onCredited={(inv) => {
              setBanner(`Credited +${formatUsdExact(inv.amountUsd)} USD to your balance.`)
              void refresh()
              void refreshPayments().catch(() => undefined)
            }}
          />
        ) : (
          <section className="card billing-main-card">
            <div className="topup-wallet-bar">
              <div className="topup-wallet-meta">
                <span className="topup-wallet-tag">
                  <span className="live-pulse-dot" /> Current Balance
                </span>
                <div className="topup-wallet-amount">
                  <strong>{formatUsdBalance(user.balanceTokens)}</strong>
                </div>
              </div>
            </div>

            <div className="topup-card-section">
              <div className="section-block-header">
                <h2>Choose wallet amount</h2>
              </div>

              <div className="amount-input-group">
                <span className="amount-currency-symbol">$</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min={minTopupDollars}
                  max={100000}
                  step="any"
                  placeholder={String(minTopupDollars)}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className={`amount-custom-input ${isAmountBelowMin ? 'is-invalid' : ''}`}
                  aria-label="Top-up amount in USD"
                />
                <span className="amount-currency-tag">USD</span>
              </div>

              {isAmountBelowMin ? (
                <p className="amount-warn-hint" role="alert">
                  Minimum top-up is ${minTopupDollars.toFixed(2)}
                </p>
              ) : null}

              <div className="amount-grid">
                {presets.map((cents) => {
                  const dollars = cents / 100
                  const label = Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`
                  return (
                    <button
                      key={cents}
                      type="button"
                      className={`amount-chip ${Number(amount) === dollars ? 'is-active' : ''}`}
                      onClick={() => setAmount(String(dollars))}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>

              {promoBonusPct > 0 && isAmountValid ? (
                <div className="promo-topup-bonus" role="status">
                  <div className="promo-bonus-copy">
                    <span>
                      <strong>Promo bonus active</strong>: +{promoBonusPct}% extra balance added automatically.
                      <em>+{formatUsdExact(bonusUsd)} bonus = {formatUsdExact(totalUsdToCredit)} total</em>
                    </span>
                  </div>
                  {promoExpiresAt ? (
                    <small className="promo-bonus-timer">
                      Ends in {formatCountdown(promoExpiresAt, now)}
                    </small>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="topup-card-section">
              <h2>Payment method</h2>
              <div className="method-grid">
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
                    <span className="rpm-method-title">
                      PayPal (USD){isSandbox ? ' · Sandbox' : ''}
                    </span>
                    <small>
                      {paypalEnabled
                        ? 'PayPal balance, debit, or card'
                        : 'PayPal not configured'}
                    </small>
                  </div>
                  {payMethod === 'paypal' && paypalEnabled ? <span className="method-active-dot" /> : null}
                </button>
              </div>

              {payMethod === 'crypto' && cryptoEnabled ? (
                <div style={{ marginTop: '12px' }}>
                  <CryptoAssetSelector
                    assets={cryptoAssets}
                    selectedKey={selectedAsset}
                    onSelect={setSelectedAsset}
                  />
                </div>
              ) : null}
            </div>

            {isAmountValid ? (
              <div className="billing-order-summary">
                <div>
                  <span>Payment method</span>
                  <strong>
                    {payMethod === 'crypto' && activeAssetOption
                      ? `${activeAssetOption.token} · ${activeAssetOption.network}`
                      : 'PayPal · USD'}
                  </strong>
                </div>
                <div>
                  <span>You pay</span>
                  <strong>{formatUsdExact(numAmount)} USD</strong>
                </div>
              </div>
            ) : null}

            <button
              className="btn btn-primary btn-lg pay-btn"
              type="button"
              disabled={
                !isAmountValid ||
                submitting ||
                (payMethod === 'crypto' && !cryptoEnabled) ||
                (payMethod === 'paypal' && !paypalEnabled)
              }
              onClick={() => void handlePay()}
            >
              {submitting
                ? payMethod === 'crypto'
                  ? 'Opening Crypto Cashier…'
                  : 'Creating PayPal Order…'
                : payMethod === 'crypto'
                  ? !cryptoEnabled
                    ? 'Crypto Unavailable'
                    : isAmountValid
                      ? `Continue to pay ${formatUsdExact(numAmount)}`
                      : 'Continue to pay'
                  : !paypalEnabled
                    ? 'PayPal Unavailable'
                    : isAmountValid
                      ? `Pay ${formatUsdExact(numAmount)} with PayPal`
                      : 'Pay with PayPal'}
            </button>

            {pendingCheckoutUrl ? (
              <div className="promo-topup-bonus" role="region" aria-label="PayPal checkout link">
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
                    {watchPaymentId ? (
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
        )}

        {payments.length > 0 ? (
          <section className="card billing-history-card" style={{ marginTop: '18px' }}>
            <h2 style={{ fontSize: '15px', marginBottom: '12px' }}>Recent Top-Ups</h2>
            <ul className={`billing-payments ${payments.length > 3 ? 'is-scroll' : ''}`}>
              {payments.map((payment) => {
                const safeInvoice = sanitizePayPalCheckoutUrl(payment.invoiceUrl)
                const isCrypto = payment.provider === 'crypto'
                return (
                  <li key={payment.id} className={`pay-row is-${payment.uiStatus}`}>
                    <div className="pay-top">
                      <div className="pay-main">
                        <strong>{formatUsdExact(payment.amountUsd)} USD</strong>
                        <span className="pay-status">
                          {payment.statusLabel}
                          {isCrypto && payment.payAmount
                            ? ` · ${payment.payAmount} ${payment.payCurrency?.split('_')[0]?.toUpperCase() ?? ''}`
                            : ''}
                        </span>
                      </div>
                      {isCrypto && payment.canOpenInvoice ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm pay-invoice-btn"
                          disabled={openingInvoiceId === payment.id}
                          onClick={() => void handleOpenCryptoInvoice(payment.id)}
                        >
                          {openingInvoiceId === payment.id ? 'Opening…' : 'Open invoice'}
                        </button>
                      ) : payment.canOpenInvoice && safeInvoice ? (
                        <a
                          href={safeInvoice}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-secondary btn-sm pay-invoice-btn"
                        >
                          Continue PayPal
                        </a>
                      ) : null}
                    </div>
                    <div className="pay-meta">
                      <span className="mono-sm">
                        {payment.orderId}
                        {isCrypto && payment.payNetwork ? ` · ${payment.payNetwork}` : ''}
                      </span>
                      <span>{new Date(payment.createdAt).toLocaleString()}</span>
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
