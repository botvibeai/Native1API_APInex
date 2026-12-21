import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

process.env.DB_PATH = ':memory:'

const Fastify = (await import('fastify')).default
const cookie = (await import('@fastify/cookie')).default
const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = await import('undici')

const { db, id, nowIso } = await import('../server/db.ts')
const { createAdminSession, createUserSession, hashPassword } = await import('../server/auth.ts')
const { registerRoutes } = await import('../server/routes.ts')
const { registerSecurityHeaders } = await import('../server/securityHeaders.ts')
const { createProviderKey, deleteProviderKey } = await import('../server/providerKeys.ts')
const { renderRouteMarkdown } = await import('../server/agentMarkdown.ts')
const { sanitizeErrorMessage } = await import('../server/upstreamFallback.ts')
const {
  GOOGLE_GMAIL_ONLY_MESSAGE,
  buildGoogleAuthorizeUrl,
  googleConfigured,
  googleRedirectUri,
  isAllowedGoogleLoginEmail,
  siteBaseUrl,
} = await import('../server/googleAuth.ts')
const { resolveRouteSeo } = await import('../shared/seoRoutes.ts')
const { applySeoToHtml } = await import('../server/seoHtml.ts')

const readRepoFile = (relPath: string) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

function sha256(secret: string) {
  return createHash('sha256').update(secret).digest('hex')
}

async function createTestApp() {
  const app = Fastify()
  await app.register(cookie)
  registerSecurityHeaders(app)
  await registerRoutes(app)
  return app
}

async function seedCustomerWithKey(opts?: {
  balanceTokens?: number
  status?: 'active' | 'pending' | 'suspended'
  email?: string
}) {
  const userId = id('usr_n1')
  const keyId = id('key_n1')
  const rawSecret = `sk-n1-test-${id('sec')}`
  const now = nowIso()
  const email = opts?.email ?? `${userId}@gmail.com`

  await db.prepare(
    `INSERT INTO users (id, name, email, plan, status, balance_cents, balance_tokens, requests, created_at)
     VALUES (?, 'Native1 Tester', ?, 'default', ?, ?, ?, 0, ?)`,
  ).run(
    userId,
    email,
    opts?.status ?? 'active',
    Math.floor((opts?.balanceTokens ?? 10_000_000) / 10_000),
    opts?.balanceTokens ?? 10_000_000,
    now,
  )

  await db.prepare(
    `INSERT INTO api_keys (id, user_id, name, prefix, secret_hash, secret, spend_limit_tokens, spent_tokens, reserved_tokens, status, created_at)
     VALUES (?, ?, 'Integration Key', 'sk-n1-te', ?, NULL, NULL, 0, 0, 'active', ?)`,
  ).run(keyId, userId, sha256(rawSecret), now)

  return { userId, keyId, rawSecret, email }
}

test('1. Public storefront, metadata, and installer endpoints return Native1API.com data with zero legacy branding', async () => {
  const app = await createTestApp()

  try {
    const healthRes = await app.inject({ method: 'GET', url: '/api/health' })
    assert.equal(healthRes.statusCode, 200)
    assert.equal(healthRes.json().ok, true)

    const brandRes = await app.inject({ method: 'GET', url: '/api/public/brand' })
    assert.equal(brandRes.statusCode, 200)
    const brand = brandRes.json()
    assert.equal(brand.name, 'Native1API')
    assert.equal(brand.siteUrl, 'https://native1api.com')
    assert.equal(brand.contactEmail, 'support@native1api.com')
    assert.doesNotMatch(brandRes.body, /APInexGate|apinex\.bond/i)

    for (const path of [
      '/api/public/links',
      '/api/public/models',
      '/api/public/subscriptions',
      '/api/public/rate-limits',
      '/api/public/levels',
      '/api/public/status',
      '/api/public/promo-event',
      '/api/install/meta',
    ]) {
      const res = await app.inject({ method: 'GET', url: path })
      assert.equal(res.statusCode, 200, `Expected 200 for ${path}, got ${res.statusCode}`)
      assert.doesNotMatch(res.body, /APInexGate|apinex\.bond/i, `Legacy branding leaked on ${path}`)
    }

    const installMeta = (await app.inject({ method: 'GET', url: '/api/install/meta' })).json()
    assert.equal(installMeta.siteUrl, 'https://native1api.com')
    assert.equal(installMeta.baseUrl, 'https://native1api.com/v1')

    for (const tool of ['cursor', 'opencode', 'codex', 'claude', 'claude-desktop', 'kimi']) {
      const res = await app.inject({
        method: 'GET',
        url: `/i?tool=${tool}&os=linux`,
      })
      assert.equal(res.statusCode, 200, `Installer /i failed for ${tool}`)
      assert.match(res.headers['content-type'] ?? '', /^text\/plain/)
      assert.match(res.body, /https:\/\/native1api\.com/)
      assert.doesNotMatch(res.body, /APInexGate|apinex\.bond/i)
    }

    const badTool = await app.inject({ method: 'GET', url: '/i?tool=unknown-tool' })
    assert.equal(badTool.statusCode, 400)
  } finally {
    await app.close()
  }
})

