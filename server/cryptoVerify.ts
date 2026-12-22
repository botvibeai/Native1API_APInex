import {
  getCryptoAssetMeta,
  normalizeCryptoTxHash,
  type CryptoAssetKey,
} from '../shared/cryptoWallets.js'
import { getSolUsdPrice } from './solanaPrices.js'

type FetchLike = typeof fetch
type CachedPrice = { usd: number; fetchedAt: number; source: string }

const PRICE_CACHE_MS = 30_000
const trxPriceCache = { row: null as CachedPrice | null }

async function fetchJsonWithTimeout(url: string, init?: RequestInit, fetchImpl: FetchLike = fetch) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 8_500)
  try {
    const response = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
      headers: {
        accept: 'application/json',
        ...(init?.headers ?? {}),
      },
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${url}`)
    }
    return response.json()
  } finally {
    clearTimeout(timeout)
  }
}

export async function getTrxUsdPrice(fetchImpl: FetchLike = fetch): Promise<CachedPrice> {
  if (trxPriceCache.row && Date.now() - trxPriceCache.row.fetchedAt < PRICE_CACHE_MS) {
    return trxPriceCache.row
  }
  try {
    const data = (await fetchJsonWithTimeout(
      'https://api.binance.com/api/v3/ticker/price?symbol=TRXUSDT',
      undefined,
      fetchImpl,
    )) as { price?: string }
    const usd = Number(data.price)
    if (!Number.isFinite(usd) || usd <= 0) throw new Error('Invalid TRX price')
    const row = { usd, fetchedAt: Date.now(), source: 'binance' }
    trxPriceCache.row = row
    return row
  } catch (primary) {
    try {
      const data = (await fetchJsonWithTimeout(
        'https://api.coingecko.com/api/v3/simple/price?ids=tron&vs_currencies=usd',
        undefined,
        fetchImpl,
      )) as { tron?: { usd?: number } }
      const usd = Number(data.tron?.usd)
      if (!Number.isFinite(usd) || usd <= 0) throw primary
      const row = { usd, fetchedAt: Date.now(), source: 'coingecko' }
      trxPriceCache.row = row
      return row
    } catch {
      if (trxPriceCache.row) return trxPriceCache.row
      throw primary instanceof Error ? primary : new Error('Could not fetch TRX price')
    }
  }
}

export async function getCryptoAssetUsdPrice(
  assetKey: CryptoAssetKey,
  fetchImpl: FetchLike = fetch,
): Promise<CachedPrice> {
  const meta = getCryptoAssetMeta(assetKey)
  if (!meta) throw new Error(`Unsupported crypto asset: ${assetKey}`)
  if (meta.stablecoin) {
    return { usd: 1, fetchedAt: Date.now(), source: 'stablecoin' }
  }
  if (assetKey === 'sol') {
    if (fetchImpl === fetch) return getSolUsdPrice()
    const data = (await fetchJsonWithTimeout(
      'https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT',
      undefined,
      fetchImpl,
    )) as { price?: string }
    const usd = Number(data.price)
    if (!Number.isFinite(usd) || usd <= 0) throw new Error('Invalid SOL price')
    return { usd, fetchedAt: Date.now(), source: 'binance' }
  }
  return getTrxUsdPrice(fetchImpl)
}

export type OnChainVerifyOutcome =
  | {
      status: 'confirmed'
      txHash: string
      receivedRaw: bigint
      senderAddress?: string | null
    }
  | {
      status: 'pending'
      reason: string
    }
  | {
      status: 'invalid'
      reason: string
    }

const ERC20_TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

function tronRpcHeaders(): Record<string, string> {
  const apiKey = process.env.TRONGRID_API_KEY?.trim()
  return apiKey ? { 'TRON-PRO-API-KEY': apiKey } : {}
}

function tronGridBaseUrl(): string {
  return (process.env.TRONGRID_API_URL?.trim() || 'https://api.trongrid.io').replace(/\/+$/, '')
}

function solanaRpcUrl(): string {
  return process.env.SOLANA_RPC_URL?.trim() || 'https://api.mainnet-beta.solana.com'
}

function baseRpcUrl(): string {
  return process.env.BASE_RPC_URL?.trim() || 'https://mainnet.base.org'
}

function padEvmTopicAddress(address: string): string {
  return `0x${address.toLowerCase().replace(/^0x/, '').padStart(64, '0')}`
}

function minRequiredRaw(expectedRaw: bigint): bigint {
  // Allow tiny 0.5% tolerance for exchange rounding/spread when user submits TXID explicitly.
  const tolerance = expectedRaw / 200n
  const floor = expectedRaw - tolerance
  return floor > 0n ? floor : 1n
}

async function jsonRpc<T = any>(
  url: string,
  method: string,
  params: unknown[],
  fetchImpl: FetchLike = fetch,
): Promise<T> {
  const payload = (await fetchJsonWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    fetchImpl,
  )) as { result?: T; error?: { message?: string } }
  if (payload.error) {
    throw new Error(payload.error.message || `RPC error calling ${method}`)
  }
  return payload.result as T
}

export async function verifyCryptoTransactionOnChain(
  input: {
    assetKey: CryptoAssetKey
    txHash: string
    destinationAddress: string
    expectedRawAmount: bigint
    createdAtIso: string
  },
  fetchImpl: FetchLike = fetch,
): Promise<OnChainVerifyOutcome> {
  const meta = getCryptoAssetMeta(input.assetKey)
  if (!meta) return { status: 'invalid', reason: 'Unsupported crypto asset' }

  const txHash = normalizeCryptoTxHash(meta.chain, input.txHash)
  const destination = input.destinationAddress.trim()
  const minRaw = minRequiredRaw(input.expectedRawAmount)
  const createdMs = Date.parse(input.createdAtIso)
  const minTimestampMs = Number.isFinite(createdMs) ? createdMs - 5 * 60 * 1000 : 0

  if (meta.chain === 'solana') {
    try {
      const tx = await jsonRpc<any>(
        solanaRpcUrl(),
        'getTransaction',
        [txHash, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }],
        fetchImpl,
      )
      if (!tx) {
        return { status: 'pending', reason: 'Solana transaction is not confirmed yet' }
      }
      if (tx.meta?.err) {
        return { status: 'invalid', reason: 'Solana transaction failed on-chain' }
      }
      if (tx.blockTime && minTimestampMs > 0 && tx.blockTime * 1000 < minTimestampMs) {
        return { status: 'invalid', reason: 'Transaction was created before this invoice' }
      }

      const keys: string[] = (tx.transaction?.message?.accountKeys ?? []).map((k: any) =>
        typeof k === 'string' ? k : String(k?.pubkey ?? ''),
      )
      const destIndex = keys.findIndex((k) => k === destination)
      if (destIndex < 0) {
        return { status: 'invalid', reason: 'Transaction does not transfer SOL to the invoice address' }
      }
      const pre = BigInt(tx.meta?.preBalances?.[destIndex] ?? 0)
      const post = BigInt(tx.meta?.postBalances?.[destIndex] ?? 0)
      const received = post > pre ? post - pre : 0n
      if (received < minRaw) {
        return {
          status: 'invalid',
          reason: 'Received SOL amount is below the required invoice amount',
        }
      }
      return {
        status: 'confirmed',
        txHash,
        receivedRaw: received,
        senderAddress: keys[0] || null,
      }
    } catch (error) {
      return {
        status: 'pending',
        reason: error instanceof Error ? error.message : 'Could not reach Solana RPC',
      }
    }
  }

  if (meta.chain === 'base') {
    try {
      const receipt = await jsonRpc<any>(
        baseRpcUrl(),
        'eth_getTransactionReceipt',
        [txHash],
        fetchImpl,
      )
      if (!receipt) {
        return { status: 'pending', reason: 'Base transaction is still pending confirmation' }
      }
      if (receipt.status !== '0x1') {
        return { status: 'invalid', reason: 'Base transaction reverted on-chain' }
      }

      if (receipt.blockNumber && minTimestampMs > 0) {
        const block = await jsonRpc<any>(
          baseRpcUrl(),
          'eth_getBlockByNumber',
          [receipt.blockNumber, false],
          fetchImpl,
        ).catch(() => null)
        if (block?.timestamp) {
          const blockMs = Number(BigInt(block.timestamp)) * 1000
          if (blockMs < minTimestampMs) {
            return { status: 'invalid', reason: 'Transaction was mined before this invoice was created' }
          }
        }
      }

      const contractLower = (meta.contract ?? '').toLowerCase()
      const destTopic = padEvmTopicAddress(destination)
      let totalReceived = 0n
      for (const log of receipt.logs ?? []) {
        if (String(log?.address ?? '').toLowerCase() !== contractLower) continue
        const topics: string[] = Array.isArray(log?.topics) ? log.topics : []
        if (String(topics[0] ?? '').toLowerCase() !== ERC20_TRANSFER_TOPIC) continue
        if (String(topics[2] ?? '').toLowerCase() !== destTopic) continue
        if (typeof log?.data === 'string' && log.data.startsWith('0x')) {
          totalReceived += BigInt(log.data)
        }
      }

      if (totalReceived <= 0n) {
        return { status: 'invalid', reason: 'Transaction does not transfer Base USDC to the invoice address' }
      }
      if (totalReceived < minRaw) {
        return { status: 'invalid', reason: 'Transferred USDC amount is below the required invoice amount' }
      }
      return {
        status: 'confirmed',
        txHash,
        receivedRaw: totalReceived,
        senderAddress: typeof receipt.from === 'string' ? receipt.from : null,
      }
    } catch (error) {
      return {
        status: 'pending',
        reason: error instanceof Error ? error.message : 'Could not reach Base RPC',
      }
    }
  }

  // Tron (TRX native or USDT TRC-20) via TronGrid + Tronscan fallback
  try {
    if (input.assetKey === 'usdt_tron') {
      const trc20Resp = (await fetchJsonWithTimeout(
        `${tronGridBaseUrl()}/v1/accounts/${encodeURIComponent(destination)}/transactions/trc20?only_confirmed=true&only_to=true&contract_address=${encodeURIComponent(meta.contract!)}&limit=50`,
        { headers: tronRpcHeaders() },
        fetchImpl,
      ).catch(() => null)) as {
        data?: Array<{
          transaction_id?: string
          to?: string
          from?: string
          value?: string
          block_timestamp?: number
          token_info?: { address?: string }
        }>
      } | null

      const matched = trc20Resp?.data?.find(
        (item) => normalizeCryptoTxHash('tron', item.transaction_id ?? '') === txHash,
      )
      if (matched) {
        if (matched.block_timestamp && minTimestampMs > 0 && matched.block_timestamp < minTimestampMs) {
          return { status: 'invalid', reason: 'Transaction occurred before this invoice was created' }
        }
        if (matched.to !== destination) {
          return { status: 'invalid', reason: 'TRC-20 recipient address does not match' }
        }
        const val = BigInt(matched.value ?? '0')
        if (val < minRaw) {
          return { status: 'invalid', reason: 'Transferred USDT amount is below the required invoice amount' }
        }
        return {
          status: 'confirmed',
          txHash,
          receivedRaw: val,
          senderAddress: matched.from ?? null,
        }
      }
    } else {
      const nativeResp = (await fetchJsonWithTimeout(
        `${tronGridBaseUrl()}/v1/accounts/${encodeURIComponent(destination)}/transactions?only_confirmed=true&only_to=true&limit=50`,
        { headers: tronRpcHeaders() },
        fetchImpl,
      ).catch(() => null)) as {
        data?: Array<{
          txID?: string
          block_timestamp?: number
          ret?: Array<{ contractRet?: string }>
          raw_data?: {
            contract?: Array<{
              type?: string
              parameter?: {
                value?: {
                  amount?: number
                  to_address?: string
                  owner_address?: string
                }
              }
            }>
          }
        }>
      } | null

      const matched = nativeResp?.data?.find(
        (item) => normalizeCryptoTxHash('tron', item.txID ?? '') === txHash,
      )
      if (matched) {
        const ret = matched.ret?.[0]?.contractRet
        if (ret && ret !== 'SUCCESS') {
          return { status: 'invalid', reason: `Tron transaction failed (${ret})` }
        }
        if (matched.block_timestamp && minTimestampMs > 0 && matched.block_timestamp < minTimestampMs) {
          return { status: 'invalid', reason: 'Transaction occurred before this invoice was created' }
        }
        const contract = matched.raw_data?.contract?.[0]
        if (contract?.type === 'TransferContract') {
          const amount = BigInt(Math.round(Number(contract.parameter?.value?.amount ?? 0)))
          if (amount < minRaw) {
            return { status: 'invalid', reason: 'Transferred TRX amount is below the required invoice amount' }
          }
          return {
            status: 'confirmed',
            txHash,
            receivedRaw: amount,
            senderAddress: contract.parameter?.value?.owner_address ?? null,
          }
        }
      }
    }

    // Fallback to Tronscan transaction-info endpoint
    const scanInfo = (await fetchJsonWithTimeout(
      `https://apilist.tronscanapi.com/api/transaction-info?hash=${encodeURIComponent(txHash)}`,
      undefined,
      fetchImpl,
    ).catch(() => null)) as any

    if (scanInfo && scanInfo.hash) {
      if (scanInfo.confirmed === false) {
        return { status: 'pending', reason: 'Waiting for Tron block confirmations' }
      }
      if (scanInfo.contractRet && scanInfo.contractRet !== 'SUCCESS') {
        return { status: 'invalid', reason: `Tron transaction failed (${scanInfo.contractRet})` }
      }
      if (scanInfo.timestamp && minTimestampMs > 0 && scanInfo.timestamp < minTimestampMs) {
        return { status: 'invalid', reason: 'Transaction occurred before this invoice was created' }
      }
      if (input.assetKey === 'usdt_tron') {
        const transfers: any[] = Array.isArray(scanInfo.trc20TransferInfo) ? scanInfo.trc20TransferInfo : []
        const sum = transfers
          .filter(
            (t) =>
              t?.contract_address === meta.contract &&
              t?.to_address === destination,
          )
          .reduce((acc, t) => acc + BigInt(String(t?.amount_str ?? '0')), 0n)
        if (sum <= 0n) {
          return { status: 'invalid', reason: 'Transaction does not send USDT TRC-20 to the invoice address' }
        }
        if (sum < minRaw) {
          return { status: 'invalid', reason: 'Transferred USDT amount is below the required invoice amount' }
        }
        return { status: 'confirmed', txHash, receivedRaw: sum, senderAddress: scanInfo.ownerAddress ?? null }
      }

      if (
        Number(scanInfo.contractType) === 1 &&
        scanInfo.toAddress === destination
      ) {
        const amount = BigInt(Math.round(Number(scanInfo.contractData?.amount ?? 0)))
        if (amount < minRaw) {
          return { status: 'invalid', reason: 'Transferred TRX amount is below the required invoice amount' }
        }
        return { status: 'confirmed', txHash, receivedRaw: amount, senderAddress: scanInfo.ownerAddress ?? null }
      }
      return { status: 'invalid', reason: 'Tron transaction does not match invoice asset or address' }
    }

    return { status: 'pending', reason: 'Tron transaction not indexed yet or pending confirmation' }
  } catch (error) {
    return {
      status: 'pending',
      reason: error instanceof Error ? error.message : 'Could not reach Tron explorer',
    }
  }
}

