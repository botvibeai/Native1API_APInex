import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'

const dbPath = join(
  tmpdir(),
  `gateway-crypto-cashier-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`,
)
mkdirSync(tmpdir(), { recursive: true })
process.env.DB_PATH = dbPath
process.env.SITE_URL = 'https://native1api.com'

const { db, id, nowIso } = await import('../server/db.ts')
const { TOKENS_PER_USD } = await import('../shared/billing.ts')
const { defaultCryptoWallets } = await import('../shared/cryptoWallets.ts')
const {
  getCryptoWallets,
  saveCryptoWallets,
  getEnabledCryptoWalletsPublic,
  createCryptoTopupInvoice,
  createCryptoSubscriptionInvoice,
  createCryptoRpmInvoice,
  getCryptoInvoiceState,
  submitCryptoInvoiceTx,
  listAdminCryptoPayments,
  adminReviewCryptoPayment,
} = await import('../server/cryptoCashier.ts')
const {
  verifyCryptoTransactionOnChain,
  findMatchingIncomingTransferOnChain,
} = await import('../server/cryptoVerify.ts')
const { getActiveSubscription } = await import('../server/subscriptions.ts')
const { getAccountRpm } = await import('../server/rpmPlans.ts')
const {
  ADMIN_SESSION_COOKIE,
  USER_SESSION_COOKIE,
  createAdminSession,
  createUserSession,
  hashPassword,
} = await import('../server/auth.ts')
const { registerRoutes } = await import('../server/routes.ts')

const USDT_TRON_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const USDC_BASE_CONTRACT = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const ERC20_TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

function padAddressTopic(addr: string) {
  return `0x${addr.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`
}

async function seedCustomer(userId: string, balanceTokens = 0) {
  await db.prepare(`DELETE FROM crypto_payments WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM subscription_payments WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM rpm_payments WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM balance_transactions WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM user_subscriptions WHERE user_id = ?`).run(userId)
  await db.prepare(`DELETE FROM users WHERE id = ?`).run(userId)
  await db
    .prepare(
      `INSERT INTO users (id, name, email, plan, status, balance_cents, balance_tokens, requests, rpm_plan, created_at)
       VALUES (?, ?, ?, 'default', 'active', 0, ?, 0, 'free', datetime('now'))`,
    )
    .run(userId, userId, `${userId}@example.invalid`, balanceTokens)
}

async function seedAdmin(adminId: string, email = 'crypto-admin@example.invalid') {
  await db.prepare(`DELETE FROM admin_users WHERE id = ? OR email = ?`).run(adminId, email)
  await db
    .prepare(
      `INSERT INTO admin_users (id, email, password_hash, role, created_at)
       VALUES (?, ?, ?, 'owner', datetime('now'))`,
    )
    .run(adminId, email, hashPassword('AdminTestPassword123!'))
  return email
}

