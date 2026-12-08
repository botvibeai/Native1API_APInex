import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { userApi, type RpmState } from '../auth/userApi'
import { useToast } from '../components/Toast'

import { lockPageScroll } from '../lib/scrollLock'
import { type RpmCatalogPlan } from '../../shared/rpm'
import './Rpm.css'

// Configuration for RPM upgrades
const RPM_TIERS: Record<number, { planId: string; paypalPrice: string; days: number }> = {
  30: {
    planId: 'plan_hWkTlsb0JkKnQ',
    paypalPrice: '10.00',
    days: 30,
  },
  60: {
    planId: 'plan_S0kHbhDSzYQhx',
    paypalPrice: '20.00',
    days: 30,
  },
}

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
  const { toast } = useToast()
  const [data, setData] = useState<RpmState | null>(null)
  const [banner, setBanner] = useState<string | null>(null)
  const [watchId, setWatchId] = useState<string | null>(null)
  const [checkoutPlan, setCheckoutPlan] = useState<RpmCatalogPlan | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const load = useCallback(async () => {
    const next = await userApi.rpm()
    setData(next)
    return next
  }, [])

  useEffect(() => {
    let cancelled = false
    load().catch((reason) => {
      if (!cancelled) toast(reason instanceof Error ? reason.message : 'Could not load RPM plans', 'error')
    })
    return () => {
      cancelled = true
    }
  }, [load, toast])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const paymentId = params.get('rpay')
    if (!paymentId) return
    if (params.get('canceled') === '1') {
      setBanner('Checkout canceled. Your current RPM is unchanged.')
    } else {
      setWatchId(paymentId)
      setBanner('Payment detected — waiting for confirmation…')
    }
    window.history.replaceState({}, '', '/rpm')
  }, [])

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
        const status = await userApi.rpmPaymentStatus(watchId)
        if (status.credited) {
          setBanner(`Active. Your account is now at ${status.rpm.rpm} requests per minute.`)
          toast(`${status.rpm.rpm} RPM is active`)
          setData(status.rpm)
          setWatchId(null)
          return
        }
        if (status.status === 'failed' || status.status === 'expired') {
          setBanner('Payment did not complete. You can try again.')
          setWatchId(null)
          return
        }
        setBanner('Waiting for PayPal confirmation…')
      } catch {
        // keep polling
      } finally {
        inFlight = false
      }
    }
    void tick()
    pollRef.current = setInterval(() => void tick(), 2000)
    return () => {
      if (pollRef.current) clearInterval(pollRef.current)
    }
  }, [toast, watchId])

  useEffect(() => {
    if (!checkoutPlan) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCheckoutPlan(null)
    }
    document.addEventListener('keydown', onKey)
    const unlock = lockPageScroll()
    return () => {
      document.removeEventListener('keydown', onKey)
      unlock()
    }
  }, [checkoutPlan])




  const plans = data?.plans ?? []
  const activeKey = data?.source === 'grant' ? 'custom' : (data?.planKey ?? 'free')

  const selectedTier = checkoutPlan ? (RPM_TIERS[checkoutPlan.rpm] ?? {
    planId: checkoutPlan.rpm >= 60 ? RPM_TIERS[60].planId : RPM_TIERS[30].planId,
    paypalPrice: (checkoutPlan.priceCents / 100).toFixed(2),
    days: 30,
  }) : null

  return (
    <div className="page rpm-page">
      <div className="studio-hero-header">
        <div className="studio-hero-title-group">
          <h1>RPM</h1>
          <p>
            Requests per minute for this account. One plan covers every API key. Billed in USD via PayPal.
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

      {checkoutPlan && selectedTier ? createPortal(
        <div className="rpm-modal-root" role="dialog" aria-modal="true" aria-labelledby="rpm-modal-title">
          <button className="rpm-modal-backdrop" type="button" aria-label="Close dialog" onClick={() => setCheckoutPlan(null)} />
          <div className="rpm-modal-panel">
            <div className="rpm-modal-header">
              <h2 id="rpm-modal-title">Upgrade to {checkoutPlan.rpm} RPM</h2>
              <button
                className="btn btn-ghost btn-icon modal-close"
                type="button"
                aria-label="Close"
                onClick={() => setCheckoutPlan(null)}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6L6 18M6 6l12 12" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            <p className="rpm-modal-desc">
              Get {checkoutPlan.rpm} requests per minute for 30 days, active across all API keys on your account.
              Select your payment method:
            </p>

            <div className="rpm-modal-methods">
              <button
                type="button"
                className="rpm-method-btn"
                disabled
                title="PayPal USD checkout is currently in sandbox setup"
                style={{ opacity: 0.65, cursor: 'not-allowed' }}
              >
                <div className="rpm-method-top">
                  <span className="rpm-method-title">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="2" y="5" width="20" height="14" rx="2" />
                      <line x1="2" y1="10" x2="22" y2="10" />
                    </svg>
                    PayPal (USD) · Coming Soon
                  </span>
                  <span className="rpm-method-price">${selectedTier.paypalPrice} USD</span>
                </div>
                <span className="rpm-method-note">PayPal USD checkout is currently in sandbox setup</span>
              </button>
            </div>

            <div className="rpm-pay-action">
              <button
                id="rpm-pay-btn"
                className="btn btn-primary rpm-pay-submit"
                type="button"
                disabled
              >
                PayPal Checkout (Coming Soon)
              </button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}


    </div>
  )
}
