import { db, nowIso, tableExists } from './db.js'

export type PaymentFlow = 'topup' | 'subscription' | 'rpm'

let backfillPromise: Promise<void> | null = null

export async function ensurePaymentSignatureBackfill(): Promise<void> {
  if (backfillPromise) return backfillPromise
  backfillPromise = (async () => {
    const sources: Array<{ flow: PaymentFlow; table: string }> = [
      { flow: 'topup', table: 'crypto_payments' },
      { flow: 'subscription', table: 'subscription_payments' },
      { flow: 'rpm', table: 'rpm_payments' },
    ]
    const claim = db.prepare(
      `INSERT OR IGNORE INTO used_payment_signatures
        (signature, flow, payment_id, user_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    for (const source of sources) {
      try {
        if (!(await tableExists(source.table))) continue
        const columns = (await db.prepare(`PRAGMA table_info(${source.table})`).all()) as Array<{
          name: string
        }>
        const names = new Set(columns.map((column) => column.name))
        if (!names.has('payment_id') || !names.has('credited_at')) continue
        let onChainFilter = '1 = 1'
        if (names.has('provider') && names.has('asset')) {
          onChainFilter = `(provider = 'solana' OR asset = 'SOL')`
        } else if (names.has('provider')) {
          onChainFilter = `provider = 'solana'`
        } else if (names.has('asset')) {
          onChainFilter = `asset = 'SOL'`
        }
        const rows = (await db
          .prepare(
            `SELECT id, payment_id, ${names.has('user_id') ? 'user_id' : 'NULL AS user_id'}, credited_at
             FROM ${source.table}
             WHERE credited_at IS NOT NULL
               AND payment_id IS NOT NULL
               AND TRIM(payment_id) != ''
               AND ${onChainFilter}`,
          )
          .all()) as Array<{
          id: string
          payment_id: string
          user_id: string | null
          credited_at: string
        }>
        if (rows.length === 0) continue
        await db.transaction(async () => {
          for (const row of rows) {
            await claim.run(row.payment_id, source.flow, row.id, row.user_id, row.credited_at)
          }
        })()
      } catch {
        // Never block runtime on legacy backfill checks.
      }
    }
  })().catch(() => {
    backfillPromise = null
  })
  return backfillPromise
}

/** Thrown from inside a crediting transaction so the whole credit rolls back. */
export class PaymentSignatureConflictError extends Error {
  readonly conflict: { flow: PaymentFlow; paymentId: string }

  constructor(conflict: { flow: PaymentFlow; paymentId: string }) {
    super('This transaction was already used for another payment')
    this.name = 'PaymentSignatureConflictError'
    this.conflict = conflict
  }
}

export type SignatureClaim = {
  signature: string
  flow: PaymentFlow
  paymentId: string
  userId: string | null
  createdAt: string
}

export async function findSignatureClaim(signature: string): Promise<SignatureClaim | null> {
  await ensurePaymentSignatureBackfill()
  const sig = signature.trim()
  if (!sig) return null
  const row = (await db
    .prepare(
      `SELECT signature, flow, payment_id, user_id, created_at
       FROM used_payment_signatures WHERE signature = ?`,
    )
    .get(sig)) as
    | {
        signature: string
        flow: string
        payment_id: string
        user_id: string | null
        created_at: string
      }
    | undefined
  if (!row) return null
  return {
    signature: row.signature,
    flow: row.flow as PaymentFlow,
    paymentId: row.payment_id,
    userId: row.user_id,
    createdAt: row.created_at,
  }
}

export async function signatureConflict(
  signature: string,
  paymentId: string,
): Promise<SignatureClaim | null> {
  const existing = await findSignatureClaim(signature)
  if (!existing) return null
  if (existing.paymentId === paymentId) return null
  return existing
}

export async function claimPaymentSignature(input: {
  signature: string
  flow: PaymentFlow
  paymentId: string
  userId?: string | null
}): Promise<{ ok: true } | { ok: false; conflict: SignatureClaim }> {
  await ensurePaymentSignatureBackfill()
  const signature = input.signature.trim()
  if (!signature) return { ok: true }

  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO used_payment_signatures
        (signature, flow, payment_id, user_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(signature, input.flow, input.paymentId, input.userId ?? null, nowIso())
  if (inserted.changes === 1) return { ok: true }

  const existing = await findSignatureClaim(signature)
  if (!existing || existing.paymentId === input.paymentId) return { ok: true }
  return { ok: false, conflict: existing }
}

export async function claimPaymentSignatureOrThrow(input: {
  signature: string
  flow: PaymentFlow
  paymentId: string
  userId?: string | null
}) {
  const signature = String(input.signature || '').trim()
  if (!signature) {
    throw new Error('Transaction signature required')
  }
  const claim = await claimPaymentSignature({
    ...input,
    signature,
  })
  if (!claim.ok) {
    throw new PaymentSignatureConflictError({
      flow: claim.conflict.flow,
      paymentId: claim.conflict.paymentId,
    })
  }
}
