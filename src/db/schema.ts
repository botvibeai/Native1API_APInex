import {
  bigint,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

export const adminUsers = pgTable('admin_users', {
  id: text('id').primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: text('role').notNull().default('owner'),
  createdAt: text('created_at').notNull(),
  lastLoginAt: text('last_login_at'),
})

export const sessions = pgTable('sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => adminUsers.id, { onDelete: 'cascade' }),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
})

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull().unique(),
    plan: text('plan').notNull().default('default'),
    status: text('status').notNull().default('active'),
    balanceCents: integer('balance_cents').notNull().default(0),
    balanceTokens: bigint('balance_tokens', { mode: 'number' }).notNull().default(0),
    reservedTokens: bigint('reserved_tokens', { mode: 'number' }).notNull().default(0),
    restrictedTokens: bigint('restricted_tokens', { mode: 'number' }).notNull().default(0),
    requests: bigint('requests', { mode: 'number' }).notNull().default(0),
    createdAt: text('created_at').notNull(),
    lastSeenAt: text('last_seen_at'),
    passwordHash: text('password_hash'),
    emailVerifiedAt: text('email_verified_at'),
    googleSub: text('google_sub'),
    displayId: integer('display_id'),
    telegramId: text('telegram_id'),
    telegramUsername: text('telegram_username'),
    telegramBonusClaimedAt: text('telegram_bonus_claimed_at'),
    telegramVerifiedAt: text('telegram_verified_at'),
    totalXp: bigint('total_xp', { mode: 'number' }).notNull().default(0),
    xpTier: text('xp_tier').notNull().default('Bronze'),
    lowBalanceNotifiedAt: text('low_balance_notified_at'),
    lowBalanceAlertEnabled: integer('low_balance_alert_enabled').notNull().default(0),
    lowBalanceAlertLevels: text('low_balance_alert_levels').default('30m,20m,10m,5m'),
    lowBalanceAlertTokens: bigint('low_balance_alert_tokens', { mode: 'number' }),
    budgetBaseTokens: bigint('budget_base_tokens', { mode: 'number' }).notNull().default(0),
    budgetAlertNotified: integer('budget_alert_notified').notNull().default(0),
    balanceAlertMask: integer('balance_alert_mask').notNull().default(15),
    authMethod: text('auth_method').notNull().default('email'),
    rpmPlan: text('rpm_plan').notNull().default('free'),
    rpmExpiresAt: text('rpm_expires_at'),
    referralCode: text('referral_code'),
    referredBy: text('referred_by'),
  },
  (table) => [
    uniqueIndex('idx_users_google_sub').on(table.googleSub),
    uniqueIndex('idx_users_display_id').on(table.displayId),
    uniqueIndex('idx_users_referral_code').on(table.referralCode),
    index('idx_users_referred_by').on(table.referredBy),
  ],
)

export const userSessions = pgTable('user_sessions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
})

export const emailCodes = pgTable(
  'email_codes',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    purpose: text('purpose').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: text('expires_at').notNull(),
    consumedAt: text('consumed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_email_codes_lookup').on(table.email, table.purpose, table.createdAt)],
)

export const blockedEmails = pgTable('blocked_emails', {
  email: text('email').primaryKey(),
  reason: text('reason').notNull().default('multiaccount'),
  createdAt: text('created_at').notNull(),
})

export const providerAccounts = pgTable('provider_accounts', {
  id: text('id').primaryKey(),
  provider: text('provider').notNull(),
  label: text('label').notNull(),
  status: text('status').notNull(),
  endpoint: text('endpoint').notNull(),
  secretHint: text('secret_hint').notNull(),
  createdAt: text('created_at').notNull(),
})

export const providerKeys = pgTable(
  'provider_keys',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull().default('apinex'),
    email: text('email').notNull(),
    secret: text('secret').notNull().unique(),
    secretHint: text('secret_hint').notNull(),
    balanceTokens: bigint('balance_tokens', { mode: 'number' }).notNull().default(0),
    balanceUsdCents: integer('balance_usd_cents').notNull().default(0),
    status: text('status').notNull(),
    lastSyncedAt: text('last_synced_at'),
    lastError: text('last_error'),
    lowBalanceNotifiedAt: text('low_balance_notified_at'),
    lowBalanceNotifiedJson: text('low_balance_notified_json').notNull().default('{}'),
    exhaustedNotifiedAt: text('exhausted_notified_at'),
    priority: integer('priority').notNull().default(100),
    proxyIndex: integer('proxy_index'),
    metaJson: text('meta_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_provider_keys_provider').on(table.provider)],
)

