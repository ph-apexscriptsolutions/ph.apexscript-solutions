'use client'

import React, { useEffect, useState } from 'react'
import { X, Upload, Loader2, CheckCircle2, AlertTriangle, FileCheck2 } from 'lucide-react'

interface UploadEditedTranscriptModalProps {
  isOpen: boolean
  onClose: () => void
  assignment: { id: number; filename: string } | null
  assignments?: Array<{ id: number; filename: string; status?: string }>
  workerId?: string
  workerName?: string
  reviewedBy?: string
  onSaved?: (savedInfo: { assignmentId?: number; reviewPath?: string }) => void
}

export default function UploadEditedTranscriptModal({
  isOpen,
  onClose,
  assignment,
  assignments = [],
  workerId,
  workerName,
  reviewedBy,
  onSaved,
}: UploadEditedTranscriptModalProps) {
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string>('custom')
  const [customFilename, setCustomFilename] = useState('')
  const [hasSubmittedOnRecord, setHasSubmittedOnRecord] = useState(false)
  const [checkingExisting, setCheckingExisting] = useState(false)
  const [originalText, setOriginalText] = useState('')
  const [editedText, setEditedText] = useState('')
  const [reviewerNote, setReviewerNote] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen) return
    setError(null)
    if (assignment?.id) {
      setSelectedAssignmentId(String(assignment.id))
      setCustomFilename(assignment.filename || '')
    } else if (assignments.length > 0) {
      setSelectedAssignmentId(String(assignments[0].id))
      setCustomFilename(assignments[0].filename || '')
    } else {
      setSelectedAssignmentId('custom')
      setCustomFilename('')
    }
    setOriginalText('')
    setEditedText('')
    setReviewerNote('')
    setHasSubmittedOnRecord(false)
  }, [isOpen, assignment?.id, assignment?.filename, assignments])

  useEffect(() => {
    if (!isOpen) return
    if (!selectedAssignmentId || selectedAssignmentId === 'custom') {
      setHasSubmittedOnRecord(false)
      return
    }
    let cancelled = false
    setCheckingExisting(true)

    fetch(`/api/production-assignments/review-transcript?assignmentId=${selectedAssignmentId}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return
        setHasSubmittedOnRecord(Boolean(data.hasSubmitted))
        if (data.originalText) setOriginalText(data.originalText)
        else setOriginalText('')
        if (data.editedText) setEditedText(data.editedText)
        else setEditedText('')
        if (data.meta?.reviewerNote) setReviewerNote(data.meta.reviewerNote)
        else setReviewerNote('')
      })
      .catch(() => {
        if (!cancelled) setHasSubmittedOnRecord(false)
      })
      .finally(() => {
        if (!cancelled) setCheckingExisting(false)
      })

    return () => {
      cancelled = true
    }
  }, [isOpen, selectedAssignmentId])

  if (!isOpen) return null

  const activeAssignmentObj =
    selectedAssignmentId !== 'custom'
      ? assignments.find((a) => String(a.id) === selectedAssignmentId) || assignment
      : null

  const resolvedFilename =
    selectedAssignmentId === 'custom'
      ? customFilename.trim()
      : activeAssignmentObj?.filename || customFilename.trim()

  const handleFileLoad = async (e: React.ChangeEvent<HTMLInputElement>, target: 'original' | 'edited') => {
    const file = e.target.files?.[0]
    if (!file) return
    const text = await file.text()
    if (target === 'original') {
      setOriginalText(text)
      if (selectedAssignmentId === 'custom' && !customFilename.trim()) {
        setCustomFilename(file.name)
      }
    } else {
      setEditedText(text)
      if (selectedAssignmentId === 'custom' && !customFilename.trim()) {
        setCustomFilename(file.name)
      }
    }
    setError(null)
  }

  const handleSave = async () => {
    if (selectedAssignmentId === 'custom' && !resolvedFilename) {
      setError('Please enter a file name or select an assignment.')
      return
    }
    if (!editedText.trim()) {
      setError('Please upload or paste the edited transcript.')
      return
    }
    if (!hasSubmittedOnRecord && !originalText.trim()) {
      setError('Please upload or paste the worker’s original transcript so errors can be highlighted in red.')
      return
    }

    setIsSaving(true)
    setError(null)
    try {
      const numericAssignmentId =
        selectedAssignmentId !== 'custom' ? parseInt(selectedAssignmentId, 10) : undefined

      const res = await fetch('/api/production-assignments/review-transcript', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignmentId: numericAssignmentId,
          workerId,
          filename: resolvedFilename || undefined,
          originalText: originalText.trim() || undefined,
          editedText,
          reviewerNote: reviewerNote.trim() || undefined,
          reviewedBy: reviewedBy || 'Admin',
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Failed to save edited transcript')

      onSaved?.({ assignmentId: numericAssignmentId, reviewPath: data.reviewPath })
      onClose()
    } catch (err: any) {
      setError(err.message || 'Failed to save edited transcript')
    } finally {
      setIsSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/60 backdrop-blur-md">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 w-full max-w-2xl bg-white rounded-2xl border border-zinc-200 shadow-2xl flex flex-col max-h-[90vh] overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        <div className="shrink-0 flex items-center justify-between border-b border-zinc-200 bg-gradient-to-r from-emerald-50 to-teal-50 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
              <FileCheck2 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900">Upload Edited Transcript</h3>
              <p className="text-[11px] text-slate-600 truncate">
                {workerName ? `Worker: ${workerName}` : 'Share red/green mistake highlights with worker'}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-zinc-400 hover:text-zinc-700 p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Assignment selector or Custom filename */}
          {!assignment && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Select Assignment</label>
                <select
                  value={selectedAssignmentId}
                  onChange={(e) => setSelectedAssignmentId(e.target.value)}
                  className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {assignments.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.filename} ({a.status})
                    </option>
                  ))}
                  <option value="custom">+ Custom / Standalone File</option>
                </select>
              </div>
              {selectedAssignmentId === 'custom' && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Transcript File Name *</label>
                  <input
                    type="text"
                    value={customFilename}
                    onChange={(e) => setCustomFilename(e.target.value)}
                    placeholder="e.g. 0924_conference_call.txt"
                    className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              )}
            </div>
          )}

          {/* Status of worker's original transcript */}
          {checkingExisting ? (
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking saved submission...
            </div>
          ) : hasSubmittedOnRecord ? (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>Worker’s submitted transcript is already saved on record. Errors will be highlighted in red automatically.</span>
            </div>
          ) : (
            <div className="space-y-1.5 rounded-xl border border-amber-200 bg-amber-50/60 p-3">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-amber-900">
                  Worker’s Original Transcript *
                </label>
                <label className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-800 hover:bg-amber-50 cursor-pointer">
                  <Upload className="h-3 w-3" /> Upload .txt
                  <input type="file" accept=".txt,text/plain" className="hidden" onChange={(e) => handleFileLoad(e, 'original')} />
                </label>
              </div>
              <p className="text-[11px] text-amber-700">
                Upload or paste the worker’s original version so mistakes can be highlighted in red:
              </p>
              <textarea
                value={originalText}
                onChange={(e) => { setOriginalText(e.target.value); setError(null) }}
                rows={4}
                placeholder="Paste worker's original submitted transcript here..."
                className="w-full rounded-xl border border-amber-200 bg-white px-3 py-2 text-xs text-zinc-800 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
            </div>
          )}

          {/* Edited transcript input */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-slate-800">
                Edited / Corrected Transcript *
              </label>
              <label className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer">
                <Upload className="h-3 w-3" /> Upload .txt
                <input type="file" accept=".txt,text/plain" className="hidden" onChange={(e) => handleFileLoad(e, 'edited')} />
              </label>
            </div>
            <textarea
              value={editedText}
              onChange={(e) => { setEditedText(e.target.value); setError(null) }}
              rows={7}
              placeholder="Paste or upload the corrected transcript here. Differences will be highlighted in red (errors) and green (corrections) for the worker..."
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {/* Optional Reviewer Note */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700">Reviewer Note (optional)</label>
            <input
              type="text"
              value={reviewerNote}
              onChange={(e) => setReviewerNote(e.target.value)}
              placeholder="e.g. Watch out for speaker labels and technical terms..."
              className="w-full rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-500" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="shrink-0 flex items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="rounded-lg border border-zinc-200 bg-white px-4 py-1.5 text-xs font-semibold text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={isSaving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileCheck2 className="h-3.5 w-3.5" />}
            {isSaving ? 'Saving...' : 'Save & Share with Worker'}
          </button>
        </div>
      </div>
    </div>
  )
}
