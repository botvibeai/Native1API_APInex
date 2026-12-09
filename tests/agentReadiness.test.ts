import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'

import {
  CONTENT_SIGNAL_HEADER,
  isPublicMarkdownRoute,
  prefersMarkdown,
  renderRouteMarkdown,
} from '../server/agentMarkdown.js'

test('robots.txt includes Content-Signal policies and training crawler opt-outs', () => {
  const robots = readFileSync(resolve(process.cwd(), 'public/robots.txt'), 'utf-8')

  for (const bot of [
    'GPTBot',
    'ClaudeBot',
    'CCBot',
    'Bytespider',
    'meta-externalagent',
    'Amazonbot',
    'Google-Extended',
    'Applebot-Extended',
  ]) {
    assert.ok(robots.includes(`User-agent: ${bot}`), `Missing training crawler directive for ${bot}`)
  }

  for (const fetcher of [
    'OAI-SearchBot',
    'Claude-SearchBot',
    'PerplexityBot',
    'ChatGPT-User',
    'Claude-User',
    'Perplexity-User',
  ]) {
    assert.ok(robots.includes(`User-agent: ${fetcher}`), `Missing AI search/fetcher directive for ${fetcher}`)
  }

  assert.ok(
    robots.includes(`Content-Signal: ${CONTENT_SIGNAL_HEADER}`),
    'robots.txt must declare the Content-Signal policy',
  )
  assert.ok(robots.includes('Disallow: /admin/'))
  assert.ok(robots.includes('Disallow: /api/'))
  assert.ok(robots.includes('Disallow: /v1/'))
  assert.ok(robots.includes('Sitemap: https://native1api.com/sitemap.xml'))
})

test('Accept header parser obeys RFC 9110 quality weights and HTML defaults', () => {
  assert.equal(prefersMarkdown('text/markdown'), true)
  assert.equal(prefersMarkdown('text/markdown; charset=utf-8'), true)
  assert.equal(prefersMarkdown('text/markdown, text/html;q=0.9'), true)
  assert.equal(prefersMarkdown('text/html, text/markdown;q=0.8'), false)
  assert.equal(prefersMarkdown('text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'), false)
  assert.equal(prefersMarkdown('*/*'), false)
  assert.equal(prefersMarkdown('text/markdown;q=0'), false)
  assert.equal(prefersMarkdown(undefined), false)
})

test('public routes render valid Markdown with frontmatter and token estimates', async () => {
  for (const route of [
    '/',
    '/pricing',
    '/models',
    '/docs',
    '/docs/auth',
    '/docs/balance',
    '/docs/models/chat',
    '/developers/models',
    '/status',
    '/terms',
    '/privacy',
  ]) {
    assert.equal(isPublicMarkdownRoute(route), true, `Expected ${route} to be negotiable`)
    const { markdown, tokens } = await renderRouteMarkdown(route)
    assert.ok(markdown.startsWith('---\n'), `Expected YAML frontmatter on ${route}`)
    assert.ok(markdown.includes(`content_signal: "${CONTENT_SIGNAL_HEADER}"`))
    assert.ok(markdown.includes('# '), `Expected markdown H1 on ${route}`)
    assert.ok(markdown.includes('[Latenode.shop](https://latenode.shop)'), `Expected Latenode.shop footer link on ${route}`)
    assert.ok(!markdown.includes('latenode.ai'), `Unexpected latenode.ai link on ${route}`)
    assert.ok(tokens > 10, `Expected positive token estimate on ${route}`)
  }

  const siteFooterSrc = readFileSync(resolve(process.cwd(), 'src/components/SiteFooter.tsx'), 'utf-8')
  assert.ok(siteFooterSrc.includes('https://latenode.shop'))
  assert.ok(!siteFooterSrc.includes('latenode.ai'))

  for (const shellFile of [
    'src/pages/Landing.tsx',
    'src/components/PublicChrome.tsx',
    'src/developers/DevelopersLayout.tsx',
    'src/auth/UserAuth.tsx',
    'src/components/Layout.tsx',
  ]) {
    const content = readFileSync(resolve(process.cwd(), shellFile), 'utf-8')
    assert.ok(content.includes('SiteFooter'), `Expected SiteFooter in ${shellFile}`)
  }

  assert.equal(isPublicMarkdownRoute('/admin'), false)
  assert.equal(isPublicMarkdownRoute('/api/public/models'), false)
  assert.equal(isPublicMarkdownRoute('/v1/models'), false)
})

test('storefront, SEO feeds, and public assets use English, USD ($5-$50), and PayPal without legacy Indic/INR/UPI copy', () => {
  const forbidden = /\b(indic|hindi|vernacular|rupee|inr|upi|sachet|dodo|gst)\b|₹|regional token|2\.65x|merchant of record/i
  for (const relPath of [
    'index.html',
    'public/llms.txt',
    'src/pages/Landing.tsx',
    'src/pages/Legal.tsx',
    'src/components/SiteFooter.tsx',
    'shared/seoRoutes.ts',
    'server/agentMarkdown.ts',
  ]) {
    const content = readFileSync(resolve(process.cwd(), relPath), 'utf-8')
    assert.equal(forbidden.test(content), false, `Found forbidden legacy localization copy in ${relPath}`)
  }

  const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf-8')
  assert.ok(indexHtml.includes('"lowPrice": "5.00"'))
  assert.ok(indexHtml.includes('"highPrice": "50.00"'))
  assert.ok(indexHtml.includes('PayPal'))

  assert.equal(
    existsSync(resolve(process.cwd(), 'public/assets/aistudio/Indic_AI_Reseller_Launch_Plan_add23fef.pdf')),
    false,
    'Legacy Indic launch plan PDF must remain deleted',
  )
})

