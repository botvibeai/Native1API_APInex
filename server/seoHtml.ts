import { db } from './db.js'
import { primaryEndpointForModel, resolveModelModality } from '../shared/modalities.js'
import { normalizeProviderName } from '../shared/providers.js'
import { resolveRouteSeo } from '../shared/seoRoutes.js'

export type SeoCatalogModel = {
  id: string
  name: string
  provider: string
  modality: string
  endpoint: string
  contextWindow: string
  inputDollarsPer1M: number
  outputDollarsPer1M: number
  isFree: boolean
}

export type SeoCatalogSnapshot = {
  models: SeoCatalogModel[]
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

export async function loadSeoCatalogSnapshot(): Promise<SeoCatalogSnapshot> {
  try {
    const rows = (await db
      .prepare(
        `SELECT id, provider, name, context_window,
                COALESCE(input_price_micros, 0) AS input_price_micros,
                COALESCE(output_price_micros, 0) AS output_price_micros
         FROM model_catalog
         WHERE status = 'active'
         ORDER BY COALESCE(sort_order, 0) ASC, provider ASC, name ASC`,
      )
      .all()) as Array<{
      id: string
      provider: string
      name: string
      context_window: string
      input_price_micros: number
      output_price_micros: number
    }>

    return {
      models: rows.map((r) => {
        const provider = normalizeProviderName(r.provider)
        const isFree = provider === 'Free' || r.id.startsWith('free/')
        const inputDollarsPer1M = isFree ? 0 : Math.max(0, Number(r.input_price_micros) || 0) / 1_000_000
        const storedOut = isFree ? 0 : Math.max(0, Number(r.output_price_micros) || 0) / 1_000_000
        const outputDollarsPer1M = isFree ? 0 : storedOut > 0 ? storedOut : inputDollarsPer1M
        return {
          id: r.id,
          name: r.name,
          provider,
          modality: resolveModelModality(provider, r.id),
          endpoint: primaryEndpointForModel(provider, r.id),
          contextWindow: r.context_window,
          inputDollarsPer1M,
          outputDollarsPer1M,
          isFree,
        }
      }),
    }
  } catch {
    return { models: [] }
  }
}

/**
 * Replaces or inserts a single HTML <meta> tag while stripping any duplicate
 * occurrences so crawlers never see multiple description/og/twitter tags.
 */
function upsertUniqueMetaTag(
  html: string,
  attrName: 'name' | 'property',
  attrValue: string,
  content: string,
): string {
  const escapedAttr = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp(
    `[ \\t]*<meta\\b[^>]*\\b${attrName}=["']${escapedAttr}["'][^>]*>\\r?\\n?`,
    'gi',
  )
  const tag = `    <meta ${attrName}="${attrValue}" content="${escapeHtmlAttr(content)}" />\n`
  let replaced = false
  const next = html.replace(regex, () => {
    if (replaced) return ''
    replaced = true
    return tag
  })
  if (replaced) return next
  return next.replace('</head>', `${tag}  </head>`)
}

function upsertUniqueCanonical(html: string, href: string): string {
  const regex = /[ \t]*<link\b[^>]*\brel=["']canonical["'][^>]*>\r?\n?/gi
  const tag = `    <link rel="canonical" href="${escapeHtmlAttr(href)}" />\n`
  let replaced = false
  const next = html.replace(regex, () => {
    if (replaced) return ''
    replaced = true
    return tag
  })
  if (replaced) return next
  return next.replace('</head>', `${tag}  </head>`)
}

function formatCrawlerPrice(model: SeoCatalogModel): string {
  if (model.isFree) return 'Free daily allowance / Timed pool'
  if (model.modality === 'voice') {
    return model.id.includes('nova') || model.id.includes('whisper')
      ? '400 tokens/sec ($0.024/min)'
      : '60 tokens/char ($0.06/1K chars)'
  }
  if (model.modality === 'image') return `$${model.inputDollarsPer1M.toFixed(2)} base / image`
  if (model.modality === 'video') return `$${model.inputDollarsPer1M.toFixed(2)} base / sec`
  return `$${model.inputDollarsPer1M.toFixed(2)} in / $${model.outputDollarsPer1M.toFixed(2)} out per 1M`
}

function buildNoscriptCatalogBlock(
  brand: string,
  siteUrl: string,
  canonicalUrl: string,
  models: SeoCatalogModel[],
): string {
  const rowsHtml = models
    .map(
      (m) =>
        `          <tr><td><code>${escapeHtmlText(m.id)}</code></td><td>${escapeHtmlText(m.name)}</td><td>${escapeHtmlText(m.provider)}</td><td>${escapeHtmlText(m.modality)}</td><td><code>${escapeHtmlText(m.endpoint)}</code></td><td>${escapeHtmlText(m.contextWindow)}</td><td>${escapeHtmlText(formatCrawlerPrice(m))}</td></tr>`,
    )
    .join('\n')

  return [
    '    <noscript>',
    '      <main data-crawler-catalog="true">',
    `        <h1>${escapeHtmlText(brand)} — Unified AI Gateway (${models.length} Active Models)</h1>`,
    `        <p>Base API URL: <code>${escapeHtmlText(siteUrl)}/v1</code>. Public unauthenticated JSON catalog: <a href="${escapeHtmlAttr(siteUrl)}/api/public/models">${escapeHtmlText(siteUrl)}/api/public/models</a>. Agent specifications: <a href="${escapeHtmlAttr(siteUrl)}/llms-full.txt">${escapeHtmlText(siteUrl)}/llms-full.txt</a> and <a href="${escapeHtmlAttr(canonicalUrl)}">${escapeHtmlText(canonicalUrl)}</a>.</p>`,
    '        <ul>',
    '          <li>Chat Completions: <code>POST /v1/chat/completions</code></li>',
    '          <li>Responses API: <code>POST /v1/responses</code></li>',
    '          <li>Anthropic Messages: <code>POST /v1/messages</code></li>',
    '          <li>Calibrated Decisions: <code>POST /v1/decisions</code></li>',
    '          <li>Image Generation &amp; Editing: <code>POST /v1/images/generations</code>, <code>POST /v1/images/edits</code>, <code>POST /v1/images/variations</code></li>',
    '          <li>Video Generation &amp; Polling: <code>POST /v1/videos</code>, <code>POST /v1/videos/generations</code>, <code>GET /v1/videos/:videoId</code></li>',
    '          <li>Voice STT &amp; TTS: <code>POST /v1/tools/voice/stt</code>, <code>POST /v1/tools/voice/tts</code>, <code>POST /v1/audio/transcriptions</code>, <code>POST /v1/audio/speech</code>, <code>GET /v1/tools</code></li>',
    '        </ul>',
    '        <table>',
    '          <thead><tr><th>Model ID</th><th>Name</th><th>Provider</th><th>Modality</th><th>Endpoint</th><th>Context</th><th>Pricing</th></tr></thead>',
    '          <tbody>',
    rowsHtml,
    '          </tbody>',
    '        </table>',
    '      </main>',
    '    </noscript>',
  ].join('\n')
}

function buildModelCatalogJsonLd(siteUrl: string, models: SeoCatalogModel[]): string {
  const payload = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Native1API Active AI Models',
    url: `${siteUrl}/models`,
    numberOfItems: models.length,
    itemListElement: models.map((m, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: m.id,
      url: `${siteUrl}/models/${encodeURIComponent(m.id)}/llms.txt`,
    })),
  }
  return `    <script type="application/ld+json">${JSON.stringify(payload)}</script>`
}