function makeChainFetchMock(config: {
  trxUsd?: number
  solUsd?: number
  usdtTransfers?: Array<{ txId: string; to: string; from?: string; value: string; blockTimestamp?: number }>
  trxTransfers?: Array<{ txId: string; to?: string; from?: string; amount: number; blockTimestamp?: number }>
  solTxs?: Record<string, { preLamports: number; postLamports: number; destAddress: string; blockTime?: number }>
  baseReceipts?: Record<
    string,
    { status?: string; toContract?: string; destAddress: string; rawAmountHex: string; blockTimestampHex?: string }
  >
}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)

    if (url.includes('symbol=TRXUSDT')) {
      return new Response(JSON.stringify({ price: String(config.trxUsd ?? 0.25) }), { status: 200 })
    }
    if (url.includes('symbol=SOLUSDT')) {
      return new Response(JSON.stringify({ price: String(config.solUsd ?? 150) }), { status: 200 })
    }

    if (url.includes('/transactions/trc20')) {
      const data = (config.usdtTransfers ?? []).map((t) => ({
        transaction_id: t.txId,
        to: t.to,
        from: t.from ?? 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
        value: t.value,
        block_timestamp: t.blockTimestamp ?? Date.now(),
        token_info: { address: USDT_TRON_CONTRACT },
      }))
      return new Response(JSON.stringify({ data }), { status: 200 })
    }

    if (url.includes('/transactions?only_confirmed=true')) {
      const data = (config.trxTransfers ?? []).map((t) => ({
        txID: t.txId,
        block_timestamp: t.blockTimestamp ?? Date.now(),
        ret: [{ contractRet: 'SUCCESS' }],
        raw_data: {
          contract: [
            {
              type: 'TransferContract',
              parameter: {
                value: {
                  amount: t.amount,
                  to_address: t.to ?? 'TXuc3CC6hkyrtfXvEXrrWrsfBBNunqhZNH',
                  owner_address: t.from ?? 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb',
                },
              },
            },
          ],
        },
      }))
      return new Response(JSON.stringify({ data }), { status: 200 })
    }

    if (url.includes('apilist.tronscanapi.com')) {
      return new Response(JSON.stringify({}), { status: 200 })
    }

    // JSON-RPC (Solana & Base)
    if (init?.method === 'POST' && init.body) {
      const body = JSON.parse(String(init.body)) as { method: string; params?: any[] }

      if (body.method === 'getSignaturesForAddress') {
        const sigs = Object.entries(config.solTxs ?? {}).map(([sig, info]) => ({
          signature: sig,
          err: null,
          blockTime: info.blockTime ?? Math.floor(Date.now() / 1000),
        }))
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: sigs }), { status: 200 })
      }

      if (body.method === 'getTransaction') {
        const sig = String(body.params?.[0] ?? '')
        const tx = config.solTxs?.[sig]
        if (!tx) {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }), { status: 200 })
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              blockTime: tx.blockTime ?? Math.floor(Date.now() / 1000),
              meta: {
                err: null,
                preBalances: [5_000_000_000, tx.preLamports],
                postBalances: [4_000_000_000, tx.postLamports],
              },
              transaction: {
                message: {
                  accountKeys: ['SenderSol11111111111111111111111111111111111', tx.destAddress],
                },
              },
            },
          }),
          { status: 200 },
        )
      }

      if (body.method === 'eth_blockNumber') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: '0x1000' }), { status: 200 })
      }

      if (body.method === 'eth_getLogs') {
        const logs = Object.entries(config.baseReceipts ?? {}).map(([txHash, info]) => ({
          transactionHash: txHash,
          address: info.toContract ?? USDC_BASE_CONTRACT,
          topics: [ERC20_TRANSFER_TOPIC, padAddressTopic('0x1111111111111111111111111111111111111111'), padAddressTopic(info.destAddress)],
          data: info.rawAmountHex,
        }))
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: logs }), { status: 200 })
      }

      if (body.method === 'eth_getTransactionReceipt') {
        const hash = String(body.params?.[0] ?? '').toLowerCase()
        const entry = Object.entries(config.baseReceipts ?? {}).find(([k]) => k.toLowerCase() === hash)?.[1]
        if (!entry) {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: null }), { status: 200 })
        }
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              status: entry.status ?? '0x1',
              blockNumber: '0x999',
              from: '0x1111111111111111111111111111111111111111',
              logs: [
                {
                  address: entry.toContract ?? USDC_BASE_CONTRACT,
                  topics: [
                    ERC20_TRANSFER_TOPIC,
                    padAddressTopic('0x1111111111111111111111111111111111111111'),
                    padAddressTopic(entry.destAddress),
                  ],
                  data: entry.rawAmountHex,
                },
              ],
            },
          }),
          { status: 200 },
        )
      }

      if (body.method === 'eth_getBlockByNumber') {
        const tsHex = `0x${Math.floor(Date.now() / 1000).toString(16)}`
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { timestamp: tsHex } }), { status: 200 })
      }
    }

    return new Response('{}', { status: 404 })
  }) as typeof fetch
}

