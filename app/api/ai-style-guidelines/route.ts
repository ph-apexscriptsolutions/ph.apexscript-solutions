import { NextResponse } from 'next/server'
import {
  createAIStyleGuideline,
  deleteAIStyleGuideline,
  getGuidelinesSupabaseClient,
  listAIStyleGuidelines,
} from '@/lib/ai-style-guidelines-store'

export async function GET(request: Request) {
  try {
    const supabase = getGuidelinesSupabaseClient()
    if (!supabase) {
      return NextResponse.json({ error: 'Missing Supabase server configuration.' }, { status: 500 })
    }

    const { searchParams } = new URL(request.url)
    const department = searchParams.get('department')

    const { guidelines, storageFallback } = await listAIStyleGuidelines(supabase, department)
    return NextResponse.json({ success: true, guidelines, storageFallback })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to fetch guidelines' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const supabase = getGuidelinesSupabaseClient()
    if (!supabase) {
      return NextResponse.json({ error: 'Missing Supabase server configuration.' }, { status: 500 })
    }

    const body = await request.json()
    const { category, department, title, rule_content, examples, created_by } = body

    if (!title || !title.trim()) {
      return NextResponse.json({ error: 'Title is required.' }, { status: 400 })
    }
    if (!rule_content || !rule_content.trim()) {
      return NextResponse.json({ error: 'Rule content / explanation is required.' }, { status: 400 })
    }

    const { guideline, storageFallback } = await createAIStyleGuideline(supabase, {
      category,
      department,
      title,
      rule_content,
      examples,
      created_by,
    })

    return NextResponse.json({ success: true, guideline, storageFallback })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to add guideline' }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  try {
    const supabase = getGuidelinesSupabaseClient()
    if (!supabase) {
      return NextResponse.json({ error: 'Missing Supabase server configuration.' }, { status: 500 })
    }

    const { searchParams } = new URL(request.url)
    const idParam = searchParams.get('id')
    const id = idParam ? Number(idParam) : NaN

    if (!idParam || Number.isNaN(id)) {
      return NextResponse.json({ error: 'Valid numeric ID is required.' }, { status: 400 })
    }

    const { storageFallback } = await deleteAIStyleGuideline(supabase, id)
    return NextResponse.json({ success: true, storageFallback })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || 'Failed to delete guideline' }, { status: 500 })
  }
}
