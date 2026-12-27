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

const NOT_IN_GUIDE_MESSAGE =
  'This format is not yet in the AI Style Guide. Please ask the Senior Editor or PMHR for the correct format.'

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'how', 'what', 'when', 'where', 'which', 'that', 'this',
  'format', 'formatting', 'rule', 'rules', 'guide', 'style', 'use', 'should', 'can',
  'conference', 'senate', 'broadcast', 'podcast', 'academics', 'medical', 'earnings',
])

function buildKeywordFallbackReply(
  question: string,
  guidelines: AIStyleGuideline[],
  formattingRules: any[],
  dictionaryTerms: string[],
  department?: string
): string {
  const tokens = question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP_WORDS.has(t))

  const scoreText = (text: string) => {
    const lower = text.toLowerCase()
    return tokens.reduce((acc, tok) => (lower.includes(tok) ? acc + 1 : acc), 0)
  }

  const matchedGuidelines =
    tokens.length === 0
      ? []
      : guidelines
          .map((g) => ({
            item: g,
            score: scoreText(`${g.title} ${g.category} ${g.rule_content} ${g.examples || ''}`),
          }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 2)
          .map((x) => x.item)

  const matchedFormatting =
    tokens.length === 0
      ? []
      : formattingRules
          .map((r) => ({
            item: r,
            score: scoreText(`${r.name || ''} ${r.pattern || ''} ${r.replacement || ''} ${r.description || ''}`),
          }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 3)
          .map((x) => x.item)

  const matchedTerms =
    tokens.length === 0
      ? []
      : dictionaryTerms.filter((t) => tokens.some((tok) => t.toLowerCase().includes(tok))).slice(0, 5)

  if (matchedGuidelines.length === 0 && matchedFormatting.length === 0 && matchedTerms.length === 0) {
    return `${NOT_IN_GUIDE_MESSAGE}${department && department !== 'all' ? ` (Department: ${department.toUpperCase()})` : ''}`
  }

  const parts: string[] = []
  if (matchedGuidelines.length > 0) {
    parts.push('Based on the Admin AI Style Rules:')
    for (const g of matchedGuidelines) {
      parts.push(
        `• [${g.department.toUpperCase()} - ${g.category}] ${g.title}\n  ${g.rule_content}${
          g.examples ? `\n  Examples:\n  ${g.examples.replace(/\n/g, '\n  ')}` : ''
        }`
      )
    }
  }
  if (matchedFormatting.length > 0) {
    parts.push('Based on saved Format Rules:')
    for (const r of matchedFormatting) {
      const actionLabel = r.actions?.includes('remove') && !r.replacement ? 'Remove' : `"${r.replacement || ''}"`
      parts.push(`• ${r.name}: "${r.pattern}" → ${actionLabel}`)
    }
  }
  if (matchedTerms.length > 0) {
    parts.push(`Technical Dictionary capitalization/spelling:\n• ${matchedTerms.join(', ')}`)
  }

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
    let dictionaryTerms: string[] = []

    if (supabase) {
      const [gRes, fRes, dRes] = await Promise.allSettled([
        listAIStyleGuidelines(supabase, department),
        (() => {
          let q = supabase
            .from('formatting_rules')
            .select('name, description, pattern, replacement, department')
            .limit(50)
          if (department && department !== 'all') {
            q = q.or(`department.eq.${department},department.eq.all`)
          }
          return q
        })(),
        (() => {
          let q = supabase
            .from('custom_dictionary')
            .select('term')
            .eq('enabled', true)
            .limit(100)
          if (department && department !== 'all') {
            q = q.or(`department.eq.${department},department.eq.all`)
          }
          return q
        })(),
      ])

      if (gRes.status === 'fulfilled') {
        guidelines = gRes.value.guidelines
      }
      if (fRes.status === 'fulfilled' && fRes.value.data) {
        formattingRules = fRes.value.data.map((r: any) => {
          const { cleanDescription, actions } = parseFormattingRuleMeta(r.description, r.actions)
          return { ...r, description: cleanDescription, actions }
        })
      }
      if (dRes.status === 'fulfilled' && dRes.value.data) {
        dictionaryTerms = dRes.value.data.map((d: any) => d.term).filter(Boolean)
      }
    }

    // If no Admin rules or terms exist for this department yet, tell the worker to ask Senior Editor or PMHR
    if (guidelines.length === 0 && formattingRules.length === 0 && dictionaryTerms.length === 0) {
      return NextResponse.json({
        success: true,
        reply: NOT_IN_GUIDE_MESSAGE,
      })
    }

    const apiKey = process.env.GEMINI_API_KEY
    if (!apiKey) {
      return NextResponse.json({
        success: true,
        reply: buildKeywordFallbackReply(message, guidelines, formattingRules, dictionaryTerms, department),
        fallback: true,
      })
    }

    const customGuidelinesText = guidelines
      .map(
        (g) =>
          `### [${g.department.toUpperCase()} - ${g.category}] ${g.title}\nRule: ${g.rule_content}${
            g.examples ? `\nExamples:\n${g.examples}` : ''
          }`
      )
      .join('\n\n')

    const formattingRulesText = formattingRules
      .map((r: any) => {
        const { cleanDescription, isRegex } = parseFormattingRuleMeta(r.description, r.actions)
        const actionDesc =
          r.actions?.includes('remove') && !r.replacement
            ? 'Remove it'
            : `Replace with "${r.replacement || ''}"`
        const descPart = cleanDescription ? ` (${cleanDescription})` : ''
        const kindTag = isRegex ? ' [Pattern]' : ''
        return `- [${(r.department || 'all').toUpperCase()}]${kindTag} ${r.name}: "${r.pattern}" -> ${actionDesc}${descPart}`
      })
      .join('\n')

    const dictionaryText = dictionaryTerms.length > 0 ? dictionaryTerms.join(', ') : ''

    const systemPrompt = `You are the ApexScript AI Format Assistant.
Your ONLY source of truth is the OFFICIAL ADMIN RULES listed below (Admin AI Style Rules, Admin Format Rules, and Technical Dictionary terms).

${customGuidelinesText ? `OFFICIAL ADMIN AI STYLE RULES:\n${customGuidelinesText}\n` : ''}
${formattingRulesText ? `OFFICIAL ADMIN FORMAT RULES (including rules learned from edited transcripts):\n${formattingRulesText}\n` : ''}
${dictionaryText ? `OFFICIAL TECHNICAL DICTIONARY TERMS (exact spelling/capitalization):\n${dictionaryText}\n` : ''}

STRICT INSTRUCTIONS:
1. Base your answer ONLY on the Official Admin Rules above. Do NOT use outside, general, or assumed transcription rules that are not written above.
2. Answer ONLY the specific question or topic the user asked about. Do NOT include, list, or append other unrelated rules from the list above (for example, if they ask about crosstalk, ONLY answer with the crosstalk rule — do NOT add speaker label rules or any other unrelated rules).
3. Pay close attention to the requested department (${(department || 'all').toUpperCase()}). A rule marked for a specific department (e.g., SENATE) does NOT apply to a different department (e.g., CONFERENCE) unless it is marked ALL or matches the requested department.
4. If the specific format, rule, or topic the user is asking about is NOT explicitly covered in the Official Admin Rules above, DO NOT guess, invent, or give generic formatting advice. Instead, reply clearly:
   "This format is not yet in the AI Style Guide. It's better to ask the Senior Editor or PMHR for that format."
5. When a matching rule IS present above, give a clean, concise answer with only that rule and its examples (do not dump raw "### [DEPARTMENT - Category]" headers).
6. If the user pastes a transcript snippet, check it ONLY against the rules listed above.`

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
        reply: buildKeywordFallbackReply(message, guidelines, formattingRules, dictionaryTerms, department),
        fallback: true,
      })
    }

    return NextResponse.json({ error: lastErrorMsg }, { status: lastErrorStatus })
  } catch (error: any) {
    console.error('Format Assistant API Error:', error)
    return NextResponse.json({ error: error.message || 'Internal server error.' }, { status: 500 })
  }
}
