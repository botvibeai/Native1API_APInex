import { useEffect, useState } from 'react'
import { adminApi, type AdminCryptoWallet } from '../api'
import { AdminPageHeader, useAdminMutation } from '../AdminShared'
import { useToast } from '../../components/Toast'
import { CryptoQrCode } from '../../components/CryptoQrCode'
import { defaultCryptoWallets, isValidWalletAddressForChain } from '../../../shared/cryptoWallets'
import './AdminPages.css'

type Tab = 'crypto' | 'referral' | 'billing' | 'links'

export function AdminSettings() {
  const { toast } = useToast()
  const [tab, setTab] = useState<Tab>('crypto')
  const [minTopupDollars, setMinTopupDollars] = useState('5')
  const [refEnabled, setRefEnabled] = useState(true)
  const [refMinDollars, setRefMinDollars] = useState('5')
  const [refReferrerUsd, setRefReferrerUsd] = useState('0.25')
  const [refRefereeUsd, setRefRefereeUsd] = useState('0.13')
  const [linkTelegram, setLinkTelegram] = useState('')
  const [linkX, setLinkX] = useState('')
  const [linkSupport, setLinkSupport] = useState('')
  const [wallets, setWallets] = useState<AdminCryptoWallet[]>(() => defaultCryptoWallets())
  const [qrPreviewKey, setQrPreviewKey] = useState<string | null>(null)

  const refresh = () => {
    void adminApi.settings()
      .then((data) => {
        setMinTopupDollars(String((data.billing.minTopupCents / 100).toFixed(2)).replace(/\.00$/, ''))
        setRefEnabled(data.referral.enabled)
        setRefMinDollars(
          String((data.referral.minPurchaseCents / 100).toFixed(2)).replace(/\.00$/, ''),
        )
        setRefReferrerUsd((data.referral.referrerRewardUsd ?? 0).toFixed(2))
        setRefRefereeUsd((data.referral.refereeRewardUsd ?? 0).toFixed(2))
        setLinkTelegram(data.links?.telegram ?? '')
        setLinkX(data.links?.x ?? '')
        setLinkSupport(data.links?.telegramSupport ?? '')
        if (Array.isArray(data.cryptoWallets) && data.cryptoWallets.length > 0) {
          setWallets(data.cryptoWallets)
        }
      })
      .catch(() => undefined)
  }

  useEffect(refresh, [])
  const { run, busy } = useAdminMutation(refresh)

  function updateWalletField(key: string, patch: Partial<Pick<AdminCryptoWallet, 'enabled' | 'address'>>) {
    setWallets((prev) => prev.map((w) => (w.key === key ? { ...w, ...patch } : w)))
  }

  function resetWalletsToDefaults() {
    setWallets(defaultCryptoWallets())
    toast('Loaded default Trust Wallet addresses (save to apply)')
  }

  function saveCryptoWallets() {
    for (const wallet of wallets) {
      const addr = wallet.address.trim()
      if ((wallet.enabled || addr.length > 0) && !isValidWalletAddressForChain(wallet.chain, addr)) {
        toast(`Invalid ${wallet.networkFull} address for ${wallet.token}`, 'error')
        return
      }
    }
    void run(
      () =>
        adminApi.updateCryptoWallets(
          wallets.map((w) => ({
            key: w.key,
            enabled: w.enabled,
            address: w.address.trim(),
          })),
        ),
      'Crypto deposit wallets saved',
    )
  }

  function saveReferral() {
    const dollars = Number(refMinDollars)
    const referrer = Number(refReferrerUsd)
    const referee = Number(refRefereeUsd)
    if (!Number.isFinite(dollars) || dollars < 1) {
      toast('Minimum purchase must be at least $1', 'error')
      return
    }
    if (!Number.isFinite(referrer) || referrer < 0 || !Number.isFinite(referee) || referee < 0) {
      toast('Rewards must be at least $0.00', 'error')
      return
    }
    void run(
      () =>
        adminApi.updateReferralSettings({
          enabled: refEnabled,
          minPurchaseDollars: dollars,
          referrerRewardUsd: referrer,
          refereeRewardUsd: referee,
        }),
      'Referral settings saved',
    )
  }

  function saveLinks() {
    void run(
      () =>
        adminApi.updateLinks({
          telegram: linkTelegram.trim(),
          x: linkX.trim(),
          telegramSupport: linkSupport.trim(),
        }),
      'Links saved',
    )
  }

  function saveBilling() {
    const dollars = Number(minTopupDollars)
    if (!Number.isFinite(dollars) || dollars < 1) {
      toast('Minimum top-up must be at least $1', 'error')
      return
    }
    void run(
      () => adminApi.updateBillingSettings({ minTopupDollars: dollars }),
      'Minimum top-up updated',
    )
  }

  return (
    <div className="admin-page">
      <AdminPageHeader
        title="Settings"
        description="Crypto deposit wallets, referral rewards, billing, and public links."
      />

      <div className="admin-toolbar">
        <div className="admin-tabs" role="tablist">
          {(
            [
              ['crypto', 'Crypto wallets'],
              ['referral', 'Referral'],
              ['billing', 'Billing'],
              ['links', 'Links'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'is-active' : ''}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {tab === 'crypto' ? (
        <section className="admin-card admin-crypto-card">
          <div className="admin-crypto-head">
            <div>
              <span className="eyebrow">Direct on-chain settlement</span>
              <h2>Crypto deposit addresses & QR preview</h2>
              <p>
                Configure the receiving wallet address for each supported token and network. Active addresses appear in Wallet Top-ups, Subscriptions, and RPM upgrades with automatic on-chain confirmation.
              </p>
            </div>
            <div className="admin-crypto-head-actions">
              <button
                className="btn btn-secondary btn-sm"
                type="button"
                disabled={busy}
                onClick={resetWalletsToDefaults}
              >
                Restore defaults
              </button>
              <button
                className="btn btn-primary"
                type="button"
                disabled={busy}
                onClick={saveCryptoWallets}
              >
                Save crypto wallets
              </button>
            </div>
          </div>

          <div className="admin-crypto-wallet-list">
            {wallets.map((wallet) => {
              const addrTrimmed = wallet.address.trim()
              const valid = addrTrimmed.length > 0 && isValidWalletAddressForChain(wallet.chain, addrTrimmed)
              const showingQr = qrPreviewKey === wallet.key
              return (
                <div key={wallet.key} className="admin-crypto-wallet-row">
                  <div className="admin-crypto-wallet-top">
                    <div className="admin-crypto-wallet-id">
                      <span
                        className="admin-crypto-token-badge"
                        style={{ borderColor: wallet.accentColor }}
                      >
                        <span
                          className="admin-crypto-token-dot"
                          style={{ background: wallet.accentColor }}
                          aria-hidden="true"
                        />
                        {wallet.token}
                      </span>
                      <div>
                        <strong>{wallet.networkFull}</strong>
                        <small>{wallet.stablecoin ? '1:1 USD pegged' : 'Live market spot rate'}</small>
                      </div>
                    </div>

                    <div className="admin-crypto-wallet-controls">
                      <label className="admin-check">
                        <input
                          type="checkbox"
                          checked={wallet.enabled}
                          onChange={(event) =>
                            updateWalletField(wallet.key, { enabled: event.target.checked })
                          }
                        />
                        Enabled
                      </label>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setQrPreviewKey(showingQr ? null : wallet.key)}
                      >
                        {showingQr ? 'Hide QR' : 'Preview QR'}
                      </button>
                    </div>
                  </div>

                  <div className="admin-crypto-wallet-input-wrap">
                    <label className="admin-field">
                      <span>Deposit address ({wallet.network})</span>
                      <input
                        className={`input mono ${addrTrimmed && !valid ? 'is-invalid' : ''}`}
                        value={wallet.address}
                        placeholder={`Enter ${wallet.networkFull} address`}
                        onChange={(event) =>
                          updateWalletField(wallet.key, { address: event.target.value })
                        }
                      />
                    </label>
                    <span className={`admin-crypto-valid ${valid ? 'is-ok' : 'is-bad'}`}>
                      {valid ? 'Valid address format' : `Invalid ${wallet.networkFull} format`}
                    </span>
                  </div>

                  {showingQr ? (
                    <div className="admin-crypto-qr-preview">
                      <CryptoQrCode
                        value={addrTrimmed}
                        token={wallet.token}
                        accentColor={wallet.accentColor}
                        size={140}
                        label={`${wallet.token} ${wallet.network} QR preview`}
                      />
                      <div className="admin-crypto-qr-meta">
                        <strong>{wallet.token} · {wallet.network}</strong>
                        <code className="mono">{addrTrimmed || 'No address entered'}</code>
                        <small>Customers scan this QR code or copy the address directly in the Crypto Cashier.</small>
                      </div>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {tab === 'referral' ? (
        <section className="admin-card admin-adjust-card">
          <div>
            <span className="eyebrow">Referral</span>
            <h2>Invite rewards</h2>
            <p>
              USD balance is granted once when a referred user completes their first USD top-up at or
              above the minimum purchase. Signup itself does not credit rewards.
            </p>
          </div>
          <div className="admin-adjust-fields admin-referral-fields">
            <label className="admin-check">
              <input
                type="checkbox"
                checked={refEnabled}
                onChange={(event) => setRefEnabled(event.target.checked)}
              />
              Enabled
            </label>
            <label className="admin-field">
              <span>Min purchase (USD)</span>
              <input
                className="input"
                inputMode="decimal"
                value={refMinDollars}
                onChange={(event) => setRefMinDollars(event.target.value)}
              />
            </label>
            <label className="admin-field">
              <span>Referrer reward (USD)</span>
              <input
                className="input"
                inputMode="decimal"
                value={refReferrerUsd}
                onChange={(event) => setRefReferrerUsd(event.target.value)}
              />
            </label>
            <label className="admin-field">
              <span>Referee reward (USD)</span>
              <input
                className="input"
                inputMode="decimal"
                value={refRefereeUsd}
                onChange={(event) => setRefRefereeUsd(event.target.value)}
              />
            </label>
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={saveReferral}>
              Save referral
            </button>
          </div>
        </section>
      ) : null}

      {tab === 'links' ? (
        <section className="admin-card admin-adjust-card">
          <div>
            <span className="eyebrow">Public links</span>
            <h2>Telegram, X, Support</h2>
            <p>
              These replace the hardcoded community and support links across the site. Leave a field empty to hide that button. Telegram and support must be https://t.me/…, X must be https://x.com/… or https://twitter.com/….
            </p>
          </div>
          <div className="admin-adjust-fields admin-referral-fields">
            <label className="admin-field">
              <span>Telegram</span>
              <input
                className="input"
                placeholder="https://t.me/…"
                value={linkTelegram}
                onChange={(event) => setLinkTelegram(event.target.value)}
              />
            </label>
            <label className="admin-field">
              <span>X (Twitter)</span>
              <input
                className="input"
                placeholder="https://x.com/…"
                value={linkX}
                onChange={(event) => setLinkX(event.target.value)}
              />
            </label>
            <label className="admin-field">
              <span>Telegram Support</span>
              <input
                className="input"
                placeholder="https://t.me/…"
                value={linkSupport}
                onChange={(event) => setLinkSupport(event.target.value)}
              />
            </label>
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={saveLinks}>
              Save links
            </button>
          </div>
        </section>
      ) : null}

      {tab === 'billing' ? (
        <section className="admin-card admin-adjust-card">
          <div>
            <span className="eyebrow">Top-up settings</span>
            <h2>Minimum top-up amount</h2>
            <p>
              Customers cannot create invoices below this USD amount.
            </p>
          </div>
          <div className="admin-adjust-fields">
            <input
              className="input"
              inputMode="decimal"
              placeholder="e.g. 5"
              value={minTopupDollars}
              onChange={(event) => setMinTopupDollars(event.target.value)}
            />
            <button className="btn btn-secondary" type="button" disabled={busy} onClick={saveBilling}>
              Save minimum
            </button>
          </div>
        </section>
      ) : null}
    </div>
  )
}