test('default Trust Wallet addresses are pre-seeded for all 4 supported coins', async () => {
  const defaults = defaultCryptoWallets()
  assert.equal(defaults.length, 4)

  const byKey = new Map(defaults.map((w) => [w.key, w]))
  assert.equal(byKey.get('usdt_tron')?.defaultAddress, 'TXuc3CC6hkyrtfXvEXrrWrsfBBNunqhZNH')
  assert.equal(byKey.get('usdc_base')?.defaultAddress, '0xf26A9eeEdF40B45a391133605A7121c562030630')
  assert.equal(byKey.get('sol')?.defaultAddress, 'Bb2ncP3rfFdhhyhbeBGvpsjS1v66cxgpg1DV2euJ9L7h')
  assert.equal(byKey.get('trx')?.defaultAddress, 'TXuc3CC6hkyrtfXvEXrrWrsfBBNunqhZNH')

  const publicWallets = await getEnabledCryptoWalletsPublic()
  assert.equal(publicWallets.length, 4)
})

test('admin saveCryptoWallets validates address formats, persists updates, and writes audit log', async () => {
  await assert.rejects(
    () =>
      saveCryptoWallets(
        [{ key: 'usdc_base', enabled: true, address: 'TXuc3CC6hkyrtfXvEXrrWrsfBBNunqhZNH' }],
        'admin@example.invalid',
      ),
    /Invalid Base/i,
  )

  await assert.rejects(
    () =>
      saveCryptoWallets(
        [{ key: 'usdt_tron', enabled: true, address: 'not-a-tron-address' }],
        'admin@example.invalid',
      ),
    /Invalid Tron/i,
  )

  const customBase = '0xAbCdEf123456789012345678901234567890aBcD'
  const updated = await saveCryptoWallets(
    [{ key: 'usdc_base', enabled: false, address: customBase }],
    'admin@example.invalid',
  )
  const savedBase = updated.find((w) => w.key === 'usdc_base')
  assert.equal(savedBase?.address, customBase)
  assert.equal(savedBase?.enabled, false)

  const publicList = await getEnabledCryptoWalletsPublic()
  assert.equal(publicList.some((w) => w.key === 'usdc_base'), false)

  const auditRow = (await db
    .prepare(
      `SELECT actor_email, action, target FROM audit_logs WHERE action = 'settings.crypto_wallets_updated' ORDER BY created_at DESC LIMIT 1`,
    )
    .get()) as { actor_email: string; action: string; target: string } | undefined
  assert.equal(auditRow?.actor_email, 'admin@example.invalid')

  // Restore defaults
  await saveCryptoWallets(
    defaultCryptoWallets().map((w) => ({ key: w.key, enabled: true, address: w.defaultAddress })),
    'admin@example.invalid',
  )
  assert.equal((await getCryptoWallets()).every((w) => w.enabled), true)
})

test('concurrent invoices at the same USD amount receive collision-free unique micro-amounts', async () => {
  await seedCustomer('u_crypto_quote')
  const fetchMock = makeChainFetchMock({ trxUsd: 0.25, solUsd: 150 })

  const inv1 = await createCryptoTopupInvoice(
    { userId: 'u_crypto_quote', amountDollars: 20, asset: 'usdt_tron' },
    fetchMock,
  )
  const inv2 = await createCryptoTopupInvoice(
    { userId: 'u_crypto_quote', amountDollars: 20, asset: 'usdt_tron' },
    fetchMock,
  )
  const inv3 = await createCryptoTopupInvoice(
    { userId: 'u_crypto_quote', amountDollars: 20, asset: 'usdt_tron' },
    fetchMock,
  )

  assert.equal(inv1.address, 'TXuc3CC6hkyrtfXvEXrrWrsfBBNunqhZNH')
  assert.equal(inv1.amountUsd, 20)
  assert.notEqual(inv1.expectedRawAmount, inv2.expectedRawAmount)
  assert.notEqual(inv2.expectedRawAmount, inv3.expectedRawAmount)
  assert.notEqual(inv1.expectedRawAmount, inv3.expectedRawAmount)
})