test('2. Gateway /v1/* endpoints validate keys, preserve protocols, debit tokens, and sanitize upstream errors', async () => {
  const prevDispatcher = getGlobalDispatcher()
  const mockAgent = new MockAgent()
  mockAgent.disableNetConnect()
  setGlobalDispatcher(mockAgent)

  const pool = mockAgent.get('https://api.apinex.bond')
  pool
    .intercept({ path: '/v1/chat/completions', method: 'POST' })
    .reply(200, (opts) => {
      const req = JSON.parse(String(opts.body ?? '{}'))
      return {
        id: 'chatcmpl_n1_test',
        object: 'chat.completion',
        model: req.model,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hello from Native1API' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      }
    })
    .persist()

  pool
    .intercept({ path: '/v1/responses', method: 'POST' })
    .reply(200, (opts) => {
      const req = JSON.parse(String(opts.body ?? '{}'))
      return {
        id: 'resp_n1_test',
        object: 'response',
        status: 'completed',
        model: req.model,
        output: [
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Responses OK' }],
          },
        ],
        usage: { input_tokens: 80, output_tokens: 40, total_tokens: 120 },
      }
    })
    .persist()

  pool
    .intercept({ path: '/v1/decisions', method: 'POST' })
    .reply(200, (opts) => {
      const req = JSON.parse(String(opts.body ?? '{}'))
      return {
        object: 'decision',
        model: req.model,
        answers: { safe: { type: 'noul', noul: 0.98 } },
        usage: { prompt_tokens: 500, completion_tokens: 0, total_tokens: 500 },
      }
    })
    .persist()

  const app = await createTestApp()
  let providerKeyId: string | null = null

  try {
    await db.exec('DELETE FROM provider_keys')
    providerKeyId = await createProviderKey({
      provider: 'apinex',
      email: 'upstream-test@apinex.bond',
      secret: 'sk-apx-mock-secret-key',
    })

    const now = nowIso()
    await db.prepare(
      `INSERT OR REPLACE INTO model_catalog
        (id, provider, name, context_window, input_price_micros, output_price_micros, status, tags_json, created_at, upstream_id, upstream_provider, token_weight, sort_order)
       VALUES (?, ?, ?, '128K', ?, ?, 'active', '[]', ?, ?, 'apinex', 0, 1)`,
    ).run('gpt-5-mini', 'GPT', 'GPT-5 Mini', 200_000, 400_000, now, 'gpt-5-mini')

    await db.prepare(
      `INSERT OR REPLACE INTO model_catalog
        (id, provider, name, context_window, input_price_micros, output_price_micros, status, tags_json, created_at, upstream_id, upstream_provider, token_weight, sort_order)
       VALUES (?, ?, ?, '200K', ?, ?, 'active', '[]', ?, ?, 'apinex', 0, 2)`,
    ).run('claude-sonnet-4.5', 'Claude', 'Claude Sonnet 4.5', 500_000, 1_500_000, now, 'claude-sonnet-4.5')

    await db.prepare(
      `INSERT OR REPLACE INTO model_catalog
        (id, provider, name, context_window, input_price_micros, output_price_micros, status, tags_json, created_at, upstream_id, upstream_provider, token_weight, sort_order)
       VALUES (?, ?, ?, '64K', ?, 0, 'active', '[]', ?, ?, 'apinex', 0, 3)`,
    ).run('jev-1.13', 'Jev Group', 'Jev 1.13', 42_000, now, 'jev-1.13')

    const { userId, keyId, rawSecret } = await seedCustomerWithKey({ balanceTokens: 5_000_000 })

    // Unauthenticated check
    const unauth = await app.inject({ method: 'GET', url: '/v1/models' })
    assert.equal(unauth.statusCode, 401)

    // GET /v1/models with Bearer and x-api-key
    const modelsBearer = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(modelsBearer.statusCode, 200)
    const modelList = modelsBearer.json()
    assert.equal(modelList.object, 'list')
    assert.ok(modelList.data.length >= 3)
    assert.equal(modelList.data[0].owned_by, 'native1api')

    const modelsXKey = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { 'x-api-key': rawSecret },
    })
    assert.equal(modelsXKey.statusCode, 200)

    // GET /v1/balance, /v1/subscription, /v1/rpm
    const balRes = await app.inject({
      method: 'GET',
      url: '/v1/balance',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(balRes.statusCode, 200)
    assert.equal(balRes.json().object, 'balance')
    assert.equal(balRes.json().balance_usd, 5)

    const subRes = await app.inject({
      method: 'GET',
      url: '/v1/subscription',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(subRes.statusCode, 200)
    assert.equal(subRes.json().object, 'subscription')

    const rpmRes = await app.inject({
      method: 'GET',
      url: '/v1/rpm',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(rpmRes.statusCode, 200)
    assert.equal(rpmRes.json().object, 'rpm')

    // POST /v1/chat/completions
    const chatRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: {
        model: 'gpt-5-mini',
        messages: [{ role: 'user', content: 'Say hello' }],
      },
    })
    assert.equal(chatRes.statusCode, 200)
    const chatJson = chatRes.json()
    assert.equal(chatJson.object, 'chat.completion')
    assert.equal(chatJson.choices?.[0]?.message?.content, 'Hello from Native1API')

    // POST /v1/messages (Anthropic protocol via x-api-key)
    const msgRes = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': rawSecret, 'anthropic-version': '2023-06-01' },
      payload: {
        model: 'claude-sonnet-4.5',
        max_tokens: 128,
        messages: [{ role: 'user', content: 'Ping' }],
      },
    })
    assert.equal(msgRes.statusCode, 200)
    const msgJson = msgRes.json()
    assert.ok(msgJson.id)
    assert.ok(msgJson.content || msgJson.choices)

    // POST /v1/responses
    const respRes = await app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: {
        model: 'gpt-5-mini',
        input: 'Summarize status',
      },
    })
    assert.equal(respRes.statusCode, 200)
    assert.equal(respRes.json().object, 'response')

    // POST /v1/decisions
    const decRes = await app.inject({
      method: 'POST',
      url: '/v1/decisions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: {
        model: 'jev-1.13',
        state: 'Safe user prompt',
        questions: { safe: { type: 'noul', instructions: 'Is it safe?' } },
      },
    })
    assert.equal(decRes.statusCode, 200)
    assert.equal(decRes.json().object, 'decision')

    // Verify usage events and wallet balance deduction occurred
    const afterBal = (
      (await db.prepare('SELECT balance_tokens FROM users WHERE id = ?').get(userId)) as {
        balance_tokens: number
      }
    ).balance_tokens
    assert.ok(afterBal < 5_000_000, 'Wallet balance should be debited after successful calls')

    // Verify revoked key fails immediately
    await db.prepare(`UPDATE api_keys SET status = 'revoked' WHERE id = ?`).run(keyId)
    const revokedRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(revokedRes.statusCode, 401)

    // Verify upstream error sanitization hides apinex.bond
    const redacted = sanitizeErrorMessage('Upstream error at https://api.apinex.bond/v1/chat/completions')
    assert.doesNotMatch(redacted, /apinex\.bond/i)
    assert.match(redacted, /\[upstream\]/)
  } finally {
    if (providerKeyId) await deleteProviderKey(providerKeyId)
    await app.close()
    setGlobalDispatcher(prevDispatcher)
    await mockAgent.close()
  }
})

