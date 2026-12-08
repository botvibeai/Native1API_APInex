import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { BrandName } from './BrandName'
import { useBrand } from '../lib/brand'
import { useSiteLinks } from '../lib/siteLinks'

export type SiteFooterProps = {
  variant?: 'full' | 'compact'
  newTab?: boolean
  slim?: boolean
  className?: string
}

const BOTVIBE_LLC_URL = 'https://botvibe.ai'
const BOTVIBE_SHOP_URL = 'https://botvibe.shop'
const LATENODE_SHOP_URL = 'https://latenode.shop'

export function SiteFooter({
  variant = 'full',
  newTab = false,
  slim = false,
  className = '',
}: SiteFooterProps) {
  const brand = useBrand()
  const links = useSiteLinks()

  const internalLink = (to: string, label: ReactNode) =>
    newTab ? (
      <a href={to} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    ) : (
      <Link to={to}>{label}</Link>
    )

  if (variant === 'compact') {
    return (
      <footer
        className={`site-footer site-footer-compact ${slim ? 'is-slim' : ''} ${className}`.trim()}
        aria-label="Site footer"
      >
        <div className="site-footer-compact-inner">
          <div className="site-footer-compact-meta">
            <span>
              © 2026 <BrandName />
            </span>
            <span aria-hidden="true">·</span>
            <a href={BOTVIBE_LLC_URL} target="_blank" rel="noopener noreferrer">
              Owned and Operated by BotVibe AI LLC
            </a>
          </div>
          <nav className="site-footer-compact-links" aria-label="Footer navigation">
            {internalLink('/terms', 'Terms')}
            {internalLink('/privacy', 'Privacy')}
            {internalLink('/docs', 'Docs')}
            {internalLink('/status', 'Status')}
            <a href={BOTVIBE_SHOP_URL} target="_blank" rel="noopener noreferrer">
              BotVibe AI Tech Shop
            </a>
            <a href={LATENODE_SHOP_URL} target="_blank" rel="noopener noreferrer">
              Latenode.shop
            </a>
            {links.telegram ? (
              <a href={links.telegram} target="_blank" rel="noopener noreferrer">
                Telegram
              </a>
            ) : null}
            {links.x ? (
              <a href={links.x} target="_blank" rel="noopener noreferrer">
                X
              </a>
            ) : null}
            <a href={`mailto:${brand.contactEmail}`}>{brand.contactEmail}</a>
          </nav>
        </div>
      </footer>
    )
  }

  return (
    <footer className={`site-footer site-footer-full ${className}`.trim()} aria-label="Site footer">
      <div className="site-footer-grid">
        <div className="site-footer-brand-col">
          <div className="site-footer-brand-row">
            <img src="/brand/mark.png" alt="" width={24} height={24} referrerPolicy="no-referrer" />
            <strong>
              <BrandName />
            </strong>
          </div>
          <p className="site-footer-desc">
            The unified multi-protocol AI gateway and LLM gateway platform. One API key for over 50 AI models—built to replace fragmented LLM gateways with transparent USD pricing and PayPal wallet top-ups.
          </p>
        </div>

        <div>
          <h3 className="site-footer-heading">Platform</h3>
          <ul className="site-footer-list">
            <li>{internalLink('/models', 'Model Catalog')}</li>
            <li>{internalLink('/pricing', 'Pricing Calculator')}</li>
            <li>{internalLink('/docs', 'Documentation')}</li>
            <li>{internalLink('/status', 'System Status')}</li>
          </ul>
        </div>

        <div>
          <h3 className="site-footer-heading">Legal &amp; Compliance</h3>
          <ul className="site-footer-list">
            <li>{internalLink('/terms', 'Terms of Service')}</li>
            <li>{internalLink('/privacy', 'Privacy Policy')}</li>
            <li>
              <span className="site-footer-muted">USD Billing · PayPal Checkout</span>
            </li>
          </ul>
        </div>

        <div>
          <h3 className="site-footer-heading">Ecosystem &amp; Support</h3>
          <ul className="site-footer-list">
            <li>
              <a href={BOTVIBE_SHOP_URL} target="_blank" rel="noopener noreferrer">
                BotVibe AI Tech Shop
              </a>
            </li>
            <li>
              <a href={LATENODE_SHOP_URL} target="_blank" rel="noopener noreferrer">
                Latenode.shop
              </a>
            </li>
            {links.telegram ? (
              <li>
                <a href={links.telegram} target="_blank" rel="noopener noreferrer">
                  Telegram Community
                </a>
              </li>
            ) : null}
            {links.x ? (
              <li>
                <a href={links.x} target="_blank" rel="noopener noreferrer">
                  X / Twitter
                </a>
              </li>
            ) : null}
            <li>
              <a href={`mailto:${brand.contactEmail}`}>{brand.contactEmail}</a>
            </li>
          </ul>
        </div>
      </div>

      <div className="site-footer-bar">
        <span>
          © 2026 <BrandName />. All rights reserved. ·{' '}
          <a href={BOTVIBE_LLC_URL} target="_blank" rel="noopener noreferrer" className="site-footer-owner">
            Owned and Operated by BotVibe AI LLC
          </a>
        </span>
        <span className="site-footer-bar-links">
          <span>
            Powered by <BrandName /> multi-protocol LLM gateway architecture.
          </span>
          <a href={BOTVIBE_SHOP_URL} target="_blank" rel="noopener noreferrer">
            BotVibe AI Tech Shop
          </a>
          <a href={LATENODE_SHOP_URL} target="_blank" rel="noopener noreferrer">
            Latenode.shop
          </a>
        </span>
      </div>
    </footer>
  )
}
