import { Link } from 'react-router-dom'
import { formatUsdExact, tokensFromUsd, usdFromTokens } from '../../shared/billing'

export type ShopPayMethod = 'crypto' | 'balance'

function canCoverWithBalance(balanceTokens: number, amountUsd: number) {
  const need = tokensFromUsd(amountUsd)
  return need > 0 && Math.floor(Number(balanceTokens) || 0) >= need
}

export function CheckoutPayMethods({
  method,
  onChange,
  amountUsd,
  balanceTokens,
  disabled,
  showCryptoHint = true,
}: {
  method: ShopPayMethod
  onChange: (method: ShopPayMethod) => void
  amountUsd: number
  balanceTokens: number
  disabled?: boolean
  /** Subscriptions hides the crypto line — its page copy already explains it. */
  showCryptoHint?: boolean
}) {
  const enough = canCoverWithBalance(balanceTokens, amountUsd)
  const walletUsd = usdFromTokens(balanceTokens)

  return (
    <>
      <div className="checkout-asset-switch checkout-pay-switch" role="group" aria-label="Pay with">
        <button
          type="button"
          className={method === 'crypto' ? 'is-active' : ''}
          disabled={true}
          title="PayPal USD checkout is currently in sandbox setup"
          style={{ opacity: 0.65, cursor: 'not-allowed' }}
        >
          PayPal (USD)
        </button>
        <button
          type="button"
          className={`${method === 'balance' ? 'is-active' : ''} ${enough ? '' : 'is-locked'}`}
          disabled={disabled}
          onClick={() => onChange('balance')}
        >
          USD Balance
        </button>
      </div>
      {method === 'balance' ? (
        enough ? (
          <p className="checkout-balance-hint">
            Pay {formatUsdExact(amountUsd)} from your {formatUsdExact(walletUsd)} USD balance. Instant checkout.
          </p>
        ) : (
          <p className="checkout-balance-hint">
            Not enough funds.{' '}
            <Link to="/billing" className="checkout-topup-link">
              Top up
            </Link>{' '}
            to unlock this payment method.
          </p>
        )
      ) : showCryptoHint ? (
        <p className="checkout-balance-hint">Pay in USD via PayPal. Unlocks automatically after confirmation.</p>
      ) : null}
    </>
  )
}
