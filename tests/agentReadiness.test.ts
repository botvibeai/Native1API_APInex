import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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

test('public routes render valid Markdown with frontmatter and token estimates', () => {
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
    const { markdown, tokens } = renderRouteMarkdown(route)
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