test('on-chain auto-detection & verification credits USDT TRC-20 top-up, USDC Base subscription, SOL RPM, and TRX top-up', async () => {
  await seedCustomer('u_crypto_all')
  const wallets = defaultCryptoWallets()
  const tronAddr = wallets.find((w) => w.key === 'usdt_tron')!.defaultAddress
  const baseAddr = wallets.find((w) => w.key === 'usdc_base')!.defaultAddress
  const solAddr = wallets.find((w) => w.key === 'sol')!.defaultAddress

  // 1. USDT TRC-20 Top-up auto-detected on poll
  const usdtFetch = makeChainFetchMock({})
  const topupInv = await createCryptoTopupInvoice(
    { userId: 'u_crypto_all', amountDollars: 25, asset: 'usdt_tron' },
    usdtFetch,
  )
  const usdtTxHash = 'a'.repeat(64)
  const pollFetch = makeChainFetchMock({
    usdtTransfers: [{ txId: usdtTxHash, to: tronAddr, value: topupInv.expectedRawAmount }],
  })
  const polled = await getCryptoInvoiceState(
    { flow: 'topup', paymentId: topupInv.id, userId: 'u_crypto_all' },
    pollFetch,
  )
  assert.equal(polled?.credited, true)
  assert.equal(polled?.txHash, usdtTxHash)
  const userAfterTopup = (await db
    .prepare(`SELECT balance_tokens FROM users WHERE id = 'u_crypto_all'`)
    .get()) as { balance_tokens: number }
  assert.equal(userAfterTopup.balance_tokens, 25 * TOKENS_PER_USD)

  // 2. USDC Base Subscription verified via submitCryptoInvoiceTx
  const subInv = await createCryptoSubscriptionInvoice(
    { userId: 'u_crypto_all', planKey: 'day7', asset: 'usdc_base' },
    usdtFetch,
  )
  const baseHash = `0x${'b'.repeat(64)}`
  const baseHexAmount = `0x${BigInt(subInv.expectedRawAmount).toString(16).padStart(64, '0')}`
  const baseFetch = makeChainFetchMock({
    baseReceipts: {
      [baseHash]: { destAddress: baseAddr, rawAmountHex: baseHexAmount },
    },
  })
  const subSubmit = await submitCryptoInvoiceTx(
    {
      flow: 'subscription',
      paymentId: subInv.id,
      userId: 'u_crypto_all',
      txHash: baseHash.toUpperCase(),
      senderNote: 'Paid from Coinbase Wallet',
    },
    baseFetch,
  )
  assert.equal(subSubmit.credited, true)
  const activeSub = await getActiveSubscription('u_crypto_all')
  assert.equal(activeSub?.planKey, 'day7')

  // 3. SOL RPM Upgrade verified via submitCryptoInvoiceTx
  const rpmInv = await createCryptoRpmInvoice(
    { userId: 'u_crypto_all', planKey: 'high', asset: 'sol' },
    makeChainFetchMock({ solUsd: 150 }),
  )
  const solSig = '5'.repeat(88)
  const solFetch = makeChainFetchMock({
    solTxs: {
      [solSig]: {
        preLamports: 1_000_000,
        postLamports: 1_000_000 + Number(rpmInv.expectedRawAmount),
        destAddress: solAddr,
      },
    },
  })
  const rpmSubmit = await submitCryptoInvoiceTx(
    { flow: 'rpm', paymentId: rpmInv.id, userId: 'u_crypto_all', txHash: solSig },
    solFetch,
  )
  assert.equal(rpmSubmit.credited, true)
  const rpmState = await getAccountRpm('u_crypto_all')
  assert.equal(rpmState.rpm, 60)
  assert.equal(rpmState.planKey, 'high')

  // 4. TRX direct verification + incoming matcher
  const trxInv = await createCryptoTopupInvoice(
    { userId: 'u_crypto_all', amountDollars: 10, asset: 'trx' },
    makeChainFetchMock({ trxUsd: 0.25 }),
  )
  const trxHash = 'c'.repeat(64)
  const trxFetch = makeChainFetchMock({
    trxTransfers: [{ txId: trxHash, to: tronAddr, amount: Number(trxInv.expectedRawAmount) }],
  })
  const trxMatched = await findMatchingIncomingTransferOnChain(
    {
      assetKey: 'trx',
      destinationAddress: tronAddr,
      expectedRawAmount: BigInt(trxInv.expectedRawAmount),
      createdAtIso: trxInv.createdAt,
      isAlreadyClaimedTx: async () => false,
    },
    trxFetch,
  )
  assert.equal(trxMatched?.txHash, trxHash)

  const trxVerified = await verifyCryptoTransactionOnChain(
    {
      assetKey: 'trx',
      txHash: trxHash,
      destinationAddress: tronAddr,
      expectedRawAmount: BigInt(trxInv.expectedRawAmount),
      createdAtIso: trxInv.createdAt,
    },
    trxFetch,
  )
  assert.equal(trxVerified.status, 'confirmed')
})