export const modelCatalog = pgTable('model_catalog', {
  id: text('id').primaryKey(),
  provider: text('provider').notNull(),
  name: text('name').notNull(),
  contextWindow: text('context_window').notNull(),
  inputPriceMicros: bigint('input_price_micros', { mode: 'number' }).notNull(),
  outputPriceMicros: bigint('output_price_micros', { mode: 'number' }).notNull(),
  status: text('status').notNull(),
  tagsJson: text('tags_json').notNull(),
  createdAt: text('created_at').notNull(),
  upstreamId: text('upstream_id'),
  upstreamProvider: text('upstream_provider').notNull().default('apinex'),
  tokenWeight: doublePrecision('token_weight').notNull().default(1),
  sortOrder: integer('sort_order').notNull().default(0),
  healthOverride: text('health_override').notNull().default(''),
})

export const pricingRules = pgTable('pricing_rules', {
  id: text('id').primaryKey(),
  modelId: text('model_id')
    .notNull()
    .references(() => modelCatalog.id, { onDelete: 'cascade' }),
  inputMultiplier: doublePrecision('input_multiplier').notNull(),
  outputMultiplier: doublePrecision('output_multiplier').notNull(),
  active: integer('active').notNull().default(1),
  updatedAt: text('updated_at').notNull(),
})

export const modelUpstreamRoutes = pgTable(
  'model_upstream_routes',
  {
    modelId: text('model_id')
      .notNull()
      .references(() => modelCatalog.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    upstreamProvider: text('upstream_provider').notNull(),
    upstreamId: text('upstream_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.modelId, table.position] }),
    index('idx_model_upstream_routes_model').on(table.modelId, table.position),
  ],
)

export const apiKeys = pgTable('api_keys', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  prefix: text('prefix').notNull(),
  secretHash: text('secret_hash'),
  secret: text('secret'),
  spendLimitCents: integer('spend_limit_cents'),
  spentCents: integer('spent_cents').notNull().default(0),
  spendLimitTokens: bigint('spend_limit_tokens', { mode: 'number' }),
  spentTokens: bigint('spent_tokens', { mode: 'number' }).notNull().default(0),
  reservedTokens: bigint('reserved_tokens', { mode: 'number' }).notNull().default(0),
  status: text('status').notNull(),
  createdAt: text('created_at').notNull(),
  lastUsedAt: text('last_used_at'),
})

export const balanceTransactions = pgTable('balance_transactions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  amountCents: integer('amount_cents').notNull(),
  amountTokens: bigint('amount_tokens', { mode: 'number' }).notNull().default(0),
  note: text('note').notNull(),
  status: text('status').notNull(),
  createdAt: text('created_at').notNull(),
})

export const usageEvents = pgTable(
  'usage_events',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    apiKeyId: text('api_key_id').references(() => apiKeys.id, { onDelete: 'set null' }),
    modelId: text('model_id'),
    provider: text('provider').notNull(),
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull(),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull(),
    costCents: integer('cost_cents').notNull(),
    costTokens: bigint('cost_tokens', { mode: 'number' }).notNull().default(0),
    allowanceWeight: doublePrecision('allowance_weight').notNull().default(0),
    latencyMs: integer('latency_ms').notNull(),
    status: text('status').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_usage_events_created').on(table.createdAt),
    index('idx_usage_events_created_user').on(table.createdAt, table.userId),
    index('idx_usage_events_api_key').on(table.apiKeyId),
    index('idx_usage_events_model_created').on(table.modelId, table.createdAt),
    index('idx_usage_events_user_created').on(table.userId, table.createdAt),
  ],
)

