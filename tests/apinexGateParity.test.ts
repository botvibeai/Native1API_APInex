import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'

process.env.DB_PATH = ':memory:'

const Fastify = (await import('fastify')).default
const cookie = (await import('@fastify/cookie')).default
const { MockAgent, getGlobalDispatcher, setGlobalDispatcher } = await import('undici')

const { db, id, nowIso } = await import('../server/db.ts')
const { registerRoutes } = await import('../server/routes.ts')
const { registerSecurityHeaders } = await import('../server/securityHeaders.ts')
const { APINEX_CATALOG_DEFAULTS, createProviderKey, deleteProviderKey } = await import('../server/providerKeys.ts')
const { seedDatabase } = await import('../server/seed.ts')
const {
  isPublicMarkdownRoute,
  normalizeMarkdownRequestPath,
  renderLlmsTxt,
  renderModelLlmsTxt,
  renderRouteMarkdown,
} = await import('../server/agentMarkdown.ts')
const { applySeoToHtml, loadSeoCatalogSnapshot } = await import('../server/seoHtml.ts')
const { resolveModelModality, VOICE_BILLING_SPEC } = await import('../shared/modalities.ts')

const readRepoFile = (relPath: string) =>
  readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8')

function sha256(secret: string) {
  return createHash('sha256').update(secret).digest('hex')
}

async function createParityApp() {
  const app = Fastify()
  const rawBinaryTypes = [
    'application/octet-stream',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/webm',
    'audio/ogg',
    'multipart/form-data',
  ]
  for (const type of rawBinaryTypes) {
    app.addContentTypeParser(type, { parseAs: 'buffer' }, (_req, body, done) => {
      done(null, body)
    })
  }
  await app.register(cookie)
  registerSecurityHeaders(app)
  await registerRoutes(app)
  return app
}

async function seedParityCustomer(opts?: { balanceTokens?: number; status?: 'active' | 'pending' }) {
  const userId = id('usr_par')
  const keyId = id('key_par')
  const rawSecret = `sk-n1-par-${id('sec')}`
  const now = nowIso()
  const balanceTokens = opts?.balanceTokens ?? 20_000_000

  await db.prepare(
    `INSERT INTO users (id, name, email, plan, status, balance_cents, balance_tokens, requests, created_at)
     VALUES (?, 'Parity Tester', ?, 'default', ?, ?, ?, 0, ?)`,
  ).run(userId, `${userId}@gmail.com`, opts?.status ?? 'active', Math.floor(balanceTokens / 10_000), balanceTokens, now)

  await db.prepare(
    `INSERT INTO api_keys (id, user_id, name, prefix, secret_hash, secret, spend_limit_tokens, spent_tokens, reserved_tokens, status, created_at)
     VALUES (?, ?, 'Parity Key', 'sk-n1-pa', ?, NULL, NULL, 0, 0, 'active', ?)`,
  ).run(keyId, userId, sha256(rawSecret), now)

  return { userId, keyId, rawSecret }
}