test('3. Authentication flows: Gmail-only OAuth, customer session/key lifecycle, and admin host isolation', async () => {
  const prevSite = process.env.SITE_URL
  const prevAppUrl = process.env.APP_URL
  const prevClientId = process.env.GOOGLE_CLIENT_ID
  const prevClientSecret = process.env.GOOGLE_CLIENT_SECRET
  const prevRedirect = process.env.GOOGLE_REDIRECT_URI

  const app = await createTestApp()

  try {
    delete process.env.SITE_URL
    delete process.env.APP_URL
    delete process.env.GOOGLE_REDIRECT_URI
    process.env.GOOGLE_CLIENT_ID = 'test-client-id.apps.googleusercontent.com'
    process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret'

    assert.equal(googleConfigured(), true)
    assert.equal(siteBaseUrl(), 'https://native1api.com')
    assert.equal(googleRedirectUri(), 'https://native1api.com/api/user/auth/google/callback')

    // Explicitly setting SITE_URL works even if APP_URL is set
    process.env.APP_URL = 'https://preview.example.run.app'
    process.env.SITE_URL = 'https://native1api.com'
    assert.equal(siteBaseUrl(), 'https://native1api.com')
    assert.equal(googleRedirectUri(), 'https://native1api.com/api/user/auth/google/callback')

    const authUrl = new URL(buildGoogleAuthorizeUrl('state-token-123'))
    assert.equal(authUrl.searchParams.get('redirect_uri'), 'https://native1api.com/api/user/auth/google/callback')
    assert.equal(authUrl.searchParams.get('client_id'), 'test-client-id.apps.googleusercontent.com')

    assert.equal(isAllowedGoogleLoginEmail('developer@gmail.com'), true)
    assert.equal(isAllowedGoogleLoginEmail('DEV@GMAIL.COM'), true)
    assert.equal(isAllowedGoogleLoginEmail('founder@native1api.com'), false)
    assert.equal(isAllowedGoogleLoginEmail('user@company.org'), false)
    assert.match(GOOGLE_GMAIL_ONLY_MESSAGE, /gmail\.com/i)

    // Challenge & Google start redirect
    const challengeRes = await app.inject({ method: 'GET', url: '/api/user/auth/challenge' })
    assert.equal(challengeRes.statusCode, 200)
    assert.equal(challengeRes.json().googleEnabled, true)

    const googleStartRes = await app.inject({ method: 'GET', url: '/api/user/auth/google' })
    assert.equal(googleStartRes.statusCode, 302)
    assert.match(googleStartRes.headers.location ?? '', /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth/)
    assert.ok(
      String(googleStartRes.headers.location ?? '').includes(
        encodeURIComponent('https://native1api.com/api/user/auth/google/callback'),
      ),
    )

    // Retired password endpoints stay retired (410)
    const retiredRes = await app.inject({
      method: 'POST',
      url: '/api/user/login',
      payload: { email: 'test@gmail.com', password: 'secret' },
    })
    assert.equal(retiredRes.statusCode, 410)

    // Customer session + one-time API key creation lifecycle
    const { userId } = await seedCustomerWithKey({ email: 'customer.flow@gmail.com' })
    const userSession = await createUserSession(userId)

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/user/me',
      headers: { cookie: `user_session=${userSession.sessionId}` },
    })
    assert.equal(meRes.statusCode, 200)
    assert.equal(meRes.json().user.email, 'customer.flow@gmail.com')

    const createKeyRes = await app.inject({
      method: 'POST',
      url: '/api/user/keys',
      headers: { cookie: `user_session=${userSession.sessionId}` },
      payload: { name: 'Production App Key' },
    })
    assert.equal(createKeyRes.statusCode, 200)
    const createdPayload = createKeyRes.json()
    assert.match(createdPayload.secret, /^sk-[a-f0-9]{64}$/)
    assert.equal(createdPayload.key.secret, null)
    const createdKeyId = createdPayload.key.id

    const listKeysRes = await app.inject({
      method: 'GET',
      url: '/api/user/keys',
      headers: { cookie: `user_session=${userSession.sessionId}` },
    })
    assert.equal(listKeysRes.statusCode, 200)
    const listedKey = listKeysRes.json().keys.find((k: { id: string }) => k.id === createdKeyId)
    assert.ok(listedKey)
    assert.equal(listedKey.secret, null, 'Subsequent listings must never expose raw key secrets')

    const revokeRes = await app.inject({
      method: 'POST',
      url: `/api/user/keys/${createdKeyId}/revoke`,
      headers: { cookie: `user_session=${userSession.sessionId}` },
    })
    assert.equal(revokeRes.statusCode, 200)

    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/user/logout',
      headers: { cookie: `user_session=${userSession.sessionId}` },
    })
    assert.equal(logoutRes.statusCode, 200)

    const meAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/user/me',
      headers: { cookie: `user_session=${userSession.sessionId}` },
    })
    assert.equal(meAfterLogout.statusCode, 401)

    // Admin host isolation + login/me/logout
    const adminPassword = 'StrongAdminTestPassword!987'
    await db.prepare(
      `INSERT OR REPLACE INTO admin_users (id, email, password_hash, role, created_at)
       VALUES (?, ?, ?, 'owner', ?)`,
    ).run('admin_n1_test', 'admin@native1api.com', hashPassword(adminPassword), nowIso())

    const blockedHostLogin = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host: 'native1api.com' },
      payload: { password: adminPassword },
    })
    assert.equal(blockedHostLogin.statusCode, 404, 'Storefront host must not expose admin login')

    const adminLoginRes = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { host: 'admin.native1api.com' },
      payload: { password: adminPassword },
    })
    assert.equal(adminLoginRes.statusCode, 200)
    assert.equal(adminLoginRes.json().user.email, 'admin@native1api.com')

    const setCookieHeader = String(adminLoginRes.headers['set-cookie'] ?? '')
    const match = /admin_session=([^;]+)/.exec(setCookieHeader)
    assert.ok(match?.[1], 'admin_session cookie must be issued on login')

    const adminMe = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: {
        host: 'admin.native1api.com',
        cookie: `admin_session=${match[1]}`,
      },
    })
    assert.equal(adminMe.statusCode, 200)
    assert.equal(adminMe.json().user.role, 'owner')

    const adminLogout = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: {
        host: 'admin.native1api.com',
        cookie: `admin_session=${match[1]}`,
      },
    })
    assert.equal(adminLogout.statusCode, 200)

    const adminMeAfterLogout = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: {
        host: 'admin.native1api.com',
        cookie: `admin_session=${match[1]}`,
      },
    })
    assert.equal(adminMeAfterLogout.statusCode, 401)
    void createAdminSession
  } finally {
    if (prevSite === undefined) delete process.env.SITE_URL
    else process.env.SITE_URL = prevSite
    if (prevAppUrl === undefined) delete process.env.APP_URL
    else process.env.APP_URL = prevAppUrl
    if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID
    else process.env.GOOGLE_CLIENT_ID = prevClientId
    if (prevClientSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET
    else process.env.GOOGLE_CLIENT_SECRET = prevClientSecret
    if (prevRedirect === undefined) delete process.env.GOOGLE_REDIRECT_URI
    else process.env.GOOGLE_REDIRECT_URI = prevRedirect
    await app.close()
  }
})

