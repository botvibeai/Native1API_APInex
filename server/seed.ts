import { db, id, nowIso, getSetting, setSetting } from './db.js'
import { hashPassword, verifyPassword } from './auth.js'
import { APINEX_CATALOG_DEFAULTS, secretHint } from './providerKeys.js'

const adminEmail = 'admin@localhost'

export function ensureAdminUser() {
  const adminPassword = (process.env.ADMIN_PASSWORD ?? '').trim()
  if (!adminPassword) {
    console.warn('ADMIN_PASSWORD is not set; admin login is disabled until it is configured.')
    return
  }
  const timestamp = nowIso()
  const passwordHash = hashPassword(adminPassword)

  const existing = db
    .prepare('SELECT id, password_hash FROM admin_users WHERE email = ?')
    .get(adminEmail) as { id: string; password_hash?: string } | undefined
  if (existing) {
    const passwordChanged = !existing.password_hash || !verifyPassword(adminPassword, existing.password_hash)
    if (passwordChanged) {
      db.prepare('UPDATE admin_users SET password_hash = ?, role = ? WHERE id = ?').run(
        passwordHash,
        'owner',
        existing.id,
      )
      // D39: Immediately revoke all existing sessions if admin password was rotated
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id)
    } else {
      db.prepare('UPDATE admin_users SET role = ? WHERE id = ?').run('owner', existing.id)
    }
    return
  }

  // Migrate away from any previous local admin account.
  db.prepare('DELETE FROM sessions').run()
  db.prepare('DELETE FROM admin_users').run()
  db.prepare(
    'INSERT INTO admin_users (id, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
  ).run(id('admin'), adminEmail, passwordHash, 'owner', timestamp)
}

function catalogAppearsUnscaledOneX(): boolean {
  const rows = db
    .prepare("SELECT id, input_price_micros FROM model_catalog WHERE LOWER(provider) != 'free' AND id NOT LIKE 'free/%'")
    .all() as Array<{ id: string; input_price_micros: number }>
  let checked = 0
  let oneXMatches = 0
  for (const row of rows) {
    const spec = APINEX_CATALOG_DEFAULTS[row.id]
    if (!spec || spec.dollarsPer1M <= 0) continue
    checked += 1
    const baseMicros = Math.round(spec.dollarsPer1M * 1_000_000)
    if (Math.abs((Number(row.input_price_micros) || 0) - baseMicros) <= 2) {
      oneXMatches += 1
    }
  }
  return checked >= 3 && oneXMatches >= Math.ceil(checked * 0.7)
}

export function applyPriceMultiplierToCatalog(multiplier: number, previousMultiplier = 5.0): number {
  const models = db
    .prepare("SELECT id, provider, input_price_micros, output_price_micros FROM model_catalog WHERE LOWER(provider) != 'free' AND id NOT LIKE 'free/%'")
    .all() as Array<{ id: string; provider: string; input_price_micros: number; output_price_micros: number }>

  const updateStmt = db.prepare('UPDATE model_catalog SET input_price_micros = ?, output_price_micros = ? WHERE id = ?')
  const ratio = previousMultiplier > 0 ? multiplier / previousMultiplier : 1
  let updated = 0

  db.transaction(() => {
    for (const m of models) {
      const spec = APINEX_CATALOG_DEFAULTS[m.id]
      if (spec) {
        const inMicros = Math.round(spec.dollarsPer1M * multiplier * 1_000_000)
        const outMicros = Math.round((spec.outputDollarsPer1M ?? spec.dollarsPer1M) * multiplier * 1_000_000)
        updateStmt.run(inMicros, outMicros, m.id)
        updated += 1
      } else if (ratio > 0 && ratio !== 1) {
        const inMicros = Math.max(0, Math.round((Number(m.input_price_micros) || 0) * ratio))
        const outMicros = Math.max(0, Math.round((Number(m.output_price_micros) || 0) * ratio))
        updateStmt.run(inMicros, outMicros, m.id)
        updated += 1
      }
    }
  })()

  return updated
}

