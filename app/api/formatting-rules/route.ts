import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import {
  encodeFormattingRuleDescription,
  normalizeRuleActions,
  parseFormattingRuleMeta,
} from '@/utils/transcript-validation'

const supabaseUrl = process.env.SUPABASE_URL
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY

export async function GET() {
  try {
    if (!supabaseUrl || !supabaseServiceRoleKey) {
      return NextResponse.json({ error: 'Missing Supabase server configuration.' }, { status: 500 })
    }

    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey)
    const { data, error } = await supabase
      .from('formatting_rules')
      .select('*')
      .order('created_at', { ascending: false })

    if (error) {
      console.error('Formatting rules fetch error:', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    const normalizedRules = (data || []).map((rule: any) => {
      const { cleanDescription, actions, isRegex, regexCaseSensitive } = parseFormattingRuleMeta(rule.description, rule.actions)
      return {
        ...rule,
        description: cleanDescription,
        actions,
        is_regex: isRegex || rule.is_regex || false,
        regex_case_sensitive: regexCaseSensitive || false,
      }
    })

    return NextResponse.json({ success: true, rules: normalizedRules })
  } catch (err: any) {
    console.error('Formatting rules GET error:', err)
    return NextResponse.json({ error: err.message || 'Failed to fetch formatting rules' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    if (!supabaseUrl || !supabaseServiceRoleKey) {
      return NextResponse.json({ error: 'Missing Supabase server configuration.' }, { status: 500 })
    }

    const { name, description, pattern, replacement, department, actions, isRegex, regexCaseSensitive } = await request.json()

    if (!name || !name.trim()) {
      return NextResponse.json({ error: 'Rule name is required.' }, { status: 400 })
    }

    if (!pattern || !pattern.trim()) {
      return NextResponse.json({ error: 'Pattern is required.' }, { status: 400 })
    }

    const normalizedActions = normalizeRuleActions(actions) || ['replace', 'ignore']
    const encodedDescWithRegex = encodeFormattingRuleDescription(
      description?.trim() || '',
      normalizedActions,
      Boolean(isRegex),
      Boolean(regexCaseSensitive)
    )

    const supabase = createClient(supabaseUrl, supabaseServiceRoleKey)
    const basePayload = {
      name: name.trim(),
      description: isRegex ? encodedDescWithRegex : (description?.trim() || ''),
      pattern: pattern.trim(),
      department: department?.trim() || 'all',
    }

    // Try inserting with both `replacement` and `actions` columns first
    let { data, error } = await supabase
      .from('formatting_rules')
      .insert([{
        ...basePayload,
        replacement: replacement?.trim() || '',
        actions: normalizedActions,
      }])
      .select()
      .single()

    // Fallback if `actions` and/or `replacement` columns do not exist yet:
    // encode `actions` safely inside `description` so it still works immediately
    if (error && (/actions/i.test(error.message || '') || /replacement/i.test(error.message || ''))) {
      const encodedDesc = encodeFormattingRuleDescription(
        description?.trim() || '',
        normalizedActions,
        Boolean(isRegex),
        Boolean(regexCaseSensitive)
      )
      const hasReplacementErr = /replacement/i.test(error.message || '')
      const fallbackPayload: Record<string, any> = {
        ...basePayload,
        description: encodedDesc,
      }
      if (!hasReplacementErr) {
        fallbackPayload.replacement = replacement?.trim() || ''
      }
      const retry = await supabase
        .from('formatting_rules')
        .insert([fallbackPayload])
        .select()
        .single()
      data = retry.data
      error = retry.error
    }

    if (error) {
      console.error('Formatting rule creation error:', error)
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    return NextResponse.json({ success: true, rule: data })
  } catch (err: any) {
    console.error('Formatting rule POST error:', err)
    return NextResponse.json({ error: err.message || 'Failed to add formatting rule' }, { status: 500 })
  }
}
