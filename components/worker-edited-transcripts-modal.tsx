'use client'

import React, { useState } from 'react'
import { X, Eye, FileCheck2, Loader2, Calendar, Trash2 } from 'lucide-react'

export interface WorkerEditedTranscriptItem {
  reviewPath: string
  assignmentId: number | null
  filename: string
  updatedAt: string | null
  reviewerNote: string | null
  reviewedBy: string | null
  grade?: { score: number; letter: string } | null
}

interface WorkerEditedTranscriptsModalProps {
  isOpen: boolean
  onClose: () => void
  items: WorkerEditedTranscriptItem[]
  loading?: boolean
  workerName?: string
  isAdmin?: boolean
  onSelectReview: (item: WorkerEditedTranscriptItem) => void
  onDeleteReview?: (item: WorkerEditedTranscriptItem) => Promise<void> | void
}

export default function WorkerEditedTranscriptsModal({
  isOpen,
  onClose,
  items,
  loading = false,
  workerName,
  isAdmin = false,
  onSelectReview,
  onDeleteReview,
}: WorkerEditedTranscriptsModalProps) {
  const [deletingPath, setDeletingPath] = useState<string | null>(null)

  if (!isOpen) return null

  const handleDelete = async (item: WorkerEditedTranscriptItem) => {
    if (!isAdmin || !onDeleteReview) return
    if (!confirm(`Delete edited transcript "${item.filename}"? This cannot be undone.`)) return
    setDeletingPath(item.reviewPath)
    try {
      await onDeleteReview(item)
    } finally {
      setDeletingPath(null)
    }
  }

  return (
    <div className="fixed inset-0 z-[65] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl bg-white rounded-2xl border border-zinc-200 shadow-2xl flex flex-col max-h-[85vh] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        <div className="shrink-0 flex items-center justify-between border-b border-zinc-200 bg-gradient-to-r from-emerald-50 to-cyan-50 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-600 to-teal-600 text-white shadow-sm">
              <FileCheck2 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-slate-900">Edited Transcripts &amp; Mistakes</h3>
              <p className="text-[11px] text-slate-600 truncate">
                {workerName ? `${workerName} — ` : ''}Errors are highlighted in red, corrections in green
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-700 hover:bg-zinc-100 transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-zinc-50/50">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-12 text-zinc-500">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-600 mb-2" />
              <p className="text-xs font-medium">Loading edited transcripts...</p>
            </div>
          ) : items.length === 0 ? (
            <div className="text-center py-12 px-4">
              <FileCheck2 className="h-9 w-9 text-zinc-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-slate-700">No edited transcripts yet</p>
              <p className="text-xs text-zinc-500 mt-1">
                When an admin uploads an edited transcript for your work, it will appear here so you can review your mistakes.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {items.map((item) => (
                <div
                  key={item.reviewPath}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white p-3.5 shadow-2xs hover:border-emerald-300 transition"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-xs sm:text-sm font-bold text-slate-900 break-words">{item.filename}</p>
                      {item.grade && typeof item.grade.score === 'number' && (
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                            item.grade.score >= 90
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                              : item.grade.score >= 75
                              ? 'bg-amber-50 text-amber-800 border-amber-300'
                              : 'bg-red-50 text-red-800 border-red-300'
                          }`}
                        >
                          {item.grade.score}/100 ({item.grade.letter})
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] text-zinc-500">
                      {item.updatedAt && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          {new Date(item.updatedAt).toLocaleDateString()}
                        </span>
                      )}
                      {item.reviewedBy && <span>• Reviewed by {item.reviewedBy}</span>}
                    </div>
                    {item.reviewerNote && (
                      <p className="mt-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
                        <span className="font-semibold">Note:</span> {item.reviewerNote}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onSelectReview(item)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      See Mistakes
                    </button>
                    {isAdmin && onDeleteReview && (
                      <button
                        type="button"
                        disabled={deletingPath === item.reviewPath}
                        onClick={() => handleDelete(item)}
                        className="inline-flex items-center justify-center gap-1 rounded-lg bg-red-600 hover:bg-red-700 px-2.5 py-1.5 text-xs font-bold text-white shadow-sm transition disabled:opacity-50"
                        title="Delete edited transcript (Admin only)"
                      >
                        {deletingPath === item.reviewPath ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-3.5 w-3.5" />
                        )}
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