test('blocks TXID replay across invoices and rejects underpaid or wrong-recipient transfers', async () => {
  await seedCustomer('u_crypto_sec')
  const baseAddr = defaultCryptoWallets().find((w) => w.key === 'usdc_base')!.defaultAddress
  const tronAddr = defaultCryptoWallets().find((w) => w.key === 'usdt_tron')!.defaultAddress
  const emptyFetch = makeChainFetchMock({})

  const inv1 = await createCryptoTopupInvoice(
    { userId: 'u_crypto_sec', amountDollars: 10, asset: 'usdt_tron' },
    emptyFetch,
  )
  const inv2 = await createCryptoTopupInvoice(
    { userId: 'u_crypto_sec', amountDollars: 10, asset: 'usdt_tron' },
    emptyFetch,
  )

  const usedHash = 'd'.repeat(64)
  const okFetch = makeChainFetchMock({
    usdtTransfers: [{ txId: usedHash, to: tronAddr, value: inv1.expectedRawAmount }],
  })
  const res1 = await submitCryptoInvoiceTx(
    { flow: 'topup', paymentId: inv1.id, userId: 'u_crypto_sec', txHash: usedHash },
    okFetch,
  )
  assert.equal(res1.credited, true)

  // Replay with 0x prefix / uppercase must still be blocked
  await assert.rejects(
    () =>
      submitCryptoInvoiceTx(
        { flow: 'topup', paymentId: inv2.id, userId: 'u_crypto_sec', txHash: `0x${usedHash.toUpperCase()}` },
        okFetch,
      ),
    /already been used/i,
  )

  // Wrong recipient on Base USDC
  const wrongRecipient = await verifyCryptoTransactionOnChain(
    {
      assetKey: 'usdc_base',
      txHash: `0x${'e'.repeat(64)}`,
      destinationAddress: baseAddr,
      expectedRawAmount: 10_000_000n,
      createdAtIso: nowIso(),
    },
    makeChainFetchMock({
      baseReceipts: {
        [`0x${'e'.repeat(64)}`]: {
          destAddress: '0x9999999999999999999999999999999999999999',
          rawAmountHex: `0x${(10_000_000n).toString(16).padStart(64, '0')}`,
        },
      },
    }),
  )
  assert.equal(wrongRecipient.status, 'invalid')

  // Underpaid Base USDC (< 99.5% of expected)
  const underpaid = await verifyCryptoTransactionOnChain(
    {
      assetKey: 'usdc_base',
      txHash: `0x${'f'.repeat(64)}`,
      destinationAddress: baseAddr,
      expectedRawAmount: 20_000_000n,
      createdAtIso: nowIso(),
    },
    makeChainFetchMock({
      baseReceipts: {
        [`0x${'f'.repeat(64)}`]: {
          destAddress: baseAddr,
          rawAmountHex: `0x${(5_000_000n).toString(16).padStart(64, '0')}`,
        },
      },
    }),
  )
  assert.equal(underpaid.status, 'invalid')
  assert.match(underpaid.reason, /below/i)
})

