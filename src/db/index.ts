import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import * as schema from './schema.js'

const { Pool, types } = pg

// Return PostgreSQL int8/bigint (OID 20) and numeric (OID 1700) as JS numbers for token/USD math parity.
types.setTypeParser(20, (val: string) => Number(val))
types.setTypeParser(1700, (val: string) => Number(val))

declare global {
  var _native1PostgresPool: pg.Pool | undefined
  var _native1PostgresUrl: string | undefined
  var _native1SchemaReadyPromise: Promise<void> | undefined
  var _native1SchemaReadyUrl: string | undefined
}

export function isTestSqliteOverride(): boolean {
  const isTestRunner =
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.execArgv.includes('--test') ||
    process.argv.some((arg) => arg.includes('/tests/') || arg.endsWith('.test.ts'))
  if (!isTestRunner) return false
  if (process.env.TEST_DATABASE_URL?.trim()) return false
  const envDbPath = process.env.DB_PATH?.trim()
  return Boolean(!envDbPath || envDbPath.includes('.sqlite') || envDbPath === ':memory:')
}

export function getPostgresUrl(): string {
  if (isTestSqliteOverride()) return ''
  const url = (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '').trim()
  if (!url || url === 'undefined' || url === 'null') return ''
  return url
}

export function isPostgresConfigured(): boolean {
  return Boolean(getPostgresUrl())
}

function resolveSslOption(connectionString: string): false | { rejectUnauthorized: boolean } {
  const mode = (process.env.PGSSLMODE || '').trim().toLowerCase()
  if (mode === 'disable') return false
  try {
    const parsed = new URL(connectionString)
    const host = parsed.hostname.toLowerCase()
    const sslParam = parsed.searchParams.get('sslmode')?.toLowerCase()
    if (sslParam === 'disable') return false
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1') {
      return sslParam === 'require' || sslParam === 'verify-full' ? { rejectUnauthorized: false } : false
    }
  } catch {
    // non-standard url, enable TLS safely
  }
  return { rejectUnauthorized: false }
}

export function getPostgresPool(): pg.Pool {
  const url = getPostgresUrl()
  if (!url) {
    throw new Error('DATABASE_URL is not configured')
  }
  if (!globalThis._native1PostgresPool || globalThis._native1PostgresUrl !== url) {
    if (globalThis._native1PostgresPool) {
      void globalThis._native1PostgresPool.end().catch(() => {})
    }
    const pool = new Pool({
      connectionString: url,
      ssl: resolveSslOption(url),
      max: Number(process.env.PG_POOL_MAX) || 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    })
    pool.on('error', (err) => {
      console.error('[postgres] Unexpected idle client error:', err)
    })
    globalThis._native1PostgresPool = pool
    globalThis._native1PostgresUrl = url
    globalThis._native1SchemaReadyPromise = undefined
    globalThis._native1SchemaReadyUrl = undefined
  }
  return globalThis._native1PostgresPool
}

export function getPgDb(): NodePgDatabase<typeof schema> {
  return drizzle(getPostgresPool(), { schema })
}

