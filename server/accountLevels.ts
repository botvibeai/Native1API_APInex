import { db, getSetting, id, nowIso, setSetting } from './db.js'
import {
  DEFAULT_LEVELS,
  applyLevelTopup,
  normalizeLevels,
  progressTowardNext,
  type LevelConfig,
  type LevelProgress,
} from '../shared/levels.js'

const SETTINGS_KEY = 'account_level_settings'

export type AccountLevelState = LevelProgress & {
  progressCents: number
  celebrateLevel: number | null
}

type ProgressRow = {
  user_id: string
  level: number
  progress_cents: number
  seen_level: number
}

export async function getLevelSettings(): Promise<LevelConfig[]> {
  const raw = await getSetting(SETTINGS_KEY, '')
  if (!raw) return DEFAULT_LEVELS.map((row) => ({ ...row }))
  try {
    return normalizeLevels(JSON.parse(raw))
  } catch {
    return DEFAULT_LEVELS.map((row) => ({ ...row }))
  }
}

export async function saveLevelSettings(input: unknown): Promise<LevelConfig[]> {
  const levels = normalizeLevels(input)
  for (const row of levels) {
    if (row.level > 1 && (!Number.isFinite(row.topupUsd) || row.topupUsd < 0.01)) {
      throw new Error(`Level ${row.level} needs a top-up of at least $0.01`)
    }
    if (!Number.isFinite(row.weight) || row.weight <= 0 || row.weight > 100) {
      throw new Error(`Level ${row.level} multiplier must be between 0 and 100`)
    }
  }
  await setSetting(SETTINGS_KEY, JSON.stringify(levels))
  return levels
}

async function loadRow(userId: string): Promise<ProgressRow> {
  const select = db.prepare(
    `SELECT user_id, level, progress_cents, seen_level FROM user_level_progress WHERE user_id = ?`,
  )
  const row = (await select.get(userId)) as ProgressRow | undefined
  if (row) return row

  await db
    .prepare(
      `INSERT OR IGNORE INTO user_level_progress (user_id, level, progress_cents, seen_level, updated_at)
       VALUES (?, 1, 0, 1, ?)`,
    )
    .run(userId, nowIso())

  return (
    ((await select.get(userId)) as ProgressRow | undefined) ?? {
      user_id: userId,
      level: 1,
      progress_cents: 0,
      seen_level: 1,
    }
  )
}

async function toState(row: ProgressRow, levels?: LevelConfig[]): Promise<AccountLevelState> {
  const resolvedLevels = levels ?? (await getLevelSettings())
  const progress = progressTowardNext(row.level, row.progress_cents, resolvedLevels)
  const celebrate = row.level > row.seen_level && row.level > 1 ? row.level : null
  return {
    ...progress,
    progressCents: row.progress_cents,
    celebrateLevel: celebrate,
  }
}

export async function getAccountLevel(userId: string): Promise<AccountLevelState> {
  return toState(await loadRow(userId))
}

export async function freeModelWeightForUser(userId: string) {
  return (await getAccountLevel(userId)).weight
}

/**
 * Count a real payment toward the next level. `sourceRef` must be stable so
 * retries and webhook replays do not double-count.
 */
export async function recordLevelSpend(input: {
  userId: string
  amountCents: number
  sourceRef: string
}) {
  const userId = String(input.userId || '').trim()
  const sourceRef = String(input.sourceRef || '').trim()
  const amountCents = Math.round(Number(input.amountCents) || 0)
  if (!userId || !sourceRef || amountCents < 1) return getAccountLevel(userId || 'missing')

  const levels = await getLevelSettings()
  await db.transaction(async () => {
    const existing = (await db
      .prepare(`SELECT source_ref FROM level_spend_credits WHERE source_ref = ?`)
      .get(sourceRef)) as { source_ref: string } | undefined
    if (existing) return null

    const current = await loadRow(userId)
    const next = applyLevelTopup(current.level, current.progress_cents, amountCents, levels)
    await db
      .prepare(
        `INSERT INTO level_spend_credits (source_ref, user_id, amount_cents, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(sourceRef, userId, amountCents, nowIso())
    await db
      .prepare(
        `UPDATE user_level_progress
         SET level = ?, progress_cents = ?, updated_at = ?
         WHERE user_id = ?`,
      )
      .run(next.level, next.progressCents, nowIso(), userId)
    return next
  })()

  return getAccountLevel(userId)
}

export async function ackLevelCelebration(userId: string) {
  const row = await loadRow(userId)
  if (row.seen_level < row.level) {
    await db
      .prepare(`UPDATE user_level_progress SET seen_level = ?, updated_at = ? WHERE user_id = ?`)
      .run(row.level, nowIso(), userId)
  }
  return getAccountLevel(userId)
}

/** Test/admin helper. Not used by customer checkout. */
export async function setAccountLevelForTests(userId: string, level: number, progressCents = 0) {
  await loadRow(userId)
  await db
    .prepare(
      `UPDATE user_level_progress SET level = ?, progress_cents = ?, seen_level = ?, updated_at = ? WHERE user_id = ?`,
    )
    .run(level, progressCents, level, nowIso(), userId)
  return getAccountLevel(userId)
}

export function levelSourceRef(prefix: string, paymentId: string) {
  return `${prefix}:${paymentId || id('lvl')}`
}