export function applySeoToHtml(
  html: string,
  requestUrl: string,
  brandName = 'Native1API',
  siteUrl = 'https://native1api.com',
  catalogSnapshot?: SeoCatalogSnapshot,
): string {
  const seo = resolveRouteSeo(requestUrl, brandName, siteUrl)
  const safeBrand = brandName.trim() || 'Native1API'
  const safeSite = (siteUrl.trim() || 'https://native1api.com').replace(/\/+$/, '')

  let out = html
  // Deduplicate and replace <title>
  let titleReplaced = false
  const titleTag = `<title>${escapeHtmlText(seo.title)}</title>`
  out = out.replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, () => {
    if (titleReplaced) return ''
    titleReplaced = true
    return titleTag
  })
  if (!titleReplaced) {
    out = out.replace('</head>', `    ${titleTag}\n  </head>`)
  }

  out = upsertUniqueMetaTag(out, 'name', 'description', seo.description)
  out = upsertUniqueMetaTag(out, 'property', 'og:site_name', safeBrand)
  out = upsertUniqueMetaTag(out, 'property', 'og:title', seo.title)
  out = upsertUniqueMetaTag(out, 'property', 'og:description', seo.description)
  out = upsertUniqueMetaTag(out, 'property', 'og:url', seo.canonicalUrl)
  out = upsertUniqueMetaTag(out, 'property', 'og:image', `${safeSite}/brand/mark.png`)
  out = upsertUniqueCanonical(out, seo.canonicalUrl)
  out = upsertUniqueMetaTag(out, 'name', 'twitter:title', seo.title)
  out = upsertUniqueMetaTag(out, 'name', 'twitter:description', seo.description)
  out = upsertUniqueMetaTag(out, 'name', 'twitter:image', `${safeSite}/brand/mark.png`)

  if (!out.includes('title="LLMs Index"')) {
    const discoveryLinks = [
      `    <link rel="alternate" type="text/plain" title="LLMs Index" href="${escapeHtmlAttr(safeSite)}/llms.txt" />`,
      `    <link rel="alternate" type="text/plain" title="LLMs Full Catalog" href="${escapeHtmlAttr(safeSite)}/llms-full.txt" />`,
      `    <link rel="alternate" type="application/json" title="Public Models JSON" href="${escapeHtmlAttr(safeSite)}/api/public/models" />`,
    ].join('\n')
    out = out.replace('</head>', `${discoveryLinks}\n  </head>`)
  }

  if (seo.robots) {
    out = upsertUniqueMetaTag(out, 'name', 'robots', seo.robots)
  } else {
    out = out.replace(/[ \t]*<meta\b[^>]*\bname=["']robots["'][^>]*>\r?\n?/gi, '')
  }

  const models = catalogSnapshot?.models ?? []
  if (!seo.robots && models.length > 0 && !out.includes('data-crawler-catalog="true"')) {
    const noscriptBlock = buildNoscriptCatalogBlock(safeBrand, safeSite, seo.canonicalUrl, models)
    const includeItemList = seo.canonicalPath === '/' || seo.canonicalPath === '/models' || seo.canonicalPath === '/for-ai'
    const extraScripts = includeItemList ? `${buildModelCatalogJsonLd(safeSite, models)}\n` : ''
    out = out.replace('</body>', `${extraScripts}${noscriptBlock}\n  </body>`)
  }

  return out
}
