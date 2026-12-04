import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { adminApi } from '../api'
import type { AdminModel } from '../types'
import { AdminPageHeader, EmptyState, useAdminMutation } from '../AdminShared'
import { ProviderIcon } from '../../components/ProviderIcon'
import { providerSlug } from '../../lib/providerStyle'
import './AdminPages.css'

export function AdminPricing() {
  const [models, setModels] = useState<AdminModel[]>([])
  const [multiplier, setMultiplier] = useState('2.0')
  const [savingMult, setSavingMult] = useState(false)

  const refresh = () => {
    adminApi.models().then((data) => setModels(data.models)).catch(() => undefined)
    adminApi.getMultiplier().then((d) => setMultiplier(String(d.multiplier))).catch(() => undefined)
  }
  useEffect(refresh, [])
  const { run, busy } = useAdminMutation(refresh)

  const handleApplyMultiplier = async (applyToAll: boolean) => {
    const num = Number(multiplier)
    if (!Number.isFinite(num) || num < 1 || num > 50) return
    setSavingMult(true)
    await run(
      () => adminApi.updateMultiplier({ multiplier: num, applyToAll }),
      applyToAll ? `Applied ${num}x multiplier to all paid models` : 'Saved secret multiplier',
    )
    setSavingMult(false)
  }

  return (
    <div className="admin-page">
      <AdminPageHeader
        title="Pricing & Margins"
        description={`${models.length} models · paid models have separate input and output $ / 1M · free models are FREE at x1`}
        actions={<span className="admin-chip admin-chip-green">$ / 1M</span>}
      />

      <div className="admin-card" style={{ marginBottom: 24, padding: '24px', background: 'var(--card-bg, rgba(255,255,255,0.03))' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 20 }}>
          <div style={{ maxWidth: 650 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <h3 style={{ fontSize: '1.15rem', fontWeight: 600, margin: 0 }}>Secret Retail Markup Multiplier</h3>
              <span className="admin-chip admin-chip-green" style={{ textTransform: 'uppercase', fontSize: '0.75rem' }}>Confidential</span>
            </div>
            <p style={{ margin: 0, color: 'var(--text-secondary, #94a3b8)', fontSize: '0.9rem', lineHeight: 1.5 }}>
              Wholesale upstream prices are multiplied by this ratio to establish customer retail prices (e.g. <code>2.0×</code> = 2x wholesale cost).
              End users never see your cost basis or markup percentage. You can also configure <code>PRICE_MULTIPLIER</code> in <code>.env</code>.
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label htmlFor="multiplier-input" style={{ fontSize: '0.85rem', fontWeight: 500, color: 'var(--text-secondary)' }}>Markup:</label>
              <input
                id="multiplier-input"
                className="input"
                type="number"
                min="1.0"
                max="50.0"
                step="0.05"
                style={{ width: 90, textAlign: 'center', fontWeight: 700 }}
                value={multiplier}
                onChange={(e) => setMultiplier(e.target.value)}
              />
              <span style={{ fontWeight: 600 }}>×</span>
            </div>
            <button
              className="btn btn-secondary btn-sm"
              type="button"
              disabled={busy || savingMult}
              onClick={() => handleApplyMultiplier(false)}
            >
              Save Default
            </button>
            <button
              className="btn btn-primary btn-sm"
              type="button"
              disabled={busy || savingMult}
              onClick={() => handleApplyMultiplier(true)}
            >
              Apply to All Paid Models
            </button>
          </div>
        </div>
      </div>

      {models.length === 0 ? (
        <div className="admin-card">
          <EmptyState
            title="No models yet"
            description="Add models first, then set prices here."
            action={
              <Link className="btn btn-primary btn-sm" to="/admin/models">
                Go to models
              </Link>
            }
          />
        </div>
      ) : (
        <div className="admin-pricing-grid">
          {models.map((model) => (
            <PricingCard
              key={model.id}
              model={model}
              busy={busy}
              onSave={(value) =>
                void run(
                  () =>
                    adminApi.updatePricing(
                      model.id,
                      model.provider === 'Free'
                        ? { tokenWeight: value.tokenWeight ?? 1 }
                        : {
                            inputDollarsPer1M: value.inputDollarsPer1M ?? 0,
                            outputDollarsPer1M: value.outputDollarsPer1M ?? 0,
                          },
                    ),
                  'Saved',
                )
              }
            />
          ))}
        </div>
      )}
    </div>
  )
}

function PricingCard({
  model,
  busy,
  onSave,
}: {
  model: AdminModel
  busy: boolean
  onSave: (value: { tokenWeight?: number; inputDollarsPer1M?: number; outputDollarsPer1M?: number }) => void
}) {
  const isFree = model.provider === 'Free'
  const storedInput = Math.max(0, Number(model.input_price_micros) || 0) / 1_000_000
  const storedOutputRaw = Math.max(0, Number(model.output_price_micros) || 0) / 1_000_000
  const storedOutput = storedOutputRaw > 0 ? storedOutputRaw : storedInput
  const [inputPrice, setInputPrice] = useState(priceField(storedInput))
  const [outputPrice, setOutputPrice] = useState(priceField(storedOutput))
  const [tokenWeight, setTokenWeight] = useState(String(model.token_weight ?? 1))

  useEffect(() => {
    const nextInput = Math.max(0, Number(model.input_price_micros) || 0) / 1_000_000
    const nextOutputRaw = Math.max(0, Number(model.output_price_micros) || 0) / 1_000_000
    setInputPrice(priceField(nextInput))
    setOutputPrice(priceField(nextOutputRaw > 0 ? nextOutputRaw : nextInput))
    setTokenWeight(String(model.token_weight ?? 1))
  }, [model.id, model.provider, model.input_price_micros, model.output_price_micros, model.token_weight])

  const parsedInput = Number(inputPrice)
  const parsedOutput = Number(outputPrice)
  const parsedWeight = Number(tokenWeight)

  return (
    <article className={`admin-card pricing-card pricing-card-${providerSlug(model.provider)}`}>
      <div className="pricing-card-head">
        <div>
          <span className={`provider-label provider-${providerSlug(model.provider)}`}>
            <ProviderIcon provider={model.provider} size={16} />
            {model.provider}
          </span>
          <h2>{model.name}</h2>
          <code className="mono">{model.id}</code>
        </div>
        <span className="admin-chip">{model.status}</span>
      </div>
      <div className="pricing-fields">
        {isFree ? (
          <div className="field">
            <label htmlFor={`weight-${model.id}`}>FREE Multiplier (Token Weight)</label>
            <input
              id={`weight-${model.id}`}
              className="input"
              type="number"
              min="0.1"
              step="0.5"
              value={tokenWeight}
              onChange={(event) => setTokenWeight(event.target.value)}
            />
            <p className="field-hint">Multiplier deducted from the daily free token allowance (e.g. 1x, 2x, 3x).</p>
          </div>
        ) : (
          <>
            <div className="field">
              <label htmlFor={`input-${model.id}`}>Input ($ / 1M)</label>
              <input
                id={`input-${model.id}`}
                className="input"
                inputMode="decimal"
                value={inputPrice}
                onChange={(event) => setInputPrice(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`output-${model.id}`}>Output ($ / 1M)</label>
              <input
                id={`output-${model.id}`}
                className="input"
                inputMode="decimal"
                value={outputPrice}
                onChange={(event) => setOutputPrice(event.target.value)}
              />
            </div>
          </>
        )}
      </div>
      <button
        className="btn btn-secondary btn-sm"
        type="button"
        disabled={busy}
        onClick={() => {
          if (isFree) {
            if (!Number.isFinite(parsedWeight) || parsedWeight <= 0) return
            onSave({ tokenWeight: parsedWeight })
            return
          }
          if (!Number.isFinite(parsedInput) || parsedInput < 0.01) return
          if (!Number.isFinite(parsedOutput) || parsedOutput < 0.01) return
          onSave({ inputDollarsPer1M: parsedInput, outputDollarsPer1M: parsedOutput })
        }}
      >
        Save
      </button>
    </article>
  )
}

function priceField(dollars: number) {
  if (!Number.isFinite(dollars) || dollars <= 0) return '0.00'
  const rounded = Math.round(dollars * 1000) / 1000
  return Number.isInteger(rounded) ? rounded.toFixed(2) : String(rounded)
}
