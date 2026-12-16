import { useState } from 'react'
import { useToast } from '../components/Toast'
import { Sparkles, Bot, Cpu, CheckCircle2, ShieldCheck, Database } from 'lucide-react'

export function GenkitPlayground() {
  const [prompt, setPrompt] = useState('Optimize my API request routing for multi-model fallback.')
  const [modelPref, setModelPref] = useState('claude-sonnet-4.5')
  const [loading, setLoading] = useState(false)
  const [result, setResult] = useState<{ response: string; recommendedModel: string; confidence: number } | null>(null)
  const { toast } = useToast()

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!prompt.trim()) return
    setLoading(true)
    setResult(null)
    try {
      const res = await fetch('/api/genkit/flow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, modelPreference: modelPref }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Genkit request failed')
      setResult(data.result)
      toast('Genkit AI flow executed successfully', 'success')
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Execution failed', 'error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="max-w-5xl mx-auto p-6 space-y-6">
      <div className="bg-gradient-to-r from-blue-600/10 via-purple-600/10 to-indigo-600/10 p-6 rounded-2xl border border-blue-500/20 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-blue-400 font-medium text-sm mb-1">
            <Sparkles className="w-4 h-4" /> Firebase & Genkit AI Engine
          </div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Genkit Gateway Assistant</h1>
          <p className="text-zinc-400 text-sm mt-1">
            Build, test, and run Genkit AI flows integrated with Firebase Firestore and Neon Postgres backend.
          </p>
        </div>
        <div className="flex items-center gap-3 bg-zinc-900/80 px-4 py-2 rounded-xl border border-zinc-800 text-xs text-zinc-300">
          <Database className="w-4 h-4 text-emerald-400" />
          <span>Firebase Project: <strong className="text-white">connectoros-pilot</strong></span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-1 bg-zinc-900/60 border border-zinc-800 rounded-xl p-5 space-y-4">
          <h2 className="text-lg font-semibold text-white flex items-center gap-2">
            <Bot className="w-5 h-5 text-indigo-400" /> Configure Flow
          </h2>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Prompt / Task</label>
              <textarea
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg p-3 text-sm text-zinc-100 focus:outline-none focus:border-blue-500"
                placeholder="Enter prompt for Genkit flow..."
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-300 mb-1.5">Model Preference</label>
              <select
                value={modelPref}
                onChange={(e) => setModelPref(e.target.value)}
                className="w-full bg-zinc-950 border border-zinc-800 rounded-lg p-2.5 text-sm text-zinc-100 focus:outline-none focus:border-blue-500"
              >
                <option value="claude-sonnet-4.5">Claude Sonnet 4.5</option>
                <option value="gpt-5-mini">GPT-5 Mini</option>
                <option value="gemini-2.5-flash">Gemini 2.5 Flash</option>
                <option value="deepseek-v3">DeepSeek V3</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-blue-600 hover:bg-blue-500 text-white font-medium py-2.5 px-4 rounded-lg transition-colors flex items-center justify-center gap-2 text-sm disabled:opacity-50"
            >
              {loading ? (
                <>Running Genkit Flow...</>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" /> Run Genkit Flow
                </>
              )}
            </button>
          </form>
        </div>

        <div className="lg:col-span-2 bg-zinc-900/60 border border-zinc-800 rounded-xl p-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                <Cpu className="w-5 h-5 text-emerald-400" /> Flow Execution Output
              </h2>
              {result && (
                <span className="flex items-center gap-1.5 text-xs bg-emerald-500/10 text-emerald-400 px-2.5 py-1 rounded-full border border-emerald-500/20">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Confidence: {(result.confidence * 100).toFixed(0)}%
                </span>
              )}
            </div>

            {result ? (
              <div className="space-y-4">
                <div className="bg-zinc-950 p-4 rounded-lg border border-zinc-800">
                  <span className="text-xs text-zinc-400 block mb-1">Recommended Model:</span>
                  <span className="text-sm font-mono text-blue-400 bg-blue-500/10 px-2 py-0.5 rounded border border-blue-500/20">
                    {result.recommendedModel}
                  </span>
                </div>
                <div className="bg-zinc-950 p-4 rounded-lg border border-zinc-800">
                  <span className="text-xs text-zinc-400 block mb-2">Assistant Response:</span>
                  <p className="text-sm text-zinc-200 whitespace-pre-wrap leading-relaxed">{result.response}</p>
                </div>
              </div>
            ) : (
              <div className="h-64 flex flex-col items-center justify-center text-center text-zinc-500">
                <Bot className="w-12 h-12 mb-3 opacity-30" />
                <p className="text-sm">Run a Genkit AI flow to see intelligence recommendations and outputs.</p>
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-zinc-800/60 flex items-center justify-between text-xs text-zinc-400">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-blue-400" /> Firebase Auth & Firestore Connected
            </span>
            <span>Genkit v1.0 + Google AI Plugin</span>
          </div>
        </div>
      </div>
    </div>
  )
}
