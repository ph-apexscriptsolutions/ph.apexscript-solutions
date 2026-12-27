'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { X, Loader2, Columns2, AlignLeft, Filter, Copy, Check, AlertCircle } from 'lucide-react'
import { computeWordDiffLines, computeTranscriptGrade, type WordDiffSegment } from '@/utils/transcript-diff'

interface TranscriptReviewModalProps {
  isOpen: boolean
  onClose: () => void
  assignment: { id?: number; reviewPath?: string; filename: string; revision_note?: string | null } | null
}

function renderSegments(segments: WordDiffSegment[]) {
  if (segments.length === 0) {
    return <span className="text-zinc-300 italic text-xs">—</span>
  }
  return segments.map((seg, idx) => {
    if (seg.type === 'removed') {
      return (
        <span
          key={idx}
          className="inline bg-red-100 text-red-900 border border-red-300/90 rounded px-1 py-0.5 font-semibold mx-0.5"
          title="Your original word (error)"
        >
          {seg.text}
        </span>
      )
    }
    if (seg.type === 'added') {
      return (
        <span
          key={idx}
          className="inline bg-emerald-100 text-emerald-900 border border-emerald-300/90 rounded px-1 py-0.5 font-semibold mx-0.5"
          title="Corrected word"
        >
          {seg.text}
        </span>
      )
    }
    return <span key={idx}>{seg.text}</span>
  })
}

