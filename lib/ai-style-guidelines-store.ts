import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export interface AIStyleGuideline {
  id: number
  category: string
  department: string
  title: string
  rule_content: string
  examples: string | null
  created_by?: string | null
  created_at: string
  updated_at?: string
}

const STORAGE_BUCKET = 'transcripts'
const STORAGE_PATH = 'admin/ai_style_guidelines.json'

const DEFAULT_SEED_GUIDELINES: AIStyleGuideline[] = [
  {
    id: 1,
    category: 'Speaker Labels',
    department: 'all',
    title: 'Standard Speaker Label Format',
    rule_content: 'All speaker names must be capitalized followed by a colon and a single space.',
    examples: 'Correct: JOHN DOE: Good morning.\nIncorrect: John Doe: Good morning / JOHN DOE - Good morning',
    created_by: 'System',
    created_at: new Date().toISOString(),
  },
  {
    id: 2,
    category: 'Timestamps',
    department: 'all',
    title: 'Inaudible & Crosstalk Timecodes',
    rule_content: 'When speech is unclear, use [inaudible HH:MM:SS] or [crosstalk HH:MM:SS] with brackets and exact time.',
    examples: 'Correct: We plan to [inaudible 00:14:22] next year.\nIncorrect: (inaudible 14:22) or [unclear]',
    created_by: 'System',
    created_at: new Date().toISOString(),
  },
  {
    id: 3,
    category: 'Numbers & Currency',
    department: 'all',
    title: 'Standard Numbers Rule',
    rule_content: 'Spell out numbers zero through nine. Use numerals for 10 and above. Always use currency symbols with numerals.',
    examples: 'Correct: We have four offices and 15 team members, spending $500.\nIncorrect: We have 4 offices and fifteen team members.',
    created_by: 'System',
    created_at: new Date().toISOString(),
  },
  {
    id: 4,
    category: 'Punctuation',
    department: 'all',
    title: 'False Starts & Self-Interruptions',
    rule_content: 'Use an em-dash (—) without surrounding spaces when a speaker breaks off or interrupts themselves.',
    examples: 'Correct: I thought that— well, I am not sure.\nIncorrect: I thought that -- well, I am not sure.',
    created_by: 'System',
    created_at: new Date().toISOString(),
  },
  {
    id: 5,
    category: 'Department Guide',
    department: 'senate',
    title: 'Congressional / Senate Titles',
    rule_content: 'Always capitalize formal committee titles (Chairman, Senator, Representative, Ranking Member) when addressing members.',
    examples: 'Correct: SENATOR SMITH: Thank you, Mr. Chairman.\nIncorrect: senator smith: thank you mr chairman',
    created_by: 'System',
    created_at: new Date().toISOString(),
  },
]

export function getGuidelinesSupabaseClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key)
}

function isMissingTableError(error: any): boolean {
  if (!error) return false
  const msg = String(error.message || '')
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    /does not exist|schema cache|Could not find the table/i.test(msg)
  )
}

async function ensureStorageBucket(supabase: SupabaseClient) {
  try {
    const { data: buckets } = await supabase.storage.listBuckets()
    if (buckets && buckets.some((b) => b.name === STORAGE_BUCKET)) return
    await supabase.storage.createBucket(STORAGE_BUCKET, { public: true })
  } catch {}
}

async function readFromStorage(supabase: SupabaseClient): Promise<AIStyleGuideline[]> {
  try {
    await ensureStorageBucket(supabase)
    const { data, error } = await supabase.storage.from(STORAGE_BUCKET).download(STORAGE_PATH)
    if (!error && data) {
      const parsed = JSON.parse(await data.text())
      if (Array.isArray(parsed)) return parsed
    }
  } catch {}

  // Seed default guidelines on first use
  await writeToStorage(supabase, DEFAULT_SEED_GUIDELINES)
  return DEFAULT_SEED_GUIDELINES
}

async function writeToStorage(supabase: SupabaseClient, guidelines: AIStyleGuideline[]) {
  await ensureStorageBucket(supabase)
  await supabase.storage.from(STORAGE_BUCKET).upload(
    STORAGE_PATH,
    Buffer.from(JSON.stringify(guidelines, null, 2), 'utf-8'),
    { contentType: 'application/json', upsert: true }
  )
}

export async function listAIStyleGuidelines(
  supabase: SupabaseClient,
  department?: string | null
): Promise<{ guidelines: AIStyleGuideline[]; storageFallback: boolean }> {
  let query = supabase
    .from('ai_style_guidelines')
    .select('*')
    .order('id', { ascending: false })

  if (department && department !== 'all') {
    query = query.or(`department.eq.${department},department.eq.all`)
  }

  const { data, error } = await query
  if (!error) {
    return { guidelines: (data || []) as AIStyleGuideline[], storageFallback: false }
  }

  if (!isMissingTableError(error)) {
    throw new Error(error.message)
  }

  const stored = await readFromStorage(supabase)
  const filtered =
    department && department !== 'all'
      ? stored.filter((g) => g.department === department || g.department === 'all')
      : stored
  return {
    guidelines: [...filtered].sort((a, b) => b.id - a.id),
    storageFallback: true,
  }
}

export async function createAIStyleGuideline(
  supabase: SupabaseClient,
  input: {
    category?: string
    department?: string
    title: string
    rule_content: string
    examples?: string | null
    created_by?: string | null
  }
): Promise<{ guideline: AIStyleGuideline; storageFallback: boolean }> {
  const payload = {
    category: input.category || 'General',
    department: input.department || 'all',
    title: input.title.trim(),
    rule_content: input.rule_content.trim(),
    examples: input.examples ? input.examples.trim() : null,
    created_by: input.created_by || 'Admin',
    updated_at: new Date().toISOString(),
  }

  const { data, error } = await supabase
    .from('ai_style_guidelines')
    .insert([payload])
    .select()
    .single()

  if (!error && data) {
    return { guideline: data as AIStyleGuideline, storageFallback: false }
  }

  if (!isMissingTableError(error)) {
    throw new Error(error?.message || 'Failed to add guideline')
  }

  const existing = await readFromStorage(supabase)
  const nextId = existing.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1
  const created: AIStyleGuideline = {
    id: nextId,
    ...payload,
    created_at: new Date().toISOString(),
  }
  await writeToStorage(supabase, [created, ...existing])
  return { guideline: created, storageFallback: true }
}

export async function deleteAIStyleGuideline(
  supabase: SupabaseClient,
  id: number
): Promise<{ storageFallback: boolean }> {
  const { error } = await supabase
    .from('ai_style_guidelines')
    .delete()
    .eq('id', id)

  if (!error) {
    return { storageFallback: false }
  }

  if (!isMissingTableError(error)) {
    throw new Error(error.message)
  }

  const existing = await readFromStorage(supabase)
  const updated = existing.filter((g) => Number(g.id) !== Number(id))
  await writeToStorage(supabase, updated)
  return { storageFallback: true }
}
