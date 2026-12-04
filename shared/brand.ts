export type PublicBrand = {
  name: string
  slug: string
  siteUrl: string
  apiBaseUrl: string
  apiOrigin: string
  contactEmail: string
}

function env(key: string) {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const value = proc?.env?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

function strip(url: string) {
  return url.replace(/\/+$/, '')
}

function looksLikeSecret(value: string) {
  return /^(?:sk|apx|pk|rk|ghp|glpat)[-_]/i.test(value) || value.length > 160
}

function normalizePublicUrl(raw: string): string {
  if (!raw || raw === 'MY_APP_URL' || looksLikeSecret(raw) || /apinex\.bond/i.test(raw)) {
    return ''
  }
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    if (!parsed.hostname || /apinex\.bond/i.test(parsed.hostname)) return ''
    return strip(parsed.toString())
  } catch {
    return ''
  }
}

export function siteName() {
  const raw = env('SITE_NAME')
  return raw && !looksLikeSecret(raw) && !/apinex/i.test(raw) ? raw : 'Native1API'
}

export function brandSlug() {
  const slug = siteName().toLowerCase().replace(/[^a-z0-9]+/g, '')
  return slug || 'native1api'
}

export function siteUrl() {
  return normalizePublicUrl(env('SITE_URL')) || 'https://native1api.com'
}

export function apiBaseUrl() {
  const explicit = normalizePublicUrl(env('API_BASE_URL'))
  if (explicit) return explicit
  const origin = normalizePublicUrl(env('API_ORIGIN')) || siteUrl()
  return origin.endsWith('/v1') ? origin : `${origin}/v1`
}

export function apiOrigin() {
  return apiBaseUrl().replace(/\/v1$/, '')
}

export function contactEmail() {
  const explicit = env('CONTACT_EMAIL') || env('SITE_EMAIL')
  if (
    explicit &&
    !looksLikeSecret(explicit) &&
    !/apinex\.bond/i.test(explicit) &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(explicit)
  ) {
    return explicit
  }
  try {
    return `support@${new URL(siteUrl()).hostname.replace(/^www\./, '')}`
  } catch {
    return 'support@native1api.com'
  }
}

export function publicBrand(): PublicBrand {
  return {
    name: siteName(),
    slug: brandSlug(),
    siteUrl: siteUrl(),
    apiBaseUrl: apiBaseUrl(),
    apiOrigin: apiOrigin(),
    contactEmail: contactEmail(),
  }
}
