import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { computeTranscriptGrade } from '@/utils/transcript-diff'

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const BUCKET = 'transcripts'

function getSupabaseClient() {
  if (!supabaseUrl || !supabaseServiceRoleKey) {
    throw new Error('Missing Supabase configuration')
  }
  return createClient(supabaseUrl, supabaseServiceRoleKey)
}

async function ensureBucket(supabase: any) {
  try {
    const { data: buckets, error: listErr } = await supabase.storage.listBuckets()
    if (!listErr && buckets) {
      if (buckets.some((b: any) => b.name === BUCKET)) return
    }
    await supabase.storage.createBucket(BUCKET, { public: true })
  } catch (err) {
    console.error('Bucket ensure check error:', err)
  }
}

async function downloadTextIfExists(supabase: any, path: string): Promise<string | null> {
  const { data, error } = await supabase.storage.from(BUCKET).download(path)
  if (error || !data) return null
  return await data.text()
}

const GRADE_VERSION = 3

async function resolveReviewMetaAndGrade(
  supabase: any,
  basePath: string
): Promise<{ meta: any; grade: { score: number; letter: string } | null }> {
  const metaText = await downloadTextIfExists(supabase, `${basePath}/meta.json`)
  let meta: any = null
  if (metaText) {
    try { meta = JSON.parse(metaText) } catch { meta = null }
  }

  if (meta?.grade && typeof meta.grade.score === 'number' && meta.gradeVersion === GRADE_VERSION) {
    return { meta, grade: meta.grade }
  }

  const [originalText, submittedText, editedText] = await Promise.all([
    downloadTextIfExists(supabase, `${basePath}/original.txt`),
    downloadTextIfExists(supabase, `${basePath}/submitted.txt`),
    downloadTextIfExists(supabase, `${basePath}/edited.txt`),
  ])

  const resolvedOrig = originalText ?? submittedText ?? ''
  if (!editedText || !resolvedOrig) {
    return { meta, grade: meta?.grade || null }
  }

  const computed = computeTranscriptGrade(resolvedOrig, editedText)
  const grade = { score: computed.score, letter: computed.letter }

  // Update meta.json with current grade version so future list loads are instant
  try {
    const updatedMeta = {
      ...(meta || {}),
      grade,
      gradeVersion: GRADE_VERSION,
    }
    await supabase.storage
      .from(BUCKET)
      .upload(
        `${basePath}/meta.json`,
        new Blob([JSON.stringify(updatedMeta)], { type: 'application/json;charset=utf-8' }),
        { upsert: true, contentType: 'application/json;charset=utf-8' }
      )
  } catch {
    // non-fatal
  }

  return { meta, grade }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const action = searchParams.get('action')
    const assignmentId = searchParams.get('assignmentId')
    const assignmentIdsParam = searchParams.get('assignmentIds')
    const workerId = searchParams.get('workerId')
    const reviewPath = searchParams.get('reviewPath')

    const supabase = getSupabaseClient()
    await ensureBucket(supabase)

    // List all edited transcripts for a worker (both assignment-linked and standalone)
    if (action === 'worker-list' && workerId) {
      const items: Array<{
        reviewPath: string
        assignmentId: number | null
        filename: string
        updatedAt: string | null
        reviewerNote: string | null
        reviewedBy: string | null
        grade?: { score: number; letter: string } | null
      }> = []

      // 1. Check assignment-linked reviews
      const ids = (assignmentIdsParam || '')
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n) && n > 0)
        .slice(0, 100)

      await Promise.all(
        ids.map(async (id) => {
          const basePath = `reviews/assignment_${id}`
          const { data: files, error } = await supabase.storage.from(BUCKET).list(basePath, { limit: 10 })
          if (!error && files && files.some((f: any) => f.name === 'edited.txt')) {
            const { meta, grade } = await resolveReviewMetaAndGrade(supabase, basePath)
            items.push({
              reviewPath: basePath,
              assignmentId: id,
              filename: meta?.filename || `Assignment #${id}`,
              updatedAt: meta?.updatedAt || null,
              reviewerNote: meta?.reviewerNote || null,
              reviewedBy: meta?.reviewedBy || null,
              grade,
            })
          }
        })
      )

      // 2. Check standalone worker reviews under reviews/worker_{workerId}/
      const workerFolder = `reviews/worker_${workerId}`
      const { data: customFolders, error: customErr } = await supabase.storage
        .from(BUCKET)
        .list(workerFolder, { limit: 100 })

      if (!customErr && customFolders && customFolders.length > 0) {
        await Promise.all(
          customFolders.map(async (folder: any) => {
            if (!folder?.name) return
            const basePath = `${workerFolder}/${folder.name}`
            const { data: files, error } = await supabase.storage.from(BUCKET).list(basePath, { limit: 10 })
            if (!error && files && files.some((f: any) => f.name === 'edited.txt')) {
              const { meta, grade } = await resolveReviewMetaAndGrade(supabase, basePath)
              items.push({
                reviewPath: basePath,
                assignmentId: null,
                filename: meta?.filename || folder.name,
                updatedAt: meta?.updatedAt || null,
                reviewerNote: meta?.reviewerNote || null,
                reviewedBy: meta?.reviewedBy || null,
                grade,
              })
            }
          })
        )
      }

      items.sort((a, b) => {
        const ta = a.updatedAt ? new Date(a.updatedAt).getTime() : 0
        const tb = b.updatedAt ? new Date(b.updatedAt).getTime() : 0
        return tb - ta
      })

      return NextResponse.json({ items })
    }

    // Batch check which assignment IDs have an edited transcript available
    if (assignmentIdsParam) {
      const ids = assignmentIdsParam
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => !Number.isNaN(n) && n > 0)
        .slice(0, 100)

      const reviewedIds: number[] = []
      const submittedIds: number[] = []

      await Promise.all(
        ids.map(async (id) => {
          const { data: files, error } = await supabase.storage
            .from(BUCKET)
            .list(`reviews/assignment_${id}`, { limit: 10 })
          if (!error && files && files.length > 0) {
            const names = new Set(files.map((f: any) => f.name))
            if (names.has('edited.txt')) {
              reviewedIds.push(id)
            }
            if (names.has('submitted.txt') || names.has('original.txt')) {
              submittedIds.push(id)
            }
          }
        })
      )

      return NextResponse.json({ reviewedIds, submittedIds })
    }

    if (!reviewPath && !assignmentId) {
      return NextResponse.json({ error: 'Missing assignmentId or reviewPath parameter' }, { status: 400 })
    }

    // Sanitize reviewPath so it stays under reviews/
    const basePath = reviewPath && reviewPath.startsWith('reviews/')
      ? reviewPath.replace(/\.\./g, '')
      : `reviews/assignment_${assignmentId}`

    const [originalText, submittedText, editedText, metaText] = await Promise.all([
      downloadTextIfExists(supabase, `${basePath}/original.txt`),
      downloadTextIfExists(supabase, `${basePath}/submitted.txt`),
      downloadTextIfExists(supabase, `${basePath}/edited.txt`),
      downloadTextIfExists(supabase, `${basePath}/meta.json`),
    ])

    let meta: any = null
    if (metaText) {
      try {
        meta = JSON.parse(metaText)
      } catch {
        meta = null
      }
    }

    const resolvedOriginal = originalText ?? submittedText ?? ''
    const hasReview = editedText !== null && editedText.trim().length > 0
    const hasSubmitted = (originalText !== null && originalText.length > 0) || (submittedText !== null && submittedText.length > 0)

    return NextResponse.json({
      hasReview,
      hasSubmitted,
      originalText: resolvedOriginal,
      editedText: editedText ?? '',
      meta,
    })
  } catch (err: any) {
    console.error('Review transcript GET error:', err)
    return NextResponse.json({ error: err.message || 'Failed to load review transcript' }, { status: 500 })
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json()
    const { assignmentId, workerId, filename, originalText, editedText, reviewerNote, reviewedBy } = body

    if (!assignmentId && !workerId) {
      return NextResponse.json({ error: 'Missing assignmentId or workerId' }, { status: 400 })
    }
    if (typeof editedText !== 'string' || !editedText.trim()) {
      return NextResponse.json({ error: 'Edited transcript text is required.' }, { status: 400 })
    }

    const supabase = getSupabaseClient()
    await ensureBucket(supabase)

    const basePath = assignmentId
      ? `reviews/assignment_${assignmentId}`
      : `reviews/worker_${workerId}/custom_${Date.now()}`

    // Resolve original text: use provided text, or fall back to worker's auto-saved submission
    let resolvedOriginal = typeof originalText === 'string' && originalText.trim().length > 0
      ? originalText
      : null

    if (!resolvedOriginal && assignmentId) {
      resolvedOriginal =
        (await downloadTextIfExists(supabase, `${basePath}/submitted.txt`)) ??
        (await downloadTextIfExists(supabase, `${basePath}/original.txt`))
    }

    if (!resolvedOriginal || !resolvedOriginal.trim()) {
      return NextResponse.json(
        { error: 'Worker original transcript was not found on record. Please upload or paste the worker’s original transcript as well.' },
        { status: 400 }
      )
    }

    const computedGrade = computeTranscriptGrade(resolvedOriginal, editedText)

    const uploads: Array<Promise<any>> = [
      supabase.storage
        .from(BUCKET)
        .upload(`${basePath}/original.txt`, new Blob([resolvedOriginal], { type: 'text/plain;charset=utf-8' }), {
          upsert: true,
          contentType: 'text/plain;charset=utf-8',
        }),
      supabase.storage
        .from(BUCKET)
        .upload(`${basePath}/edited.txt`, new Blob([editedText], { type: 'text/plain;charset=utf-8' }), {
          upsert: true,
          contentType: 'text/plain;charset=utf-8',
        }),
      supabase.storage
        .from(BUCKET)
        .upload(
          `${basePath}/meta.json`,
          new Blob(
            [
              JSON.stringify({
                assignmentId: assignmentId || null,
                workerId: workerId || null,
                filename: filename || (assignmentId ? `Assignment #${assignmentId}` : 'Edited Transcript'),
                updatedAt: new Date().toISOString(),
                reviewedBy: reviewedBy || 'Admin',
                reviewerNote: reviewerNote || null,
                grade: {
                  score: computedGrade.score,
                  letter: computedGrade.letter,
                },
                gradeVersion: GRADE_VERSION,
              }),
            ],
            { type: 'application/json;charset=utf-8' }
          ),
          {
            upsert: true,
            contentType: 'application/json;charset=utf-8',
          }
        ),
    ]

    const results = await Promise.all(uploads)
    for (const r of results) {
      if (r.error) {
        throw new Error(r.error.message || 'Failed to upload review transcript')
      }
    }

    return NextResponse.json({ success: true, reviewPath: basePath })
  } catch (err: any) {
    console.error('Review transcript POST error:', err)
    return NextResponse.json({ error: err.message || 'Failed to save review transcript' }, { status: 500 })
  }
}