export const tokenReservations = pgTable(
  'token_reservations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    apiKeyId: text('api_key_id')
      .notNull()
      .references(() => apiKeys.id, { onDelete: 'cascade' }),
    modelId: text('model_id'),
    path: text('path'),
    reservedTokens: bigint('reserved_tokens', { mode: 'number' }).notNull().default(0),
    reservedRestrictedTokens: bigint('reserved_restricted_tokens', { mode: 'number' })
      .notNull()
      .default(0),
    restrictedCreditsAllowed: integer('restricted_credits_allowed').notNull().default(1),
    chargedTokens: bigint('charged_tokens', { mode: 'number' }).notNull().default(0),
    status: text('status').notNull(),
    isFreeModel: integer('is_free_model').notNull().default(0),
    freeHoldType: text('free_hold_type'),
    freeTargetId: text('free_target_id'),
    freePeriodKey: text('free_period_key'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    settledAt: text('settled_at'),
  },
  (table) => [
    index('idx_token_reservations_user_open').on(table.userId, table.status),
    index('idx_token_reservations_key_open').on(table.apiKeyId, table.status),
    index('idx_token_reservations_expires').on(table.status, table.expiresAt),
  ],
)

export const auditLogs = pgTable('audit_logs', {
  id: text('id').primaryKey(),
  actorEmail: text('actor_email').notNull(),
  action: text('action').notNull(),
  target: text('target').notNull(),
  metadataJson: text('metadata_json').notNull(),
  createdAt: text('created_at').notNull(),
})

export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const notificationDevices = pgTable(
  'notification_devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fcmToken: text('fcm_token').notNull().unique(),
    platform: text('platform').notNull().default('android'),
    enabled: integer('enabled').notNull().default(1),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    lastSentAt: text('last_sent_at'),
  },
  (table) => [index('notification_devices_user_idx').on(table.userId)],
)

export const notificationCampaigns = pgTable('notification_campaigns', {
  id: text('id').primaryKey(),
  adminId: text('admin_id')
    .notNull()
    .references(() => adminUsers.id),
  title: text('title').notNull(),
  body: text('body').notNull(),
  url: text('url'),
  audience: text('audience').notNull(),
  targetUserId: text('target_user_id').references(() => users.id, { onDelete: 'set null' }),
  sentCount: integer('sent_count').notNull().default(0),
  failedCount: integer('failed_count').notNull().default(0),
  createdAt: text('created_at').notNull(),
})

export const cryptoPayments = pgTable('crypto_payments', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  amountCents: integer('amount_cents').notNull(),
  currency: text('currency').notNull(),
  status: text('status').notNull(),
  invoiceId: text('invoice_id'),
  invoiceUrl: text('invoice_url'),
  paymentId: text('payment_id'),
  payCurrency: text('pay_currency'),
  payAmount: text('pay_amount'),
  orderId: text('order_id').notNull().unique(),
  rawStatus: text('raw_status'),
  actuallyPaid: text('actually_paid'),
  creditedUsdCents: integer('credited_usd_cents'),
  creditedAt: text('credited_at'),
  payAddress: text('pay_address'),
  payNetwork: text('pay_network'),
  expectedRawAmount: text('expected_raw_amount'),
  tokenContract: text('token_contract'),
  priceUsd: doublePrecision('price_usd'),
  payerWallet: text('payer_wallet'),
  senderNote: text('sender_note'),
  expiresAt: text('expires_at'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const subscriptionPayments = pgTable(
  'subscription_payments',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planKey: text('plan_key').notNull(),
    amountCents: integer('amount_cents').notNull(),
    asset: text('asset'),
    status: text('status').notNull(),
    orderId: text('order_id').notNull().unique(),
    paymentId: text('payment_id'),
    payerWallet: text('payer_wallet'),
    expectedRawAmount: text('expected_raw_amount'),
    tokenMint: text('token_mint'),
    priceUsd: doublePrecision('price_usd'),
    treasury: text('treasury'),
    payAmount: text('pay_amount'),
    creditedAt: text('credited_at'),
    subscriptionId: text('subscription_id'),
    rawStatus: text('raw_status'),
    provider: text('provider'),
    planDays: integer('plan_days'),
    planKind: text('plan_kind'),
    planTokenLimit: bigint('plan_token_limit', { mode: 'number' }),
    invoiceId: text('invoice_id'),
    invoiceUrl: text('invoice_url'),
    payNetwork: text('pay_network'),
    senderNote: text('sender_note'),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_subscription_payments_user').on(table.userId, table.createdAt)],
)

export const rpmGrants = pgTable('rpm_grants', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  rpm: integer('rpm').notNull(),
  note: text('note'),
  updatedAt: text('updated_at').notNull(),
  expiresAt: text('expires_at'),
})

export const rpmPayments = pgTable(
  'rpm_payments',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planKey: text('plan_key').notNull(),
    rpm: integer('rpm').notNull(),
    amountCents: integer('amount_cents').notNull(),
    status: text('status').notNull(),
    orderId: text('order_id').notNull().unique(),
    paymentId: text('payment_id'),
    payerWallet: text('payer_wallet'),
    expectedRawAmount: text('expected_raw_amount'),
    tokenMint: text('token_mint'),
    priceUsd: doublePrecision('price_usd'),
    treasury: text('treasury'),
    payAmount: text('pay_amount'),
    rawStatus: text('raw_status'),
    creditedAt: text('credited_at'),
    provider: text('provider').default('paypal'),
    invoiceId: text('invoice_id'),
    invoiceUrl: text('invoice_url'),
    asset: text('asset'),
    payNetwork: text('pay_network'),
    senderNote: text('sender_note'),
    expiresAt: text('expires_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_rpm_payments_user').on(table.userId, table.createdAt)],
)

