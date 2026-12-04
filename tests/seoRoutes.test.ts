import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import { resolveRouteSeo } from '../shared/seoRoutes.js'
import { applySeoToHtml } from '../server/seoHtml.js'

const SITEMAP_ROUTES = [
  '/',
  '/pricing',
  '/models',
  '/docs',
  '/status',
  '/terms',
  '/privacy',
]

const EXTENDED_PUBLIC_ROUTES = [
  ...SITEMAP_ROUTES,
  '/docs/auth',
  '/docs/balance',
  '/docs/subscription',
  '/docs/rpm',
  '/docs/errors',
  '/docs/models',
  '/docs/models/chat',
  '/docs/models/responses',
  '/docs/models/messages',
  '/docs/models/decisions',
  '/docs/models/connect',
  '/login',
  '/register',
]

test('every public route has unique optimal-length title and description', () => {
  const seenTitles = new Set<string>()
  const seenDescriptions = new Set<string>()

  for (const path of EXTENDED_PUBLIC_ROUTES) {
    const seo = resolveRouteSeo(path)
    assert.ok(
      seo.title.length >= 42 && seo.title.length <= 65,
      `Title length out of optimal 42-65 char range for ${path}: (${seo.title.length}) "${seo.title}"`,
    )
    assert.ok(
      seo.description.length >= 120 && seo.description.length <= 160,
      `Description length out of optimal 120-160 char range for ${path}: (${seo.description.length}) "${seo.description}"`,
    )
    assert.ok(!seenTitles.has(seo.title), `Duplicate title detected for ${path}: ${seo.title}`)
    assert.ok(
      !seenDescriptions.has(seo.description),
      `Duplicate description detected for ${path}: ${seo.description}`,
    )
    seenTitles.add(seo.title)
    seenDescriptions.add(seo.description)
  }
})

test('index.html has strictly one meta description and applySeoToHtml strips duplicates', () => {
  const rawHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf-8')
  const baseDescriptions = rawHtml.match(/<meta\b[^>]*\bname=["']description["'][^>]*>/gi) ?? []
  assert.equal(baseDescriptions.length, 1, 'index.html must contain exactly one meta[name="description"]')

  const pollutedHtml = rawHtml.replace(
    '</head>',
    '    <meta name="description" content="Duplicate accidental description" />\n    <link rel="canonical" href="https://native1api.com/dup" />\n  </head>',
  )

  for (const path of SITEMAP_ROUTES) {
    const rendered = applySeoToHtml(pollutedHtml, path)
    const titles = rendered.match(/<title\b[^>]*>[\s\S]*?<\/title>/gi) ?? []
    const descriptions = rendered.match(/<meta\b[^>]*\bname=["']description["'][^>]*>/gi) ?? []
    const canonicals = rendered.match(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi) ?? []

    assert.equal(titles.length, 1, `Expected 1 <title> for ${path}`)
    assert.equal(descriptions.length, 1, `Expected 1 meta[name="description"] for ${path}`)
    assert.equal(canonicals.length, 1, `Expected 1 canonical link for ${path}`)

    const expectedCanonical = path === '/' ? 'https://native1api.com/' : `https://native1api.com${path}`
    assert.ok(
      canonicals[0].includes(`href="${expectedCanonical}"`),
      `Expected canonical ${expectedCanonical} for ${path}, got ${canonicals[0]}`,
    )
  }

  const devAliasHtml = applySeoToHtml(rawHtml, '/developers/models/chat')
  assert.ok(
    devAliasHtml.includes('<link rel="canonical" href="https://native1api.com/docs/models/chat" />'),
    'Expected /developers/* alias route to canonicalize to /docs/*',
  )
})