test('admin crypto payment queue supports manual approve, reject, and audit logging', async () => {
  await seedCustomer('u_crypto_admin_flow')
  const adminEmail = await seedAdmin('adm_crypto_1')
  const emptyFetch = makeChainFetchMock({})

  const pendingTopup = await createCryptoTopupInvoice(
    { userId: 'u_crypto_admin_flow', amountDollars: 15, asset: 'usdt_tron' },
    emptyFetch,
  )
  // Submit TXID when explorer hasn't indexed yet -> stays confirming in queue
  const unindexedHash = '1'.repeat(64)
  const saved = await submitCryptoInvoiceTx(
    {
      flow: 'topup',
      paymentId: pendingTopup.id,
      userId: 'u_crypto_admin_flow',
      txHash: unindexedHash,
      senderNote: 'Trust Wallet transfer',
    },
    emptyFetch,
  )
  assert.equal(saved.credited, false)
  assert.equal(saved.confirming, true)

  const queue = await listAdminCryptoPayments(25)
  const entry = queue.find((row) => row.id === pendingTopup.id)
  assert.ok(entry)
  assert.equal(entry.status, 'confirming')
  assert.equal(entry.senderNote, 'Trust Wallet transfer')

  // Admin approves
  const approved = await adminReviewCryptoPayment({
    flow: 'topup',
    paymentId: pendingTopup.id,
    action: 'approve',
    actorEmail: adminEmail,
  })
  assert.equal(approved.credited, true)

  const user = (await db
    .prepare(`SELECT balance_tokens FROM users WHERE id = 'u_crypto_admin_flow'`)
    .get()) as { balance_tokens: number }
  assert.equal(user.balance_tokens, 15 * TOKENS_PER_USD)

  // Second order rejected by admin
  const rejectedOrder = await createCryptoRpmInvoice(
    { userId: 'u_crypto_admin_flow', planKey: 'standard', asset: 'usdc_base' },
    emptyFetch,
  )
  const rejected = await adminReviewCryptoPayment({
    flow: 'rpm',
    paymentId: rejectedOrder.id,
    action: 'reject',
    actorEmail: adminEmail,
    reason: 'Duplicate invoice',
  })
  assert.equal(rejected.status, 'failed')
})