export const walletPurchases = pgTable(
  'wallet_purchases',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    sourceRef: text('source_ref').notNull().unique(),
    amountCents: integer('amount_cents').notNull(),
    amountTokens: bigint('amount_tokens', { mode: 'number' }).notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_wallet_purchases_user').on(table.userId, table.createdAt)],
)

export const referralRewards = pgTable(
  'referral_rewards',
  {
    refereeUserId: text('referee_user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    referrerUserId: text('referrer_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    paymentId: text('payment_id').notNull(),
    referrerTokens: bigint('referrer_tokens', { mode: 'number' }).notNull(),
    refereeTokens: bigint('referee_tokens', { mode: 'number' }).notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_referral_rewards_referrer').on(table.referrerUserId)],
)

export const promoCodes = pgTable('promo_codes', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  rewardTokens: bigint('reward_tokens', { mode: 'number' }).notNull(),
  rewardCents: integer('reward_cents').notNull().default(0),
  maxUses: integer('max_uses').notNull(),
  usedCount: integer('used_count').notNull().default(0),
  expiresAt: text('expires_at'),
  note: text('note').notNull().default(''),
  createdAt: text('created_at').notNull(),
  createdBy: text('created_by').notNull(),
  status: text('status').notNull().default('active'),
  type: text('type').notNull().default('balance'),
  planKey: text('plan_key'),
  redeemedAt: text('redeemed_at'),
  redeemedByUserId: text('redeemed_by_user_id'),
  customDays: integer('custom_days'),
  customTokenLimit: bigint('custom_token_limit', { mode: 'number' }),
  discountMode: text('discount_mode'),
  discountValue: integer('discount_value'),
  offerUnit: text('offer_unit'),
  offerAmount: integer('offer_amount'),
  bonusTarget: text('bonus_target'),
  bonusPercent: integer('bonus_percent'),
  bonusDurationUnit: text('bonus_duration_unit'),
  bonusDurationValue: integer('bonus_duration_value'),
})

export const promoRedemptions = pgTable(
  'promo_redemptions',
  {
    promoId: text('promo_id')
      .notNull()
      .references(() => promoCodes.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokens: bigint('tokens', { mode: 'number' }).notNull(),
    usdCents: integer('usd_cents').notNull().default(0),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.promoId, table.userId] }),
    index('idx_promo_redemptions_user').on(table.userId),
  ],
)

export const userPromoBonuses = pgTable('user_promo_bonuses', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  promoId: text('promo_id'),
  target: text('target').notNull(),
  bonusPercent: integer('bonus_percent').notNull(),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
})

export const userSubscriptionOffers = pgTable('user_subscription_offers', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  promoId: text('promo_id'),
  discountMode: text('discount_mode').notNull(),
  discountValue: integer('discount_value').notNull(),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
})

export const userExtraTokens = pgTable(
  'user_extra_tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    packLabel: text('pack_label').notNull(),
    tokenLimit: bigint('token_limit', { mode: 'number' }).notNull().default(0),
    tokensUsed: bigint('tokens_used', { mode: 'number' }).notNull().default(0),
    status: text('status').notNull(),
    source: text('source').notNull(),
    sourceRef: text('source_ref'),
    priceCents: integer('price_cents').notNull().default(0),
    depletedAt: text('depleted_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_user_extra_tokens_user').on(table.userId, table.status)],
)

