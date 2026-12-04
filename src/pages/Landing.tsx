import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { motion, useReducedMotion } from 'motion/react'
import { PROVIDER_ORDER } from '../../shared/providers'
import { officialPriceForModel } from '../../shared/officialPrices'
import { providerSlug } from '../lib/providerStyle'

import { ProviderIcon } from '../components/ProviderIcon'
import { userApi } from '../auth/userApi'
import { captureReferralFromUrl } from '../auth/referral'
import { useSiteLinks } from '../lib/siteLinks'
import { apiOrigin } from '../lib/brand'
import { BrandName } from '../components/BrandName'
import './Landing.css'

type PublicModel = {
  id: string
  provider: string
  name: string
  contextWindow: string
  weight: number
  dollarsPer1M: number
  inputDollarsPer1M?: number
  outputDollarsPer1M?: number
}

const LANDING_PROVIDERS = PROVIDER_ORDER.filter((name) => name !== 'Free')

const FALLBACK_PAID_MODELS: PublicModel[] = [
  { id: 'claude-opus-5.5', provider: 'Claude', name: 'Claude Opus', contextWindow: '200K', weight: 1, dollarsPer1M: 0.25 },
  { id: 'claude-3-7-sonnet', provider: 'Claude', name: 'Claude 3.7 Sonnet', contextWindow: '200K', weight: 1, dollarsPer1M: 0.25 },
  { id: 'gpt-6-sol', provider: 'GPT', name: 'GPT-6 Sol', contextWindow: '128K', weight: 1, dollarsPer1M: 0.25 },
  { id: 'gpt-6-astra', provider: 'GPT', name: 'GPT-6 Astra', contextWindow: '128K', weight: 1, dollarsPer1M: 0.25 },
  { id: 'deepseek-v4-pro', provider: 'DeepSeek', name: 'DeepSeek V4 Pro', contextWindow: '64K', weight: 1, dollarsPer1M: 0.25 },
  { id: 'kimi-k3', provider: 'Kimi', name: 'Kimi K3', contextWindow: '200K', weight: 1, dollarsPer1M: 0.25 },
  { id: 'gemini-3.1-pro', provider: 'Gemini', name: 'Gemini 3.1 Pro', contextWindow: '1M', weight: 1, dollarsPer1M: 0.25 },
  { id: 'grok-4.7', provider: 'Grok', name: 'Grok 4.7', contextWindow: '128K', weight: 1, dollarsPer1M: 0.25 },
]

function formatSpend(usd: number) {
  if (!Number.isFinite(usd)) return '—'
  if (usd >= 100) return `$${Math.round(usd).toLocaleString('en-US')}`
  if (usd >= 1) return `$${usd.toFixed(2)}`
  return `$${usd.toFixed(3)}`
}

function cheaperTimes(official: number, ours: number) {
  if (!(official > 0) || !(ours > 0) || official <= ours) return null
  const times = official / ours
  return times >= 10 ? Math.round(times) : Math.round(times * 10) / 10
}

