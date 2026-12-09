import assert from 'node:assert/strict'
import test from 'node:test'

import { db, getSetting, setSetting } from '../server/db.js'
import { ensureDefaultModels, ensureUpstreamAndPricing } from '../server/seed.js'
import { siteBaseUrl } from '../server/googleAuth.js'

test('updating PRICE_MULTIPLIER updates persisted setting and rescales model_catalog prices without double-scaling', async () => {
  const prevEnv = process.env.PRICE_MULTIPLIER
  try {
    // Baseline at 2.0x
    await setSetting('price_multiplier', '2')
    await setSetting('price_multiplier_env_synced', '2')
    process.env.PRICE_MULTIPLIER = '2'
    await ensureDefaultModels()
    await ensureUpstreamAndPricing()

    const before = await db
      .prepare("SELECT input_price_micros, output_price_micros FROM model_catalog WHERE id = 'deepseek-v4-pro'")
      .get() as { input_price_micros: number; output_price_micros: number } | undefined
    assert.ok(before, 'Expected deepseek-v4-pro in seeded catalog')

    // Raise PRICE_MULTIPLIER to 3.0x
    process.env.PRICE_MULTIPLIER = '3'
    await ensureUpstreamAndPricing()

    assert.equal(await getSetting('price_multiplier'), '3')
    assert.equal(await getSetting('price_multiplier_env_synced'), '3')

    const after = await db
      .prepare("SELECT input_price_micros, output_price_micros FROM model_catalog WHERE id = 'deepseek-v4-pro'")
      .get() as { input_price_micros: number; output_price_micros: number }
    // Base APINEX_CATALOG_DEFAULTS['deepseek-v4-pro'].dollarsPer1M = 0.07 -> 0.07 * 3 * 1_000_000 = 210000
    assert.equal(after.input_price_micros, 210_000)

    // Free models remain $0
    const freeModel = await db
      .prepare("SELECT input_price_micros, output_price_micros FROM model_catalog WHERE id = 'free/glm-5.3-flash'")
      .get() as { input_price_micros: number; output_price_micros: number } | undefined
    if (freeModel) {
      assert.equal(freeModel.input_price_micros, 0)
      assert.equal(freeModel.output_price_micros, 0)
    }

    // Re-running with same multiplier must not overwrite subsequent manual admin changes
    await db.prepare("UPDATE model_catalog SET input_price_micros = 999999 WHERE id = 'deepseek-v4-pro'").run()
    await ensureUpstreamAndPricing()
    const unchanged = await db
      .prepare("SELECT input_price_micros FROM model_catalog WHERE id = 'deepseek-v4-pro'")
      .get() as { input_price_micros: number }
    assert.equal(unchanged.input_price_micros, 999_999)
  } finally {
    if (prevEnv === undefined) {
      delete process.env.PRICE_MULTIPLIER
    } else {
      process.env.PRICE_MULTIPLIER = prevEnv
    }
  }
})

test('googleAuth.siteBaseUrl ignores MY_APP_URL placeholder', () => {
  const prevSite = process.env.SITE_URL
  const prevApp = process.env.APP_URL
  try {
    delete process.env.SITE_URL
    process.env.APP_URL = 'MY_APP_URL'
    assert.equal(siteBaseUrl(), 'https://native1api.com')

    process.env.APP_URL = 'https://preview.example.run.app/'
    assert.equal(siteBaseUrl(), 'https://preview.example.run.app')

    process.env.SITE_URL = 'https://native1api.com/'
    assert.equal(siteBaseUrl(), 'https://native1api.com')
  } finally {
    if (prevSite === undefined) delete process.env.SITE_URL
    else process.env.SITE_URL = prevSite
    if (prevApp === undefined) delete process.env.APP_URL
    else process.env.APP_URL = prevApp
  }
})
