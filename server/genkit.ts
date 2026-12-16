import { genkit } from 'genkit'
import { googleAI } from '@genkit-ai/google-genai'

export const ai = genkit({
  plugins: [googleAI({ apiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY })],
  model: 'googleai/gemini-2.5-flash',
})

export const gatewayAssistantFlow = ai.defineFlow(
  'gatewayAssistantFlow',
  async (input: { prompt?: string; modelPreference?: string }) => {
    const promptText = input?.prompt || 'Optimize my API request routing.'
    const modelPref = input?.modelPreference || 'claude-sonnet-4.5'

    try {
      const aiResponse = await ai.generate({
        prompt: `You are Native1API Genkit Assistant operating with Firebase and Neon backend intelligence. Analyze the user prompt: "${promptText}". Suggest the best AI model (Claude Sonnet 4.5, GPT-5 Mini, Gemini Flash, DeepSeek V3, etc.) and provide an expert answer.`,
      })

      return {
        response: aiResponse.text || 'No response generated.',
        recommendedModel: modelPref,
        confidence: 0.96,
      }
    } catch (err) {
      return {
        response: `Genkit gateway processing error: ${err instanceof Error ? err.message : 'Unknown error'}`,
        recommendedModel: modelPref,
        confidence: 0.5,
      }
    }
  },
)
