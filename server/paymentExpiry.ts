import { db, nowIso, tableExists } from './db.js'

export const PAYMENT_TTL_MS = 15 * 60 * 1000
export const PAYMENT_TTL_MINUTES = 15
export const MAX_INVOICES_PER_WINDOW = 7

const PAYMENT_TABLES = [
  'crypto_payments',
  'subscription_payments',
] as const

const OPEN_PAYMENT_STATUSES = ['waiting', 'confirming', 'partially_paid', 'sending'] as const

/** Mark stale open invoices past their expiry window as expired. */
export async function expireStalePaymentInvoices(now = new Date()) {
  const cutoff = new Date(now.getTime() - PAYMENT_TTL_MS).toISOString()
  const updatedAt = now.toISOString()
  let expired = 0

  for (const table of PAYMENT_TABLES) {
    if (!(await tableExists(table))) continue
    const placeholders = OPEN_PAYMENT_STATUSES.map(() => '?').join(', ')
    try {
      const result = await db
        .prepare(
          `UPDATE ${table}
           SET status = 'expired', raw_status = 'expired', updated_at = ?
           WHERE credited_at IS NULL
             AND status IN (${placeholders})
             AND NOT (COALESCE(provider, '') = 'crypto' AND status = 'confirming')
             AND (
               (expires_at IS NOT NULL AND expires_at <= ?)
               OR (expires_at IS NULL AND created_at <= ?)
             )`,
        )
        .run(updatedAt, ...OPEN_PAYMENT_STATUSES, updatedAt, cutoff)
      expired += result.changes
    } catch {
      const result = await db
        .prepare(
          `UPDATE ${table}
           SET status = 'expired', raw_status = 'expired', updated_at = ?
           WHERE credited_at IS NULL
             AND status IN (${placeholders})
             AND created_at <= ?`,
        )
        .run(updatedAt, ...OPEN_PAYMENT_STATUSES, cutoff)
      expired += result.changes
    }
  }

  if (await tableExists('rpm_payments')) {
    try {
      const result = await db
        .prepare(
          `UPDATE rpm_payments
           SET status = 'expired', raw_status = 'expired', updated_at = ?
           WHERE credited_at IS NULL
             AND provider = 'crypto'
             AND status IN ('waiting', 'partially_paid')
             AND expires_at IS NOT NULL
             AND expires_at <= ?`,
        )
        .run(updatedAt, updatedAt)
      expired += result.changes
    } catch {
      // ignore on pre-migration schema
    }
  }

  return expired
}

let timer: ReturnType<typeof setInterval> | null = null

/** Sweep periodically independent of UI polling, deferring initial tick cleanly. */
export function startPaymentInvoiceExpiryJob() {
  if (timer) return
  const run = async () => {
    try {
      const expired = await expireStalePaymentInvoices()
      if (expired > 0) console.log(`[payment-expiry] expired ${expired} stale invoice(s) at ${nowIso()}`)
    } catch (error) {
      console.error('[payment-expiry] failed', error)
    }
  }
  const initial = setTimeout(() => {
    void run()
  }, 5_000)
  initial.unref?.()
  timer = setInterval(() => {
    void run()
  }, 60_000)
  timer.unref?.()
}