export async function DELETE(request: Request) {
  try {
    const body = await request.json()
    const { reviewPath, assignmentId, requesterId } = body

    if (!requesterId) {
      return NextResponse.json({ error: 'Unauthorized: missing requesterId' }, { status: 401 })
    }

    const supabase = getSupabaseClient()

    // Verify requester is an admin
    const { data: profile, error: profileErr } = await supabase
      .from('worker_profiles')
      .select('role')
      .eq('id', requesterId)
      .single()

    const role = profile?.role
    const isAdmin =
      role === 'admin' ||
      role === 'project_manager' ||
      role === 'project_manager_human_resource'

    if (profileErr || !isAdmin) {
      return NextResponse.json({ error: 'Forbidden: only admins can delete edited transcripts.' }, { status: 403 })
    }

    if (!reviewPath && !assignmentId) {
      return NextResponse.json({ error: 'Missing reviewPath or assignmentId' }, { status: 400 })
    }

    const basePath =
      reviewPath && typeof reviewPath === 'string' && reviewPath.startsWith('reviews/')
        ? reviewPath.replace(/\.\./g, '')
        : `reviews/assignment_${assignmentId}`

    // Remove edited transcript files (keep submitted.txt if assignment-linked so admin can re-upload later)
    const filesToDelete = basePath.startsWith('reviews/worker_')
      ? [`${basePath}/edited.txt`, `${basePath}/original.txt`, `${basePath}/meta.json`, `${basePath}/submitted.txt`]
      : [`${basePath}/edited.txt`, `${basePath}/original.txt`, `${basePath}/meta.json`]

    const { error: removeErr } = await supabase.storage.from(BUCKET).remove(filesToDelete)
    if (removeErr) {
      throw new Error(removeErr.message || 'Failed to delete edited transcript')
    }

    return NextResponse.json({ success: true })
  } catch (err: any) {
    console.error('Review transcript DELETE error:', err)
    return NextResponse.json({ error: err.message || 'Failed to delete edited transcript' }, { status: 500 })
  }
}