export function ensureUpstreamAndPricing() {
  const envUpstreamKey = (process.env.UPSTREAM_API_KEY ?? '').trim()
  if (envUpstreamKey) {
    const existingBySecret = db
      .prepare('SELECT id, provider, status FROM provider_keys WHERE secret = ?')
      .get(envUpstreamKey) as { id: string; provider: string; status: string } | undefined

    if (!existingBySecret) {
      db.prepare(`
        INSERT INTO provider_keys
          (id, provider, email, secret, secret_hint, balance_tokens, balance_usd_cents, status,
           last_synced_at, last_error, low_balance_notified_at, low_balance_notified_json, priority, proxy_index, meta_json, created_at)
        VALUES (?, 'apinex', 'master@upstream', ?, ?, 0, 0, 'active', NULL, NULL, NULL, '{}', 1, NULL, '{}', ?)
      `).run(id('pkey'), envUpstreamKey, secretHint(envUpstreamKey), nowIso())
      console.log('[seed] Configured master UPSTREAM_API_KEY from environment into active provider pool')
    }
  }

  const envBaseUrl = (process.env.UPSTREAM_BASE_URL ?? '').trim().replace(/\/+$/, '')
  if (envBaseUrl) {
    const lastSyncedUrl = getSetting('upstream_base_url_env_synced')
    const currentUrl = getSetting('upstream_base_url')
    if (!currentUrl || lastSyncedUrl !== envBaseUrl) {
      setSetting('upstream_base_url', envBaseUrl)
      setSetting('upstream_base_url_env_synced', envBaseUrl)
      console.log(`[seed] Saved UPSTREAM_BASE_URL=${envBaseUrl}`)
    }
  }

  const envMultiplier = Number(process.env.PRICE_MULTIPLIER)
  const migratedFiveX = Boolean(getSetting('pricing_5x_default_v1'))

  if (Number.isFinite(envMultiplier) && envMultiplier >= 1 && envMultiplier <= 50) {
    const nextStr = String(envMultiplier)
    const currentStr = getSetting('price_multiplier')
    const lastSyncedStr = getSetting('price_multiplier_env_synced')
    const unscaled = catalogAppearsUnscaledOneX()

    if (!migratedFiveX && (currentStr === '2.65' || (!currentStr && unscaled))) {
      const prevNum = unscaled ? 1 : Number(currentStr) || 2.65
      setSetting('pricing_5x_default_v1', '1')
      setSetting('price_multiplier', '5')
      setSetting('price_multiplier_env_synced', nextStr)
      const updated = applyPriceMultiplierToCatalog(5, prevNum)
      console.log(`[seed] Upgraded legacy catalog pricing to 5x (${updated} models updated)`)
    } else if (!currentStr) {
      setSetting('price_multiplier', nextStr)
      setSetting('price_multiplier_env_synced', nextStr)
      setSetting('pricing_5x_default_v1', '1')
      if (unscaled && envMultiplier > 1) {
        const updated = applyPriceMultiplierToCatalog(envMultiplier, 1)
        console.log(`[seed] Applied PRICE_MULTIPLIER=${envMultiplier}x to ${updated} unscaled models`)
      } else {
        console.log(`[seed] Saved PRICE_MULTIPLIER=${envMultiplier}`)
      }
    } else if (lastSyncedStr !== nextStr) {
      const prevNum = unscaled ? 1 : Number(currentStr) || 5.0
      setSetting('price_multiplier', nextStr)
      setSetting('price_multiplier_env_synced', nextStr)
      setSetting('pricing_5x_default_v1', '1')
      if (prevNum !== envMultiplier || unscaled) {
        const updated = applyPriceMultiplierToCatalog(envMultiplier, prevNum)
        console.log(`[seed] Applied updated PRICE_MULTIPLIER=${envMultiplier}x (was ${prevNum}x) to ${updated} models`)
      }
    } else if (unscaled && (Number(currentStr) || envMultiplier) > 1) {
      const targetMult = Number(currentStr) || envMultiplier
      const updated = applyPriceMultiplierToCatalog(targetMult, 1)
      console.log(`[seed] Repaired ${updated} unscaled 1x catalog models to ${targetMult}x`)
    }
  } else if (!migratedFiveX) {
    const currentStr = getSetting('price_multiplier')
    const unscaled = catalogAppearsUnscaledOneX()
    setSetting('pricing_5x_default_v1', '1')
    if (!currentStr || currentStr === '2.65' || unscaled) {
      const prevNum = unscaled ? 1 : Number(currentStr) || 5.0
      setSetting('price_multiplier', '5')
      setSetting('price_multiplier_env_synced', '5')
      const updated = applyPriceMultiplierToCatalog(5, prevNum)
      console.log(`[seed] Migrated default catalog pricing to 5x (${updated} models updated)`)
    }
  }
}

export function ensureDefaultModels() {
  const count = (db.prepare('SELECT COUNT(*) as n FROM model_catalog').get() as { n: number })?.n ?? 0
  if (count > 0) return

  const multiplier = Number(getSetting('price_multiplier', process.env.PRICE_MULTIPLIER || '5.0')) || 5.0
  const insert = db.prepare(`
    INSERT INTO model_catalog
      (id, provider, name, context_window, input_price_micros, output_price_micros, status, tags_json, created_at, upstream_id, upstream_provider, token_weight, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, 'active', '[]', ?, ?, 'apinex', ?, ?)
  `)

  let order = 10
  const now = nowIso()
  db.transaction(() => {
    for (const [modelId, spec] of Object.entries(APINEX_CATALOG_DEFAULTS)) {
      const isFree = spec.provider === 'Free'
      const inMicros = isFree ? 0 : Math.round(spec.dollarsPer1M * multiplier * 1_000_000)
      const outMicros = isFree ? 0 : Math.round((spec.outputDollarsPer1M ?? spec.dollarsPer1M) * multiplier * 1_000_000)
      insert.run(modelId, spec.provider, spec.name, spec.contextWindow, inMicros, outMicros, now, modelId, spec.tokenWeight, order)
      order += 10
    }
  })()
  console.log(`[seed] Populated ${Object.keys(APINEX_CATALOG_DEFAULTS).length} default models into catalog with multiplier ${multiplier}x`)
}

ensureAdminUser()
ensureUpstreamAndPricing()
ensureDefaultModels()

if (process.argv[1]?.includes('seed')) {
  console.log(`Admin ready: ${adminEmail}`)
  console.log(`Database: ${process.env.DB_PATH ?? './data/gateway.sqlite'}`)
}
