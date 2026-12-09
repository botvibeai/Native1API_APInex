import Database from 'better-sqlite3';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { ensurePostgresSchema, getPgDb, getPostgresPool, isPostgresConfigured, isTestSqliteOverride, } from '../src/db/index.js';
export { getPgDb, getPostgresPool, isPostgresConfigured };
const statsWorker = process.env.STATS_WORKER === '1';
const usePostgres = isPostgresConfigured();
const isTestRunner = Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.execArgv.includes('--test') ||
    process.argv.some((arg) => arg.includes('/tests/') || arg.endsWith('.test.ts'));
const envDbPath = process.env.DB_PATH;
const useTempTestDb = isTestRunner && (!envDbPath || envDbPath.includes('gateway.sqlite'));
const rawDbPath = usePostgres
    ? ':postgres:'
    : useTempTestDb
        ? join(tmpdir(), `gateway-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`)
        : (envDbPath ?? './data/gateway.sqlite');
export const dbPath = rawDbPath === ':memory:' || rawDbPath === ':postgres:' ? rawDbPath : resolve(rawDbPath);
let sqliteInstance = null;
let sqliteInitDone = false;
function getSqlite() {
    if (sqliteInstance)
        return sqliteInstance;
    if (dbPath !== ':memory:' && dbPath !== ':postgres:') {
        mkdirSync(dirname(dbPath), { recursive: true });
    }
    const instance = new Database(dbPath === ':postgres:' ? ':memory:' : dbPath, statsWorker ? { readonly: true, fileMustExist: true } : {});
    if (statsWorker) {
        instance.pragma('busy_timeout = 3000');
        instance.pragma('query_only = ON');
    }
    else {
        instance.pragma('journal_mode = WAL');
        instance.pragma('synchronous = NORMAL');
        instance.pragma('busy_timeout = 5000');
        instance.pragma('foreign_keys = ON');
        const checkpointTimer = setInterval(() => {
            try {
                instance.pragma('wal_checkpoint(PASSIVE)');
            }
            catch {
                /* retry next pass */
            }
        }, 15_000);
        checkpointTimer.unref?.();
    }
    sqliteInstance = instance;
    if (!sqliteInitDone && !statsWorker) {
        sqliteInitDone = true;
        initSqliteSchema(instance);
    }
    return instance;
}
function initSqliteSchema(s) {
    s.exec(`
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
      balance_tokens INTEGER NOT NULL DEFAULT 0,
      reserved_tokens INTEGER NOT NULL DEFAULT 0,
      restricted_tokens INTEGER NOT NULL DEFAULT 0,
      requests INTEGER NOT NULL DEFAULT 0,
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
      total_xp INTEGER NOT NULL DEFAULT 0,
      xp_tier TEXT NOT NULL DEFAULT 'Bronze',
      low_balance_notified_at TEXT,
      low_balance_alert_enabled INTEGER NOT NULL DEFAULT 0,
      low_balance_alert_levels TEXT DEFAULT '30m,20m,10m,5m',
      low_balance_alert_tokens INTEGER,
      budget_base_tokens INTEGER NOT NULL DEFAULT 0,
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
      balance_tokens INTEGER NOT NULL DEFAULT 0,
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
      input_price_micros INTEGER NOT NULL,
      output_price_micros INTEGER NOT NULL,
      status TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      upstream_id TEXT,
      upstream_provider TEXT NOT NULL DEFAULT 'apinex',
      token_weight REAL NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      health_override TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS pricing_rules (
      id TEXT PRIMARY KEY,
      model_id TEXT NOT NULL REFERENCES model_catalog(id) ON DELETE CASCADE,
      input_multiplier REAL NOT NULL,
      output_multiplier REAL NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS model_upstream_routes (
      model_id TEXT NOT NULL REFERENCES model_catalog(id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 5),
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
      spend_limit_tokens INTEGER,
      spent_tokens INTEGER NOT NULL DEFAULT 0,
      reserved_tokens INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );
    CREATE TABLE IF NOT EXISTS balance_transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      amount_tokens INTEGER NOT NULL DEFAULT 0,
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
      input_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      cost_cents INTEGER NOT NULL,
      cost_tokens INTEGER NOT NULL DEFAULT 0,
      allowance_weight REAL NOT NULL DEFAULT 0,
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
      reserved_tokens INTEGER NOT NULL DEFAULT 0,
      reserved_restricted_tokens INTEGER NOT NULL DEFAULT 0,
      restricted_credits_allowed INTEGER NOT NULL DEFAULT 1,
      charged_tokens INTEGER NOT NULL DEFAULT 0,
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
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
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
      price_usd REAL,
      treasury TEXT,
      pay_amount TEXT,
      credited_at TEXT,
      subscription_id TEXT,
      raw_status TEXT,
      provider TEXT,
      plan_days INTEGER,
      plan_kind TEXT,
      plan_token_limit INTEGER,
      invoice_id TEXT,
      invoice_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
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
      price_usd REAL,
      treasury TEXT,
      pay_amount TEXT,
      raw_status TEXT,
      credited_at TEXT,
      provider TEXT DEFAULT 'paypal',
      invoice_id TEXT,
      invoice_url TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rpm_payments_user ON rpm_payments(user_id, created_at);
    CREATE TABLE IF NOT EXISTS wallet_purchases (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      source_ref TEXT NOT NULL UNIQUE,
      amount_cents INTEGER NOT NULL,
      amount_tokens INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_wallet_purchases_user ON wallet_purchases(user_id, created_at);
    CREATE TABLE IF NOT EXISTS referral_rewards (
      referee_user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      referrer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      payment_id TEXT NOT NULL,
      referrer_tokens INTEGER NOT NULL,
      referee_tokens INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_referral_rewards_referrer ON referral_rewards (referrer_user_id);
    CREATE TABLE IF NOT EXISTS promo_codes (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      reward_tokens INTEGER NOT NULL,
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
      custom_token_limit INTEGER,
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
      tokens INTEGER NOT NULL,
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
      token_limit INTEGER NOT NULL DEFAULT 0,
      tokens_used INTEGER NOT NULL DEFAULT 0,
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
      pack_tokens INTEGER NOT NULL,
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
      tokens_used INTEGER NOT NULL DEFAULT 0,
      tokens_reserved INTEGER NOT NULL DEFAULT 0,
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
      token_limit INTEGER NOT NULL DEFAULT 0,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      tokens_reserved INTEGER NOT NULL DEFAULT 0,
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
      amount_tokens INTEGER NOT NULL,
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
      token_limit INTEGER NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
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
  `);
    ensureSqliteMissingColumns(s);
}
function ensureSqliteMissingColumns(s) {
    const addIfMissing = (table, col, ddl) => {
        const cols = s.prepare(`PRAGMA table_info(${table})`).all();
        if (!cols.some((c) => c.name === col)) {
            s.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
        }
    };
    addIfMissing('crypto_payments', 'actually_paid', 'TEXT');
    addIfMissing('crypto_payments', 'credited_usd_cents', 'INTEGER');
    addIfMissing('users', 'password_hash', 'TEXT');
    addIfMissing('users', 'email_verified_at', 'TEXT');
    addIfMissing('users', 'google_sub', 'TEXT');
    addIfMissing('users', 'display_id', 'INTEGER');
    addIfMissing('users', 'telegram_id', 'TEXT');
    addIfMissing('users', 'telegram_username', 'TEXT');
    addIfMissing('users', 'telegram_bonus_claimed_at', 'TEXT');
    addIfMissing('users', 'telegram_verified_at', 'TEXT');
    addIfMissing('users', 'total_xp', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('users', 'xp_tier', "TEXT NOT NULL DEFAULT 'Bronze'");
    addIfMissing('users', 'balance_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('users', 'reserved_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('users', 'restricted_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('users', 'low_balance_notified_at', 'TEXT');
    addIfMissing('users', 'low_balance_alert_enabled', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('users', 'low_balance_alert_levels', "TEXT DEFAULT '30m,20m,10m,5m'");
    addIfMissing('users', 'low_balance_alert_tokens', 'INTEGER');
    addIfMissing('users', 'budget_base_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('users', 'budget_alert_notified', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('users', 'balance_alert_mask', 'INTEGER NOT NULL DEFAULT 15');
    addIfMissing('users', 'auth_method', "TEXT NOT NULL DEFAULT 'email'");
    addIfMissing('users', 'rpm_plan', "TEXT NOT NULL DEFAULT 'free'");
    addIfMissing('users', 'rpm_expires_at', 'TEXT');
    addIfMissing('users', 'referral_code', 'TEXT');
    addIfMissing('users', 'referred_by', 'TEXT');
    addIfMissing('subscription_payments', 'invoice_id', 'TEXT');
    addIfMissing('subscription_payments', 'provider', "TEXT DEFAULT 'paypal'");
    addIfMissing('rpm_payments', 'invoice_id', 'TEXT');
    addIfMissing('rpm_payments', 'provider', "TEXT DEFAULT 'paypal'");
    addIfMissing('rpm_grants', 'expires_at', 'TEXT');
    addIfMissing('token_reservations', 'reserved_restricted_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('token_reservations', 'restricted_credits_allowed', 'INTEGER NOT NULL DEFAULT 1');
    addIfMissing('token_reservations', 'is_free_model', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('token_reservations', 'free_hold_type', 'TEXT');
    addIfMissing('token_reservations', 'free_target_id', 'TEXT');
    addIfMissing('token_reservations', 'free_period_key', 'TEXT');
    addIfMissing('api_keys', 'secret_hash', 'TEXT');
    addIfMissing('api_keys', 'secret', 'TEXT');
    addIfMissing('api_keys', 'spend_limit_cents', 'INTEGER');
    addIfMissing('api_keys', 'spent_cents', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('api_keys', 'spent_tokens', 'INTEGER NOT NULL DEFAULT 0');
    addIfMissing('api_keys', 'spend_limit_tokens', 'INTEGER');
    addIfMissing('api_keys', 'reserved_tokens', 'INTEGER NOT NULL DEFAULT 0');
}
const pgTxStorage = new AsyncLocalStorage();
const sqliteTxStorage = new AsyncLocalStorage();
let sqliteTxTail = Promise.resolve();
/**
 * Translate SQLite SQL idioms and placeholders (? or @name) to parameterized PostgreSQL SQL.
 * Always produces parameterized bind values ($1, $2, ...), never string-interpolating user input.
 */
function translateSqlToPostgres(rawSql, params) {
    const trimmed = rawSql.trim();
    // Intercept PRAGMA statements cleanly
    const pragmaTableMatch = /^PRAGMA\s+table_info\(\s*([a-zA-Z0-9_]+)\s*\)\s*;?$/i.exec(trimmed);
    if (pragmaTableMatch) {
        return {
            text: `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
            values: [pragmaTableMatch[1].toLowerCase()],
        };
    }
    if (/^PRAGMA\s+foreign_key_list/i.test(trimmed)) {
        return { text: 'SELECT 1 WHERE FALSE', values: [] };
    }
    if (/^PRAGMA\b/i.test(trimmed)) {
        return { text: '', values: [], noop: true };
    }
    let sql = rawSql;
    // Rewrite INSERT OR IGNORE INTO ... -> INSERT INTO ... (and append ON CONFLICT DO NOTHING later)
    let appendOnConflictNothing = false;
    if (/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(sql)) {
        sql = sql.replace(/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i, 'INSERT INTO');
        appendOnConflictNothing = !/\bON\s+CONFLICT\b/i.test(sql);
    }
    if (/^\s*BEGIN\s+IMMEDIATE\b/i.test(sql)) {
        sql = sql.replace(/^\s*BEGIN\s+IMMEDIATE\b/i, 'BEGIN');
    }
    // Handle SQLite metadata catalog lookups
    sql = sql.replace(/FROM\s+sqlite_master\s+WHERE\s+type\s*=\s*'table'\s+AND\s+name\s*=\s*(\?|@[a-zA-Z0-9_]+)/gi, (_m, ph) => `FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ${ph}`);
    // Handle scalar function idioms outside string literals using a lightweight scanner
    const rewriteFunctionsOutsideQuotes = (input) => {
        let out = '';
        let i = 0;
        let inSingle = false;
        let inDouble = false;
        const readBalancedParens = (startIdx) => {
            if (input[startIdx] !== '(')
                return null;
            let depth = 1;
            let j = startIdx + 1;
            let sQuote = false;
            let dQuote = false;
            while (j < input.length && depth > 0) {
                const ch = input[j];
                if (sQuote) {
                    if (ch === "'" && input[j + 1] === "'") {
                        j += 2;
                        continue;
                    }
                    if (ch === "'")
                        sQuote = false;
                }
                else if (dQuote) {
                    if (ch === '"' && input[j + 1] === '"') {
                        j += 2;
                        continue;
                    }
                    if (ch === '"')
                        dQuote = false;
                }
                else {
                    if (ch === "'")
                        sQuote = true;
                    else if (ch === '"')
                        dQuote = true;
                    else if (ch === '(')
                        depth += 1;
                    else if (ch === ')')
                        depth -= 1;
                }
                j += 1;
            }
            if (depth !== 0)
                return null;
            return { inner: input.slice(startIdx + 1, j - 1), endIdx: j };
        };
        const hasTopLevelComma = (expr) => {
            let d = 0;
            let sq = false;
            let dq = false;
            for (let k = 0; k < expr.length; k += 1) {
                const c = expr[k];
                if (sq) {
                    if (c === "'" && expr[k + 1] === "'")
                        k += 1;
                    else if (c === "'")
                        sq = false;
                }
                else if (dq) {
                    if (c === '"')
                        dq = false;
                }
                else {
                    if (c === "'")
                        sq = true;
                    else if (c === '"')
                        dq = true;
                    else if (c === '(')
                        d += 1;
                    else if (c === ')')
                        d -= 1;
                    else if (c === ',' && d === 0)
                        return true;
                }
            }
            return false;
        };
        while (i < input.length) {
            const ch = input[i];
            if (inSingle) {
                out += ch;
                if (ch === "'" && input[i + 1] === "'") {
                    out += "'";
                    i += 2;
                    continue;
                }
                if (ch === "'")
                    inSingle = false;
                i += 1;
                continue;
            }
            if (inDouble) {
                out += ch;
                if (ch === '"')
                    inDouble = false;
                i += 1;
                continue;
            }
            if (ch === "'") {
                inSingle = true;
                out += ch;
                i += 1;
                continue;
            }
            if (ch === '"') {
                inDouble = true;
                out += ch;
                i += 1;
                continue;
            }
            const slice = input.slice(i);
            const prevChar = i > 0 ? input[i - 1] : ' ';
            const isBoundary = !/[a-zA-Z0-9_.]/.test(prevChar);
            if (isBoundary && /^datetime\s*\(/i.test(slice)) {
                const openIdx = input.indexOf('(', i);
                const paren = readBalancedParens(openIdx);
                if (paren) {
                    const inner = paren.inner.trim();
                    if (/^'now'\s*$/i.test(inner)) {
                        out += 'NOW()::text';
                    }
                    else {
                        const modMatch = /^'now'\s*,\s*'([+-]?\d+\s+[a-zA-Z]+)'\s*$/i.exec(inner);
                        if (modMatch) {
                            out += `(NOW() + INTERVAL '${modMatch[1]}')::text`;
                        }
                        else {
                            const rewrittenInner = rewriteFunctionsOutsideQuotes(inner);
                            out += `NULLIF((${rewrittenInner}), '')::timestamptz`;
                        }
                    }
                    i = paren.endIdx;
                    continue;
                }
            }
            if (isBoundary && /^DATE\s*\(/i.test(slice)) {
                const openIdx = input.indexOf('(', i);
                const paren = readBalancedParens(openIdx);
                if (paren) {
                    const rewrittenInner = rewriteFunctionsOutsideQuotes(paren.inner);
                    out += `substr((${rewrittenInner}), 1, 10)`;
                    i = paren.endIdx;
                    continue;
                }
            }
            if (isBoundary && /^MAX\s*\(/i.test(slice)) {
                const openIdx = input.indexOf('(', i);
                const paren = readBalancedParens(openIdx);
                if (paren && hasTopLevelComma(paren.inner)) {
                    const rewrittenInner = rewriteFunctionsOutsideQuotes(paren.inner);
                    out += `GREATEST(${rewrittenInner})`;
                    i = paren.endIdx;
                    continue;
                }
            }
            if (isBoundary && /^MIN\s*\(/i.test(slice)) {
                const openIdx = input.indexOf('(', i);
                const paren = readBalancedParens(openIdx);
                if (paren && hasTopLevelComma(paren.inner)) {
                    const rewrittenInner = rewriteFunctionsOutsideQuotes(paren.inner);
                    out += `LEAST(${rewrittenInner})`;
                    i = paren.endIdx;
                    continue;
                }
            }
            if (isBoundary && /^LIKE\b/i.test(slice)) {
                out += 'ILIKE';
                i += 4;
                continue;
            }
            out += ch;
            i += 1;
        }
        return out;
    };
    sql = rewriteFunctionsOutsideQuotes(sql);
    if (appendOnConflictNothing) {
        if (/;\s*$/.test(sql)) {
            sql = sql.replace(/;\s*$/, ' ON CONFLICT DO NOTHING;');
        }
        else {
            sql = `${sql} ON CONFLICT DO NOTHING`;
        }
    }
    // Named parameter binding (@name) vs positional (?)
    const isNamedParamObject = params.length === 1 &&
        params[0] !== null &&
        typeof params[0] === 'object' &&
        !Array.isArray(params[0]) &&
        !(params[0] instanceof Date) &&
        !Buffer.isBuffer(params[0]);
    const values = [];
    let outSql = '';
    let posIndex = 0;
    let inSingle = false;
    let inDouble = false;
    const namedMap = isNamedParamObject ? params[0] : null;
    for (let i = 0; i < sql.length; i += 1) {
        const ch = sql[i];
        if (inSingle) {
            outSql += ch;
            if (ch === "'" && sql[i + 1] === "'") {
                outSql += "'";
                i += 1;
            }
            else if (ch === "'") {
                inSingle = false;
            }
            continue;
        }
        if (inDouble) {
            outSql += ch;
            if (ch === '"')
                inDouble = false;
            continue;
        }
        if (ch === "'") {
            inSingle = true;
            outSql += ch;
            continue;
        }
        if (ch === '"') {
            inDouble = true;
            outSql += ch;
            continue;
        }
        if (ch === '?') {
            posIndex += 1;
            values.push(params[posIndex - 1]);
            outSql += `$${posIndex}`;
            continue;
        }
        if (namedMap && ch === '@' && /[a-zA-Z_]/.test(sql[i + 1] || '')) {
            let j = i + 1;
            while (j < sql.length && /[a-zA-Z0-9_]/.test(sql[j]))
                j += 1;
            const key = sql.slice(i + 1, j);
            posIndex += 1;
            values.push(namedMap[key]);
            outSql += `$${posIndex}`;
            i = j - 1;
            continue;
        }
        outSql += ch;
    }
    return { text: outSql, values };
}
async function runPgQuery(rawSql, params) {
    if (!statsWorker) {
        await ensurePostgresSchema();
    }
    const translated = translateSqlToPostgres(rawSql, params);
    if (translated.noop || !translated.text.trim()) {
        return { rows: [], rowCount: 0 };
    }
    const txCtx = pgTxStorage.getStore();
    if (txCtx) {
        const res = await txCtx.client.query(translated.text, translated.values);
        return { rows: res.rows ?? [], rowCount: res.rowCount ?? 0 };
    }
    const pool = getPostgresPool();
    const res = await pool.query(translated.text, translated.values);
    return { rows: res.rows ?? [], rowCount: res.rowCount ?? 0 };
}
export const db = {
    prepare(sql) {
        if (!usePostgres) {
            const s = getSqlite();
            if (statsWorker && /^(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql.trimStart())) {
                return {
                    async get() {
                        return undefined;
                    },
                    async all() {
                        return [];
                    },
                    async run() {
                        return { changes: 0, lastInsertRowid: 0 };
                    },
                };
            }
            const stmt = s.prepare(sql);
            return {
                async get(...params) {
                    return stmt.get(...params);
                },
                async all(...params) {
                    return stmt.all(...params);
                },
                async run(...params) {
                    const info = stmt.run(...params);
                    return {
                        changes: info.changes,
                        lastInsertRowid: Number(info.lastInsertRowid ?? 0),
                    };
                },
            };
        }
        if (statsWorker && /^(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(sql.trimStart())) {
            return {
                async get() {
                    return undefined;
                },
                async all() {
                    return [];
                },
                async run() {
                    return { changes: 0, lastInsertRowid: 0 };
                },
            };
        }
        return {
            async get(...params) {
                const res = await runPgQuery(sql, params);
                return res.rows[0];
            },
            async all(...params) {
                const res = await runPgQuery(sql, params);
                return res.rows;
            },
            async run(...params) {
                const res = await runPgQuery(sql, params);
                return { changes: res.rowCount, lastInsertRowid: 0 };
            },
        };
    },
    async exec(sql) {
        if (!usePostgres) {
            if (statsWorker)
                return;
            getSqlite().exec(sql);
            return;
        }
        if (statsWorker)
            return;
        await ensurePostgresSchema();
        const statements = sql
            .split(';')
            .map((s) => s.trim())
            .filter((s) => s.length > 0 && !/^PRAGMA\b/i.test(s));
        if (statements.length === 0)
            return;
        const txCtx = pgTxStorage.getStore();
        if (txCtx) {
            for (const st of statements) {
                const translated = translateSqlToPostgres(st, []);
                if (!translated.noop && translated.text.trim()) {
                    await txCtx.client.query(translated.text);
                }
            }
            return;
        }
        const pool = getPostgresPool();
        for (const st of statements) {
            const translated = translateSqlToPostgres(st, []);
            if (!translated.noop && translated.text.trim()) {
                await pool.query(translated.text);
            }
        }
    },
    transaction(fn) {
        return async (...args) => {
            if (!usePostgres) {
                if (statsWorker)
                    return undefined;
                const s = getSqlite();
                const ctx = sqliteTxStorage.getStore();
                if (ctx) {
                    const sp = `sp_${ctx.depth + 1}_${Math.random().toString(36).slice(2, 8)}`;
                    s.exec(`SAVEPOINT ${sp}`);
                    try {
                        const out = await sqliteTxStorage.run({ depth: ctx.depth + 1 }, () => fn(...args));
                        s.exec(`RELEASE SAVEPOINT ${sp}`);
                        return out;
                    }
                    catch (err) {
                        try {
                            s.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
                            s.exec(`RELEASE SAVEPOINT ${sp}`);
                        }
                        catch {
                            /* ignore */
                        }
                        throw err;
                    }
                }
                const runLocked = async () => {
                    s.exec('BEGIN IMMEDIATE');
                    try {
                        const out = await sqliteTxStorage.run({ depth: 0 }, () => fn(...args));
                        s.exec('COMMIT');
                        return out;
                    }
                    catch (err) {
                        try {
                            s.exec('ROLLBACK');
                        }
                        catch {
                            /* ignore */
                        }
                        throw err;
                    }
                };
                const prev = sqliteTxTail;
                let releaseLock;
                sqliteTxTail = new Promise((resolve) => {
                    releaseLock = resolve;
                });
                await prev;
                try {
                    return await runLocked();
                }
                finally {
                    releaseLock();
                }
            }
            if (statsWorker)
                return undefined;
            await ensurePostgresSchema();
            const existing = pgTxStorage.getStore();
            if (existing) {
                const sp = `sp_${existing.depth + 1}_${Math.random().toString(36).slice(2, 8)}`;
                await existing.client.query(`SAVEPOINT ${sp}`);
                try {
                    const result = await pgTxStorage.run({ client: existing.client, depth: existing.depth + 1 }, () => fn(...args));
                    await existing.client.query(`RELEASE SAVEPOINT ${sp}`);
                    return result;
                }
                catch (err) {
                    try {
                        await existing.client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
                        await existing.client.query(`RELEASE SAVEPOINT ${sp}`);
                    }
                    catch {
                        /* ignore */
                    }
                    throw err;
                }
            }
            const pool = getPostgresPool();
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const result = await pgTxStorage.run({ client, depth: 0 }, () => fn(...args));
                await client.query('COMMIT');
                return result;
            }
            catch (err) {
                try {
                    await client.query('ROLLBACK');
                }
                catch {
                    /* ignore */
                }
                throw err;
            }
            finally {
                client.release();
            }
        };
    },
};
export function nowIso() {
    return new Date().toISOString();
}
export function id(prefix) {
    return `${prefix}_${randomUUID()}`;
}
export async function tableExists(table) {
    if (!usePostgres) {
        return Boolean(await db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table));
    }
    const row = await db
        .prepare(`SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ?`)
        .get(table);
    return Boolean(row);
}
export function parseSafeInt(val, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (val === undefined || val === null || val === '')
        return fallback;
    const num = typeof val === 'number' ? val : Number(val);
    if (!Number.isFinite(num) || Number.isNaN(num))
        return fallback;
    const truncated = Math.trunc(num);
    if (!Number.isSafeInteger(truncated))
        return fallback;
    return Math.min(Math.max(truncated, min), max);
}
const DEFAULT_MIN_TOPUP_CENTS = 100;
export async function getSetting(key, fallback = '') {
    const row = (await db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key));
    return row?.value ?? fallback;
}
export async function setSetting(key, value) {
    await db
        .prepare(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
        .run(key, value, nowIso());
}
export async function getMinTopupCents() {
    const raw = Number(await getSetting('min_topup_cents', String(DEFAULT_MIN_TOPUP_CENTS)));
    if (!Number.isFinite(raw) || raw < 100)
        return DEFAULT_MIN_TOPUP_CENTS;
    return Math.round(raw);
}
export async function nextUserDisplayId() {
    const row = (await db
        .prepare(`SELECT COALESCE(MAX(display_id), 0) + 1 AS n FROM users`)
        .get());
    return Number(row?.n) || 1;
}
const userLastSeenThrottle = new Map();
const USER_SEEN_THROTTLE_MS = 5 * 60 * 1000; // 5 minutes
export function touchUserLastSeen(userId) {
    if (!userId)
        return;
    const now = Date.now();
    const last = userLastSeenThrottle.get(userId);
    if (last && now - last < USER_SEEN_THROTTLE_MS)
        return;
    userLastSeenThrottle.set(userId, now);
    if (userLastSeenThrottle.size > 10_000) {
        for (const [k, v] of userLastSeenThrottle) {
            if (now - v > USER_SEEN_THROTTLE_MS * 2)
                userLastSeenThrottle.delete(k);
        }
    }
    void db
        .prepare('UPDATE users SET last_seen_at = ? WHERE id = ?')
        .run(nowIso(), userId)
        .catch(() => {
        /* ignore background touch errors */
    });
}
let legacyInitPromise = null;
/**
 * Idempotent one-time initialization for default settings and model routes.
 * Triggered lazily rather than eagerly at module import so Postgres cold starts never probe on load.
 */
export async function ensureDbBootstrap() {
    if (statsWorker)
        return;
    if (legacyInitPromise)
        return legacyInitPromise;
    legacyInitPromise = (async () => {
        if (usePostgres) {
            await ensurePostgresSchema();
        }
        else {
            getSqlite();
        }
        if (!(await getSetting('min_topup_cents'))) {
            await setSetting('min_topup_cents', String(DEFAULT_MIN_TOPUP_CENTS));
        }
        if ((await getSetting('model_routes_initialized_v2')) !== '1') {
            await db.exec(`
        INSERT OR IGNORE INTO model_upstream_routes (model_id, position, upstream_provider, upstream_id)
        SELECT id, 1, COALESCE(upstream_provider, 'apinex'), COALESCE(upstream_id, id)
        FROM model_catalog;
      `);
            await setSetting('model_routes_initialized_v2', '1');
        }
    })().catch((err) => {
        legacyInitPromise = null;
        throw err;
    });
    return legacyInitPromise;
}
