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

  return []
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