test('HTTP routes: customer crypto cashier & admin crypto endpoints enforce auth and return expected payloads', async () => {
  await seedCustomer('u_http_crypto')
  const adminEmail = await seedAdmin('adm_crypto_http', 'adm_crypto_http@example.invalid')
  const userSession = await createUserSession('u_http_crypto')
  const adminSession = await createAdminSession('adm_crypto_http')

  const app = Fastify()
  await app.register(cookie)
  await registerRoutes(app)

  const origFetch = globalThis.fetch
  const usdtAddr = defaultCryptoWallets().find((w) => w.key === 'usdt_tron')!.defaultAddress
  let mockTxValue = '0'
  const httpTxHash = '9'.repeat(64)

  globalThis.fetch = makeChainFetchMock({
    trxUsd: 0.25,
    solUsd: 150,
    get usdtTransfers() {
      return mockTxValue !== '0' ? [{ txId: httpTxHash, to: usdtAddr, value: mockTxValue }] : []
    },
  } as any)

  try {
    // 1. Billing config returns all 4 enabled crypto wallets
    const cfgRes = await app.inject({
      method: 'GET',
      url: '/api/user/billing/config',
      headers: { cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
    })
    assert.equal(cfgRes.statusCode, 200)
    const cfg = cfgRes.json()
    assert.equal(cfg.crypto.enabled, true)
    assert.equal(cfg.crypto.assets.length, 4)

    // 2. Create crypto topup invoice
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/user/billing/crypto/topup',
      headers: { cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
      payload: { amountDollars: 20, asset: 'usdt_tron' },
    })
    assert.equal(createRes.statusCode, 200)
    const created = createRes.json()
    assert.equal(created.ok, true)
    assert.equal(created.invoice.address, usdtAddr)
    assert.equal(created.invoice.amountUsd, 20)

    // Make the chain mock report the exact quoted amount arriving
    mockTxValue = created.invoice.expectedRawAmount

    // 3. Submit TXID via HTTP route -> verifies & credits balance
    const submitRes = await app.inject({
      method: 'POST',
      url: '/api/user/crypto/submit-tx',
      headers: { cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
      payload: {
        flow: 'topup',
        paymentId: created.invoice.id,
        txHash: httpTxHash,
        senderNote: 'Trust Wallet HTTP test',
      },
    })
    assert.equal(submitRes.statusCode, 200)
    const submitBody = submitRes.json()
    assert.equal(submitBody.credited, true)
    assert.equal(submitBody.invoice.status, 'finished')

    // 4. Create second invoice and try replaying same TXID -> 409 Conflict
    const create2 = await app.inject({
      method: 'POST',
      url: '/api/user/billing/crypto/topup',
      headers: { cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
      payload: { amountDollars: 20, asset: 'usdt_tron' },
    })
    const inv2 = create2.json().invoice
    const replayRes = await app.inject({
      method: 'POST',
      url: '/api/user/crypto/submit-tx',
      headers: { cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
      payload: { flow: 'topup', paymentId: inv2.id, txHash: httpTxHash },
    })
    assert.equal(replayRes.statusCode, 409)

    // 5. Subscription & RPM crypto invoice endpoints
    const subRes = await app.inject({
      method: 'POST',
      url: '/api/user/subscriptions/crypto/purchase',
      headers: { cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
      payload: { plan: 'day1', asset: 'usdc_base' },
    })
    assert.equal(subRes.statusCode, 200)
    assert.equal(subRes.json().invoice.flow, 'subscription')

    const rpmRes = await app.inject({
      method: 'POST',
      url: '/api/user/rpm/crypto/purchase',
      headers: { cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
      payload: { plan: 'standard', asset: 'sol' },
    })
    assert.equal(rpmRes.statusCode, 200)
    assert.equal(rpmRes.json().invoice.flow, 'rpm')

    // 6. Unauthorized user cannot hit admin crypto endpoints
    const unauthAdmin = await app.inject({
      method: 'GET',
      url: '/api/admin/crypto/payments',
      headers: { host: 'localhost:3000', cookie: `${USER_SESSION_COOKIE}=${userSession.sessionId}` },
    })
    assert.equal(unauthAdmin.statusCode, 401)

    // 7. Authenticated admin can fetch queue, reject an invoice, and fetch/update wallet settings
    const queueRes = await app.inject({
      method: 'GET',
      url: '/api/admin/crypto/payments',
      headers: { host: 'localhost:3000', cookie: `${ADMIN_SESSION_COOKIE}=${adminSession.sessionId}` },
    })
    assert.equal(queueRes.statusCode, 200)
    assert.ok(Array.isArray(queueRes.json().payments))

    const walletsRes = await app.inject({
      method: 'GET',
      url: '/api/admin/settings/crypto-wallets',
      headers: { host: 'localhost:3000', cookie: `${ADMIN_SESSION_COOKIE}=${adminSession.sessionId}` },
    })
    assert.equal(walletsRes.statusCode, 200)
    assert.equal(walletsRes.json().wallets.length, 4)

    const reviewRes = await app.inject({
      method: 'POST',
      url: `/api/admin/crypto/payments/topup/${inv2.id}/review`,
      headers: { host: 'localhost:3000', cookie: `${ADMIN_SESSION_COOKIE}=${adminSession.sessionId}` },
      payload: { action: 'reject', reason: 'Admin HTTP reject test' },
    })
    assert.equal(reviewRes.statusCode, 200)
    assert.equal(reviewRes.json().status, 'failed')
    void adminEmail
  } finally {
    globalThis.fetch = origFetch
    await app.close()
  }
})