const POSTGRES_BOOTSTRAP_DDL = `
  CREATE TABLE IF NOT EXISTS admin_users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner',
    created_at TEXT NOT NULL,
    last_login_at TEXT
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    plan TEXT NOT NULL DEFAULT 'default',
    status TEXT NOT NULL DEFAULT 'active',
    balance_cents INTEGER NOT NULL DEFAULT 0,
    balance_tokens BIGINT NOT NULL DEFAULT 0,
    reserved_tokens BIGINT NOT NULL DEFAULT 0,
    restricted_tokens BIGINT NOT NULL DEFAULT 0,
    requests BIGINT NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    last_seen_at TEXT,
    password_hash TEXT,
    email_verified_at TEXT,
    google_sub TEXT,
    display_id INTEGER,
    telegram_id TEXT,
    telegram_username TEXT,
    telegram_bonus_claimed_at TEXT,
    telegram_verified_at TEXT,
    total_xp BIGINT NOT NULL DEFAULT 0,
    xp_tier TEXT NOT NULL DEFAULT 'Bronze',
    low_balance_notified_at TEXT,
    low_balance_alert_enabled INTEGER NOT NULL DEFAULT 0,
    low_balance_alert_levels TEXT DEFAULT '30m,20m,10m,5m',
    low_balance_alert_tokens BIGINT,
    budget_base_tokens BIGINT NOT NULL DEFAULT 0,
    budget_alert_notified INTEGER NOT NULL DEFAULT 0,
    balance_alert_mask INTEGER NOT NULL DEFAULT 15,
    auth_method TEXT NOT NULL DEFAULT 'email',
    rpm_plan TEXT NOT NULL DEFAULT 'free',
    rpm_expires_at TEXT,
    referral_code TEXT,
    referred_by TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users (google_sub) WHERE google_sub IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_display_id ON users (display_id) WHERE display_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code ON users (referral_code) WHERE referral_code IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users (referred_by);

  CREATE TABLE IF NOT EXISTS user_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_codes (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_codes (email, purpose, created_at);

  CREATE TABLE IF NOT EXISTS blocked_emails (
    email TEXT PRIMARY KEY,
    reason TEXT NOT NULL DEFAULT 'multiaccount',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS provider_accounts (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    label TEXT NOT NULL,
    status TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    secret_hint TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS provider_keys (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL DEFAULT 'apinex',
    email TEXT NOT NULL,
    secret TEXT NOT NULL UNIQUE,
    secret_hint TEXT NOT NULL,
    balance_tokens BIGINT NOT NULL DEFAULT 0,
    balance_usd_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    last_synced_at TEXT,
    last_error TEXT,
    low_balance_notified_at TEXT,
    low_balance_notified_json TEXT NOT NULL DEFAULT '{}',
    exhausted_notified_at TEXT,
    priority INTEGER NOT NULL DEFAULT 100,
    proxy_index INTEGER,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_provider_keys_provider ON provider_keys (provider);

  CREATE TABLE IF NOT EXISTS model_catalog (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    name TEXT NOT NULL,
    context_window TEXT NOT NULL,
    input_price_micros BIGINT NOT NULL,
    output_price_micros BIGINT NOT NULL,
    status TEXT NOT NULL,
    tags_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    upstream_id TEXT,
    upstream_provider TEXT NOT NULL DEFAULT 'apinex',
    token_weight DOUBLE PRECISION NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    health_override TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS pricing_rules (
    id TEXT PRIMARY KEY,
    model_id TEXT NOT NULL REFERENCES model_catalog(id) ON DELETE CASCADE,
    input_multiplier DOUBLE PRECISION NOT NULL,
    output_multiplier DOUBLE PRECISION NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS model_upstream_routes (
    model_id TEXT NOT NULL REFERENCES model_catalog(id) ON DELETE CASCADE,
    position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 5),
    upstream_provider TEXT NOT NULL,
    upstream_id TEXT NOT NULL,
    PRIMARY KEY (model_id, position)
  );
  CREATE INDEX IF NOT EXISTS idx_model_upstream_routes_model ON model_upstream_routes(model_id, position);

  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    secret_hash TEXT,
    secret TEXT,
    spend_limit_cents INTEGER,
    spent_cents INTEGER NOT NULL DEFAULT 0,
    spend_limit_tokens BIGINT,
    spent_tokens BIGINT NOT NULL DEFAULT 0,
    reserved_tokens BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );

  CREATE TABLE IF NOT EXISTS balance_transactions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    amount_tokens BIGINT NOT NULL DEFAULT 0,
    note TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS usage_events (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
    model_id TEXT,
    provider TEXT NOT NULL,
    input_tokens BIGINT NOT NULL,
    output_tokens BIGINT NOT NULL,
    cost_cents INTEGER NOT NULL,
    cost_tokens BIGINT NOT NULL DEFAULT 0,
    allowance_weight DOUBLE PRECISION NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_events_created ON usage_events (created_at);
  CREATE INDEX IF NOT EXISTS idx_usage_events_created_user ON usage_events (created_at, user_id);
  CREATE INDEX IF NOT EXISTS idx_usage_events_api_key ON usage_events (api_key_id);
  CREATE INDEX IF NOT EXISTS idx_usage_events_model_created ON usage_events (model_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_usage_events_user_created ON usage_events (user_id, created_at);

  CREATE TABLE IF NOT EXISTS token_reservations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    api_key_id TEXT NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
    model_id TEXT,
    path TEXT,
    reserved_tokens BIGINT NOT NULL DEFAULT 0,
    reserved_restricted_tokens BIGINT NOT NULL DEFAULT 0,
    restricted_credits_allowed INTEGER NOT NULL DEFAULT 1,
    charged_tokens BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    is_free_model INTEGER NOT NULL DEFAULT 0,
    free_hold_type TEXT,
    free_target_id TEXT,
    free_period_key TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    settled_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_token_reservations_user_open ON token_reservations (user_id, status);
  CREATE INDEX IF NOT EXISTS idx_token_reservations_key_open ON token_reservations (api_key_id, status);
  CREATE INDEX IF NOT EXISTS idx_token_reservations_expires ON token_reservations (status, expires_at);

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_email TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fcm_token TEXT NOT NULL UNIQUE,
    platform TEXT NOT NULL DEFAULT 'android',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_sent_at TEXT
  );
  CREATE INDEX IF NOT EXISTS notification_devices_user_idx ON notification_devices(user_id);

  CREATE TABLE IF NOT EXISTS notification_campaigns (
    id TEXT PRIMARY KEY,
    admin_id TEXT NOT NULL REFERENCES admin_users(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    url TEXT,
    audience TEXT NOT NULL,
    target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    sent_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS crypto_payments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL,
    status TEXT NOT NULL,
    invoice_id TEXT,
    invoice_url TEXT,
    payment_id TEXT,
    pay_currency TEXT,
    pay_amount TEXT,
    order_id TEXT NOT NULL UNIQUE,
    raw_status TEXT,
    actually_paid TEXT,
    credited_usd_cents INTEGER,
    credited_at TEXT,
    pay_address TEXT,
    pay_network TEXT,
    expected_raw_amount TEXT,
    token_contract TEXT,
    price_usd DOUBLE PRECISION,
    payer_wallet TEXT,
    sender_note TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS pay_address TEXT;
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS pay_network TEXT;
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS expected_raw_amount TEXT;
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS token_contract TEXT;
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS price_usd DOUBLE PRECISION;
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS payer_wallet TEXT;
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS sender_note TEXT;
  ALTER TABLE crypto_payments ADD COLUMN IF NOT EXISTS expires_at TEXT;

  CREATE TABLE IF NOT EXISTS subscription_payments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_key TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    asset TEXT,
    status TEXT NOT NULL,
    order_id TEXT NOT NULL UNIQUE,
    payment_id TEXT,
    payer_wallet TEXT,
    expected_raw_amount TEXT,
    token_mint TEXT,
    price_usd DOUBLE PRECISION,
    treasury TEXT,
    pay_amount TEXT,
    credited_at TEXT,
    subscription_id TEXT,
    raw_status TEXT,
    provider TEXT,
    plan_days INTEGER,
    plan_kind TEXT,
    plan_token_limit BIGINT,
    invoice_id TEXT,
    invoice_url TEXT,
    pay_network TEXT,
    sender_note TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS pay_network TEXT;
  ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS sender_note TEXT;
  ALTER TABLE subscription_payments ADD COLUMN IF NOT EXISTS expires_at TEXT;
  CREATE INDEX IF NOT EXISTS idx_subscription_payments_user ON subscription_payments (user_id, created_at);

  CREATE TABLE IF NOT EXISTS rpm_grants (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    rpm INTEGER NOT NULL,
    note TEXT,
    updated_at TEXT NOT NULL,
    expires_at TEXT
  );

  CREATE TABLE IF NOT EXISTS rpm_payments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_key TEXT NOT NULL,
    rpm INTEGER NOT NULL,
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL,
    order_id TEXT NOT NULL UNIQUE,
    payment_id TEXT,
    payer_wallet TEXT,
    expected_raw_amount TEXT,
    token_mint TEXT,
    price_usd DOUBLE PRECISION,
    treasury TEXT,
    pay_amount TEXT,
    raw_status TEXT,
    credited_at TEXT,
    provider TEXT DEFAULT 'paypal',
    invoice_id TEXT,
    invoice_url TEXT,
    asset TEXT,
    pay_network TEXT,
    sender_note TEXT,
    expires_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  ALTER TABLE rpm_payments ADD COLUMN IF NOT EXISTS asset TEXT;
  ALTER TABLE rpm_payments ADD COLUMN IF NOT EXISTS pay_network TEXT;
  ALTER TABLE rpm_payments ADD COLUMN IF NOT EXISTS sender_note TEXT;
  ALTER TABLE rpm_payments ADD COLUMN IF NOT EXISTS expires_at TEXT;
  CREATE INDEX IF NOT EXISTS idx_rpm_payments_user ON rpm_payments(user_id, created_at);

  CREATE TABLE IF NOT EXISTS wallet_purchases (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    source_ref TEXT NOT NULL UNIQUE,
    amount_cents INTEGER NOT NULL,
    amount_tokens BIGINT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wallet_purchases_user ON wallet_purchases(user_id, created_at);

  CREATE TABLE IF NOT EXISTS referral_rewards (
    referee_user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    referrer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payment_id TEXT NOT NULL,
    referrer_tokens BIGINT NOT NULL,
    referee_tokens BIGINT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer ON referral_rewards (referrer_user_id);

  CREATE TABLE IF NOT EXISTS promo_codes (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    reward_tokens BIGINT NOT NULL,
    reward_cents INTEGER NOT NULL DEFAULT 0,
    max_uses INTEGER NOT NULL,
    used_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    type TEXT NOT NULL DEFAULT 'balance',
    plan_key TEXT,
    redeemed_at TEXT,
    redeemed_by_user_id TEXT,
    custom_days INTEGER,
    custom_token_limit BIGINT,
    discount_mode TEXT,
    discount_value INTEGER,
    offer_unit TEXT,
    offer_amount INTEGER,
    bonus_target TEXT,
    bonus_percent INTEGER,
    bonus_duration_unit TEXT,
    bonus_duration_value INTEGER
  );

  CREATE TABLE IF NOT EXISTS promo_redemptions (
    promo_id TEXT NOT NULL REFERENCES promo_codes(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tokens BIGINT NOT NULL,
    usd_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    PRIMARY KEY (promo_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_promo_redemptions_user ON promo_redemptions (user_id);

  CREATE TABLE IF NOT EXISTS user_promo_bonuses (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    promo_id TEXT,
    target TEXT NOT NULL,
    bonus_percent INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_subscription_offers (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    promo_id TEXT,
    discount_mode TEXT NOT NULL,
    discount_value INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_extra_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pack_label TEXT NOT NULL,
    token_limit BIGINT NOT NULL DEFAULT 0,
    tokens_used BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    source TEXT NOT NULL,
    source_ref TEXT,
    price_cents INTEGER NOT NULL DEFAULT 0,
    depleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_extra_tokens_user ON user_extra_tokens(user_id, status);

  CREATE TABLE IF NOT EXISTS extra_token_payments (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pack_tokens BIGINT NOT NULL,
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL,
    order_id TEXT NOT NULL UNIQUE,
    payment_id TEXT,
    invoice_url TEXT,
    pay_amount TEXT,
    raw_status TEXT,
    credited_at TEXT,
    provider TEXT NOT NULL DEFAULT 'crypto',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_extra_token_payments_user ON extra_token_payments(user_id, created_at);

  CREATE TABLE IF NOT EXISTS free_tier_usage (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_key TEXT NOT NULL,
    tokens_used BIGINT NOT NULL DEFAULT 0,
    tokens_reserved BIGINT NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, period_key)
  );
  CREATE INDEX IF NOT EXISTS idx_free_tier_usage_period ON free_tier_usage(period_key);

  CREATE TABLE IF NOT EXISTS user_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan_key TEXT NOT NULL,
    plan_label TEXT NOT NULL,
    kind TEXT NOT NULL,
    token_limit BIGINT NOT NULL DEFAULT 0,
    tokens_used BIGINT NOT NULL DEFAULT 0,
    tokens_reserved BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    source TEXT NOT NULL,
    source_ref TEXT,
    price_cents INTEGER NOT NULL DEFAULT 0,
    started_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    expiry_warned_at TEXT,
    expired_notified_at TEXT,
    expiry_warn_24_at TEXT,
    expiry_warn_12_at TEXT,
    expiry_warn_3_at TEXT,
    usage_alert_step INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_subscriptions_user ON user_subscriptions(user_id, status, expires_at);
  CREATE INDEX IF NOT EXISTS idx_user_subscriptions_status ON user_subscriptions(status, expires_at);

  CREATE TABLE IF NOT EXISTS restricted_credit_ledger (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    amount_tokens BIGINT NOT NULL,
    source TEXT NOT NULL,
    source_ref TEXT NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(source, source_ref)
  );
  CREATE INDEX IF NOT EXISTS idx_restricted_credit_user ON restricted_credit_ledger(user_id, created_at);

  CREATE TABLE IF NOT EXISTS used_payment_signatures (
    signature TEXT PRIMARY KEY,
    flow TEXT NOT NULL,
    payment_id TEXT NOT NULL,
    user_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_used_payment_signatures_payment ON used_payment_signatures(payment_id);

  CREATE TABLE IF NOT EXISTS user_level_progress (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    level INTEGER NOT NULL DEFAULT 1,
    progress_cents INTEGER NOT NULL DEFAULT 0,
    seen_level INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS level_spend_credits (
    source_ref TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS promo_events (
    id TEXT PRIMARY KEY,
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    token_limit BIGINT NOT NULL,
    tokens_used BIGINT NOT NULL DEFAULT 0,
    min_topup_cents INTEGER NOT NULL,
    cooldown_until TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS promo_event_models (
    event_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    discount_pct INTEGER NOT NULL,
    PRIMARY KEY (event_id, model_id)
  );

  CREATE TABLE IF NOT EXISTS promo_event_qualifications (
    event_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    topup_cents INTEGER NOT NULL,
    qualified_at TEXT NOT NULL,
    PRIMARY KEY (event_id, user_id)
  );
`

export async function ensurePostgresSchema(): Promise<void> {
  const url = getPostgresUrl()
  if (!url) return
  if (globalThis._native1SchemaReadyPromise && globalThis._native1SchemaReadyUrl === url) {
    return globalThis._native1SchemaReadyPromise
  }
  const initPromise = (async () => {
    const pool = getPostgresPool()
    await pool.query(POSTGRES_BOOTSTRAP_DDL)
  })().catch((err) => {
    globalThis._native1SchemaReadyPromise = undefined
    globalThis._native1SchemaReadyUrl = undefined
    throw err
  })
  globalThis._native1SchemaReadyPromise = initPromise
  globalThis._native1SchemaReadyUrl = url
  return initPromise
}
