import assert from 'node:assert/strict'
import test from 'node:test'

import { apiBaseUrl, apiOrigin, publicBrand, siteUrl } from '../shared/brand.js'
import { buildInstallScript, installMeta } from '../server/installScripts.js'
import { renderRouteMarkdown } from '../server/agentMarkdown.js'
import { sanitizeErrorMessage } from '../server/upstreamFallback.js'

test('publicBrand defaults customer-facing API endpoint to https://native1api.com/v1 and supports overrides', () => {
  const prevSite = process.env.SITE_URL
  const prevBase = process.env.API_BASE_URL
  const prevOrigin = process.env.API_ORIGIN

  try {
    delete process.env.SITE_URL
    delete process.env.API_BASE_URL
    delete process.env.API_ORIGIN

    const brand = publicBrand()
    assert.equal(brand.siteUrl, 'https://native1api.com')
    assert.equal(brand.apiOrigin, 'https://native1api.com')
    assert.equal(brand.apiBaseUrl, 'https://native1api.com/v1')
    assert.equal(siteUrl(), 'https://native1api.com')
    assert.equal(apiOrigin(), 'https://native1api.com')
    assert.equal(apiBaseUrl(), 'https://native1api.com/v1')

    // MY_APP_URL placeholders are ignored cleanly
    process.env.SITE_URL = 'MY_APP_URL'
    process.env.API_BASE_URL = 'MY_APP_URL'
    process.env.API_ORIGIN = 'MY_APP_URL'
    assert.equal(siteUrl(), 'https://native1api.com')
    assert.equal(apiBaseUrl(), 'https://native1api.com/v1')

    // Accidental upstream apinex.bond values or misconfigured API keys in brand env vars must never leak
    process.env.SITE_URL = 'https://apinex.bond'
    process.env.API_BASE_URL = 'https://api.apinex.bond/v1'
    process.env.API_ORIGIN = 'sk-example-not-a-url'
    assert.equal(siteUrl(), 'https://native1api.com')
    assert.equal(apiBaseUrl(), 'https://native1api.com/v1')
    assert.equal(apiOrigin(), 'https://native1api.com')

    // Explicit subdomain overrides still work once DNS is mapped
    delete process.env.SITE_URL
    delete process.env.API_ORIGIN
    process.env.API_BASE_URL = 'https://api.native1api.com/v1/'
    assert.equal(apiBaseUrl(), 'https://api.native1api.com/v1')
    assert.equal(apiOrigin(), 'https://api.native1api.com')
  } finally {
    if (prevSite === undefined) delete process.env.SITE_URL
    else process.env.SITE_URL = prevSite
    if (prevBase === undefined) delete process.env.API_BASE_URL
    else process.env.API_BASE_URL = prevBase
    if (prevOrigin === undefined) delete process.env.API_ORIGIN
    else process.env.API_ORIGIN = prevOrigin
  }
})

test('install scripts, install meta, and public markdown docs use https://native1api.com/v1 without leaking apinex.bond', async () => {
  const prevSite = process.env.SITE_URL
  const prevBase = process.env.API_BASE_URL
  const prevOrigin = process.env.API_ORIGIN

  try {
    delete process.env.SITE_URL
    delete process.env.API_BASE_URL
    delete process.env.API_ORIGIN

    const meta = await installMeta()
    assert.equal(meta.siteUrl, 'https://native1api.com')
    assert.equal(meta.baseUrl, 'https://native1api.com/v1')

    const cursorScript = await buildInstallScript('cursor', 'macos')
    assert.ok(cursorScript.includes('https://native1api.com/v1'))
    assert.ok(!cursorScript.includes('api.native1api.com'))
    assert.ok(!cursorScript.includes('apinex.bond'))

    const claudeScript = await buildInstallScript('claude', 'macos')
    assert.ok(claudeScript.includes('https://native1api.com'))
    assert.ok(!claudeScript.includes('api.native1api.com'))
    assert.ok(!claudeScript.includes('apinex.bond'))

    const docsMd = (await renderRouteMarkdown('/docs')).markdown
    assert.ok(docsMd.includes('https://native1api.com/v1'))
    assert.ok(!docsMd.includes('api.native1api.com'))
    assert.ok(!docsMd.includes('apinex.bond'))
  } finally {
    if (prevSite === undefined) delete process.env.SITE_URL
    else process.env.SITE_URL = prevSite
    if (prevBase === undefined) delete process.env.API_BASE_URL
    else process.env.API_BASE_URL = prevBase
    if (prevOrigin === undefined) delete process.env.API_ORIGIN
    else process.env.API_ORIGIN = prevOrigin
  }
})

test('sanitizeErrorMessage redacts apinex.bond upstream URLs and hostnames', () => {
  const cleanedUrl = sanitizeErrorMessage('Failed reaching https://api.apinex.bond/v1/chat/completions with status 502')
  assert.ok(!cleanedUrl.includes('apinex.bond'))
  assert.ok(cleanedUrl.includes('[upstream]/v1/chat/completions'))

  const cleanedHost = sanitizeErrorMessage('DNS lookup failed for api.apinex.bond and apinex.bond')
  assert.ok(!cleanedHost.includes('apinex.bond'))
})