test('4. Documentation schemas, SEO metadata, well-known manifests, and sitemaps validate under Native1API.com', async () => {
  const indexHtml = readRepoFile('index.html')
  assert.match(indexHtml, /<title>Native1API/)
  assert.match(indexHtml, /https:\/\/native1api\.com\//)
  assert.doesNotMatch(indexHtml, /APInexGate|apinex\.bond/i)

  // Validate both JSON-LD blocks inside index.html
  const ldJsonMatches = [...indexHtml.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  assert.equal(ldJsonMatches.length, 2, 'Expected WebApplication and FAQPage JSON-LD blocks')
  const schemas = ldJsonMatches.map((m) => JSON.parse(m[1]))
  assert.equal(schemas[0]['@context'], 'https://schema.org')
  assert.equal(schemas[0]['@type'], 'WebApplication')
  assert.equal(schemas[0].name, 'Native1API')
  assert.equal(schemas[1]['@context'], 'https://schema.org')
  assert.equal(schemas[1]['@type'], 'FAQPage')
  assert.ok(Array.isArray(schemas[1].mainEntity) && schemas[1].mainEntity.length >= 3)

  // Verify every local asset linked in index.html exists in public/
  for (const assetPath of ['favicon.png', 'brand/mark.png', 'fonts/geologica-latin.woff2']) {
    assert.ok(
      existsSync(new URL(`../public/${assetPath}`, import.meta.url)),
      `Missing public asset referenced by index.html: ${assetPath}`,
    )
  }

  // Validate ARD manifest
  const ard = JSON.parse(readRepoFile('public/.well-known/ard.json'))
  assert.equal(ard.name, 'Native1API')
  assert.equal(ard.homepage_url, 'https://native1api.com')
  assert.equal(ard.api.url, 'https://native1api.com/v1/models')
  assert.match(ard.auth.instructions, /https:\/\/native1api\.com\/keys/)

  // Validate sitemap.xml and robots.txt
  const sitemap = readRepoFile('public/sitemap.xml')
  const locs = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])
  assert.ok(locs.length >= 7)
  for (const loc of locs) {
    assert.ok(loc.startsWith('https://native1api.com/'), `Unexpected sitemap origin: ${loc}`)
  }

  const robots = readRepoFile('public/robots.txt')
  assert.match(robots, /Sitemap: https:\/\/native1api\.com\/sitemap\.xml/)
  assert.doesNotMatch(robots, /APInexGate|apinex\.bond|genkit/i)

  const llms = readRepoFile('public/llms.txt')
  const llmsFull = readRepoFile('public/llms-full.txt')
  for (const text of [llms, llmsFull]) {
    assert.match(text, /Native1API/)
    assert.match(text, /https:\/\/native1api\.com/)
    assert.match(text, /\/v1\/chat\/completions/)
    assert.match(text, /\/v1\/messages/)
    assert.match(text, /\/v1\/responses/)
    assert.match(text, /\/v1\/decisions/)
    assert.match(text, /\/v1\/models/)
    assert.doesNotMatch(text, /APInexGate|apinex\.bond|genkit|n1-live-/i)
  }
  assert.match(llmsFull, /Authorization: Bearer sk-\.\.\./)
  assert.match(llmsFull, /x-api-key: sk-\.\.\./)

  // Validate route SEO & markdown documentation generators
  const docsRoutes = [
    '/',
    '/pricing',
    '/models',
    '/docs',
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
    '/status',
    '/terms',
    '/privacy',
  ]
  for (const route of docsRoutes) {
    const seo = resolveRouteSeo(route)
    assert.match(seo.title, /Native1API/)
    assert.ok(seo.canonicalUrl.startsWith('https://native1api.com'))
    assert.doesNotMatch(seo.title + seo.description, /APInexGate|apinex\.bond/i)

    const { markdown } = await renderRouteMarkdown(route)
    assert.match(markdown, /Native1API/)
    assert.doesNotMatch(markdown, /APInexGate|apinex\.bond/i)
  }
})

