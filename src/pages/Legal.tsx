import { PublicChrome } from '../components/PublicChrome'
import { BrandName } from '../components/BrandName'
import './Docs.css'

export function TermsPage() {
  return (
    <PublicChrome>
      <div className="doc-page" style={{ maxWidth: 900, margin: '0 auto', padding: '40px 24px' }}>
        <div className="doc-header">
          <span className="doc-kicker">Legal & Compliance</span>
          <h1>Terms of Service</h1>
          <p className="doc-lead">Last updated: December 2026</p>
        </div>
        <div className="doc-body" style={{ fontSize: '0.95rem', lineHeight: 1.7, color: 'var(--text-secondary)' }}>
          <h3>1. Acceptance of Terms</h3>
          <p>
            By accessing or using <BrandName />, you agree to be bound by these Terms of Service. If you do not agree, you may not access or use the API gateway and services.
          </p>
          <h3>2. API Usage & Reseller Terms</h3>
          <p>
            <BrandName /> provides a unified multi-protocol LLM gateway. Users are responsible for maintaining the security of their API keys. Reselling or distributing gateway access must comply with upstream model terms and regional Merchant of Record (MoR) regulations (such as Dodo Payments tax remittance).
          </p>
          <h3>3. Pricing & Sachet Vouchers</h3>
          <p>
            Prepaid sachet voucher packs (e.g., ₹99 to ₹999) are non-refundable once redeemed into wallet balances or subscription pools. Rates are optimized with our 2.65x blended markup strategy across supported models.
          </p>
          <h3>4. Limitation of Liability</h3>
          <p>
            Services are provided "as is" without warranty of any kind. <BrandName /> is not liable for upstream model downtime, rate limits, or third-party service interruptions.
          </p>
        </div>
      </div>
    </PublicChrome>
  )
}

export function PrivacyPage() {
  return (
    <PublicChrome>
      <div className="doc-page" style={{ maxWidth: 900, margin: '0 auto', padding: '40px 24px' }}>
        <div className="doc-header">
          <span className="doc-kicker">Legal & Compliance</span>
          <h1>Privacy Policy</h1>
          <p className="doc-lead">Last updated: December 2026</p>
        </div>
        <div className="doc-body" style={{ fontSize: '0.95rem', lineHeight: 1.7, color: 'var(--text-secondary)' }}>
          <h3>1. Information We Collect</h3>
          <p>
            We collect basic profile information when you authenticate via Google OAuth (name, email) and transaction logs required for billing and usage accounting.
          </p>
          <h3>2. Prompt Data & Transit</h3>
          <p>
            Prompts and completions processed through our gateway are securely forwarded to upstream model providers to fulfill requests. We do not store or train models on private user prompts.
          </p>
          <h3>3. Merchant of Record & Payments</h3>
          <p>
            Payment processing and tax compliance (such as GST and regional sales tax) are managed securely by our Merchant of Record partner, Dodo Payments.
          </p>
          <h3>4. Contact Us</h3>
          <p>
            For privacy inquiries or data requests, contact support at support@native1api.com.
          </p>
        </div>
      </div>
    </PublicChrome>
  )
}