export async function findMatchingIncomingTransferOnChain(
  input: {
    assetKey: CryptoAssetKey
    destinationAddress: string
    expectedRawAmount: bigint
    createdAtIso: string
    isAlreadyClaimedTx: (txHash: string) => Promise<boolean>
  },
  fetchImpl: FetchLike = fetch,
): Promise<{ txHash: string; receivedRaw: bigint; senderAddress?: string | null } | null> {
  const meta = getCryptoAssetMeta(input.assetKey)
  if (!meta) return null

  const destination = input.destinationAddress.trim()
  const createdMs = Date.parse(input.createdAtIso)
  const minTimestampMs = Number.isFinite(createdMs) ? createdMs - 120_000 : 0
  // Exact-match window for collision-free auto-detection
  const dust = meta.decimals >= 9 ? 10_000n : 5n
  const minExact = input.expectedRawAmount > dust ? input.expectedRawAmount - dust : 1n
  const maxExact = input.expectedRawAmount + dust

  try {
    if (meta.chain === 'tron' && input.assetKey === 'usdt_tron') {
      const resp = (await fetchJsonWithTimeout(
        `${tronGridBaseUrl()}/v1/accounts/${encodeURIComponent(destination)}/transactions/trc20?only_confirmed=true&only_to=true&contract_address=${encodeURIComponent(meta.contract!)}&limit=25`,
        { headers: tronRpcHeaders() },
        fetchImpl,
      )) as {
        data?: Array<{
          transaction_id?: string
          to?: string
          from?: string
          value?: string
          block_timestamp?: number
        }>
      }
      for (const item of resp.data ?? []) {
        if (!item.transaction_id || item.to !== destination) continue
        if (item.block_timestamp && minTimestampMs > 0 && item.block_timestamp < minTimestampMs) continue
        const val = BigInt(item.value ?? '0')
        if (val < minExact || val > maxExact) continue
        const hash = normalizeCryptoTxHash('tron', item.transaction_id)
        if (await input.isAlreadyClaimedTx(hash)) continue
        return { txHash: hash, receivedRaw: val, senderAddress: item.from ?? null }
      }
      return null
    }

    if (meta.chain === 'tron' && input.assetKey === 'trx') {
      const resp = (await fetchJsonWithTimeout(
        `${tronGridBaseUrl()}/v1/accounts/${encodeURIComponent(destination)}/transactions?only_confirmed=true&only_to=true&limit=25`,
        { headers: tronRpcHeaders() },
        fetchImpl,
      )) as {
        data?: Array<{
          txID?: string
          block_timestamp?: number
          ret?: Array<{ contractRet?: string }>
          raw_data?: {
            contract?: Array<{
              type?: string
              parameter?: { value?: { amount?: number; owner_address?: string } }
            }>
          }
        }>
      }
      for (const item of resp.data ?? []) {
        if (!item.txID) continue
        if (item.ret?.[0]?.contractRet !== 'SUCCESS') continue
        if (item.block_timestamp && minTimestampMs > 0 && item.block_timestamp < minTimestampMs) continue
        const contract = item.raw_data?.contract?.[0]
        if (contract?.type !== 'TransferContract') continue
        const val = BigInt(Math.round(Number(contract.parameter?.value?.amount ?? 0)))
        if (val < minExact || val > maxExact) continue
        const hash = normalizeCryptoTxHash('tron', item.txID)
        if (await input.isAlreadyClaimedTx(hash)) continue
        return { txHash: hash, receivedRaw: val, senderAddress: contract.parameter?.value?.owner_address ?? null }
      }
      return null
    }

    if (meta.chain === 'solana') {
      const sigs = (await jsonRpc<Array<{ signature: string; err: unknown; blockTime?: number | null }>>(
        solanaRpcUrl(),
        'getSignaturesForAddress',
        [destination, { limit: 12 }],
        fetchImpl,
      )) ?? []
      for (const entry of sigs) {
        if (entry.err) continue
        if (entry.blockTime && minTimestampMs > 0 && entry.blockTime * 1000 < minTimestampMs) continue
        if (await input.isAlreadyClaimedTx(entry.signature)) continue
        const check = await verifyCryptoTransactionOnChain(
          {
            assetKey: 'sol',
            txHash: entry.signature,
            destinationAddress: destination,
            expectedRawAmount: input.expectedRawAmount,
            createdAtIso: input.createdAtIso,
          },
          fetchImpl,
        )
        if (check.status === 'confirmed' && check.receivedRaw >= minExact && check.receivedRaw <= maxExact) {
          return { txHash: check.txHash, receivedRaw: check.receivedRaw, senderAddress: check.senderAddress }
        }
      }
      return null
    }

    if (meta.chain === 'base') {
      const latestHex = await jsonRpc<string>(baseRpcUrl(), 'eth_blockNumber', [], fetchImpl)
      const latest = BigInt(latestHex)
      // Base ~2s blocks: 750 blocks covers ~25 minutes
      const fromBlock = latest > 750n ? latest - 750n : 0n
      const logs =
        (await jsonRpc<Array<{ transactionHash?: string; data?: string }>>(
          baseRpcUrl(),
          'eth_getLogs',
          [
            {
              address: meta.contract,
              fromBlock: `0x${fromBlock.toString(16)}`,
              toBlock: 'latest',
              topics: [ERC20_TRANSFER_TOPIC, null, padEvmTopicAddress(destination)],
            },
          ],
          fetchImpl,
        )) ?? []
      for (let i = logs.length - 1; i >= 0; i -= 1) {
        const log = logs[i]
        if (!log?.transactionHash || typeof log.data !== 'string' || !log.data.startsWith('0x')) continue
        const val = BigInt(log.data)
        if (val < minExact || val > maxExact) continue
        const hash = normalizeCryptoTxHash('base', log.transactionHash)
        if (await input.isAlreadyClaimedTx(hash)) continue
        const verified = await verifyCryptoTransactionOnChain(
          {
            assetKey: 'usdc_base',
            txHash: hash,
            destinationAddress: destination,
            expectedRawAmount: input.expectedRawAmount,
            createdAtIso: input.createdAtIso,
          },
          fetchImpl,
        )
        if (verified.status === 'confirmed') {
          return { txHash: verified.txHash, receivedRaw: verified.receivedRaw, senderAddress: verified.senderAddress }
        }
      }
      return null
    }
  } catch {
    return null
  }
  return null
}
