import { db, id, nowIso, tableExists } from './db.js'

export async function getRestrictedTokens(userId: string) {
  const row = (await db
    .prepare(`SELECT COALESCE(restricted_tokens, 0) AS tokens FROM users WHERE id = ?`)
    .get(userId)) as { tokens: number } | undefined
  return Math.max(0, Math.floor(Number(row?.tokens) || 0))
}

export async function creditRestrictedTokens(input: {
  userId: string
  tokens: number
  source: string
  sourceRef: string
  note: string
}) {
  const tokens = Math.max(0, Math.floor(Number(input.tokens) || 0))
  if (tokens <= 0) return { credited: false, tokens: 0 }

  return db.transaction(async () => {
    const inserted = await db
      .prepare(
        `INSERT OR IGNORE INTO restricted_credit_ledger
          (id, user_id, amount_tokens, source, source_ref, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id('rcredit'), input.userId, tokens, input.source, input.sourceRef, input.note, nowIso())
    if (inserted.changes !== 1) return { credited: false, tokens: 0 }

    await db
      .prepare(
        `UPDATE users
         SET balance_tokens = balance_tokens + ?,
             restricted_tokens = COALESCE(restricted_tokens, 0) + ?
         WHERE id = ?`,
      )
      .run(tokens, tokens, input.userId)
    return { credited: true, tokens }
  })()
}

/** API/tools-only debit. Restricted tokens are consumed before regular balance. */
export async function debitApiTokens(userId: string, amount: number) {
  const tokens = Math.max(0, Math.floor(Number(amount) || 0))
  if (tokens <= 0) return { ok: true as const, restrictedUsed: 0, regularUsed: 0 }

  return db.transaction(async () => {
    const user = (await db
      .prepare(
        `SELECT balance_tokens, COALESCE(restricted_tokens, 0) AS restricted_tokens
         FROM users WHERE id = ?`,
      )
      .get(userId)) as { balance_tokens: number; restricted_tokens: number } | undefined
    if (!user || user.balance_tokens < tokens) {
      return { ok: false as const, restrictedUsed: 0, regularUsed: 0 }
    }
    const restrictedUsed = Math.min(tokens, Math.max(0, user.restricted_tokens))
    const result = await db
      .prepare(
        `UPDATE users
         SET balance_tokens = balance_tokens - ?,
             restricted_tokens = MAX(0, COALESCE(restricted_tokens, 0) - ?)
         WHERE id = ? AND balance_tokens >= ?`,
      )
      .run(tokens, restrictedUsed, userId, tokens)
    if (result.changes !== 1) {
      return { ok: false as const, restrictedUsed: 0, regularUsed: 0 }
    }
    return { ok: true as const, restrictedUsed, regularUsed: tokens - restrictedUsed }
  })()
}

export async function debitRegularTokens(userId: string, amount: number) {
  const tokens = Math.max(0, Math.floor(Number(amount) || 0))
  if (tokens <= 0) return { ok: true as const }
  const result = await db
    .prepare(
      `UPDATE users
       SET balance_tokens = balance_tokens - ?
       WHERE id = ? AND balance_tokens - COALESCE(restricted_tokens, 0) >= ?`,
    )
    .run(tokens, userId, tokens)
  return result.changes === 1 ? { ok: true as const } : { ok: false as const }
}

export async function regularSpendableTokens(userId: string) {
  const row = (await db
    .prepare(
      `SELECT balance_tokens, COALESCE(restricted_tokens, 0) AS restricted_tokens
       FROM users WHERE id = ?`,
    )
    .get(userId)) as { balance_tokens: number; restricted_tokens: number } | undefined
  if (!row) return 0
  return Math.max(0, Math.floor(row.balance_tokens - row.restricted_tokens))
}

export async function hasUserTopup(userId: string): Promise<boolean> {
  const parts: string[] = []
  const params: unknown[] = []

  if (await tableExists('crypto_payments')) {
    parts.push(
      `SELECT 1 AS ok FROM crypto_payments WHERE user_id = ? AND (credited_at IS NOT NULL OR lower(status) IN ('finished', 'confirmed'))`,
    )
    params.push(userId)
  }
  if (await tableExists('balance_transactions')) {
    parts.push(
      `SELECT 1 AS ok FROM balance_transactions WHERE user_id = ? AND type IN ('top_up', 'adjustment') AND (amount_cents > 0 OR amount_tokens > 0) AND status = 'completed'`,
    )
    params.push(userId)
  }
  if (await tableExists('subscription_payments')) {
    parts.push(
      `SELECT 1 AS ok FROM subscription_payments WHERE user_id = ? AND (credited_at IS NOT NULL OR lower(status) IN ('finished', 'confirmed'))`,
    )
    params.push(userId)
  }
  if (await tableExists('nft_payments')) {
    parts.push(
      `SELECT 1 AS ok FROM nft_payments WHERE user_id = ? AND (credited_at IS NOT NULL OR lower(status) IN ('finished', 'confirmed'))`,
    )
    params.push(userId)
  }

  if (parts.length === 0) return false

  const query = `SELECT 1 AS ok FROM (${parts.join(' UNION ALL ')}) sub LIMIT 1`
  const row = (await db.prepare(query).get(...params)) as { ok: number } | undefined
  return Boolean(row?.ok)
}
