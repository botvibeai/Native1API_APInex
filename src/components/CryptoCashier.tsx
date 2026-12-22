import { useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  userApi,
  type CryptoCashierInvoice,
  type CryptoWalletOption,
  type RpmState,
  type SubscriptionAccess,
  type SubscriptionRecord,
} from '../auth/userApi'
import { formatUsdExact } from '../../shared/billing'
import { getCryptoAssetMeta } from '../../shared/cryptoWallets'
import { CryptoQrCode } from './CryptoQrCode'
import { useToast } from './Toast'
import './CryptoCashier.css'

export function CryptoAssetSelector({
  assets,
  selectedKey,
  onSelect,
  compact = false,
}: {
  assets: CryptoWalletOption[]
  selectedKey: string
  onSelect: (key: CryptoWalletOption['key']) => void
  compact?: boolean
}) {
  const active = useMemo(
    () => assets.find((a) => a.key === selectedKey) ?? assets[0] ?? null,
    [assets, selectedKey],
  )

  if (assets.length === 0) {
    return (
      <div className="crypto-selector-panel">
        <small style={{ color: 'var(--text-muted)' }}>
          No crypto deposit wallets are currently active.
        </small>
      </div>
    )
  }

  const tokens = Array.from(new Set(assets.map((a) => a.token)))

  return (
    <div className={`crypto-selector-panel ${compact ? 'is-compact' : ''}`}>
      <div className="crypto-selector-group">
        <span className="crypto-selector-label">Token</span>
        <div className="crypto-chip-row">
          {tokens.map((token) => {
            const firstForToken = assets.find((a) => a.token === token)!
            const isActive = active?.token === token
            return (
              <button
                key={token}
                type="button"
                className={`crypto-chip ${isActive ? 'is-active' : ''}`}
                onClick={() => onSelect(firstForToken.key)}
              >
                <span
                  className="crypto-chip-dot"
                  style={{ background: firstForToken.accentColor }}
                  aria-hidden="true"
                />
                {token}
              </button>
            )
          })}
        </div>
      </div>

      <div className="crypto-selector-group">
        <span className="crypto-selector-label">Network</span>
        <div className="crypto-chip-row">
          {assets.map((item) => {
            const isActive = active?.key === item.key
            return (
              <button
                key={item.key}
                type="button"
                className={`crypto-chip ${isActive ? 'is-active' : ''}`}
                onClick={() => onSelect(item.key)}
              >
                <span
                  className="crypto-chip-dot"
                  style={{ background: item.accentColor }}
                  aria-hidden="true"
                />
                {item.network}
              </button>
            )
          })}
        </div>
      </div>

      {active ? (
        <div className="crypto-selector-summary">
          <span>Selected route</span>
          <strong>
            {active.token} · {active.networkFull}
          </strong>
        </div>
      ) : null}
    </div>
  )
}