test('5. Landing 8x savings claim, calculator cap, and repository-wide rebrand checks', () => {
  const landing = readRepoFile('src/pages/Landing.tsx')
  assert.match(landing, /up to 8× cheaper/i)
  assert.match(landing, /Up to 8× Cheaper/i)
  assert.match(landing, /Math\.min\(8,\s*rawSavingsMult\)/)
  assert.doesNotMatch(landing, /15×|15 times/i)

  const meta = JSON.parse(readRepoFile('metadata.json'))
  assert.match(meta.name, /Native1API/)
  assert.match(meta.description, /Native1API/)
  assert.doesNotMatch(JSON.stringify(meta), /APInexGate|apinex\.bond|15×|15 times/i)

  for (const filePath of [
    'package.json',
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'SUPPORT.md',
    'CHANGELOG.md',
    'docs/REPOSITORY.md',
    'index.html',
    'public/robots.txt',
    'public/sitemap.xml',
    'public/llms.txt',
    'public/llms-full.txt',
    'public/.well-known/ard.json',
  ]) {
    const contents = readRepoFile(filePath)
    assert.doesNotMatch(
      contents,
      /APInexGate|apinex\.bond|info@apinex|15×|15 times/i,
      `Found prohibited legacy branding or 15x claim in ${filePath}`,
    )
  }
})