export default function TranscriptReviewModal({ isOpen, onClose, assignment }: TranscriptReviewModalProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [originalText, setOriginalText] = useState('')
  const [editedText, setEditedText] = useState('')
  const [meta, setMeta] = useState<any>(null)
  const [viewMode, setViewMode] = useState<'inline' | 'side-by-side'>('inline')
  const [mistakesOnly, setMistakesOnly] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!isOpen || (!assignment?.id && !assignment?.reviewPath)) return
    let cancelled = false

    const loadReview = async () => {
      setLoading(true)
      setError(null)
      try {
        const query = assignment.reviewPath
          ? `reviewPath=${encodeURIComponent(assignment.reviewPath)}`
          : `assignmentId=${assignment.id}`
        const res = await fetch(`/api/production-assignments/review-transcript?${query}`)
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || 'Failed to load edited transcript')
        if (cancelled) return

        if (!data.hasReview) {
          setError('No edited transcript has been uploaded for this assignment yet.')
          setOriginalText('')
          setEditedText('')
          setMeta(null)
        } else {
          setOriginalText(data.originalText || '')
          setEditedText(data.editedText || '')
          setMeta(data.meta || null)
        }
      } catch (err: any) {
        if (!cancelled) {
          setError(err.message || 'Failed to load edited transcript')
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    loadReview()
    return () => {
      cancelled = true
    }
  }, [isOpen, assignment?.id, assignment?.reviewPath])

  const diffResult = useMemo(() => {
    if (!originalText && !editedText) return null
    return computeWordDiffLines(originalText, editedText)
  }, [originalText, editedText])

  const gradeResult = useMemo(() => {
    if (!diffResult) return null
    return computeTranscriptGrade(originalText, editedText, diffResult)
  }, [originalText, editedText, diffResult])

  const visibleLines = useMemo(() => {
    if (!diffResult) return []
    return mistakesOnly ? diffResult.lines.filter((l) => l.hasChanges) : diffResult.lines
  }, [diffResult, mistakesOnly])

  const handleCopyEdited = async () => {
    if (!editedText) return
    try {
      await navigator.clipboard.writeText(editedText)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // ignore clipboard errors
    }
  }

  if (!isOpen || !assignment) return null

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-3 sm:p-5 bg-black/65 backdrop-blur-md">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-5xl bg-white rounded-2xl border border-zinc-200 shadow-2xl flex flex-col max-h-[90vh] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 bg-gradient-to-r from-slate-50 to-zinc-50 px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 truncate">
              Transcript Mistakes & Corrections
            </h3>
            <p className="text-[11px] text-slate-500 truncate mt-0.5">
              File: <span className="font-semibold text-slate-700">{assignment.filename}</span>
              {meta?.updatedAt && (
                <span className="ml-2 text-slate-400">
                  • Reviewed {new Date(meta.updatedAt).toLocaleDateString()}
                </span>
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 transition"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scorecard Banner (Max 100) */}
        {!loading && !error && gradeResult && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 bg-slate-50/90 px-5 py-2.5">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex items-center gap-1.5 rounded-xl border px-3 py-1 text-xs font-extrabold shadow-2xs ${
                  gradeResult.score >= 90
                    ? 'bg-emerald-100 border-emerald-300 text-emerald-900'
                    : gradeResult.score >= 75
                    ? 'bg-amber-100 border-amber-300 text-amber-900'
                    : 'bg-red-100 border-red-300 text-red-900'
                }`}
              >
                <span>Rating: {gradeResult.score} / 100</span>
                <span className="opacity-80">({gradeResult.letter})</span>
              </div>
              {gradeResult.totalDeduction > 0 && (
                <span className="text-[11px] font-medium text-slate-500">
                  -{gradeResult.totalDeduction} pts total
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
              <span className="rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-red-800" title="Major errors (weight 4.0)">
                Major Errors (Speaker / Terms / Names / Spelling):{' '}
                {gradeResult.breakdown.speakerTermsNames.count + gradeResult.breakdown.wordSpelling.count} (-
                {Math.round(
                  (gradeResult.breakdown.speakerTermsNames.deduction +
                    gradeResult.breakdown.wordSpelling.deduction) *
                    10
                ) / 10}
                )
              </span>
              <span className="rounded-md border border-orange-200 bg-orange-50 px-2 py-0.5 text-orange-800" title="Capitalization error (weight 1.5)">
                Capitalization: {gradeResult.breakdown.capitalization.count} (-{gradeResult.breakdown.capitalization.deduction})
              </span>
              <span className="rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800" title="Minor error (weight 0.6)">
                Punctuation: {gradeResult.breakdown.punctuation.count} (-{gradeResult.breakdown.punctuation.deduction})
              </span>
              <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-700" title="Very low impact (weight 0.2)">
                Paragraph Position: {gradeResult.breakdown.paragraphPosition.count} (-{gradeResult.breakdown.paragraphPosition.deduction})
              </span>
            </div>
          </div>
        )}

        {/* Legend & Controls Bar */}
        {!loading && !error && diffResult && (
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2.5 border-b border-zinc-200 bg-white px-5 py-2.5">
            {/* Red / Green Legend & Counts */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-red-100 border border-red-300 px-2.5 py-0.5 text-[11px] font-bold text-red-900">
                <span className="h-2 w-2 rounded-full bg-red-600" />
                {diffResult.stats.errorCount} Error{diffResult.stats.errorCount === 1 ? '' : 's'} (Red)
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-[11px] font-bold text-emerald-900">
                <span className="h-2 w-2 rounded-full bg-emerald-600" />
                {diffResult.stats.correctionCount} Correction{diffResult.stats.correctionCount === 1 ? '' : 's'} (Green)
              </span>
              <span className="text-[11px] text-zinc-500 ml-1">
                ({diffResult.stats.changedLines} line{diffResult.stats.changedLines === 1 ? '' : 's'} edited)
              </span>
            </div>

            {/* Controls */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMistakesOnly((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                  mistakesOnly
                    ? 'border-amber-400 bg-amber-50 text-amber-900'
                    : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50'
                }`}
              >
                <Filter className="h-3 w-3" />
                {mistakesOnly ? 'Mistakes Only' : 'Full Transcript'}
              </button>

              <div className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('inline')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    viewMode === 'inline' ? 'bg-white text-slate-900 shadow-2xs' : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  <AlignLeft className="h-3 w-3" /> Inline
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('side-by-side')}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-semibold transition ${
                    viewMode === 'side-by-side' ? 'bg-white text-slate-900 shadow-2xs' : 'text-zinc-500 hover:text-zinc-800'
                  }`}
                >
                  <Columns2 className="h-3 w-3" /> Side by Side
                </button>
              </div>

              <button
                type="button"
                onClick={handleCopyEdited}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-50 transition"
              >
                {copied ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                {copied ? 'Copied' : 'Copy Corrected'}
              </button>
            </div>
          </div>
        )}

        {/* Reviewer Note Banner */}
        {(meta?.reviewerNote || assignment.revision_note) && !loading && !error && (
          <div className="shrink-0 border-b border-amber-200 bg-amber-50/70 px-5 py-2 text-xs text-amber-900">
            <span className="font-bold">Reviewer Note:</span>{' '}
            <span>{meta?.reviewerNote || assignment.revision_note}</span>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto bg-zinc-50/50 p-4 sm:p-5">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-16 text-zinc-500">
              <Loader2 className="h-6 w-6 animate-spin text-cyan-600 mb-2" />
              <p className="text-xs font-medium">Loading edited transcript & highlighting mistakes...</p>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center justify-center py-14 text-center max-w-md mx-auto">
              <AlertCircle className="h-8 w-8 text-amber-500 mb-2" />
              <p className="text-sm font-semibold text-slate-800">{error}</p>
            </div>
          ) : visibleLines.length === 0 ? (
            <div className="text-center py-12 text-xs text-zinc-500 font-medium">
              {mistakesOnly
                ? 'No word differences were found between the original and edited transcript.'
                : 'Transcript is empty.'}
            </div>
          ) : viewMode === 'inline' ? (
            <div className="rounded-xl border border-zinc-200 bg-white divide-y divide-zinc-100 shadow-2xs">
              {visibleLines.map((line) => {
                const isAddedPara = line.paragraphKind === 'added_paragraph'
                const isRemovedPara = line.paragraphKind === 'removed_paragraph'
                const isMovedPara = line.paragraphKind === 'moved_paragraph'
                return (
                  <div
                    key={line.lineNumber}
                    className={`flex gap-3 px-4 py-2.5 text-[13px] leading-relaxed ${
                      isAddedPara
                        ? 'border-l-4 border-l-emerald-500 bg-white'
                        : isMovedPara
                        ? 'border-l-4 border-l-slate-400 bg-white'
                        : isRemovedPara
                        ? 'border-l-4 border-l-red-400 bg-white'
                        : line.hasChanges
                        ? 'bg-amber-50/20'
                        : ''
                    }`}
                  >
                    <span className="w-8 shrink-0 select-none text-right font-mono text-[11px] text-zinc-400 pt-0.5">
                      {line.lineNumber}
                    </span>
                    <div className="flex-1 text-slate-800 whitespace-pre-wrap break-words">
                      {isAddedPara && (
                        <span className="inline-flex items-center rounded-full bg-emerald-50 border border-emerald-300 px-2 py-0.5 text-[10px] font-bold text-emerald-800 mr-2 align-middle">
                          Corrected Paragraph
                        </span>
                      )}
                      {isMovedPara && (
                        <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-bold text-slate-700 mr-2 align-middle">
                          Moved Paragraph
                        </span>
                      )}
                      {isRemovedPara && (
                        <span className="inline-flex items-center rounded-full bg-red-50 border border-red-300 px-2 py-0.5 text-[10px] font-bold text-red-800 mr-2 align-middle">
                          Removed Paragraph
                        </span>
                      )}
                      {renderSegments(line.inlineSegments)}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-zinc-200 bg-white overflow-hidden shadow-2xs">
              <div className="grid grid-cols-2 border-b border-zinc-200 bg-zinc-50 text-[11px] font-bold uppercase tracking-wide">
                <div className="px-4 py-2 text-red-800 border-r border-zinc-200">
                  Your Submitted Transcript (Errors in Red)
                </div>
                <div className="px-4 py-2 text-emerald-800">
                  Edited Transcript (Corrections in Green)
                </div>
              </div>
              <div className="divide-y divide-zinc-100">
                {visibleLines.map((line) => {
                  const isAddedPara = line.paragraphKind === 'added_paragraph'
                  const isRemovedPara = line.paragraphKind === 'removed_paragraph'
                  const isMovedPara = line.paragraphKind === 'moved_paragraph'
                  return (
                    <div
                      key={line.lineNumber}
                      className={`grid grid-cols-1 md:grid-cols-2 ${line.hasChanges && !isAddedPara && !isRemovedPara && !isMovedPara ? 'bg-amber-50/15' : ''}`}
                    >
                      <div className="flex gap-2.5 px-4 py-2.5 text-[13px] leading-relaxed md:border-r border-zinc-100">
                        <span className="w-7 shrink-0 select-none text-right font-mono text-[11px] text-zinc-400 pt-0.5">
                          {line.lineNumber}
                        </span>
                        <div className="flex-1 text-slate-800 whitespace-pre-wrap break-words">
                          {isRemovedPara && (
                            <span className="inline-flex items-center rounded-full bg-red-50 border border-red-300 px-2 py-0.5 text-[10px] font-bold text-red-800 mr-2 align-middle">
                              Removed Paragraph
                            </span>
                          )}
                          {renderSegments(line.originalSegments)}
                        </div>
                      </div>
                      <div className="flex gap-2.5 px-4 py-2.5 text-[13px] leading-relaxed border-t md:border-t-0 border-zinc-100">
                        <span className="w-7 shrink-0 select-none text-right font-mono text-[11px] text-zinc-400 pt-0.5 md:hidden">
                          {line.lineNumber}
                        </span>
                        <div className="flex-1 text-slate-800 whitespace-pre-wrap break-words">
                          {isAddedPara && (
                            <span className="inline-flex items-center rounded-full bg-emerald-50 border border-emerald-300 px-2 py-0.5 text-[10px] font-bold text-emerald-800 mr-2 align-middle">
                              Corrected Paragraph
                            </span>
                          )}
                          {isMovedPara && (
                            <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[10px] font-bold text-slate-700 mr-2 align-middle">
                              Moved Paragraph
                            </span>
                          )}
                          {renderSegments(line.editedSegments)}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
