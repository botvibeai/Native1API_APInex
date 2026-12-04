import { resolveRouteSeo } from '../../shared/seoRoutes'

type SeoBrand = {
  name: string
  siteUrl: string
}

const DEFAULT_SEO_BRAND: SeoBrand = {
  name: 'Native1API',
  siteUrl: 'https://native1api.com',
}

function upsertClientMeta(attr: 'name' | 'property', key: string, content: string) {
  if (typeof document === 'undefined' || !document.head) return
  const nodes = Array.from(document.head.querySelectorAll<HTMLMetaElement>(`meta[${attr}="${key}"]`))
  const primary = nodes[0] ?? document.createElement('meta')
  primary.setAttribute(attr, key)
  primary.setAttribute('content', content)
  if (!primary.parentNode) {
    document.head.appendChild(primary)
  }
  for (let i = 1; i < nodes.length; i += 1) {
    nodes[i]?.remove()
  }
}

function removeClientMeta(attr: 'name' | 'property', key: string) {
  if (typeof document === 'undefined' || !document.head) return
  document.head.querySelectorAll(`meta[${attr}="${key}"]`).forEach((node) => node.remove())
}

function upsertClientCanonical(href: string) {
  if (typeof document === 'undefined' || !document.head) return
  const nodes = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="canonical"]'))
  const primary = nodes[0] ?? document.createElement('link')
  primary.setAttribute('rel', 'canonical')
  primary.setAttribute('href', href)
  if (!primary.parentNode) {
    document.head.appendChild(primary)
  }
  for (let i = 1; i < nodes.length; i += 1) {
    nodes[i]?.remove()
  }
}

export function applyRouteSeo(pathname?: string, brand: SeoBrand = DEFAULT_SEO_BRAND) {
  if (typeof document === 'undefined') return
  const currentPath = pathname ?? (typeof window !== 'undefined' ? window.location.pathname : '/')
  const seo = resolveRouteSeo(currentPath, brand.name, brand.siteUrl)

  document.title = seo.title
  upsertClientMeta('name', 'description', seo.description)
  upsertClientMeta('property', 'og:site_name', brand.name)
  upsertClientMeta('property', 'og:title', seo.title)
  upsertClientMeta('property', 'og:description', seo.description)
  upsertClientMeta('property', 'og:url', seo.canonicalUrl)
  upsertClientMeta('name', 'twitter:title', seo.title)
  upsertClientMeta('name', 'twitter:description', seo.description)
  upsertClientCanonical(seo.canonicalUrl)

  if (seo.robots) {
    upsertClientMeta('name', 'robots', seo.robots)
  } else {
    removeClientMeta('name', 'robots')
  }
}