function GatewayControlDeck({ models }: { models: PublicModel[] }) {
  const [modelOpen, setModelOpen] = useState(false)
  const [modelSearch, setModelSearch] = useState('')
  const modelPickRef = useRef<HTMLDivElement>(null)

  // Paid models only (strictly NO Free models)
  const options = useMemo(
    () =>
      models.filter(
        (model) =>
          model.provider !== 'Free' &&
          !model.id.startsWith('free/') &&
          Number(model.dollarsPer1M) > 0,
      ),
    [models],
  )
  const [modelId, setModelId] = useState('claude-opus-5.5')
  const [millions, setMillions] = useState(10)
  const filteredOptions = useMemo(() => {
    const list = options.length > 0 ? options : FALLBACK_PAID_MODELS
    const q = modelSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q),
    )
  }, [options, modelSearch])

  const selected = options.find((model) => model.id === modelId) ?? FALLBACK_PAID_MODELS.find((m) => m.id === modelId) ?? options[0] ?? FALLBACK_PAID_MODELS[0]

  useEffect(() => {
    const list = options.length > 0 ? options : FALLBACK_PAID_MODELS
    if (!selected && list[0]) setModelId(list[0].id)
  }, [options, selected])

  useEffect(() => {
    if (!modelOpen) return
    function handleOutside(event: Event) {
      if (modelPickRef.current && !modelPickRef.current.contains(event.target as Node)) {
        setModelOpen(false)
        setModelSearch('')
      }
    }
    document.addEventListener('pointerdown', handleOutside)
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('touchstart', handleOutside)
    return () => {
      document.removeEventListener('pointerdown', handleOutside)
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('touchstart', handleOutside)
    }
  }, [modelOpen])

  const official = selected ? officialPriceForModel(selected.id) : null
  const selectedInput = selected ? Number(selected.inputDollarsPer1M ?? selected.dollarsPer1M) || 0 : 0
  const selectedOutput = selected ? Number(selected.outputDollarsPer1M ?? selected.dollarsPer1M) || selectedInput : 0
  const oursInput = selectedInput * millions
  const oursOutput = selectedOutput * millions
  const oursTotal = (oursInput + oursOutput) / 2
  const officialInput = official
    ? official.inputPer1M * millions
    : oursTotal * 1.5
  const officialOutput = official
    ? official.outputPer1M * millions
    : oursTotal * 3.5
  const officialAvg = (officialInput + officialOutput) / 2
  const savingsMult = cheaperTimes(officialAvg, oursTotal)
  const savingsPercent = officialAvg > 0 && oursTotal < officialAvg
    ? Math.round(((officialAvg - oursTotal) / officialAvg) * 100)
    : 0

  return (
    <div className="lp-console-card">
      {/* Window Titlebar */}
      <div className="lp-console-bar">
        <div className="lp-console-dots" aria-hidden>
          <span className="dot dot-red" />
          <span className="dot dot-amber" />
          <span className="dot dot-green" />
        </div>
        <div className="lp-console-host">
          <span className="live-pulse-dot" />
          <span>{apiOrigin().replace(/^https?:\/\//, '')} · 99.99%</span>
        </div>
      </div>

      <div className="lp-console-body">
        {/* Controls: Custom Model Picker & Volume Slider */}
        <div className="lp-deck-controls">
          <div className="lp-deck-field has-model-picker" ref={modelPickRef}>
            <span id="model-picker-label" className="lp-deck-label">Target Model</span>
            <div className="lp-model-picker-wrap">
              <button
                type="button"
                className="lp-model-btn"
                onClick={() => setModelOpen((o) => !o)}
                aria-expanded={modelOpen}
                aria-haspopup="listbox"
                aria-label={selected ? `Target model: ${selected.name}` : 'Select target model'}
              >
                {selected ? (
                  <span className="lp-model-btn-lead">
                    <ProviderIcon provider={selected.provider} modelId={selected.id} size={18} />
                    <span className="lp-model-btn-name">{selected.name}</span>
                  </span>
                ) : (
                  <span>Select model</span>
                )}
                <div className="lp-model-btn-meta">
                  {selected ? (
                    <span className="lp-model-price-badge">
                      ${selectedInput.toFixed(2)} / ${selectedOutput.toFixed(2)}
                    </span>
                  ) : null}
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={`lp-chevron ${modelOpen ? 'is-open' : ''}`} aria-hidden="true">
                    <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
              </button>

              {modelOpen && (
                <div className="lp-model-dropdown">
                  <div className="lp-model-search-wrap">
                    <input
                      id="model-search-input"
                      type="text"
                      className="lp-model-search-input"
                      placeholder="Search models..."
                      aria-label="Search available AI models"
                      value={modelSearch}
                      onChange={(e) => setModelSearch(e.target.value)}
                      autoFocus
                    />
                  </div>
                  <div className="lp-model-list" role="listbox" aria-label="Available models">
                    {filteredOptions.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        role="option"
                        aria-selected={m.id === modelId}
                        className={`lp-model-option ${m.id === modelId ? 'is-selected' : ''}`}
                        onClick={() => {
                          setModelId(m.id)
                          setModelOpen(false)
                          setModelSearch('')
                        }}
                      >
                        <span className="lp-model-opt-lead">
                          <ProviderIcon provider={m.provider} modelId={m.id} size={16} />
                          <span>{m.name}</span>
                        </span>
                        <span className="lp-model-opt-price">${Number(m.dollarsPer1M || 0).toFixed(2)}/1M</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="lp-deck-field">
            <div className="lp-deck-label-row">
              <label htmlFor="volume-slider" className="lp-deck-label">Monthly Volume</label>
              <span className="lp-deck-vol-val">{millions}M tokens</span>
            </div>
            <input
              id="volume-slider"
              type="range"
              min="1"
              max="100"
              step="1"
              value={millions}
              onChange={(e) => setMillions(Number(e.target.value))}
              className="lp-slider"
            />
          </div>
        </div>

        {/* Pricing Comparison Duel Display */}
        <div className="lp-comparison-duel">
          <div className="lp-duel-card lp-duel-official">
            <div className="lp-duel-header">
              <span className="lp-duel-tag">Direct Vendor</span>
              <small>Official list price</small>
            </div>
            <div className="lp-duel-split-grid">
              <div className="lp-split-box">
                <span className="lp-split-name">Input</span>
                <strong className="lp-split-num">{formatSpend(officialInput)}</strong>
              </div>
              <div className="lp-split-divider" />
              <div className="lp-split-box">
                <span className="lp-split-name">Output</span>
                <strong className="lp-split-num">{formatSpend(officialOutput)}</strong>
              </div>
            </div>
          </div>

          <div className="lp-duel-card lp-duel-ours">
            <div className="lp-duel-header">
              <span className="lp-duel-tag is-ours"><BrandName /> AI Gateway</span>
              {savingsMult ? (
                <span className="lp-savings-badge">
                  Up to {savingsMult}× cheaper
                </span>
              ) : null}
            </div>
            <div className="lp-duel-amount is-ours">
              <strong>{formatSpend(oursTotal)}</strong>
              {savingsPercent > 0 ? (
                <small className="lp-percent-badge">-{savingsPercent}%</small>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Modern Providers Ribbon */}
      <div className="lp-deck-providers-bar">
        <span className="lp-deck-prov-title">Upstream:</span>
        <div className="lp-deck-prov-list">
          {LANDING_PROVIDERS.map((name) => (
            <span key={name} className={`lp-deck-chip lp-deck-chip-${providerSlug(name)}`}>
              <ProviderIcon provider={name} size={15} />
              <span>{name}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

export function Landing() {
  const reduce = useReducedMotion()
  const [loggedIn, setLoggedIn] = useState(false)
  const [models, setModels] = useState<PublicModel[]>([])
  const links = useSiteLinks()
  const [openFaq, setOpenFaq] = useState<number | null>(null)

  useEffect(() => {
    captureReferralFromUrl()
  }, [])

  useEffect(() => {
    userApi
      .me()
      .then((data) => {
        setLoggedIn(Boolean(data.user))
      })
      .catch(() => setLoggedIn(false))

    fetch('/api/public/models')
      .then(async (res) => {
        if (!res.ok) return
        const data = (await res.json()) as { models?: PublicModel[] }
        setModels(Array.isArray(data.models) ? data.models : [])
      })
      .catch(() => undefined)
  }, [])

  return (
    <div className="lp">
      {/* Cybernetic Atmosphere */}
      <div className="lp-atmosphere" aria-hidden="true">
        <div className="lp-orb lp-orb-a" />
        <div className="lp-orb lp-orb-b" />
        <div className="lp-grid" />
      </div>

      {/* Header */}
      <header className="lp-header">
        <div className="lp-header-inner">
          <Link to="/" className="lp-brand">
            <img src="/brand/mark.png" alt="" />
            <span><BrandName /></span>
          </Link>
          <nav className="lp-nav" aria-label="Main Navigation">
            <Link to="/models">Models</Link>
            <Link to="/docs">Documentation</Link>
            <Link to="/status">Status</Link>
          </nav>
          <div className="lp-header-actions">
            <nav className="lp-social" aria-label="Community links">
              {links.telegram ? (
              <a
                className="lp-social-btn lp-social-tg"
                href={links.telegram}
                target="_blank"
                rel="noreferrer"
                aria-label="Telegram"
                title="Telegram"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
                  <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212-.07-.062-.174-.041-.249-.024-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
                </svg>
              </a>
              ) : null}
              {links.x ? (
              <a
                className="lp-social-btn lp-social-x"
                href={links.x}
                target="_blank"
                rel="noreferrer"
                aria-label="Follow on X"
                title="X"
              >
                <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                  <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.727-8.835L1.254 2.25H8.08l4.253 5.622L18.244 2.25zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77z" />
                </svg>
              </a>
              ) : null}
            </nav>
            {loggedIn ? (
              <Link className="btn btn-primary" to="/overview">
                Open dashboard
              </Link>
            ) : (
              <>
                <Link className="btn btn-ghost lp-btn-login" to="/login">
                  Log in
                </Link>
                <Link className="btn btn-primary" to="/register">
                  Register
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Main Landmark */}
      <main id="main-content" className="lp-main">
        {/* Hero Single-Screen Main Section */}
        <section className="lp-hero">
          <div className="lp-hero-glow" aria-hidden="true" />

        <motion.div
          className="lp-hero-copy"
          initial={reduce ? false : { opacity: 0, y: 18 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        >
          <h1 className="lp-hero-headline">
            Over 50 AI Models. <br />
            <span className="lp-hero-gradient-text">One Unified AI Gateway.</span>
          </h1>

          <p className="lp-hero-desc">
            Outperforming traditional LLM gateways on speed and cost—one unified LLM gateway and AI gateway for over 50 AI models including Claude, DeepSeek, GPT, and Gemini up to 15× cheaper.
          </p>

          <div className="lp-metric-pill">
            <span className="lp-metric-dot" />
            <span className="lp-metric-label">Compute from</span>
            <strong className="lp-metric-num">$0.00</strong>
            <span className="lp-metric-unit">/ 1M tokens</span>
          </div>

          <div className="lp-hero-cta">
            <Link className="btn btn-primary btn-lg lp-hero-btn-main" to={loggedIn ? '/overview' : '/register'}>
              {loggedIn ? 'Open dashboard' : 'Get free API key'}
            </Link>
            <Link className="btn btn-secondary btn-lg" to="/models">
              Explore models
            </Link>
          </div>
        </motion.div>

        <motion.div
          className="lp-hero-visual"
          initial={reduce ? false : { opacity: 0, y: 28 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.7, delay: 0.12, ease: [0.22, 1, 0.36, 1] }}
        >
          <GatewayControlDeck models={models} />
        </motion.div>
      </section>

      {/* Vernacular AI & Voucher Tiers Section */}
      <section style={{ maxWidth: 1200, margin: '80px auto', padding: '0 24px' }}>
        <div style={{ textAlign: 'center', marginBottom: 48 }}>
          <span className="lp-duel-tag" style={{ display: 'inline-block', marginBottom: 12 }}>AI Gateway Promo &amp; Voucher Packs</span>
          <h2 style={{ fontSize: '2.25rem', fontWeight: 700, color: 'var(--text-primary)', letterSpacing: '-0.02em', marginBottom: 16 }}>
            An LLM Gateway Up to 15× Cheaper Than Direct Pricing
          </h2>
          <p style={{ maxWidth: 700, margin: '0 auto', color: 'var(--text-secondary)', fontSize: '1.05rem', lineHeight: 1.6 }}>
            Outperforming traditional LLM gateways on price and simplicity—access over 50 AI models, redeem sachet voucher codes instantly, or top up via UPI and local wallets on one unified AI gateway.
          </p>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 24 }}>
          <div style={{ background: 'var(--card-bg, rgba(255,255,255,0.03))', border: '1px solid var(--border, rgba(255,255,255,0.08))', borderRadius: 16, padding: 28 }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 600, marginBottom: 8, color: 'var(--text-primary)' }}>Student / Sachet Pack</h3>
            <p style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--accent, #f59e0b)', marginBottom: 12 }}>₹99 / ~$1.06</p>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>1.5M blended wallet tokens plus daily free tier access in our AI gateway, redeemable via native promo vouchers.</p>
          </div>
          <div style={{ background: 'var(--card-bg, rgba(255,255,255,0.03))', border: '1px solid var(--border, rgba(255,255,255,0.08))', borderRadius: 16, padding: 28 }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 600, marginBottom: 8, color: 'var(--text-primary)' }}>Creator / Pro Pack</h3>
            <p style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--accent, #f59e0b)', marginBottom: 12 }}>₹199 / ~$2.14</p>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>3.5M blended wallet tokens with higher LLM gateway RPM limits and subscription pool allocation.</p>
          </div>
          <div style={{ background: 'var(--card-bg, rgba(255,255,255,0.03))', border: '1px solid var(--border, rgba(255,255,255,0.08))', borderRadius: 16, padding: 28 }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 600, marginBottom: 8, color: 'var(--text-primary)' }}>Developer Pack</h3>
            <p style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--accent, #f59e0b)', marginBottom: 12 }}>₹499 / ~$5.37</p>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>9.0M blended wallet tokens built for coding assistants, Cursor, and drop-in LLM gateway SDK workflows.</p>
          </div>
          <div style={{ background: 'var(--card-bg, rgba(255,255,255,0.03))', border: '1px solid var(--border, rgba(255,255,255,0.08))', borderRadius: 16, padding: 28 }}>
            <h3 style={{ fontSize: '1.2rem', fontWeight: 600, marginBottom: 8, color: 'var(--text-primary)' }}>Agency / API Pack</h3>
            <p style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--accent, #f59e0b)', marginBottom: 12 }}>₹999 / ~$10.74</p>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', lineHeight: 1.5 }}>18.5M blended wallet tokens with volume rates designed for SaaS builders migrating from costly LLM gateways.</p>
          </div>
        </div>
      </section>

      {/* Interactive FAQ Section */}
      <section style={{ maxWidth: 900, margin: '80px auto', padding: '0 24px' }}>
        <div style={{ textAlign: 'center', marginBottom: 48 }}>
          <h2 style={{ fontSize: '2rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: 12 }}>Frequently Asked Questions</h2>
          <p style={{ color: 'var(--text-secondary)' }}>Everything you need to know about the <BrandName /> AI gateway, over 50 AI models, and sachet vouchers.</p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {[
            {
              q: 'How many AI models are available on Native1API?',
              a: 'Native1API gives you unified access to over 50 AI models across Claude, GPT, Gemini, DeepSeek, Grok, Kimi, GLM, and free-tier routes—all through one AI gateway and API key.'
            },
            {
              q: 'How does the Native1API LLM gateway deliver lower pricing than direct providers?',
              a: 'Our AI gateway optimizes multi-model routing across over 50 AI models including Claude Opus and GPT-6, passing up to 15x savings directly to developers with predictable flat rates.'
            },
            {
              q: 'How do UPI and sachet voucher redemptions work?',
              a: 'You can instantly redeem sachet voucher codes in your dashboard or top up securely via UPI, Indian cards, and local digital wallets. Wallet credits apply immediately to your AI gateway USD balance.'
            },
            {
              q: 'Can I migrate from other LLM gateways using OpenAI or Anthropic SDKs?',
              a: 'Yes! Our LLM gateway provides drop-in compatibility for /v1/chat/completions, /v1/messages, and /v1/responses. Simply swap your base URL from other LLM gateways and use your Native1API key.'
            },
            {
              q: 'How do subscription pools and daily free allowances work?',
              a: 'Free models draw from your local subscription pool or daily allowance, while paid models charge your spendable USD balance with custom key-level spend limits.'
            }
          ].map((item, idx) => (
            <div key={idx} style={{ background: 'var(--card-bg, rgba(255,255,255,0.03))', border: '1px solid var(--border, rgba(255,255,255,0.08))', borderRadius: 12, overflow: 'hidden' }}>
              <button
                type="button"
                onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                aria-expanded={openFaq === idx}
                aria-controls={`faq-answer-${idx}`}
                id={`faq-question-${idx}`}
                style={{ width: '100%', padding: '20px 24px', background: 'transparent', border: 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', textAlign: 'left', color: 'var(--text-primary)', fontWeight: 600, fontSize: '1.05rem' }}
              >
                <span>{item.q}</span>
                <span aria-hidden="true" style={{ fontSize: '1.25rem', transition: 'transform 0.2s', transform: openFaq === idx ? 'rotate(45deg)' : 'none' }}>+</span>
              </button>
              {openFaq === idx && (
                <div id={`faq-answer-${idx}`} role="region" aria-labelledby={`faq-question-${idx}`} style={{ padding: '0 24px 24px 24px', color: 'var(--text-secondary)', lineHeight: 1.6, fontSize: '0.95rem' }}>
                  {item.a}
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      </main>

      {/* Professional Footer */}
      <footer style={{ borderTop: '1px solid var(--border, rgba(255,255,255,0.08))', marginTop: 100, padding: '60px 24px 40px 24px', background: 'var(--footer-bg, rgba(0,0,0,0.2))' }}>
        <div style={{ maxWidth: 1200, margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 40, marginBottom: 40 }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              <img src="/brand/mark.png" alt="" width={24} height={24} />
              <strong style={{ fontSize: '1.1rem', color: 'var(--text-primary)' }}><BrandName /></strong>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', lineHeight: 1.6 }}>
              The unified multi-protocol AI gateway and LLM gateway platform. One API key for over 50 AI models—built to replace fragmented LLM gateways with optimized sachet voucher pricing and UPI checkout.
            </p>
          </div>
          <div>
            <h3 style={{ color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 600, marginBottom: 16 }}>Platform</h3>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 10, fontSize: '0.9rem' }}>
              <li><Link to="/models" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Model Catalog</Link></li>
              <li><Link to="/pricing" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Pricing Calculator</Link></li>
              <li><Link to="/docs" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Documentation</Link></li>
              <li><Link to="/status" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>System Status</Link></li>
            </ul>
          </div>
          <div>
            <h3 style={{ color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 600, marginBottom: 16 }}>Legal & Compliance</h3>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 10, fontSize: '0.9rem' }}>
              <li><Link to="/terms" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Terms of Service</Link></li>
              <li><Link to="/privacy" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Privacy Policy</Link></li>
              <li><span style={{ color: 'var(--text-secondary)', opacity: 0.8 }}>MoR: Dodo Payments (GST/VAT)</span></li>
            </ul>
          </div>
          <div>
            <h3 style={{ color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 600, marginBottom: 16 }}>Ecosystem &amp; Support</h3>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 10, fontSize: '0.9rem' }}>
              <li><a href="https://botvibe.shop" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>BotVibe AI Tech Shop</a></li>
              <li><a href="https://latenode.ai" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Latenode.ai</a></li>
              {links.telegram ? <li><a href={links.telegram} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Telegram Community</a></li> : null}
              {links.x ? <li><a href={links.x} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>X / Twitter</a></li> : null}
              <li><a href="mailto:support@native1api.com" style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>support@native1api.com</a></li>
            </ul>
          </div>
        </div>
        <div style={{ maxWidth: 1200, margin: '0 auto', paddingTop: 24, borderTop: '1px solid var(--border, rgba(255,255,255,0.05))', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
          <span>
            © 2026 <BrandName />. All rights reserved. ·{' '}
            <a
              href="https://botvibe.ai"
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: 'var(--text-primary)', textDecoration: 'underline', textUnderlineOffset: 3 }}
            >
              Owned and Operated by BotVibe AI LLC
            </a>
          </span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span>Powered by <BrandName /> multi-protocol LLM gateway architecture.</span>
            <a href="https://botvibe.shop" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'underline', textUnderlineOffset: 3 }}>
              BotVibe AI Tech Shop
            </a>
            <a href="https://latenode.ai" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-secondary)', textDecoration: 'underline', textUnderlineOffset: 3 }}>
              Latenode.ai
            </a>
          </span>
        </div>
      </footer>
    </div>
  )
}
