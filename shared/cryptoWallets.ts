export type CryptoAssetKey = 'trx' | 'usdt_tron' | 'sol' | 'usdc_base'
export type CryptoChain = 'tron' | 'solana' | 'base'

export type CryptoAssetMeta = {
  key: CryptoAssetKey
  token: 'TRX' | 'USDT' | 'SOL' | 'USDC'
  network: string
  networkFull: string
  chain: CryptoChain
  decimals: number
  displayDecimals: number
  contract: string | null
  defaultAddress: string
  stablecoin: boolean
  accentColor: string
  explorerTxPrefix: string
}

export type CryptoWalletConfig = CryptoAssetMeta & {
  enabled: boolean
  address: string
}

export const CRYPTO_INVOICE_TTL_MINUTES = 20
export const CRYPTO_INVOICE_TTL_MS = CRYPTO_INVOICE_TTL_MINUTES * 60 * 1000

export const CRYPTO_ASSET_META: readonly CryptoAssetMeta[] = [
  {
    key: 'usdt_tron',
    token: 'USDT',
    network: 'TRC-20',
    networkFull: 'Tron (TRC-20)',
    chain: 'tron',
    decimals: 6,
    displayDecimals: 6,
    contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    defaultAddress: 'TXuc3CC6hkyrtfXvEXrrWrsfBBNunqhZNH',
    stablecoin: true,
    accentColor: '#26A17B',
    explorerTxPrefix: 'https://tronscan.org/#/transaction/',
  },
  {
    key: 'usdc_base',
    token: 'USDC',
    network: 'Base',
    networkFull: 'Base (ERC-20)',
    chain: 'base',
    decimals: 6,
    displayDecimals: 6,
    contract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    defaultAddress: '0xf26A9eeEdF40B45a391133605A7121c562030630',
    stablecoin: true,
    accentColor: '#2775CA',
    explorerTxPrefix: 'https://basescan.org/tx/',
  },
  {
    key: 'sol',
    token: 'SOL',
    network: 'Solana',
    networkFull: 'Solana (SOL)',
    chain: 'solana',
    decimals: 9,
    displayDecimals: 6,
    contract: null,
    defaultAddress: 'Bb2ncP3rfFdhhyhbeBGvpsjS1v66cxgpg1DV2euJ9L7h',
    stablecoin: false,
    accentColor: '#9945FF',
    explorerTxPrefix: 'https://solscan.io/tx/',
  },
  {
    key: 'trx',
    token: 'TRX',
    network: 'Tron',
    networkFull: 'Tron (TRX)',
    chain: 'tron',
    decimals: 6,
    displayDecimals: 4,
    contract: null,
    defaultAddress: 'TXuc3CC6hkyrtfXvEXrrWrsfBBNunqhZNH',
    stablecoin: false,
    accentColor: '#EF0027',
    explorerTxPrefix: 'https://tronscan.org/#/transaction/',
  },
] as const

const META_BY_KEY = new Map<CryptoAssetKey, CryptoAssetMeta>(
  CRYPTO_ASSET_META.map((item) => [item.key, item]),
)

export function getCryptoAssetMeta(key: string | null | undefined): CryptoAssetMeta | null {
  const norm = String(key ?? '').trim().toLowerCase() as CryptoAssetKey
  return META_BY_KEY.get(norm) ?? null
}

export function isCryptoAssetKey(key: string | null | undefined): key is CryptoAssetKey {
  return getCryptoAssetMeta(key) !== null
}

export function defaultCryptoWallets(): CryptoWalletConfig[] {
  return CRYPTO_ASSET_META.map((meta) => ({
    ...meta,
    enabled: true,
    address: meta.defaultAddress,
  }))
}

const TRON_ADDRESS_RE = /^T[1-9A-HJ-NP-Za-km-z]{33}$/
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/

export function isValidWalletAddressForChain(chain: CryptoChain, address: string): boolean {
  const clean = String(address ?? '').trim()
  if (!clean) return false
  if (chain === 'tron') return TRON_ADDRESS_RE.test(clean)
  if (chain === 'solana') return SOLANA_ADDRESS_RE.test(clean)
  if (chain === 'base') return EVM_ADDRESS_RE.test(clean)
  return false
}

const TRON_TX_RE = /^(0x)?[a-fA-F0-9]{64}$/
const SOLANA_TX_RE = /^[1-9A-HJ-NP-Za-km-z]{80,96}$/
const EVM_TX_RE = /^0x[a-fA-F0-9]{64}$/

export function normalizeCryptoTxHash(chain: CryptoChain, raw: string): string {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return ''
  if (chain === 'tron') {
    return trimmed.replace(/^0x/i, '').toLowerCase()
  }
  if (chain === 'base') {
    const body = trimmed.replace(/^0x/i, '').toLowerCase()
    return body.length === 64 ? `0x${body}` : trimmed.toLowerCase()
  }
  return trimmed
}

export function isValidCryptoTxHash(chain: CryptoChain, raw: string): boolean {
  const clean = normalizeCryptoTxHash(chain, raw)
  if (!clean) return false
  if (chain === 'tron') return /^[a-f0-9]{64}$/.test(clean) && TRON_TX_RE.test(clean)
  if (chain === 'solana') return SOLANA_TX_RE.test(clean)
  if (chain === 'base') return EVM_TX_RE.test(clean)
  return false
}

export function chainScopedSignatureKey(chain: CryptoChain, txHash: string): string {
  return `${chain}:${normalizeCryptoTxHash(chain, txHash)}`
}

export function buildExplorerTxUrl(assetKey: string | null | undefined, txHash: string | null | undefined): string | null {
  const meta = getCryptoAssetMeta(assetKey)
  const clean = String(txHash ?? '').trim()
  if (!meta || !clean) return null
  if (!isValidCryptoTxHash(meta.chain, clean)) return null
  return `${meta.explorerTxPrefix}${encodeURIComponent(normalizeCryptoTxHash(meta.chain, clean))}`
}
