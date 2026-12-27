import { NextResponse } from 'next/server'
import {
  type AIStyleGuideline,
  getGuidelinesSupabaseClient,
  listAIStyleGuidelines,
} from '@/lib/ai-style-guidelines-store'
import { parseFormattingRuleMeta } from '@/utils/transcript-validation'

const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash']

async function discoverAvailableGeminiModels(apiKey: string): Promise<string[]> {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`)
    if (!res.ok) return []
    const data = await res.json()
    const models: any[] = Array.isArray(data?.models) ? data.models : []
    return models
      .filter(
        (m) =>
          typeof m?.name === 'string' &&
          Array.isArray(m?.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent') &&
          /gemini/i.test(m.name) &&
          !/embedding|imagen|veo|tts|audio|robotics|computer-use|image/i.test(m.name)
      )
      .map((m) => String(m.name).replace(/^models\//, ''))
      .sort((a, b) => {
        const aFlash = /flash/i.test(a) ? 0 : 1
        const bFlash = /flash/i.test(b) ? 0 : 1
        if (aFlash !== bFlash) return aFlash - bFlash
        return b.localeCompare(a, undefined, { numeric: true })
      })
  } catch {
    return []
  }
}

function buildKeywordFallbackReply(
  question: string,
  guidelines: AIStyleGuideline[],
  formattingRules: any[],
  validationRules: any[]
): string {
  const tokens = question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3)

  const scoreText = (text: string) => {
    const lower = text.toLowerCase()
    return tokens.reduce((acc, tok) => (lower.includes(tok) ? acc + 1 : acc), 0)
  }

  const matchedGuidelines = guidelines
    .map((g) => ({
      item: g,
      score: scoreText(`${g.title} ${g.category} ${g.rule_content} ${g.examples || ''}`),
    }))
    .filter((x) => x.score > 0 || tokens.length === 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.item)

  const matchedRules = [...formattingRules, ...validationRules]
    .map((r) => ({
      item: r,
      score: scoreText(`${r.name || r.rule_name || ''} ${r.pattern || r.find || ''} ${r.replacement || r.replace || ''} ${r.description || ''}`),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.item)

  const parts: string[] = []
  if (matchedGuidelines.length > 0) {
    parts.push('Here are the matching Admin AI Style Guidelines:')
    for (const g of matchedGuidelines) {
      parts.push(
        `• [${g.department.toUpperCase()} - ${g.category}] ${g.title}\n  ${g.rule_content}${
          g.examples ? `\n  Examples:\n  ${g.examples.replace(/\n/g, '\n  ')}` : ''
        }`
      )
    }
  }
  if (matchedRules.length > 0) {
    parts.push('Matching Formatting / Validation Rules:')
    for (const r of matchedRules) {
      const name = r.name || r.rule_name
      const find = r.pattern || r.find
      const rep = r.replacement || r.replace
      parts.push(`• ${name}: "${find}"${rep ? ` → "${rep}"` : ''}`)
    }
  }

  if (parts.length === 0) {
    parts.push('No exact rule match found in the saved guidelines for that question.')
  }

  parts.push(
    '\n(Note: Full conversational AI requires GEMINI_API_KEY to be set in environment variables — showing direct rule lookup from the Admin knowledge base.)'
  )

  return parts.join('\n\n')
}

export async function POST(request: Request) {
  try {
    const { message, department, chatHistory } = await request.json()

    if (!message || typeof message !== 'string' || !message.trim()) {
      return NextResponse.json({ error: 'Message cannot be empty.' }, { status: 400 })
    }

    const supabase = getGuidelinesSupabaseClient()
    let guidelines: AIStyleGuideline[] = []
    let formattingRules: any[] = []
    let validationRules: any[] = []

    if (supabase) {
      const [gRes, fRes, vRes] = await Promise.allSettled([
        listAIStyleGuidelines(supabase, department),
        supabase
          .from('formatting_rules')
          .select('name, description, pattern, replacement, department')
          .limit(30),
        (() => {
          let valQuery = supabase
            .from('transcript_validation_rules')
            .select('rule_name, category, find, replace, department')
            .eq('enabled', true)
            .limit(30)
          if (department && department !== 'all') {
            valQuery = valQuery.or(`department.eq.${department},department.eq.all`)
          }
          return valQuery
        })(),
      ])

      if (gRes.status === 'fulfilled') {
        guidelines = gRes.value.guidelines
      }
      if (fRes.status === 'fulfilled' && fRes.value.data) {
        formattingRules = fRes.value.data.map((r: any) => ({
          ...r,
          description: parseFormattingRuleMeta(r.description).cleanDescription,
        }))
      }
      if (vRes.status === 'fulfilled' && vRes.value.data) {
        validationRules = vRes.value.data
      }
    }

    const apiKey = process.env.GEMINI_API_KEY
    if (!apiKey) {
      return NextResponse.json({
        success: true,
        reply: buildKeywordFallbackReply(message, guidelines, formattingRules, validationRules),
        fallback: true,
      })
    }

    const customGuidelinesText =
      guidelines.length > 0
        ? guidelines
            .map(
              (g) =>
                `### [${g.department.toUpperCase()} - ${g.category}] ${g.title}\nRule: ${g.rule_content}${
                  g.examples ? `\nExamples:\n${g.examples}` : ''
                }`
            )
            .join('\n\n')
        : ''

    const formattingRulesText = [
      ...formattingRules.map(
        (r: any) =>
          `- [${r.department || 'all'}] ${r.name}: Find "${r.pattern}" -> Replace with "${r.replacement || ''}"${
            r.description ? ` (${r.description})` : ''
          }`
      ),
      ...validationRules.map(
        (r: any) =>
          `- [${r.department || 'all'} / ${r.category}] ${r.rule_name}: Find "${r.find}" -> Replace with "${r.replace || ''}"`
      ),
    ].join('\n')

    const systemPrompt = `You are the ApexScript AI Format Assistant.