test('6. Genkit is absent from customer UI and restricted to admin host/auth internally', async () => {
  const appTsx = readRepoFile('src/App.tsx')
  const layoutTsx = readRepoFile('src/components/Layout.tsx')
  assert.doesNotMatch(appTsx, /GenkitPlayground|\/genkit|path="genkit"/i)
  assert.doesNotMatch(layoutTsx, /\/genkit|Genkit AI/i)
  assert.equal(existsSync(new URL('../src/pages/GenkitPlayground.tsx', import.meta.url)), false)

  const app = await createTestApp()
  try {
    const publicFlow = await app.inject({
      method: 'POST',
      url: '/api/genkit/flow',
      payload: { prompt: 'hello' },
    })
    assert.equal(publicFlow.statusCode, 404)

    const storefrontAdminFlow = await app.inject({
      method: 'POST',
      url: '/api/admin/genkit/flow',
      headers: { host: 'native1api.com' },
      payload: { prompt: 'hello' },
    })
    assert.equal(storefrontAdminFlow.statusCode, 404)

    const unauthAdminFlow = await app.inject({
      method: 'POST',
      url: '/api/admin/genkit/flow',
      headers: { host: 'admin.native1api.com' },
      payload: { prompt: 'hello' },
    })
    assert.equal(unauthAdminFlow.statusCode, 401)
  } finally {
    await app.close()
  }
})

