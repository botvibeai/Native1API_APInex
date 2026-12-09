export function sanitizePayPalCheckoutUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return null
    const host = parsed.hostname.toLowerCase()
    if (
      host === 'paypal.com' ||
      host === 'www.paypal.com' ||
      host === 'sandbox.paypal.com' ||
      host === 'www.sandbox.paypal.com' ||
      host.endsWith('.paypal.com')
    ) {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

export function isTopLevelWindow(): boolean {
  try {
    return window.self === window.top
  } catch {
    return false
  }
}