Your job is to answer questions from transcribers, workers, and editors regarding transcription formats, speaker labels, numbers, punctuation, timestamps, and style guidelines.

OFFICIAL APEXSCRIPT GUIDELINES (Added and managed by Admins):
${customGuidelinesText ? customGuidelinesText : 'No custom admin guidelines uploaded yet; follow standard professional transcription practices below.'}

${formattingRulesText ? `AUTOMATED SYSTEM RULES:\n${formattingRulesText}\n` : ''}

DEFAULT STANDARD TRANSCRIPTION BASELINE:
- Speaker labels: Capitalized, followed by a colon and space: "JOHN DOE: Good morning."
- Timestamps: [HH:MM:SS] format for inaudibles and crosstalk: "[inaudible 00:04:12]".
- Interruptions: Use an em-dash (—) without spaces for self-interruptions and false starts.
- Numbers: Spell zero to nine, numerals for 10+ and currency ($500, £20).
- Departments: Adhere strictly to the requested department guidelines (Senate, Conference, Broadcast, Podcast, etc.).

INSTRUCTIONS:
1. Always give priority to the Admin Guidelines above.
2. Provide clear, direct, and ready-to-copy examples.
3. If the user pastes a transcript snippet, review it, highlight any mistakes, and provide the corrected version.
4. If an instruction is genuinely ambiguous or not covered, give the safest standard advice and mention that they can check with their shift editor for client-specific exceptions.`

    const contents: any[] = []
    if (Array.isArray(chatHistory)) {
      for (const msg of chatHistory.slice(-10)) {
        if (msg.role === 'user' || msg.role === 'assistant') {
          contents.push({
            role: msg.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: String(msg.content) }],
          })
        }
      }
    }

    const userPrompt =
      department && department !== 'all'
        ? `[Current Department Context: ${department.toUpperCase()}]\n${message}`
        : message

    contents.push({
      role: 'user',
      parts: [{ text: userPrompt }],
    })

    let lastErrorStatus = 500
    let lastErrorMsg = 'Failed to generate response from Gemini AI.'
    const MAX_ATTEMPTS = 3
    const startTime = Date.now()
    const BUDGET_MS = 18000

    const tryGenerateWithModel = async (model: string) => {
      const geminiEndpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`
      try {
        const response = await fetch(geminiEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(7500),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents,
            generationConfig: {
              temperature: 0.2,
              maxOutputTokens: 1024,
            },
          }),
        })

        if (response.ok) {
          const data = await response.json()
          const reply = data.candidates?.[0]?.content?.parts?.[0]?.text || 'No response generated.'
          return { ok: true as const, reply, model }
        }

        const errData = await response.json().catch(() => ({}))
        const msg = errData.error?.message || lastErrorMsg
        console.warn(`Gemini API error (${model}, ${response.status}):`, msg)
        return { ok: false as const, status: response.status, msg }
      } catch (err: any) {
        const msg = err?.name === 'TimeoutError' ? 'Gemini request timed out' : (err?.message || 'Request failed')
        console.warn(`Gemini fetch failed (${model}):`, msg)
        return { ok: false as const, status: 504, msg }
      }
    }

    const tried = new Set<string>()
    let shouldDiscover = false

    for (const model of GEMINI_MODELS) {
      if (tried.size >= MAX_ATTEMPTS || Date.now() - startTime > BUDGET_MS) break
      tried.add(model)
      const result = await tryGenerateWithModel(model)
      if (result.ok) {
        return NextResponse.json({ success: true, reply: result.reply, model: result.model })
      }
      lastErrorStatus = result.status
      lastErrorMsg = result.msg
      const isRetryableModelIssue =
        result.status === 404 ||
        result.status === 429 ||
        result.status === 503 ||
        result.status === 504 ||
        /no longer available|not found|deprecated|not supported|high demand|overloaded|try again later|unavailable|resource exhausted|timed out/i.test(result.msg)
      if (!isRetryableModelIssue) {
        break
      }
      shouldDiscover = true
    }

    if (shouldDiscover && tried.size < MAX_ATTEMPTS && Date.now() - startTime < BUDGET_MS) {
      const discovered = await discoverAvailableGeminiModels(apiKey)
      for (const model of discovered) {
        if (tried.size >= MAX_ATTEMPTS || Date.now() - startTime > BUDGET_MS) break
        if (tried.has(model)) continue
        tried.add(model)
        const result = await tryGenerateWithModel(model)
        if (result.ok) {
          return NextResponse.json({ success: true, reply: result.reply, model: result.model })
        }
        lastErrorStatus = result.status
        lastErrorMsg = result.msg
        const isRetryableModelIssue =
          result.status === 404 ||
          result.status === 429 ||
          result.status === 503 ||
          result.status === 504 ||
          /no longer available|not found|deprecated|not supported|high demand|overloaded|try again later|unavailable|resource exhausted|timed out/i.test(result.msg)
        if (!isRetryableModelIssue) {
          break
        }
      }
    }

    // If AI models are temporarily overloaded or timed out, return direct rule lookup instead of failing
    if (
      lastErrorStatus === 429 ||
      lastErrorStatus === 503 ||
      lastErrorStatus === 504 ||
      /high demand|overloaded|try again later|timed out|unavailable/i.test(lastErrorMsg)
    ) {
      return NextResponse.json({
        success: true,
        reply:
          buildKeywordFallbackReply(message, guidelines, formattingRules, validationRules) +
          `\n\n(AI service is temporarily busy: ${lastErrorMsg})`,
        fallback: true,
      })
    }

    return NextResponse.json({ error: lastErrorMsg }, { status: lastErrorStatus })
  } catch (error: any) {
    console.error('Format Assistant API Error:', error)
    return NextResponse.json({ error: error.message || 'Internal server error.' }, { status: 500 })
  }
}