test('7. Non-401 session probe, /login noindex SEO/GEO tags, and branded Native1API PWA readiness', async () => {
  const app = await createTestApp()
  try {
    // Anonymous /api/user/session returns 200 { authenticated: false, user: null } (fixes failing /login 401 audit)
    const guestSession = await app.inject({ method: 'GET', url: '/api/user/session' })
    assert.equal(guestSession.statusCode, 200)
    assert.deepEqual(guestSession.json(), { authenticated: false, user: null })

    // Direct /api/user/me still enforces 401 when unauthenticated
    const guestMe = await app.inject({ method: 'GET', url: '/api/user/me' })
    assert.equal(guestMe.statusCode, 401)

    // Authenticated session returns authenticated: true and user info
    const { userId } = await seedCustomerWithKey({ balanceTokens: 1_000_000 })
    const session = await createUserSession(userId)
    const authSession = await app.inject({
      method: 'GET',
      url: '/api/user/session',
      headers: { cookie: `user_session=${session.sessionId}` },
    })
    assert.equal(authSession.statusCode, 200)
    const body = authSession.json()
    assert.equal(body.authenticated, true)
    assert.equal(body.user.id, userId)
  } finally {
    await app.close()
  }

  // Verify /login, /register, and private console routes emit noindex, nofollow
  const indexHtml = readRepoFile('index.html')
  for (const noindexRoute of ['/login', '/register', '/overview', '/keys', '/billing']) {
    const meta = resolveRouteSeo(noindexRoute)
    assert.equal(meta.robots, 'noindex, nofollow', `Expected noindex, nofollow on ${noindexRoute}`)
    const rendered = applySeoToHtml(indexHtml, noindexRoute)
    assert.match(rendered, /<meta\s+name="robots"\s+content="noindex,\s*nofollow"\s*\/>/i)
  }
  for (const publicRoute of ['/', '/pricing', '/models', '/docs', '/status']) {
    const meta = resolveRouteSeo(publicRoute)
    assert.equal(meta.robots, undefined, `Public route ${publicRoute} must remain indexable`)
    const rendered = applySeoToHtml(indexHtml, publicRoute)
    assert.doesNotMatch(rendered, /<meta\s+name="robots"/i)
  }

  // Enriched GEO WebApplication publisher schema & theme-color
  assert.match(indexHtml, /<meta name="theme-color" content="#1c1f24"/)
  const ldJsonMatches = [...indexHtml.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  const webAppSchema = JSON.parse(ldJsonMatches[0][1])
  assert.equal(webAppSchema.url, 'https://native1api.com/')
  assert.equal(webAppSchema.publisher['@type'], 'Organization')
  assert.equal(webAppSchema.publisher.name, 'Native1API')

  // Real PNG icons exist with valid PNG signatures
  const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  for (const icon of [
    'public/pwa-192x192.png',
    'public/pwa-512x512.png',
    'public/pwa-maskable-512x512.png',
    'public/apple-touch-icon.png',
  ]) {
    const buf = readFileSync(new URL(`../${icon}`, import.meta.url))
    assert.ok(buf.subarray(0, 8).equals(pngMagic), `${icon} must be a valid PNG file`)
  }

  // Verify PWA configuration and header + sidebar install mount points
  const viteConfig = readRepoFile('vite.config.ts')
  assert.match(viteConfig, /VitePWA/)
  assert.match(viteConfig, /theme_color:\s*'#1c1f24'/)
  assert.match(viteConfig, /navigateFallbackDenylist/)

  assert.match(readRepoFile('src/pages/Landing.tsx'), /PWAInstallButton/)
  assert.match(readRepoFile('src/components/PublicChrome.tsx'), /PWAInstallButton/)
  assert.match(readRepoFile('src/components/Layout.tsx'), /PWAInstallButton/)
  assert.match(readRepoFile('src/App.tsx'), /OfflineIndicator/)
})