test('Parity 1: Auth, account telemetry, discovery (/v1/models & /v1/tools), and text/decision contracts', async () => {
  await seedDatabase()

  const prevDispatcher = getGlobalDispatcher()
  const mockAgent = new MockAgent()
  mockAgent.disableNetConnect()
  setGlobalDispatcher(mockAgent)

  const pool = mockAgent.get('https://api.apinex.bond')
  pool
    .intercept({ path: '/v1/chat/completions', method: 'POST' })
    .reply(200, (opts) => {
      const reqBody = JSON.parse(String(opts.body ?? '{}'))
      if (reqBody.stream) {
        return [
          'data: {"id":"chatcmpl-par","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\n',
          'data: {"id":"chatcmpl-par","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}\n\n',
          'data: [DONE]\n\n',
        ].join('')
      }
      return {
        id: 'chatcmpl-par-1',
        object: 'chat.completion',
        model: reqBody.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Parity OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      }
    })
    .persist()

  pool
    .intercept({ path: '/v1/responses', method: 'POST' })
    .reply(200, (opts) => {
      const reqBody = JSON.parse(String(opts.body ?? '{}'))
      return {
        id: 'resp_par_1',
        object: 'response',
        model: reqBody.model,
        output_text: 'Responses OK',
        usage: { input_tokens: 80, output_tokens: 20, total_tokens: 100 },
      }
    })

  pool
    .intercept({ path: '/v1/messages', method: 'POST' })
    .reply(200, (opts) => {
      const reqBody = JSON.parse(String(opts.body ?? '{}'))
      return {
        id: 'msg_par_1',
        type: 'message',
        role: 'assistant',
        model: reqBody.model,
        content: [{ type: 'text', text: 'Messages OK' }],
        usage: { input_tokens: 60, output_tokens: 15 },
      }
    })

  pool
    .intercept({ path: '/v1/decisions', method: 'POST' })
    .reply(200, (opts) => {
      const reqBody = JSON.parse(String(opts.body ?? '{}'))
      return {
        object: 'decision',
        model: reqBody.model,
        answers: { ok: { type: 'noul', noul: 0.98 } },
        usage: { prompt_tokens: 250, completion_tokens: 50, total_tokens: 300 },
      }
    })
    .persist()

  try {
    await db.exec('DELETE FROM provider_keys')
    const pkey = await createProviderKey({
      provider: 'apinex',
      email: 'upstream@apinex.bond',
      secret: 'sk-apx-parity-secret',
    })

    const app = await createParityApp()
    const { rawSecret } = await seedParityCustomer({ balanceTokens: 5_000_000 })
    const zeroUser = await seedParityCustomer({ balanceTokens: 0 })

    // Missing / invalid key => 401
    const unauth = await app.inject({ method: 'GET', url: '/v1/models' })
    assert.equal(unauth.statusCode, 401)
    assert.equal(unauth.json().error?.type, 'authentication_error')

    // Discovery: /v1/models and /v1/tools
    const modelsRes = await app.inject({
      method: 'GET',
      url: '/v1/models',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(modelsRes.statusCode, 200)
    const modelIds = new Set((modelsRes.json().data as Array<{ id: string }>).map((m) => m.id))
    assert.equal(modelIds.has('grok-imagine-2'), true)
    assert.equal(modelIds.has('veo-3.1'), true)
    assert.equal(modelIds.has('nova-3'), true)
    assert.equal(modelIds.has('aura-2-thalia-en'), true)

    const toolsRes = await app.inject({
      method: 'GET',
      url: '/v1/tools',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(toolsRes.statusCode, 200)
    const toolsJson = toolsRes.json()
    assert.equal(toolsJson.object, 'list')
    assert.equal(Array.isArray(toolsJson.data), true)
    const toolIds = new Set((toolsJson.data as Array<{ id: string }>).map((t) => t.id))
    assert.equal(toolIds.has('voice/stt'), true)
    assert.equal(toolIds.has('voice/tts'), true)
    assert.equal(toolIds.has('images/generations'), true)
    assert.equal(toolIds.has('videos/generations'), true)

    // Account endpoints
    for (const [path, obj] of [
      ['/v1/balance', 'balance'],
      ['/v1/subscription', 'subscription'],
      ['/v1/rpm', 'rpm'],
    ] as const) {
      const r = await app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${rawSecret}` } })
      assert.equal(r.statusCode, 200)
      assert.equal(r.json().object, obj)
    }

    // Invalid JSON body => 400 invalid_request_error
    const badJson = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${rawSecret}`, 'content-type': 'application/json' },
      payload: '{bad_json',
    })
    assert.equal(badJson.statusCode, 400)

    // Zero wallet on paid model => 402 payment_required
    const emptyBal = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${zeroUser.rawSecret}` },
      payload: { model: 'claude-opus-5.5', messages: [{ role: 'user', content: 'hi' }] },
    })
    assert.equal(emptyBal.statusCode, 402)
    assert.equal(emptyBal.json().error?.type, 'billing_error')

    // Chat JSON & SSE streaming
    const chatRes = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'free/glm-5.3-flash', messages: [{ role: 'user', content: 'Ping' }] },
    })
    assert.equal(chatRes.statusCode, 200)
    assert.equal(chatRes.json().choices[0].message.content, 'Parity OK')

    const chatStream = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'free/glm-5.3-flash', messages: [{ role: 'user', content: 'Ping' }], stream: true },
    })
    assert.equal(chatStream.statusCode, 200)
    assert.match(chatStream.headers['content-type'] ?? '', /text\/event-stream/)
    assert.match(chatStream.body, /data: \[DONE\]/)

    // Responses API (Gateway translates to Chat Completions and wraps in Responses envelope)
    const respRes = await app.inject({
      method: 'POST',
      url: '/v1/responses',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'free/glm-5.3-flash', input: 'Ping' },
    })
    assert.equal(respRes.statusCode, 200)
    assert.equal(respRes.json().object, 'response')
    assert.equal(respRes.json().output_text, 'Parity OK')

    // Anthropic Messages via x-api-key
    const msgRes = await app.inject({
      method: 'POST',
      url: '/v1/messages',
      headers: { 'x-api-key': rawSecret },
      payload: { model: 'free/glm-5.3-flash', max_tokens: 128, messages: [{ role: 'user', content: 'Ping' }] },
    })
    assert.equal(msgRes.statusCode, 200)
    assert.equal(msgRes.json().type, 'message')

    // Decisions (TypeSafe & OpenAI shapes)
    const decTs = await app.inject({
      method: 'POST',
      url: '/v1/decisions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'jev-1.13', state: 'ok', questions: { ok: { type: 'predicate', instructions: 'ok?' } } },
    })
    assert.equal(decTs.statusCode, 200)
    assert.equal(decTs.json().object, 'decision')

    const decOai = await app.inject({
      method: 'POST',
      url: '/v1/decisions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: {
        model: 'subq-snap-preview',
        input: 'ok',
        questions: [{ type: 'predicate', name: 'ok', instructions: 'ok?' }],
      },
    })
    assert.equal(decOai.statusCode, 200)
    assert.equal(decOai.json().answers?.ok?.noul, 0.98)

    await deleteProviderKey(pkey)
    await app.close()
  } finally {
    setGlobalDispatcher(prevDispatcher)
    await mockAgent.close()
  }
})

test('Parity 2: Image generation, multipart edit boundary preservation, variations, modality guards & 502 hold release', async () => {
  await seedDatabase()

  const prevDispatcher = getGlobalDispatcher()
  const mockAgent = new MockAgent()
  mockAgent.disableNetConnect()
  setGlobalDispatcher(mockAgent)

  const pool = mockAgent.get('https://api.apinex.bond')
  let lastEditContentType = ''
  let lastEditSrcHeader = ''
  let lastEditBody = ''

  pool
    .intercept({ path: '/v1/images/generations', method: 'POST' })
    .reply(200, (opts) => {
      const reqBody = JSON.parse(String(opts.body ?? '{}'))
      return {
        created: 1700000000,
        model: reqBody.model,
        data: [{ url: 'https://cdn.native1api.test/gen.png' }],
      }
    })

  pool
    .intercept({ path: '/v1/images/edits', method: 'POST' })
    .reply(200, (opts) => {
      const hdrs = opts.headers as Record<string, string>
      lastEditContentType = String(hdrs['Content-Type'] || hdrs['content-type'] || '')
      lastEditSrcHeader = String(hdrs['src'] || '')
      const rawBody = opts.body
      lastEditBody =
        Buffer.isBuffer(rawBody) || rawBody instanceof Uint8Array
          ? Buffer.from(rawBody).toString('utf8')
          : String(rawBody ?? '')
      return {
        created: 1700000001,
        data: [{ b64_json: 'aW1hZ2U=' }],
      }
    })

  pool
    .intercept({ path: '/v1/images/variations', method: 'POST' })
    .reply(502, { error: { message: 'Upstream https://api.apinex.bond error for sk-apx-parity-secret' } })

  try {
    await db.exec('DELETE FROM provider_keys')
    const pkey = await createProviderKey({
      provider: 'apinex',
      email: 'upstream@apinex.bond',
      secret: 'sk-apx-parity-secret',
    })

    const app = await createParityApp()
    const { userId, rawSecret } = await seedParityCustomer({ balanceTokens: 2_000_000 })

    // Modality guard: image model rejected on chat completions
    const badChat = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'grok-imagine-2', messages: [{ role: 'user', content: 'draw cat' }] },
    })
    assert.equal(badChat.statusCode, 400)
    assert.match(badChat.json().error?.message ?? '', /\/v1\/images\/generations/i)

    // Non-image model rejected on image generations
    const badImg = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'free/glm-5.3-flash', prompt: 'cat' },
    })
    assert.equal(badImg.statusCode, 400)

    // Valid image generation debits wallet cleanly
    const genRes = await app.inject({
      method: 'POST',
      url: '/v1/images/generations',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'grok-imagine-2', prompt: 'Obsidian circuit board', n: 1 },
    })
    assert.equal(genRes.statusCode, 200)
    assert.equal(genRes.json().data[0].url, 'https://cdn.native1api.test/gen.png')

    const balAfterGen = (
      (await db.prepare('SELECT balance_tokens FROM users WHERE id = ?').get(userId)) as { balance_tokens: number }
    ).balance_tokens
    assert.ok(balAfterGen < 2_000_000, 'Image generation must debit wallet')

    // Valid multipart image edit preserves exact boundary & src: gate header
    const boundary = '----ParityFormBoundary99'
    const multipartBody = [
      `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\ngrok-imagine-2`,
      `--${boundary}\r\nContent-Disposition: form-data; name="prompt"\r\n\r\nMake brighter`,
      `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="in.png"\r\nContent-Type: image/png\r\n\r\nPNGDATA`,
      `--${boundary}--\r\n`,
    ].join('\r\n')

    const editRes = await app.inject({
      method: 'POST',
      url: '/v1/images/edits',
      headers: {
        authorization: `Bearer ${rawSecret}`,
        'content-type': `multipart/form-data; boundary=${boundary}`,
      },
      payload: multipartBody,
    })
    assert.equal(editRes.statusCode, 200)
    assert.equal(editRes.json().data[0].b64_json, 'aW1hZ2U=')
    assert.match(lastEditContentType, new RegExp(boundary))
    assert.equal(lastEditSrcHeader, 'gate')
    assert.match(lastEditBody, /PNGDATA/)

    const balAfterEdit = (
      (await db.prepare('SELECT balance_tokens FROM users WHERE id = ?').get(userId)) as { balance_tokens: number }
    ).balance_tokens

    // Upstream 502 on variations releases wallet reservation & redacts upstream host/secret
    const varRes = await app.inject({
      method: 'POST',
      url: '/v1/images/variations',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'gpt-image-1' },
    })
    assert.equal(varRes.statusCode, 502)
    assert.doesNotMatch(varRes.body, /apinex\.bond|sk-apx-parity-secret/i)

    const balAfterFail = (
      (await db.prepare('SELECT balance_tokens FROM users WHERE id = ?').get(userId)) as { balance_tokens: number }
    ).balance_tokens
    assert.equal(balAfterFail, balAfterEdit, 'Failed upstream image call must release reservation')

    const activeRes = (
      (await db.prepare(`SELECT COUNT(*) as cnt FROM token_reservations WHERE user_id = ? AND status = 'open'`).get(userId)) as {
        cnt: number
      }
    ).cnt
    assert.equal(activeRes, 0)

    await deleteProviderKey(pkey)
    await app.close()
  } finally {
    setGlobalDispatcher(prevDispatcher)
    await mockAgent.close()
  }
})

test('Parity 3: Video creation (/v1/videos & /v1/videos/generations), polling, binary MP4 content & param validation', async () => {
  await seedDatabase()

  const prevDispatcher = getGlobalDispatcher()
  const mockAgent = new MockAgent()
  mockAgent.disableNetConnect()
  setGlobalDispatcher(mockAgent)

  const pool = mockAgent.get('https://api.apinex.bond')
  pool
    .intercept({ path: '/v1/videos', method: 'POST' })
    .reply(200, (opts) => {
      const reqBody = JSON.parse(String(opts.body ?? '{}'))
      return { id: 'vid_par_123', object: 'video', model: reqBody.model, status: 'queued' }
    })
    .persist()

  pool
    .intercept({ path: '/v1/videos/vid_par_123', method: 'GET' })
    .reply(200, { id: 'vid_par_123', object: 'video', status: 'completed', seconds: 8 })

  pool
    .intercept({ path: '/v1/videos/vid_par_123/content', method: 'GET' })
    .reply(200, Buffer.from('FAKE_MP4_STREAM_BYTES'), {
      headers: { 'content-type': 'video/mp4' },
    })

  try {
    await db.exec('DELETE FROM provider_keys')
    const pkey = await createProviderKey({
      provider: 'apinex',
      email: 'upstream@apinex.bond',
      secret: 'sk-apx-parity-secret',
    })

    const app = await createParityApp()
    const { rawSecret } = await seedParityCustomer({ balanceTokens: 5_000_000 })

    // Modality guard: video model rejected on chat endpoint
    const badChat = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'veo-3.1', messages: [{ role: 'user', content: 'video' }] },
    })
    assert.equal(badChat.statusCode, 400)
    assert.match(badChat.json().error?.message ?? '', /\/v1\/videos/i)

    // Create via /v1/videos
    const createRes = await app.inject({
      method: 'POST',
      url: '/v1/videos',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'veo-3.1', prompt: 'Ocean sunset aerial shot', seconds: 8 },
    })
    assert.equal(createRes.statusCode, 200)
    assert.equal(createRes.json().id, 'vid_par_123')
    assert.equal(createRes.json().status, 'queued')

    // Create via OpenAI alias /v1/videos/generations
    const aliasRes = await app.inject({
      method: 'POST',
      url: '/v1/videos/generations',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'sora-2', prompt: 'Snowy pine forest', seconds: 5 },
    })
    assert.equal(aliasRes.statusCode, 200)
    assert.equal(aliasRes.json().model, 'sora-2')

    // Poll job status
    const statusRes = await app.inject({
      method: 'GET',
      url: '/v1/videos/vid_par_123',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(statusRes.statusCode, 200)
    assert.equal(statusRes.json().status, 'completed')

    // Download binary content
    const contentRes = await app.inject({
      method: 'GET',
      url: '/v1/videos/vid_par_123/content',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(contentRes.statusCode, 200)
    assert.equal(contentRes.headers['content-type'], 'video/mp4')
    assert.equal(contentRes.body, 'FAKE_MP4_STREAM_BYTES')

    // Invalid videoId format rejected with 400
    const badIdRes = await app.inject({
      method: 'GET',
      url: '/v1/videos/invalid$id!%20with%20bad%20chars',
      headers: { authorization: `Bearer ${rawSecret}` },
    })
    assert.equal(badIdRes.statusCode, 400)

    await deleteProviderKey(pkey)
    await app.close()
  } finally {
    setGlobalDispatcher(prevDispatcher)
    await mockAgent.close()
  }
})

test('Parity 4: Voice STT & TTS (APInex + OpenAI paths), SSRF guard, exact token math & size limit', async () => {
  await seedDatabase()

  const prevDispatcher = getGlobalDispatcher()
  const mockAgent = new MockAgent()
  mockAgent.disableNetConnect()
  setGlobalDispatcher(mockAgent)

  const pool = mockAgent.get('https://api.apinex.bond')
  pool
    .intercept({ path: /^\/v1\/tools\/voice\/stt/, method: 'POST' })
    .reply(200, {
      object: 'transcription',
      model: 'nova-3',
      text: 'Hello Native1API voice world.',
      duration_seconds: 2.3,
    })
    .persist()

  // OpenAI /v1/audio/transcriptions returns 404 from APInex -> gateway falls back cleanly to /v1/tools/voice/stt
  pool
    .intercept({ path: '/v1/audio/transcriptions', method: 'POST' })
    .reply(404, { error: { message: 'Not found' } })

  pool
    .intercept({ path: '/v1/tools/voice/tts', method: 'POST' })
    .reply(200, (opts) => {
      const hdrs = opts.headers as Record<string, string>
      const reqBody = JSON.parse(String(opts.body ?? '{}'))
      if (reqBody.response_format === 'audio' || String(hdrs.accept || hdrs.Accept || '').includes('audio/')) {
        return Buffer.from('FAKE_MP3_BINARY')
      }
      return {
        object: 'audio',
        model: reqBody.model,
        encoding: reqBody.encoding || 'mp3',
        audio_base64: Buffer.from('FAKE_MP3_BASE64').toString('base64'),
      }
    })
    .persist()

  pool
    .intercept({ path: '/v1/audio/speech', method: 'POST' })
    .reply(404, { error: { message: 'Use /v1/tools/voice/tts' } })

  try {
    await db.exec('DELETE FROM provider_keys')
    const pkey = await createProviderKey({
      provider: 'apinex',
      email: 'upstream@apinex.bond',
      secret: 'sk-apx-parity-secret',
    })

    const app = await createParityApp()
    const { userId, rawSecret } = await seedParityCustomer({ balanceTokens: 5_000_000 })

    // 1. SSRF protection rejects localhost and cloud metadata IP URLs on STT JSON mode
    for (const ssrfUrl of ['http://127.0.0.1/secret.mp3', 'http://169.254.169.254/latest/meta-data/']) {
      const blocked = await app.inject({
        method: 'POST',
        url: '/v1/tools/voice/stt',
        headers: { authorization: `Bearer ${rawSecret}` },
        payload: { model: 'nova-3', url: ssrfUrl },
      })
      assert.equal(blocked.statusCode, 400, `Expected SSRF 400 for ${ssrfUrl}`)
    }

    // 2. STT JSON { url } bills ceil(2.3s) = 3s * 400 = 1200 tokens
    const sttJsonRes = await app.inject({
      method: 'POST',
      url: '/v1/tools/voice/stt',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'nova-3', url: 'https://93.184.216.34/sample.mp3' },
    })
    assert.equal(sttJsonRes.statusCode, 200)
    assert.equal(sttJsonRes.json().text, 'Hello Native1API voice world.')
    assert.equal(sttJsonRes.json().usage?.total_tokens, 3 * VOICE_BILLING_SPEC.sttTokensPerSecond)

    const balAfterSttJson = (
      (await db.prepare('SELECT balance_tokens FROM users WHERE id = ?').get(userId)) as { balance_tokens: number }
    ).balance_tokens
    assert.equal(balAfterSttJson, 5_000_000 - 1_200)

    // 3. STT raw binary audio/ogg + OpenAI alias /v1/audio/transcriptions fallback
    const sttBinRes = await app.inject({
      method: 'POST',
      url: '/v1/audio/transcriptions?model=whisper-1&language=en',
      headers: { authorization: `Bearer ${rawSecret}`, 'content-type': 'audio/ogg' },
      payload: Buffer.from('OggS_FAKE_AUDIO'),
    })
    assert.equal(sttBinRes.statusCode, 200)
    assert.equal(sttBinRes.json().text, 'Hello Native1API voice world.')

    const balAfterSttBin = (
      (await db.prepare('SELECT balance_tokens FROM users WHERE id = ?').get(userId)) as { balance_tokens: number }
    ).balance_tokens

    // 4. TTS JSON base64 bills chars * 60 tokens/char ("Hello" = 5 chars = 300 tokens)
    const ttsText = 'Hello'
    const ttsJsonRes = await app.inject({
      method: 'POST',
      url: '/v1/tools/voice/tts',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { text: ttsText, model: 'aura-2-thalia-en', encoding: 'mp3', response_format: 'json' },
    })
    assert.equal(ttsJsonRes.statusCode, 200)
    assert.equal(ttsJsonRes.json().object, 'audio')
    assert.ok(ttsJsonRes.json().audio_base64)
    assert.equal(ttsJsonRes.json().usage?.total_tokens, ttsText.length * VOICE_BILLING_SPEC.ttsTokensPerChar)

    const balAfterTtsJson = (
      (await db.prepare('SELECT balance_tokens FROM users WHERE id = ?').get(userId)) as { balance_tokens: number }
    ).balance_tokens
    assert.equal(balAfterTtsJson, balAfterSttBin - 300)

    // 5. TTS OpenAI alias /v1/audio/speech falls back to /tools/voice/tts & returns raw audio binary
    const speechRes = await app.inject({
      method: 'POST',
      url: '/v1/audio/speech',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'tts-1', input: 'Audio stream ok', voice: 'alloy' },
    })
    assert.equal(speechRes.statusCode, 200)
    assert.match(speechRes.headers['content-type'] ?? '', /^audio\//)
    assert.equal(speechRes.body, 'FAKE_MP3_BINARY')

    // 6. TTS > 20,000 chars rejected with 400
    const tooLong = await app.inject({
      method: 'POST',
      url: '/v1/tools/voice/tts',
      headers: { authorization: `Bearer ${rawSecret}` },
      payload: { model: 'aura-2-thalia-en', text: 'a'.repeat(20_001) },
    })
    assert.equal(tooLong.statusCode, 400)

    await deleteProviderKey(pkey)
    await app.close()
  } finally {
    setGlobalDispatcher(prevDispatcher)
    await mockAgent.close()
  }
})

test('Parity 5: Deep Research crawler discovery, HTML snapshot, dynamic llms.txt, .md docs & zero legacy brand', async () => {
  await seedDatabase()

  // robots.txt permits /api/public/, /llms.txt, /llms-full.txt, /for-ai
  const robots = readRepoFile('public/robots.txt')
  assert.match(robots, /Allow: \/api\/public\//)
  assert.match(robots, /Allow: \/llms\.txt/)
  assert.match(robots, /Allow: \/llms-full\.txt/)
  assert.match(robots, /Allow: \/for-ai/)
  assert.doesNotMatch(robots, /APInexGate|apinex\.bond/i)

  // Public models API exposes Image, Video, Voice models with modality & endpoint
  const app = await createParityApp()
  const pubRes = await app.inject({ method: 'GET', url: '/api/public/models' })
  assert.equal(pubRes.statusCode, 200)
  const pubModels = pubRes.json().models as Array<{ id: string; modality: string; endpoint: string }>
  assert.ok(pubModels.length >= 60, `Expected >= 60 live models, got ${pubModels.length}`)
  const byId = new Map(pubModels.map((m) => [m.id, m]))
  assert.equal(byId.get('grok-imagine-2')?.modality, 'image')
  assert.equal(byId.get('grok-imagine-2')?.endpoint, '/v1/images/generations')
  assert.equal(byId.get('veo-3.1')?.modality, 'video')
  assert.equal(byId.get('veo-3.1')?.endpoint, '/v1/videos')
  assert.equal(byId.get('nova-3')?.modality, 'voice')
  assert.equal(byId.get('nova-3')?.endpoint, '/v1/tools/voice/stt')
  assert.equal(byId.get('aura-2-thalia-en')?.modality, 'voice')
  assert.equal(byId.get('aura-2-thalia-en')?.endpoint, '/v1/tools/voice/tts')
  await app.close()

  // Server HTML catalog snapshot embeds <noscript data-crawler-catalog="true">, ItemList schema, and alternate links
  const rawHtml = readRepoFile('index.html')
  const catalog = await loadSeoCatalogSnapshot()
  assert.ok(catalog.models.length >= 60)

  const homeHtml = applySeoToHtml(rawHtml, '/', 'Native1API', 'https://native1api.com', catalog)
  assert.match(homeHtml, /<noscript>[\s\S]*data-crawler-catalog="true"/)
  assert.match(homeHtml, /"@type":"ItemList"/)
  assert.match(homeHtml, /rel="alternate" type="text\/plain"[^>]*href="https:\/\/native1api\.com\/llms-full\.txt"/)
  assert.match(homeHtml, /grok-imagine-2/)
  assert.match(homeHtml, /veo-3\.1/)
  assert.match(homeHtml, /nova-3/)
  assert.match(homeHtml, /aura-2-thalia-en/)

  // Dynamic llms.txt & llms-full.txt & per-model llms.txt
  const llmsCompact = await renderLlmsTxt(false)
  assert.match(llmsCompact, /Native1API/)
  assert.match(llmsCompact, /\/v1\/images\/generations/)
  assert.match(llmsCompact, /\/v1\/videos/)
  assert.match(llmsCompact, /\/v1\/tools\/voice\/stt/)
  assert.doesNotMatch(llmsCompact, /APInexGate|apinex\.bond/i)

  const llmsFull = await renderLlmsTxt(true)
  assert.match(llmsFull, /grok-imagine-2/)
  assert.match(llmsFull, /veo-3\.1/)
  assert.match(llmsFull, /nova-3/)
  assert.match(llmsFull, /aura-2-thalia-en/)
  assert.doesNotMatch(llmsFull, /APInexGate|apinex\.bond/i)

  const grokLlms = await renderModelLlmsTxt('grok-imagine-2')
  assert.ok(grokLlms)
  assert.match(grokLlms, /\/v1\/images\/generations/)
  const novaLlms = await renderModelLlmsTxt('nova-3')
  assert.ok(novaLlms)
  assert.match(novaLlms, /\/v1\/tools\/voice\/stt/)

  // .md route normalization & markdown docs rendering for Image, Video, Voice, and /for-ai
  for (const mdPath of [
    '/models.md',
    '/for-ai.md',
    '/docs/models/images.md',
    '/docs/models/videos.md',
    '/docs/tools/voice.md',
    '/developers/models/images.md',
    '/developers/tools/voice.md',
  ]) {
    assert.equal(isPublicMarkdownRoute(mdPath), true, `${mdPath} should be a public markdown route`)
    const normalized = normalizeMarkdownRequestPath(mdPath)
    assert.equal(normalized.endsWith('.md'), false)
    const rendered = await renderRouteMarkdown(normalized)
    assert.ok(rendered.markdown.length > 100)
    assert.doesNotMatch(rendered.markdown, /APInexGate|apinex\.bond/i)
  }

  const imagesMd = (await renderRouteMarkdown('/docs/models/images')).markdown
  assert.match(imagesMd, /grok-imagine-2/)
  assert.match(imagesMd, /\/v1\/images\/edits/)

  const videosMd = (await renderRouteMarkdown('/docs/models/videos')).markdown
  assert.match(videosMd, /veo-3\.1/)
  assert.match(videosMd, /\/v1\/videos\/:videoId\/content/)

  const voiceMd = (await renderRouteMarkdown('/docs/tools/voice')).markdown
  assert.match(voiceMd, /nova-3/)
  assert.match(voiceMd, /aura-2-thalia-en/)
  assert.match(voiceMd, /400 tokens per second/)
  assert.match(voiceMd, /60 tokens per character/)
})

if (process.env.LIVE_APINEX_PARITY === '1') {
  test('Parity 6 (Live): Compare live apinex.bond public catalog coverage against Native1API defaults', async () => {
    const res = await fetch('https://apinex.bond/api/public/models')
    assert.equal(res.status, 200)
    const payload = (await res.json()) as { models?: Array<{ id: string; provider?: string }> }
    const liveModels = Array.isArray(payload.models) ? payload.models : []
    assert.ok(liveModels.length > 40, `Unexpectedly small live APInex catalog: ${liveModels.length}`)

    const missingFromDefaults: string[] = []
    for (const m of liveModels) {
      if (!APINEX_CATALOG_DEFAULTS[m.id]) {
        missingFromDefaults.push(m.id)
      }
      // Verify modality resolver never throws and gives sensible category
      const mod = resolveModelModality(m.id, m.provider)
      assert.ok(mod)
    }

    assert.equal(
      missingFromDefaults.length,
      0,
      `Live APInex models missing from APINEX_CATALOG_DEFAULTS: ${missingFromDefaults.join(', ')}`,
    )
  })
}