function formatShortCountdown(expiresAt: string, now: number) {
  const diff = Math.max(0, Date.parse(expiresAt) - now)
  const totalSec = Math.floor(diff / 1000)
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

function txHashPlaceholder(chain: CryptoCashierInvoice['chain']) {
  if (chain === 'tron') return '64-char Tron TXID (e.g. a1b2c3...)'
  if (chain === 'base') return '0x... Base transaction hash'
  return 'Solana transaction signature'
}

export type CryptoCreditedExtras = {
  access?: SubscriptionAccess
  subscription?: SubscriptionRecord | null
  rpm?: RpmState
}

export function CryptoCashier({
  invoice: initialInvoice,
  onBack,
  onInvoiceUpdated,
  onCredited,
}: {
  invoice: CryptoCashierInvoice
  onBack: () => void
  onInvoiceUpdated?: (invoice: CryptoCashierInvoice) => void
  onCredited?: (invoice: CryptoCashierInvoice, extras: CryptoCreditedExtras) => void
}) {
  const { toast } = useToast()
  const [invoice, setInvoice] = useState<CryptoCashierInvoice>(initialInvoice)
  const [txHash, setTxHash] = useState(initialInvoice.txHash ?? '')
  const [senderNote, setSenderNote] = useState(initialInvoice.senderNote ?? '')
  const [submitting, setSubmitting] = useState(false)
  const [submitFeedback, setSubmitFeedback] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setInvoice(initialInvoice)
    setTxHash(initialInvoice.txHash ?? '')
    setSenderNote(initialInvoice.senderNote ?? '')
  }, [initialInvoice])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  // Auto-poll backend every 5 seconds while waiting/confirming.
  useEffect(() => {
    if (invoice.credited || invoice.uiStatus === 'expired' || invoice.uiStatus === 'failed') {
      return
    }
    let stopped = false
    let inFlight = false
    const poll = async () => {
      if (stopped || inFlight) return
      inFlight = true
      try {
        const res = await userApi.cryptoInvoiceStatus(invoice.flow, invoice.id)
        if (stopped) return
        setInvoice(res.invoice)
        onInvoiceUpdated?.(res.invoice)
        if (res.invoice.credited) {
          toast('Crypto payment confirmed and credited!')
          onCredited?.(res.invoice, {
            access: res.access,
            subscription: res.subscription,
            rpm: res.rpm,
          })
        }
      } catch {
        // Keep polling silently while open
      } finally {
        inFlight = false
      }
    }

    const timer = window.setInterval(() => {
      void poll()
    }, 5_000)
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [invoice.credited, invoice.flow, invoice.id, invoice.uiStatus, onCredited, onInvoiceUpdated, toast])

  const meta = getCryptoAssetMeta(invoice.assetKey)
  const accentColor = meta?.accentColor ?? '#b388ff'
  const isExpired =
    !invoice.credited &&
    (invoice.uiStatus === 'expired' || Date.now() >= Date.parse(invoice.expiresAt))
  const isClosed = invoice.credited || isExpired || invoice.uiStatus === 'failed'

  async function copyValue(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast(`${label} copied`, 'success')
    } catch {
      toast(`Could not copy ${label.toLowerCase()}`, 'error')
    }
  }

  async function handleSubmitTx(event: FormEvent) {
    event.preventDefault()
    const cleanTx = txHash.trim()
    if (!cleanTx || submitting) return
    setSubmitting(true)
    setSubmitFeedback(null)
    try {
      const res = await userApi.submitCryptoTx({
        flow: invoice.flow,
        paymentId: invoice.id,
        txHash: cleanTx,
        senderNote: senderNote.trim() || undefined,
      })
      setInvoice(res.invoice)
      onInvoiceUpdated?.(res.invoice)
      setSubmitFeedback(res.message)
      if (res.credited) {
        toast('Payment verified and credited!')
        onCredited?.(res.invoice, {
          access: res.access,
          subscription: res.subscription,
          rpm: res.rpm,
        })
      } else {
        toast('Transaction hash saved for verification', 'info')
      }
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Could not verify transaction hash'
      setSubmitFeedback(msg)
      toast(msg, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="cashier-shell">
      <div className="cashier-topbar">
        <button type="button" className="cashier-back-btn" onClick={onBack}>
          ← Back
        </button>
        <span className="cashier-order-ref">Order #{invoice.orderId}</span>
      </div>

      <div className="cashier-card">
        <div className="cashier-header">
          <div>
            <span className="cashier-eyebrow">Native1API Crypto Cashier</span>
            <h2>{invoice.title}</h2>
          </div>
          <span className="cashier-usd-badge">{formatUsdExact(invoice.amountUsd)} USD</span>
        </div>

        <div className="cashier-meta-strip">
          <div className="cashier-meta-col">
            <span>Token</span>
            <div className="cashier-meta-value">
              <span
                className="crypto-chip-dot"
                style={{ background: accentColor }}
                aria-hidden="true"
              />
              <strong>{invoice.token}</strong>
            </div>
          </div>
          <div className="cashier-meta-col">
            <span>Network</span>
            <div className="cashier-meta-value">
              <strong>{invoice.network}</strong>
              <small>{invoice.networkFull}</small>
            </div>
          </div>
        </div>

        <div className="cashier-body-grid">
          <div className="cashier-qr-col">
            <CryptoQrCode
              value={invoice.address}
              token={invoice.token}
              accentColor={accentColor}
              size={184}
              label={`Deposit QR for ${invoice.token} on ${invoice.network}`}
            />
            <small>Scan with any {invoice.network} wallet</small>
          </div>

          <div className="cashier-details-col">
            <div className="cashier-field-group">
              <div className="cashier-field-head">
                <span>Exact amount to send</span>
                {!invoice.credited ? (
                  <span className={`cashier-expiry ${isExpired ? 'is-expired' : ''}`}>
                    {isExpired
                      ? 'Invoice expired'
                      : `Expires in ${formatShortCountdown(invoice.expiresAt, now)}`}
                  </span>
                ) : null}
              </div>
              <div className="cashier-copy-box">
                <div className="cashier-copy-value">
                  <span
                    className="crypto-chip-dot"
                    style={{ background: accentColor }}
                    aria-hidden="true"
                  />
                  <span className="cashier-amount-text">{invoice.payAmount}</span>
                  <span className="cashier-unit">{invoice.token}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm cashier-copy-btn"
                  onClick={() => void copyValue(invoice.payAmount, 'Exact amount')}
                >
                  Copy Amount
                </button>
              </div>
            </div>

            <div className="cashier-field-group">
              <div className="cashier-field-head">
                <span>Deposit address ({invoice.network})</span>
              </div>
              <div className="cashier-copy-box">
                <div className="cashier-copy-value">
                  <span className="cashier-address-text">{invoice.address}</span>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm cashier-copy-btn"
                  onClick={() => void copyValue(invoice.address, 'Deposit address')}
                >
                  Copy Address
                </button>
              </div>
            </div>

            <div className="cashier-warning-box">
              Send only <strong>{invoice.token}</strong> via the{' '}
              <strong>{invoice.networkFull}</strong> network. Sending on another network may
              result in permanent loss.
            </div>
          </div>
        </div>

        <div
          className={`cashier-status-bar ${
            invoice.credited
              ? 'is-credited'
              : isExpired
                ? 'is-expired'
                : invoice.uiStatus === 'failed'
                  ? 'is-failed'
                  : ''
          }`}
          role="status"
        >
          <div className="cashier-status-left">
            <span className="cashier-status-dot" aria-hidden="true" />
            <span>
              {invoice.credited
                ? 'Payment confirmed & credited!'
                : isExpired
                  ? 'Invoice expired — return back to create a fresh quote.'
                  : invoice.uiStatus === 'failed'
                    ? 'Invoice closed.'
                    : invoice.confirming
                      ? 'Confirming transaction on-chain…'
                      : 'Waiting for payment…'}
            </span>
          </div>
          <span className="cashier-status-right">
            {invoice.credited
              ? 'Order completed'
              : isClosed
                ? 'Closed'
                : 'Auto-refreshes every 5s · Do not close until sent'}
          </span>
        </div>

        {!invoice.credited && invoice.uiStatus !== 'failed' ? (
          <form className="cashier-proof-form" onSubmit={(e) => void handleSubmitTx(e)}>
            <div className="cashier-proof-head">
              <strong>Submit Transaction Details (TXID)</strong>
              <small>
                Already sent your transfer? Paste the transaction hash below to verify immediately or queue it for admin review.
              </small>
            </div>

            <div className="cashier-proof-grid">
              <label className="cashier-proof-field">
                <span>Transaction Hash / TXID</span>
                <input
                  className="input mono-sm"
                  value={txHash}
                  onChange={(e) => setTxHash(e.target.value)}
                  placeholder={txHashPlaceholder(invoice.chain)}
                  required
                />
              </label>

              <label className="cashier-proof-field">
                <span>Sender Wallet / Note (optional)</span>
                <input
                  className="input"
                  value={senderNote}
                  onChange={(e) => setSenderNote(e.target.value)}
                  placeholder="Optional wallet or note"
                />
              </label>

              <button
                type="submit"
                className="btn btn-primary cashier-copy-btn"
                disabled={submitting || !txHash.trim()}
              >
                {submitting ? 'Verifying…' : 'Verify & Credit'}
              </button>
            </div>

            {submitFeedback || invoice.explorerUrl ? (
              <div className="cashier-proof-meta">
                <span>{submitFeedback ?? `Saved TX: ${invoice.txHash}`}</span>
                {invoice.explorerUrl ? (
                  <a
                    href={invoice.explorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cashier-explorer-link"
                  >
                    View on Explorer ↗
                  </a>
                ) : null}
              </div>
            ) : null}
          </form>
        ) : invoice.explorerUrl ? (
          <div className="cashier-proof-meta">
            <span>Verified TX: {invoice.txHash}</span>
            <a
              href={invoice.explorerUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="cashier-explorer-link"
            >
              View on Explorer ↗
            </a>
          </div>
        ) : null}
      </div>
    </div>
  )
}