export const extraTokenPayments = pgTable(
  'extra_token_payments',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    packTokens: bigint('pack_tokens', { mode: 'number' }).notNull(),
    amountCents: integer('amount_cents').notNull(),
    status: text('status').notNull(),
    orderId: text('order_id').notNull().unique(),
    paymentId: text('payment_id'),
    invoiceUrl: text('invoice_url'),
    payAmount: text('pay_amount'),
    rawStatus: text('raw_status'),
    creditedAt: text('credited_at'),
    provider: text('provider').notNull().default('crypto'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_extra_token_payments_user').on(table.userId, table.createdAt)],
)

export const freeTierUsage = pgTable(
  'free_tier_usage',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    periodKey: text('period_key').notNull(),
    tokensUsed: bigint('tokens_used', { mode: 'number' }).notNull().default(0),
    tokensReserved: bigint('tokens_reserved', { mode: 'number' }).notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.periodKey] }),
    index('idx_free_tier_usage_period').on(table.periodKey),
  ],
)

export const userSubscriptions = pgTable(
  'user_subscriptions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    planKey: text('plan_key').notNull(),
    planLabel: text('plan_label').notNull(),
    kind: text('kind').notNull(),
    tokenLimit: bigint('token_limit', { mode: 'number' }).notNull().default(0),
    tokensUsed: bigint('tokens_used', { mode: 'number' }).notNull().default(0),
    tokensReserved: bigint('tokens_reserved', { mode: 'number' }).notNull().default(0),
    status: text('status').notNull(),
    source: text('source').notNull(),
    sourceRef: text('source_ref'),
    priceCents: integer('price_cents').notNull().default(0),
    startedAt: text('started_at').notNull(),
    expiresAt: text('expires_at').notNull(),
    expiryWarnedAt: text('expiry_warned_at'),
    expiredNotifiedAt: text('expired_notified_at'),
    expiryWarn24At: text('expiry_warn_24_at'),
    expiryWarn12At: text('expiry_warn_12_at'),
    expiryWarn3At: text('expiry_warn_3_at'),
    usageAlertStep: integer('usage_alert_step').notNull().default(0),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_user_subscriptions_user').on(table.userId, table.status, table.expiresAt),
    index('idx_user_subscriptions_status').on(table.status, table.expiresAt),
  ],
)

export const restrictedCreditLedger = pgTable(
  'restricted_credit_ledger',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    amountTokens: bigint('amount_tokens', { mode: 'number' }).notNull(),
    source: text('source').notNull(),
    sourceRef: text('source_ref').notNull(),
    note: text('note').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_restricted_credit_source_ref').on(table.source, table.sourceRef),
    index('idx_restricted_credit_user').on(table.userId, table.createdAt),
  ],
)

export const usedPaymentSignatures = pgTable(
  'used_payment_signatures',
  {
    signature: text('signature').primaryKey(),
    flow: text('flow').notNull(),
    paymentId: text('payment_id').notNull(),
    userId: text('user_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_used_payment_signatures_payment').on(table.paymentId)],
)

export const userLevelProgress = pgTable('user_level_progress', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  level: integer('level').notNull().default(1),
  progressCents: integer('progress_cents').notNull().default(0),
  seenLevel: integer('seen_level').notNull().default(1),
  updatedAt: text('updated_at').notNull(),
})

export const levelSpendCredits = pgTable('level_spend_credits', {
  sourceRef: text('source_ref').primaryKey(),
  userId: text('user_id').notNull(),
  amountCents: integer('amount_cents').notNull(),
  createdAt: text('created_at').notNull(),
})

export const promoEvents = pgTable('promo_events', {
  id: text('id').primaryKey(),
  startsAt: text('starts_at').notNull(),
  endsAt: text('ends_at').notNull(),
  tokenLimit: bigint('token_limit', { mode: 'number' }).notNull(),
  tokensUsed: bigint('tokens_used', { mode: 'number' }).notNull().default(0),
  minTopupCents: integer('min_topup_cents').notNull(),
  cooldownUntil: text('cooldown_until'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const promoEventModels = pgTable(
  'promo_event_models',
  {
    eventId: text('event_id').notNull(),
    modelId: text('model_id').notNull(),
    discountPct: integer('discount_pct').notNull(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.modelId] })],
)

export const promoEventQualifications = pgTable(
  'promo_event_qualifications',
  {
    eventId: text('event_id').notNull(),
    userId: text('user_id').notNull(),
    topupCents: integer('topup_cents').notNull(),
    qualifiedAt: text('qualified_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.userId] })],
)
