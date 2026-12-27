'use client'

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import {
  Loader2,
  Save,
  Download,
  Copy,
  Check,
  Search,
  RefreshCw,
  Type,
  Bold,
  Italic,
  Underline,
  RemoveFormatting,
  Palette,
  Highlighter,
  Undo,
  Redo,
  CheckCircle2,
  Users,
  Eye,
  EyeOff,
  Layers,
  Laptop,
  Globe,
  ChevronUp,
  ChevronDown,
  X,
  ArrowRightLeft,
  Replace,
  Music,
  Play,
  Pause,
  RotateCcw,
  FastForward,
  Clock,
  Settings,
  Plus,
  Trash2,
  Volume2,
  Zap,
  Upload,
  HelpCircle,
  AlertTriangle,
  LifeBuoy,
  Edit3,
  Radio,
  Sparkles,
  Send,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react'
import {
  saveAudioToDB,
  getAudioFromDB,
  deleteAudioFromDB,
  saveAudioPosition,
  getAudioPosition,
  clearAudioPosition,
} from '@/lib/transcript-audio-storage'
import { supabase } from '@/utils/supabase/client'
import {
  validateTranscript,
  detectFillerWords,
  detectTranscriptFormat,
  canAutoReplaceValidationIssue,
  canRemoveValidationIssue,
  canIgnoreValidationIssue,
  getDisplaySuggestedCorrection,
  parseFormattingRuleMeta,
  type ValidationIssue,
  type ValidationRule,
} from '@/utils/transcript-validation'
import {
  TRANSCRIPT_FORMAT_OPTIONS,
  extractTranscriptFormatFromDescription,
  getTranscriptFormatLabel,
  normalizeTranscriptFormat,
  type TranscriptFormatType,
} from '@/utils/assignment-formatter'

// ── SILENT CARET & WORD TRACKING HELPERS ──
function getCaretInfo(element: HTMLElement): { caretOffset: number; activeWord: string; wordRange: [number, number] } {
  let caretOffset = 0
  const sel = typeof window !== 'undefined' ? window.getSelection() : null
  if (sel && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0)
    if (element.contains(range.startContainer)) {
      try {
        const preCaretRange = range.cloneRange()
        preCaretRange.selectNodeContents(element)
        preCaretRange.setEnd(range.startContainer, range.startOffset)
        caretOffset = preCaretRange.toString().length
      } catch {}
    }
  }

  const fullText = element.innerText || ''
  let start = Math.min(caretOffset, fullText.length)
  while (start > 0 && /\S/.test(fullText[start - 1])) {
    start--
  }
  let end = Math.min(caretOffset, fullText.length)
  while (end < fullText.length && /\S/.test(fullText[end])) {
    end++
  }
  const activeWord = fullText.slice(start, end).trim()
  return {
    caretOffset,
    activeWord,
    wordRange: [start, end],
  }
}

function getRangeRectAtOffset(container: HTMLElement, startOffset: number, endOffset: number) {
  if (typeof window === 'undefined') return null
  try {
    const treeWalker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null)
    let currentOffset = 0
    let startNode: Node | null = null
    let startNodeOffset = 0
    let endNode: Node | null = null
    let endNodeOffset = 0

    while (treeWalker.nextNode()) {
      const node = treeWalker.currentNode
      const nodeLength = node.textContent?.length || 0
      if (!startNode && currentOffset + nodeLength >= startOffset) {
        startNode = node
        startNodeOffset = Math.max(0, startOffset - currentOffset)
      }
      if (!endNode && currentOffset + nodeLength >= endOffset) {
        endNode = node
        endNodeOffset = Math.max(0, endOffset - currentOffset)
        break
      }
      currentOffset += nodeLength
    }

    if (startNode && endNode) {
      const range = document.createRange()
      range.setStart(startNode, Math.min(startNodeOffset, startNode.textContent?.length || 0))
      range.setEnd(endNode, Math.min(endNodeOffset, endNode.textContent?.length || 0))
      const rect = range.getBoundingClientRect()
      const parentRect = container.parentElement?.getBoundingClientRect() || container.getBoundingClientRect()
      if (rect.width > 0 || rect.height > 0) {
        return {
          top: rect.top - parentRect.top,
          left: rect.left - parentRect.left,
          width: rect.width,
          height: rect.height,
        }
      }
    }
  } catch {}
  return null
}

function restoreCaretOffset(element: HTMLElement, offset: number) {
  if (typeof window === 'undefined' || !element) return
  try {
    const treeWalker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null)
    let currentOffset = 0
    let targetNode: Node | null = null
    let targetOffset = 0

    while (treeWalker.nextNode()) {
      const node = treeWalker.currentNode
      const len = node.textContent?.length || 0
      if (currentOffset + len >= offset) {
        targetNode = node
        targetOffset = Math.max(0, offset - currentOffset)
        break
      }
      currentOffset += len
    }

    if (targetNode) {
      const sel = window.getSelection()
      if (sel) {
        const range = document.createRange()
        range.setStart(targetNode, Math.min(targetOffset, targetNode.textContent?.length || 0))
        range.collapse(true)
        sel.removeAllRanges()
        sel.addRange(range)
      }
    }
  } catch {}
}

interface WorkerOption {
  id: string
  full_name?: string
  role?: string
  department?: string
  last_seen?: string
}

interface SlotInfo {
  slot: number
  title: string
  hasContent: boolean
  wordCount: number
  charCount: number
  preview: string
  updatedAt: string | null
}

interface TextShortcut {
  trigger: string
  replacement: string
}

interface HotkeySettings {
  play: string
  pause: string
  rewind: string
  fastForward: string
  copyTimestamp: string
  rewindSeconds: number
  fastSpeed: number
}

interface TranscriptEditorProps {
  role: 'admin' | 'worker'
  userId: string
  allWorkers?: WorkerOption[]
  initialWorkerId?: string
  initialSlot?: number
  onSlotChange?: (slot: number) => void
}

const DEFAULT_HOTKEYS: HotkeySettings = {
  play: 'F4',
  pause: 'F7',
  rewind: 'F2',
  fastForward: 'F3',
  copyTimestamp: 'F9',
  rewindSeconds: 2,
  fastSpeed: 1.5,
}

const DEFAULT_SHORTCUTS: TextShortcut[] = [
  { trigger: 's1:', replacement: 'Speaker 1:' },
  { trigger: 's2:', replacement: 'Speaker 2:' },
  { trigger: 'ia:', replacement: '[inaudible]' },
  { trigger: 'ct:', replacement: '[crosstalk]' },
  { trigger: 'lt:', replacement: '[laughter]' },
  { trigger: 'ap:', replacement: '[applause]' },
  { trigger: '(a', replacement: '(APPLAUSE)' },
]

export default function TranscriptEditor({
  role,
  userId,
  allWorkers = [],
  initialWorkerId,
  initialSlot,
  onSlotChange,
}: TranscriptEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const audioInputRef = useRef<HTMLInputElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const autoSaveTimerRef = useRef<NodeJS.Timeout | null>(null)
  const statsDebounceTimerRef = useRef<NodeJS.Timeout | null>(null)
  const autoSaveStatusRef = useRef<'saved' | 'saving' | 'unsaved' | 'idle'>('idle')
  const broadcastWorkerActivityRef = useRef<() => void>(() => {})

  // Hide tools / distraction-free focus mode
  const [hideTools, setHideTools] = useState(false)

  // Target User ID (if admin is inspecting a worker, targetUserId is the selected worker's ID)
  const [selectedWorkerId, setSelectedWorkerId] = useState<string>(
    role === 'admin' && initialWorkerId ? initialWorkerId : userId
  )
  const effectiveUserId = role === 'admin' ? selectedWorkerId : userId
  const effectiveRole = role === 'admin' && selectedWorkerId !== userId ? 'worker' : role

  // Slot state: 1 = Save Slot (manual), 2 = Auto-Save
  const [activeSlot, setActiveSlot] = useState<number>(() => {
    if (initialSlot === 2 || initialSlot === 5) return 2
    if (typeof window !== 'undefined') {
      try {
        const savedSlot = localStorage.getItem(`transcript_active_slot_${effectiveRole}_${effectiveUserId}`)
        if (savedSlot) {
          const parsed = parseInt(savedSlot, 10)
          if (parsed === 1 || parsed === 2) return parsed
        }
      } catch {}
    }
    return 1
  })
  const [slotsMeta, setSlotsMeta] = useState<SlotInfo[]>([])

  // Persist active slot choice so workers remain on their chosen slot across exits/refreshes
  useEffect(() => {
    if (typeof window !== 'undefined' && effectiveUserId) {
      try {
        localStorage.setItem(`transcript_active_slot_${effectiveRole}_${effectiveUserId}`, String(activeSlot))
      } catch {}
    }
  }, [activeSlot, effectiveRole, effectiveUserId])

  // Editor styling & active selection format state
  const [font, setFont] = useState('Calibri')
  const [fontSize, setFontSize] = useState(15)
  const [color, setColor] = useState('#1e293b')
  const [isSelectionBold, setIsSelectionBold] = useState(false)
  const [isSelectionItalic, setIsSelectionItalic] = useState(false)
  const [isSelectionUnderline, setIsSelectionUnderline] = useState(false)

  // Floating mini-toolbar (appears above selected text)
  const [floatToolbar, setFloatToolbar] = useState<{ x: number; y: number } | null>(null)
  const [showFloatHighlightPalette, setShowFloatHighlightPalette] = useState(false)
  const floatToolbarRef = useRef<HTMLDivElement | null>(null)

  // Text Highlighter state (main toolbar palette)
  const [showHighlightPalette, setShowHighlightPalette] = useState(false)

  // Word-Style Find & Replace state
  const [showFindBar, setShowFindBar] = useState(false)
  const [showReplaceInput, setShowReplaceInput] = useState(false)
  const [findText, setFindText] = useState('')
  const [replaceText, setReplaceText] = useState('')
  const [findMode, setFindMode] = useState<'find' | 'replace'>('find')

  // Loading & status states
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [, setLoadingSlots] = useState(false)
  const [autoSaveStatus, setAutoSaveStatus] = useState<'saved' | 'saving' | 'unsaved' | 'idle'>('idle')
  const [autoSaveTime, setAutoSaveTime] = useState<Date | null>(null)
  const [lastSavedTime, setLastSavedTime] = useState<Date | null>(null)
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const [workerClientType, setWorkerClientType] = useState<'desktop' | 'browser'>('browser')
  const [workerDisplayName, setWorkerDisplayName] = useState<string>('')

  // Submit/Upload modal state
  const [showSubmitModal, setShowSubmitModal] = useState(false)
  const [submitFileName, setSubmitFileName] = useState('')
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string>('')
  const [workerAssignments, setWorkerAssignments] = useState<any[]>([])
  const [loadingAssignments, setLoadingAssignments] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitAutoSelectReason, setSubmitAutoSelectReason] = useState<'none' | 'single' | 'audio' | 'manual'>('none')
  const [clearAfterSubmit, setClearAfterSubmit] = useState(false)

  // ── EMBEDDED TRANSCRIPT VALIDATION ENGINE STATE ──
  const [showValidationDrawer, setShowValidationDrawer] = useState(false)
  const [validationRules, setValidationRules] = useState<ValidationRule[]>([])
  const [validationRulesLoaded, setValidationRulesLoaded] = useState(false)
  const [validationIssues, setValidationIssues] = useState<ValidationIssue[]>([])
  const [isValidating, setIsValidating] = useState(false)
  const [hasRunValidation, setHasRunValidation] = useState(false)
  const [validationTimeMs, setValidationTimeMs] = useState<number | null>(null)
  const [validationSearchQuery, setValidationSearchQuery] = useState('')
  const [selectedValidationIssueId, setSelectedValidationIssueId] = useState<string | null>(null)
  const [validationDepartment, setValidationDepartment] = useState<TranscriptFormatType>('conference')
  const [validationFormatSource, setValidationFormatSource] = useState<'assignment' | 'content' | 'manual'>('manual')
  const [validationFormatMismatch, setValidationFormatMismatch] = useState<string | null>(null)
  const [validationAssignmentId, setValidationAssignmentId] = useState<string>('')
  const [validationAssignmentOverride, setValidationAssignmentOverride] = useState(false)
  const [activeQueueAssignments, setActiveQueueAssignments] = useState<any[]>([])
  const [validationDepartmentOverride, setValidationDepartmentOverride] = useState(false)
  const customDictCacheRef = useRef<Record<string, string[]>>({})
  const activeIssueRangeRef = useRef<Range | null>(null)
  const isJumpingToIssueRef = useRef(false)
  const [validationSpotlightRects, setValidationSpotlightRects] = useState<
    Array<{ top: number; left: number; width: number; height: number }>
  >([])
  const [validationSpotlightCategory, setValidationSpotlightCategory] = useState<ValidationIssue['category']>('style')

  // ── ADMIN LIVE CURSOR / WORD TRACKING STATE ──
  // Workers broadcast their caret position; admins subscribe to see it live (100% silent to workers)
  const [liveWorkerCursor, setLiveWorkerCursor] = useState<{
    activeWord: string
    wordRange: [number, number]
    caretOffset: number
    liveHtml: string
    isTyping: boolean
    ts: number
  } | null>(null)
  const liveWorkerChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null)
  const liveWorkerBroadcastThrottleRef = useRef<NodeJS.Timeout | null>(null)

  // ── TRANSCRIBER HELP REQUEST STATE ──
  const [helpRequested, setHelpRequested] = useState(false)
  const [helpRequestData, setHelpRequestData] = useState<{
    message?: string
    timestamp?: string
    slot?: number
    requestedAt?: string
    workerName?: string
  } | null>(null)
  const [showHelpModal, setShowHelpModal] = useState(false)
  const [helpNote, setHelpNote] = useState('')
  const [submittingHelp, setSubmittingHelp] = useState(false)

  // ── ADMIN REAL-TIME EDITING STATE ──
  const [isAdminLiveEditing, setIsAdminLiveEditing] = useState(false)
  const isAdminLiveEditingRef = useRef(false)
  useEffect(() => {
    isAdminLiveEditingRef.current = isAdminLiveEditing
  }, [isAdminLiveEditing])
  const [activeHelpRequests, setActiveHelpRequests] = useState<Record<string, any>>({})
  const broadcastAdminActivityRef = useRef<() => void>(() => {})
  const liveAdminBroadcastThrottleRef = useRef<NodeJS.Timeout | null>(null)

  // ── WORKER-SIDE ADMIN PRESENCE & CURSOR (Seen when Admin is live editing) ──
  const [adminLivePresence, setAdminLivePresence] = useState<{
    isLiveEditing: boolean
    adminName: string
    adminId?: string
    ts?: number
  } | null>(null)
  const [liveAdminCursor, setLiveAdminCursor] = useState<{
    activeWord: string
    wordRange: [number, number]
    caretOffset: number
    adminName: string
    ts: number
  } | null>(null)

  // Auto-dismiss success and info banners after 4 seconds; errors stay until manually closed
  useEffect(() => {
    if (!statusMessage || statusMessage.type === 'error') return
    const timer = setTimeout(() => setStatusMessage(null), 4000)
    return () => clearTimeout(timer)
  }, [statusMessage])

  // Word, Character, and Double Space count states
  const [wordCount, setWordCount] = useState(0)
  const [charCount, setCharCount] = useState(0)
  const [doubleSpaceCount, setDoubleSpaceCount] = useState(0)

  // ── AUDIO PLAYER (Express Scribe Style) STATE ──
  const [showAudioPlayer, setShowAudioPlayer] = useState(true)
  const [audioSrc, setAudioSrc] = useState<string | null>(null)
  const [audioFileName, setAudioFileName] = useState<string>('')
  const [isPlaying, setIsPlaying] = useState(false)
  const [audioCurrentTime, setAudioCurrentTime] = useState(0)
  const [audioDuration, setAudioDuration] = useState(0)
  const [playbackSpeed, setPlaybackSpeed] = useState(1.0)

  // Refs for audio values used in hotkey callbacks — avoids stale closure and re-registering listeners
  const isPlayingRef = useRef(false)
  const audioSrcRef = useRef<string | null>(null)
  const audioCurrentTimeRef = useRef(0)
  const playbackSpeedRef = useRef(1.0)
  const pendingSeekTimeRef = useRef<number | null>(null)
  const hotkeysRef = useRef<HotkeySettings>(DEFAULT_HOTKEYS)
  const shortcutsRef = useRef<TextShortcut[]>(DEFAULT_SHORTCUTS)

  // Throttle timer ref: display updates at max 4Hz (250ms) instead of every browser frame
  const audioDisplayThrottleRef = useRef<NodeJS.Timeout | null>(null)

  // Protect against accidental tab closure (Ctrl+W, tab close, page refresh)
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      // Prompt browser confirmation before closing or reloading
      e.preventDefault()
      e.returnValue = ''
      return ''
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload)
    }
  }, [])

  // Restore audio file from IndexedDB and playback timestamp on mount / user change
  useEffect(() => {
    if (!userId) return
    let isMounted = true

    const restorePersistedAudio = async () => {
      try {
        const stored = await getAudioFromDB(userId)
        if (stored && isMounted) {
          const url = URL.createObjectURL(stored.blob)
          audioSrcRef.current = url
          setAudioSrc(url)
          setAudioFileName(stored.name || 'Audio File')

          // Read saved playback position
          const savedTime = getAudioPosition(userId)
          if (savedTime > 0) {
            pendingSeekTimeRef.current = savedTime
            audioCurrentTimeRef.current = savedTime
            setAudioCurrentTime(savedTime)
          }
        }
      } catch (err) {
        console.warn('Could not restore audio from IndexedDB:', err)
      }
    }

    restorePersistedAudio()

    return () => {
      isMounted = false
    }
  }, [userId])

  // ── WORKER PREFERENCES (Hotkeys & Text Expander Shortcuts) ──
  const [hotkeys, setHotkeys] = useState<HotkeySettings>(DEFAULT_HOTKEYS)
  const [shortcuts, setShortcuts] = useState<TextShortcut[]>(DEFAULT_SHORTCUTS)
  const [showHotkeysModal, setShowHotkeysModal] = useState(false)
  const [showShortcutsModal, setShowShortcutsModal] = useState(false)
  const [showShortcutsHUD, setShowShortcutsHUD] = useState(false)
  const [localDraftSavedAt, setLocalDraftSavedAt] = useState<Date | null>(null)
  const [newShortcutTrigger, setNewShortcutTrigger] = useState('')
  const [newShortcutReplacement, setNewShortcutReplacement] = useState('')
  const [isCapturingKey, setIsCapturingKey] = useState<keyof HotkeySettings | null>(null)
  // Guard: prevents font/size auto-save from firing before preferences are loaded from the server
  const preferencesLoadedRef = useRef(false)

  // Keep refs in sync with state (no dependency array churn in hotkey effect)
  useEffect(() => { hotkeysRef.current = hotkeys }, [hotkeys])
  useEffect(() => { shortcutsRef.current = shortcuts }, [shortcuts])

  // Stable ref for openFindBar — lets the capture-phase global listener call it without stale closure
  const openFindBarRef = useRef<(mode?: 'find' | 'replace') => void>(() => {})
  // Stable ref for toggleCase (Shift+F3)
  const toggleCaseRef = useRef<() => void>(() => {})
  // Stable refs for Text Expander engine
  const checkTextExpansionRef = useRef<() => void>(() => {})
  const isExpandingRef = useRef(false)
  const justExpandedRef = useRef(false)
  const justExpandedTimerRef = useRef<NodeJS.Timeout | null>(null)

  // Helper to detect if the current session is running inside the Desktop App
  const getMyClientType = useCallback(() => {
    if (typeof window === 'undefined') return 'browser'
    return window.matchMedia('(display-mode: standalone)').matches || (window.navigator as any).standalone === true
      ? 'desktop'
      : 'browser'
  }, [])

  // Load Worker Editor Preferences from API & localStorage
  useEffect(() => {
    // 1. Immediately restore from localStorage if available (fastest, prevents any reset on page exit/refresh)
    if (typeof window !== 'undefined') {
      try {
        const local = (userId && localStorage.getItem(`transcript_preferences_${userId}`)) || localStorage.getItem('transcript_hotkeys')
        if (local) {
          const parsed = JSON.parse(local)
          const localHk = parsed.hotkeys || parsed
          if (localHk && typeof localHk === 'object') {
            setHotkeys({
              ...DEFAULT_HOTKEYS,
              ...localHk,
              play: localHk.play || localHk.playPause || DEFAULT_HOTKEYS.play,
              pause: localHk.pause || (localHk.playPause === 'F1' ? 'F2' : DEFAULT_HOTKEYS.pause),
            })
          }
          if (Array.isArray(parsed.shortcuts)) {
            shortcutsRef.current = parsed.shortcuts
            setShortcuts(parsed.shortcuts)
          }
          if (parsed.font) setFont(parsed.font)
          if (parsed.fontSize) setFontSize(parsed.fontSize)
        }
      } catch {}
    }

    const fetchPreferences = async () => {
      if (!userId) {
        preferencesLoadedRef.current = true
        return
      }
      try {
        const res = await fetch(`/api/worker-editor-preferences?userId=${encodeURIComponent(userId)}`)
        const data = await res.json()
        if (data?.preferences) {
          if (data.preferences.hotkeys) {
            const hk = data.preferences.hotkeys
            const mergedHotkeys = {
              ...DEFAULT_HOTKEYS,
              ...hk,
              play: hk.play || hk.playPause || DEFAULT_HOTKEYS.play,
              pause: hk.pause || (hk.playPause === 'F1' ? 'F2' : DEFAULT_HOTKEYS.pause),
            }
            setHotkeys(mergedHotkeys)
            if (typeof window !== 'undefined') {
              try {
                localStorage.setItem(`transcript_preferences_${userId}`, JSON.stringify({
                  hotkeys: mergedHotkeys,
                  shortcuts: data.preferences.shortcuts || DEFAULT_SHORTCUTS,
                  font: data.preferences.font,
                  fontSize: data.preferences.fontSize,
                }))
                localStorage.setItem('transcript_hotkeys', JSON.stringify(mergedHotkeys))
              } catch {}
            }
          }
          if (Array.isArray(data.preferences.shortcuts)) {
            shortcutsRef.current = data.preferences.shortcuts
            setShortcuts(data.preferences.shortcuts)
          }
          // Restore saved font & size
          if (data.preferences.font) setFont(data.preferences.font)
          if (data.preferences.fontSize) setFontSize(data.preferences.fontSize)
        }
      } catch (err) {
        console.error('Failed to load worker preferences:', err)
      } finally {
        // Mark preferences as loaded so font/size auto-save doesn't fire prematurely
        preferencesLoadedRef.current = true
      }
    }
    fetchPreferences()
  }, [userId])

  // Fetch current user's display name for the submit modal
  useEffect(() => {
    const targetId = effectiveUserId || userId
    if (!targetId) return
    // Try to get name from allWorkers first (for admin-viewed workers)
    const workerObj = allWorkers.find((w) => w.id === targetId)
    if (workerObj?.full_name) {
      setWorkerDisplayName(workerObj.full_name)
      return
    }
    // Otherwise fetch from worker-profiles API
    fetch(`/api/worker-profiles?id=${encodeURIComponent(targetId)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data?.profile?.full_name) setWorkerDisplayName(data.profile.full_name)
      })
      .catch(() => {})
  }, [effectiveUserId, userId, allWorkers])

  // Helpers for parsing and matching assignment filenames reliably (even with HTML formatting)
  const extractFilenameFromDescription = (description?: string | null): string => {
    if (!description) return ''
    const plain = description.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ')
    const fnMatch = plain.match(/(?:^|\s)(?:Filename|File\s*Name)\s*:\s*([^\s,;|]+)/i)
    return fnMatch && fnMatch[1] ? fnMatch[1].replace(/[.,;:!]+$/, '').trim() : ''
  }

  const extractCodeFromDescription = (description?: string | null): string => {
    if (!description) return ''
    const plain = description.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ')
    const codeMatch = plain.match(/(?:^|\s)Code\s*:\s*([^\s,;|]+)/i)
    return codeMatch && codeMatch[1] ? codeMatch[1].replace(/[.,;:!]+$/, '').trim() : ''
  }

  const normalizeAssignmentName = (name?: string | null): string => {
    if (!name) return ''
    return name
      .trim()
      .replace(/\.(txt|docx?|pdf|mp3|wav|m4a|aac|flac|ogg|wma)$/i, '')
      .replace(/[.,;:!]+$/, '')
      .trim()
      .toLowerCase()
  }

  const assignmentMatchesAudio = (assignment: any, loadedAudioName: string): boolean => {
    const normalizedAudio = normalizeAssignmentName(loadedAudioName)
    if (!normalizedAudio || !assignment) return false
    const candidates = [
      assignment.filename,
      extractFilenameFromDescription(assignment.description),
      extractCodeFromDescription(assignment.description),
    ]
      .map(normalizeAssignmentName)
      .filter(Boolean)
    return candidates.includes(normalizedAudio)
  }

  // Fetch worker's active assignments for the submit modal dropdown
  const fetchWorkerAssignmentsForSubmit = async () => {
    const targetId = effectiveUserId || userId
    if (!targetId) return
    setLoadingAssignments(true)
    try {
      const res = await fetch(`/api/production-assignments?workerId=${encodeURIComponent(targetId)}`)
      const data = await res.json()
      if (res.ok && Array.isArray(data.assignments)) {
        // Filter to pending or needs_revision
        const active = data.assignments.filter(
          (a: any) => a.status === 'pending' || a.status === 'needs_revision'
        )
        setWorkerAssignments(active)

        if (active.length === 1) {
          // Only 1 active assignment — safe to pre-select
          const only = active[0]
          const extractedName = extractFilenameFromDescription(only.description)
          setSelectedAssignmentId(String(only.id))
          setSubmitFileName(extractedName || only.filename || '')
          setSubmitAutoSelectReason('single')
        } else if (active.length > 1) {
          // Multiple active assignments: NEVER blindly pick active[0] (newest/priority).
          // Only auto-select if the loaded audio file uniquely matches exactly one assignment.
          const audioMatches = audioFileName
            ? active.filter((a: any) => assignmentMatchesAudio(a, audioFileName))
            : []
          if (audioMatches.length === 1) {
            const matched = audioMatches[0]
            const extractedName = extractFilenameFromDescription(matched.description)
            setSelectedAssignmentId(String(matched.id))
            setSubmitFileName(extractedName || matched.filename || '')
            setSubmitAutoSelectReason('audio')
          } else {
            setSelectedAssignmentId('')
            setSubmitFileName('')
            setSubmitAutoSelectReason('manual')
          }
        } else {
          setSelectedAssignmentId('')
          setSubmitFileName('')
          setSubmitAutoSelectReason('none')
        }
      }
    } catch (e) {
      console.error('Failed to fetch worker assignments:', e)
    } finally {
      setLoadingAssignments(false)
    }
  }

  // Load validation rules once (same sources as standalone Transcript Validation Engine)
  const loadValidationRulesIfNeeded = useCallback(async (): Promise<ValidationRule[]> => {
    if (validationRulesLoaded && validationRules.length >= 0) {
      return validationRules
    }
    try {
      const [{ data: transcriptRules, error: transcriptError }, { data: formattingRulesData, error: formattingError }] =
        await Promise.all([
          supabase.from('transcript_validation_rules').select('*').eq('enabled', true),
          supabase.from('formatting_rules').select('*'),
        ])

      let combined: ValidationRule[] = []
      if (!transcriptError && transcriptRules) {
        combined = [
          ...combined,
          ...transcriptRules.map((r: any) => ({
            id: r.id,
            rule_name: r.rule_name,
            department: r.department,
            category: r.category,
            find: r.find,
            replace: r.replace,
            enabled: r.enabled,
            is_regex: r.is_regex || false,
            case_sensitive: r.case_sensitive || false,
          })),
        ]
      }
      if (!formattingError && formattingRulesData) {
        combined = [
          ...combined,
          ...formattingRulesData.map((r: any) => {
            const { cleanDescription, actions, isRegex, regexCaseSensitive } = parseFormattingRuleMeta(r.description, r.actions)
            return {
              id: r.id,
              rule_name: r.name,
              department: r.department,
              category: 'formatting',
              find: r.pattern,
              replace: r.replacement || '',
              description: cleanDescription,
              actions,
              enabled: true,
              is_regex: isRegex || r.is_regex || false,
              regex_case_sensitive: regexCaseSensitive || false,
            }
          }),
        ]
      }
      setValidationRules(combined)
      setValidationRulesLoaded(true)
      return combined
    } catch (err) {
      console.error('Failed to load validation rules:', err)
      setValidationRulesLoaded(true)
      return []
    }
  }, [validationRules, validationRulesLoaded])

  const loadCustomDictionaryForDept = useCallback(async (dept: string): Promise<string[]> => {
    if (customDictCacheRef.current[dept]) {
      return customDictCacheRef.current[dept]
    }
    try {
      const { data, error } = await supabase
        .from('custom_dictionary')
        .select('term')
        .eq('enabled', true)
        .or(`department.eq.all,department.eq.${dept}`)
      if (error) {
        return []
      }
      const terms = (data as any)?.map((d: { term: string }) => d.term) || []
      customDictCacheRef.current[dept] = terms
      return terms
    } catch {
      return []
    }
  }, [])

  // Silently fetch active assignments on mount/worker change so validator auto-detects assignment type
  const fetchActiveAssignmentsForValidation = useCallback(async (targetId: string) => {
    if (!targetId) return []
    try {
      const res = await fetch(`/api/production-assignments?workerId=${encodeURIComponent(targetId)}`)
      const data = await res.json()
      if (res.ok && Array.isArray(data.assignments)) {
        const active = data.assignments.filter(
          (a: any) => a.status === 'pending' || a.status === 'needs_revision'
        )
        setActiveQueueAssignments(active)
        return active
      }
    } catch {}
    return []
  }, [])

  useEffect(() => {
    const targetId = effectiveUserId || userId
    if (targetId) {
      setValidationAssignmentOverride(false)
      setValidationDepartmentOverride(false)
      fetchActiveAssignmentsForValidation(targetId)
    }
  }, [effectiveUserId, userId, fetchActiveAssignmentsForValidation])

  // Auto-match active assignment for validation (from loaded audio file or single active assignment)
  useEffect(() => {
    if (validationAssignmentOverride) return
    if (activeQueueAssignments.length === 0) {
      setValidationAssignmentId('')
      return
    }
    if (activeQueueAssignments.length === 1) {
      setValidationAssignmentId(String(activeQueueAssignments[0].id))
      return
    }
    if (audioFileName) {
      const matches = activeQueueAssignments.filter((a: any) => assignmentMatchesAudio(a, audioFileName))
      if (matches.length === 1) {
        setValidationAssignmentId(String(matches[0].id))
        return
      }
    }
    setValidationAssignmentId('')
  }, [activeQueueAssignments, audioFileName, validationAssignmentOverride])

  // When linked assignment changes, reset manual department override if the assignment defines a transcript type
  useEffect(() => {
    if (!validationAssignmentId) return
    const assignment = activeQueueAssignments.find((a: any) => String(a.id) === validationAssignmentId)
    const assignedFormat = extractTranscriptFormatFromDescription(assignment?.description)
    if (assignedFormat && !validationDepartmentOverride) {
      setValidationDepartment(assignedFormat)
      setValidationFormatSource('assignment')
    }
  }, [validationAssignmentId, activeQueueAssignments, validationDepartmentOverride])

  // Resolve transcript type (Assignment Type -> Content Detection -> Manual Selection) and run validation
  const runEditorValidation = useCallback(
    async (options?: {
      openDrawer?: boolean
      departmentOverride?: TranscriptFormatType
      assignmentIdOverride?: string
    }) => {
      if (options?.openDrawer !== false) {
        setShowValidationDrawer(true)
      }
      if (!editorRef.current) return
      const plainText = (editorRef.current.innerText || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .trim()

      if (!plainText) {
        setValidationIssues([])
        setValidationFormatMismatch(null)
        setHasRunValidation(true)
        setStatusMessage({ type: 'info', text: 'Editor is empty. Paste or type a transcript before validating.' })
        return
      }

      setIsValidating(true)
      setValidationFormatMismatch(null)
      try {
        const currentAssignments =
          activeQueueAssignments.length > 0
            ? activeQueueAssignments
            : await fetchActiveAssignmentsForValidation(effectiveUserId || userId)

        const effectiveAssignmentId =
          options?.assignmentIdOverride !== undefined
            ? options.assignmentIdOverride
            : validationAssignmentId
        const linkedAssignment = currentAssignments.find(
          (a: any) => String(a.id) === effectiveAssignmentId
        )
        const assignedFormat = extractTranscriptFormatFromDescription(linkedAssignment?.description)
        const detected = detectTranscriptFormat(plainText)
        const detectedFormat = normalizeTranscriptFormat(detected.format)

        let effectiveDept: TranscriptFormatType = validationDepartment
        let source: 'assignment' | 'content' | 'manual' = 'manual'

        if (options?.departmentOverride) {
          effectiveDept = options.departmentOverride
          source = 'manual'
        } else if (validationDepartmentOverride && options?.assignmentIdOverride === undefined) {
          effectiveDept = validationDepartment
          source = 'manual'
        } else if (assignedFormat) {
          effectiveDept = assignedFormat
          source = 'assignment'
        } else if (detectedFormat && detected.confidence >= 0.4) {
          effectiveDept = detectedFormat
          source = 'content'
        } else {
          effectiveDept = validationDepartment
          source = 'manual'
        }

        setValidationDepartment(effectiveDept)
        setValidationFormatSource(source)

        const [rules, dictTerms] = await Promise.all([
          loadValidationRulesIfNeeded(),
          loadCustomDictionaryForDept(effectiveDept),
        ])

        const filteredRules = rules.filter(
          (rule) => rule.department === 'all' || rule.department === effectiveDept
        )

        const start = performance.now()
        const issues = await validateTranscript(plainText, filteredRules, dictTerms, effectiveDept)

        // Check if format mismatch error was returned
        const mismatchIssue = issues.find((i) => i.id === 'format-mismatch-warning')
        if (mismatchIssue) {
          const suggested = normalizeTranscriptFormat(mismatchIssue.suggestedCorrection)
          setValidationFormatMismatch(suggested || mismatchIssue.suggestedCorrection)
          setValidationIssues(issues)
        } else {
          const effectiveFillerFormat =
            detected.format === 'unknown' ? effectiveDept : detected.format
          const fillerIssues = detectFillerWords(plainText, effectiveFillerFormat)
          setValidationFormatMismatch(null)
          setValidationIssues([...issues, ...fillerIssues])
        }

        setValidationTimeMs(Math.round(performance.now() - start))
        setHasRunValidation(true)
        setSelectedValidationIssueId(null)
        clearValidationSpotlight()
      } catch (err) {
        console.error('Editor validation failed:', err)
        setStatusMessage({ type: 'error', text: 'Failed to run transcript validation. Please try again.' })
      } finally {
        setIsValidating(false)
      }
    },
    [
      activeQueueAssignments,
      effectiveUserId,
      fetchActiveAssignmentsForValidation,
      loadCustomDictionaryForDept,
      loadValidationRulesIfNeeded,
      userId,
      validationAssignmentId,
      validationDepartment,
      validationDepartmentOverride,
    ]
  )

  // Locate and select an issue directly inside the contentEditable editor (preserving all formatting)
  const locateIssueRange = useCallback((issue: ValidationIssue): Range | null => {
    const editor = editorRef.current
    if (!editor || !issue.foundText) return null

    const target = issue.foundText.replace(/\u00A0/g, ' ')
    const targetLower = target.toLowerCase()

    // Collect text nodes with line numbers tracking block/br boundaries (matches innerText)
    type TextEntry = {
      node: Text
      lineStart: number
      start: number
      end: number
      text: string
      normalized: string
    }
    const entries: TextEntry[] = []
    let currentLine = 1
    let lastBlock: HTMLElement | null = null
    let virtualOffset = 0
    const blockTags = new Set(['div', 'p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote'])

    const getBlock = (node: Node): HTMLElement => {
      let cur = node.parentElement
      while (cur && cur !== editor) {
        if (blockTags.has(cur.tagName.toLowerCase())) return cur
        cur = cur.parentElement
      }
      return editor
    }

    const walker = document.createTreeWalker(
      editor,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      {
        acceptNode(node) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const tag = (node as Element).tagName.toLowerCase()
            if (tag === 'br' || blockTags.has(tag)) return NodeFilter.FILTER_ACCEPT
            return NodeFilter.FILTER_SKIP
          }
          return NodeFilter.FILTER_ACCEPT
        },
      }
    )

    let lastWasBlockStart = true
    let node = walker.nextNode()
    while (node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node as Element).tagName.toLowerCase()
        if (tag === 'br') {
          currentLine++
          virtualOffset += 1
          lastWasBlockStart = true
        } else if (blockTags.has(tag)) {
          if (!lastWasBlockStart) {
            currentLine++
            virtualOffset += 1
          }
          lastBlock = node as HTMLElement
          lastWasBlockStart = true
        }
        node = walker.nextNode()
        continue
      }

      const txt = node.textContent || ''
      if (txt.length > 0) {
        const blk = getBlock(node)
        if (lastBlock && blk !== lastBlock && !lastWasBlockStart) {
          currentLine++
          virtualOffset += 1
        }
        lastBlock = blk
        lastWasBlockStart = false

        const normalized = txt.replace(/\u00A0/g, ' ')
        entries.push({
          node: node as Text,
          lineStart: currentLine,
          start: virtualOffset,
          end: virtualOffset + normalized.length,
          text: txt,
          normalized,
        })
        virtualOffset += normalized.length
        const nlCount = (normalized.match(/\n/g) || []).length
        if (nlCount > 0) currentLine += nlCount
      }
      node = walker.nextNode()
    }

    if (entries.length === 0) return null

    // Build contiguous virtual string aligned with '\n' placeholders for line breaks
    const charParts: string[] = []
    let pos = 0
    for (const entry of entries) {
      if (entry.start > pos) {
        charParts.push('\n'.repeat(entry.start - pos))
        pos = entry.start
      }
      charParts.push(entry.normalized)
      pos = entry.end
    }
    const fullNormalized = charParts.join('')
    const fullLower = fullNormalized.toLowerCase()

    // Estimate expected character index using line/column from validator
    const virtualLines = fullNormalized.split('\n')
    let expectedOffset = 0
    if (issue.line > 0 && issue.line <= virtualLines.length) {
      for (let i = 0; i < issue.line - 1; i++) {
        expectedOffset += virtualLines[i].length + 1
      }
      expectedOffset += Math.max(0, issue.column - 1)
    }

    // Fallback: estimate directly from innerText if line count differs
    if (expectedOffset <= 0 || expectedOffset > fullNormalized.length) {
      const innerLines = (editor.innerText || '').replace(/\r\n/g, '\n').split('\n')
      if (issue.line > 0 && issue.line <= innerLines.length) {
        expectedOffset = 0
        for (let i = 0; i < issue.line - 1; i++) {
          expectedOffset += innerLines[i].length + 1
        }
        expectedOffset += Math.max(0, issue.column - 1)
      }
    }

    // Find all occurrences and pick the one closest to expectedOffset (preferring exact line match)
    let bestIndex = -1
    let bestScore = Infinity
    let searchFrom = 0
    while (searchFrom <= fullLower.length - targetLower.length) {
      const found = fullLower.indexOf(targetLower, searchFrom)
      if (found === -1) break
      const dist = Math.abs(found - expectedOffset)
      // Prefer exact case match on tie
      const exactCasePenalty =
        fullNormalized.substring(found, found + target.length) === target ? 0 : 0.5
      const score = dist + exactCasePenalty
      if (score < bestScore) {
        bestScore = score
        bestIndex = found
      }
      searchFrom = found + 1
    }

    if (bestIndex === -1) return null

    const endIndex = bestIndex + target.length
    let startNode: Text | null = null
    let startOffset = 0
    let endNode: Text | null = null
    let endOffset = 0
    for (const entry of entries) {
      if (!startNode && entry.end > bestIndex && entry.start <= bestIndex) {
        startNode = entry.node
        startOffset = bestIndex - entry.start
      }
      if (!startNode && entry.start >= bestIndex) {
        startNode = entry.node
        startOffset = 0
      }
      if (entry.end >= endIndex && entry.start < endIndex) {
        endNode = entry.node
        endOffset = endIndex - entry.start
        break
      }
    }
    if (!startNode || !endNode) return null

    const range = document.createRange()
    range.setStart(startNode, Math.max(0, Math.min(startOffset, startNode.textContent?.length || 0)))
    range.setEnd(endNode, Math.max(0, Math.min(endOffset, endNode.textContent?.length || 0)))
    return range
  }, [])

  const updateValidationSpotlightRects = useCallback(() => {
    const editor = editorRef.current
    const range = activeIssueRangeRef.current
    if (!editor || !range || !editor.contains(range.startContainer)) {
      setValidationSpotlightRects([])
      return
    }
    const wrapper = editor.parentElement
    if (!wrapper) {
      setValidationSpotlightRects([])
      return
    }
    const editorRect = editor.getBoundingClientRect()
    const wrapperRect = wrapper.getBoundingClientRect()
    const clientRects = Array.from(range.getClientRects()).filter(
      (r) => r.width > 0 && r.height > 0
    )
    const fallbackRect = range.getBoundingClientRect()
    const sourceRects =
      clientRects.length > 0
        ? clientRects
        : fallbackRect.width > 0 || fallbackRect.height > 0
        ? [fallbackRect]
        : []

    // Only keep rects visible within the editor's scrollable viewport
    const clipped = sourceRects
      .filter((r) => r.bottom > editorRect.top && r.top < editorRect.bottom)
      .map((r) => ({
        top: r.top - wrapperRect.top,
        left: r.left - wrapperRect.left,
        width: Math.max(r.width, 6),
        height: Math.max(r.height, 14),
      }))
    setValidationSpotlightRects(clipped)
  }, [])

  const clearValidationSpotlight = useCallback(() => {
    activeIssueRangeRef.current = null
    setValidationSpotlightRects([])
  }, [])

  // Keep spotlight aligned when window resizes or editor scrolls
  useEffect(() => {
    if (!showValidationDrawer) {
      clearValidationSpotlight()
      return
    }
    const handleResize = () => updateValidationSpotlightRects()
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [showValidationDrawer, updateValidationSpotlightRects, clearValidationSpotlight])

  const handleSelectValidationIssue = useCallback(
    (issue: ValidationIssue) => {
      setSelectedValidationIssueId(issue.id)
      setValidationSpotlightCategory(issue.category)
      const range = locateIssueRange(issue)
      const editor = editorRef.current
      if (!range || !editor) {
        clearValidationSpotlight()
        setStatusMessage({
          type: 'info',
          text: `Could not locate "${issue.foundText}" — click Re-check to refresh issue positions.`,
        })
        return
      }

      activeIssueRangeRef.current = range

      // Suppress floating formatting toolbar during programmatic jump
      isJumpingToIssueRef.current = true
      setFloatToolbar(null)
      setShowFloatHighlightPalette(false)

      // Compute exact vertical target inside the scrollable editor container
      const rect = range.getBoundingClientRect()
      const editorRect = editor.getBoundingClientRect()
      const targetHeight = Math.max(rect.height, 18)

      if (editor.scrollHeight > editor.clientHeight + 2) {
        const offsetInsideContent = rect.top - editorRect.top + editor.scrollTop
        const desiredScrollTop = Math.max(
          0,
          Math.min(
            editor.scrollHeight - editor.clientHeight,
            offsetInsideContent - editor.clientHeight / 2 + targetHeight / 2
          )
        )
        editor.scrollTo({ top: desiredScrollTop, behavior: 'smooth' })
      } else {
        // Fallback if the outer page scrolls instead of the editor div
        const docTop = rect.top + window.scrollY
        window.scrollTo({
          top: Math.max(0, docTop - window.innerHeight / 2 + targetHeight / 2),
          behavior: 'smooth',
        })
      }

      // Select the exact text inside the editor without letting focus() override our smooth scroll
      const sel = window.getSelection()
      if (sel) {
        try {
          editor.focus({ preventScroll: true })
        } catch {
          editor.focus()
        }
        sel.removeAllRanges()
        sel.addRange(range)
      }

      // Immediately update spotlight & keep refreshing briefly while smooth scroll finishes
      updateValidationSpotlightRects()
      requestAnimationFrame(() => updateValidationSpotlightRects())
      setTimeout(() => updateValidationSpotlightRects(), 180)
      setTimeout(() => updateValidationSpotlightRects(), 420)
      setTimeout(() => {
        isJumpingToIssueRef.current = false
      }, 250)
    },
    [clearValidationSpotlight, locateIssueRange, updateValidationSpotlightRects]
  )

  const handleReplaceValidationIssue = useCallback(
    (issue: ValidationIssue) => {
      if (!canAutoReplaceValidationIssue(issue)) return
      const range = locateIssueRange(issue)
      const editor = editorRef.current
      if (!range || !editor) {
        setStatusMessage({
          type: 'info',
          text: `Could not locate "${issue.foundText}" — click Re-check to refresh issues.`,
        })
        return
      }
      // Scroll to the match first so the user sees the replacement happen
      const rect = range.getBoundingClientRect()
      const editorRect = editor.getBoundingClientRect()
      if (editor.scrollHeight > editor.clientHeight + 2) {
        if (rect.top < editorRect.top + 20 || rect.bottom > editorRect.bottom - 20) {
          const offsetInsideContent = rect.top - editorRect.top + editor.scrollTop
          editor.scrollTop = Math.max(0, offsetInsideContent - editor.clientHeight / 2)
        }
      }
      const sel = window.getSelection()
      if (!sel) return
      try {
        editor.focus({ preventScroll: true })
      } catch {
        editor.focus()
      }
      sel.removeAllRanges()
      sel.addRange(range)
      document.execCommand('insertText', false, issue.suggestedCorrection)
      clearValidationSpotlight()
      setValidationIssues((prev) => prev.filter((i) => i.id !== issue.id))
      if (selectedValidationIssueId === issue.id) {
        setSelectedValidationIssueId(null)
      }
      handleEditorInput()
    },
    [clearValidationSpotlight, locateIssueRange, selectedValidationIssueId]
  )

  const handleRemoveValidationIssue = useCallback(
    (issue: ValidationIssue) => {
      if (!canRemoveValidationIssue(issue)) return
      const range = locateIssueRange(issue)
      const editor = editorRef.current
      if (!range || !editor) {
        setStatusMessage({
          type: 'info',
          text: `Could not locate "${issue.foundText}" — click Re-check to refresh issues.`,
        })
        return
      }
      const rect = range.getBoundingClientRect()
      const editorRect = editor.getBoundingClientRect()
      if (editor.scrollHeight > editor.clientHeight + 2) {
        if (rect.top < editorRect.top + 20 || rect.bottom > editorRect.bottom - 20) {
          const offsetInsideContent = rect.top - editorRect.top + editor.scrollTop
          editor.scrollTop = Math.max(0, offsetInsideContent - editor.clientHeight / 2)
        }
      }
      // Clean up one adjacent space if removing the phrase would leave a double space
      try {
        if (range.endContainer.nodeType === Node.TEXT_NODE) {
          const endText = range.endContainer.textContent || ''
          const charAfter = endText[range.endOffset]
          const startText = range.startContainer.nodeType === Node.TEXT_NODE ? (range.startContainer.textContent || '') : ''
          const charBefore = range.startOffset > 0 ? startText[range.startOffset - 1] : ''
          if (charAfter === ' ' && (charBefore === ' ' || charBefore === '')) {
            range.setEnd(range.endContainer, range.endOffset + 1)
          }
        }
      } catch {}

      const sel = window.getSelection()
      if (!sel) return
      try {
        editor.focus({ preventScroll: true })
      } catch {
        editor.focus()
      }
      sel.removeAllRanges()
      sel.addRange(range)
      document.execCommand('insertText', false, '')
      clearValidationSpotlight()
      setValidationIssues((prev) => prev.filter((i) => i.id !== issue.id))
      if (selectedValidationIssueId === issue.id) {
        setSelectedValidationIssueId(null)
      }
      handleEditorInput()
    },
    [clearValidationSpotlight, locateIssueRange, selectedValidationIssueId]
  )

  const handleIgnoreValidationIssue = useCallback((issueId: string) => {
    setValidationIssues((prev) =>
      prev.map((i) => (i.id === issueId ? { ...i, ignored: true } : i))
    )
    if (selectedValidationIssueId === issueId) {
      setSelectedValidationIssueId(null)
      clearValidationSpotlight()
    }
  }, [clearValidationSpotlight, selectedValidationIssueId])

  const activeValidationIssues = useMemo(
    () => validationIssues.filter((i) => !i.ignored),
    [validationIssues]
  )

  const filteredValidationIssues = useMemo(() => {
    const q = validationSearchQuery.trim().toLowerCase()
    if (!q) return activeValidationIssues
    return activeValidationIssues.filter(
      (issue) =>
        issue.foundText.toLowerCase().includes(q) ||
        issue.suggestedCorrection.toLowerCase().includes(q) ||
        (issue.ruleName || '').toLowerCase().includes(q) ||
        issue.category.toLowerCase().includes(q)
    )
  }, [activeValidationIssues, validationSearchQuery])

  // Save Worker Editor Preferences to Supabase and LocalStorage
  const savePreferences = async (newHotkeys = hotkeys, newShortcuts = shortcuts, newFont = font, newFontSize = fontSize) => {
    // 1. Immediately cache in localStorage for instant persistence across exits and refreshes
    if (typeof window !== 'undefined') {
      try {
        if (userId) {
          localStorage.setItem(`transcript_preferences_${userId}`, JSON.stringify({
            hotkeys: newHotkeys,
            shortcuts: newShortcuts,
            font: newFont,
            fontSize: newFontSize,
          }))
        }
        localStorage.setItem('transcript_hotkeys', JSON.stringify(newHotkeys))
      } catch {}
    }

    if (!userId) return
    try {
      await fetch('/api/worker-editor-preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          preferences: {
            hotkeys: newHotkeys,
            shortcuts: newShortcuts,
            font: newFont,
            fontSize: newFontSize,
          },
        }),
      })
    } catch (err) {
      console.error('Failed to save preferences:', err)
    }
  }

  // Auto-save font & size preferences whenever they change (debounced, only after preferences are loaded)
  const fontPrefTimerRef = useRef<NodeJS.Timeout | null>(null)
  useEffect(() => {
    if (!preferencesLoadedRef.current) return
    if (fontPrefTimerRef.current) clearTimeout(fontPrefTimerRef.current)
    fontPrefTimerRef.current = setTimeout(() => {
      savePreferences(hotkeysRef.current, shortcutsRef.current, font, fontSize)
    }, 1000)
    return () => { if (fontPrefTimerRef.current) clearTimeout(fontPrefTimerRef.current) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [font, fontSize])

  // Calculate matching occurrences for Find & Replace (only when Find Bar is open)
  const findMatchesCount = useMemo(() => {
    if (!showFindBar || !findText || !editorRef.current) return 0
    const text = editorRef.current.innerText || ''
    if (!text) return 0
    try {
      const escaped = findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const matches = text.match(new RegExp(escaped, 'gi'))
      return matches ? matches.length : 0
    } catch {
      return 0
    }
  }, [showFindBar, findText, wordCount])

  // Compute text statistics efficiently
  const updateStats = useCallback(() => {
    if (!editorRef.current) return
    const text = editorRef.current.innerText || ''
    const trimmed = text.trim()
    setWordCount(trimmed ? trimmed.split(/\s+/).length : 0)
    setCharCount(text.length)
    const matches = text.match(/[ \u00A0]{2,}/g)
    setDoubleSpaceCount(matches ? matches.length : 0)
  }, [])

  // Sync toolbar active states (Bold/Italic/Underline) + show floating mini-toolbar on selection
  const syncSelectionState = useCallback(() => {
    try {
      setIsSelectionBold(document.queryCommandState('bold'))
      setIsSelectionItalic(document.queryCommandState('italic'))
      setIsSelectionUnderline(document.queryCommandState('underline'))
    } catch {}

    // Show floating toolbar when text is selected inside the editor
    if (isJumpingToIssueRef.current) {
      setFloatToolbar(null)
      setShowFloatHighlightPalette(false)
      broadcastWorkerActivityRef.current()
      return
    }
    const sel = window.getSelection()
    if (
      sel &&
      !sel.isCollapsed &&
      sel.rangeCount > 0 &&
      editorRef.current?.contains(sel.anchorNode)
    ) {
      const range = sel.getRangeAt(0)
      const rect = range.getBoundingClientRect()
      const containerRect = editorRef.current!.getBoundingClientRect()
      // Position toolbar centered above the selection, relative to the editor container's parent
      const x = rect.left - containerRect.left + rect.width / 2
      const y = rect.top - containerRect.top - 8 // 8px above selection
      setFloatToolbar({ x, y })
      setShowFloatHighlightPalette(false)
    } else {
      setFloatToolbar(null)
      setShowFloatHighlightPalette(false)
    }

    // Silently broadcast caret position when worker clicks or moves cursor with arrow keys
    broadcastWorkerActivityRef.current()
  }, [])


  // Refresh slots metadata list
  const fetchSlotsList = useCallback(async (targetId: string, targetRole: string) => {
    if (!targetId) return
    setLoadingSlots(true)
    try {
      const res = await fetch(
        `/api/transcripts?action=list&role=${encodeURIComponent(targetRole)}&userId=${encodeURIComponent(targetId)}`
      )
      const data = await res.json()
      if (res.ok) {
        if (data.slots) {
          setSlotsMeta(data.slots)
        }
        if (data.clientInfo?.clientType) {
          setWorkerClientType(data.clientInfo.clientType)
        } else if (data.worker?.client_type) {
          setWorkerClientType(data.worker.client_type)
        }
        if (data.helpRequest) {
          setHelpRequested(true)
          setHelpRequestData(data.helpRequest)
        } else {
          setHelpRequested(false)
          setHelpRequestData(null)
        }
      }
    } catch (err) {
      console.error('Failed to fetch slots list', err)
    } finally {
      setLoadingSlots(false)
    }
  }, [])

  // Admin: Fetch all workers who currently requested real-time assistance
  const fetchAllActiveHelpRequests = useCallback(async () => {
    if (role !== 'admin') return
    try {
      const res = await fetch(`/api/transcripts?action=active_help_requests&role=admin&userId=${encodeURIComponent(userId)}`)
      const data = await res.json()
      if (res.ok && data.activeRequests) {
        setActiveHelpRequests(data.activeRequests)
      }
    } catch (e) {}
  }, [role, userId])

  useEffect(() => {
    if (role === 'admin') {
      fetchAllActiveHelpRequests()
    }
  }, [role, fetchAllActiveHelpRequests])

  // Helper to set editor HTML safely with exact original line spacing
  const setEditorContent = useCallback((rawContent: string) => {
    if (!editorRef.current) return
    if (!rawContent) {
      editorRef.current.innerHTML = ''
      setWordCount(0)
      setCharCount(0)
      setDoubleSpaceCount(0)
      return
    }

    const isHtml = /<[a-z][\s\S]*>/i.test(rawContent)
    if (isHtml) {
      // Normalize multiple consecutive empty divs/paragraphs to single standalone space
      const normalizedHtml = rawContent
        .replace(/(?:<div[^>]*>\s*<br\s*\/?>\s*<\/div>\s*){2,}/gi, '<div><br></div>')
        .replace(/(?:<p[^>]*>\s*<br\s*\/?>\s*<\/p>\s*){2,}/gi, '<p><br></p>')
      editorRef.current.innerHTML = normalizedHtml
    } else {
      // Normalize plain text blank lines
      const normalizedText = rawContent
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
      editorRef.current.innerText = normalizedText
    }
    const text = editorRef.current.innerText || ''
    const trimmed = text.trim()
    setWordCount(trimmed ? trimmed.split(/\s+/).length : 0)
    setCharCount(text.length)
    const matches = text.match(/[ \u00A0]{2,}/g)
    setDoubleSpaceCount(matches ? matches.length : 0)
  }, [])

  // Normalize default paragraph separator for consistent Enter key behavior
  useEffect(() => {
    try {
      document.execCommand('defaultParagraphSeparator', false, 'div')
    } catch {}
  }, [])

  // Dedicated Auto-Save Function: automatically backs up ongoing text into active slot, Auto-Save (Slot 2), and local emergency backup
  const triggerAutoSave = useCallback(
    async (htmlContent: string) => {
      // Do NOT auto-save when admin is inspecting a worker unless admin is live editing
      if (role === 'admin' && selectedWorkerId !== userId && !isAdminLiveEditingRef.current) return
      // Guard: check actual visible text (not raw HTML) to avoid saving blank <br> content
      const visibleText = editorRef.current?.innerText?.trim() || ''
      if (!effectiveUserId || !visibleText) return

      if (autoSaveStatusRef.current !== 'saving') {
        autoSaveStatusRef.current = 'saving'
        setAutoSaveStatus('saving')
      }

      const nowStr = Date.now().toString()
      try {
        localStorage.setItem(`transcript_autosave_slot2_${effectiveRole}_${effectiveUserId}`, htmlContent)
        localStorage.setItem(`transcript_draft_current_${effectiveRole}_${effectiveUserId}`, htmlContent)
        localStorage.setItem(`transcript_autosave_time_slot2_${effectiveRole}_${effectiveUserId}`, nowStr)
        localStorage.setItem(`transcript_draft_time_${effectiveRole}_${effectiveUserId}`, nowStr)
      } catch {}

      try {
        const targetSlot = activeSlot || 1
        const res = await fetch('/api/transcripts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            role: effectiveRole,
            userId: effectiveUserId,
            content: htmlContent,
            slot: targetSlot,
            clientType: getMyClientType(),
            actorRole: role,
            actorUserId: userId,
          }),
        })
        const data = await res.json()
        if (res.ok && !data.error) {
          // If active slot is 1, mirror to slot 2 so the dedicated Auto-Save slot is always synchronized in cloud
          if (targetSlot === 1) {
            fetch('/api/transcripts', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                role: effectiveRole,
                userId: effectiveUserId,
                content: htmlContent,
                slot: 2,
                clientType: getMyClientType(),
                actorRole: role,
                actorUserId: userId,
              }),
            }).catch(() => {})
          }
          autoSaveStatusRef.current = 'saved'
          setAutoSaveStatus('saved')
          setAutoSaveTime(new Date())
          fetchSlotsList(effectiveUserId, effectiveRole)
        } else {
          autoSaveStatusRef.current = 'idle'
          setAutoSaveStatus('idle')
        }
      } catch (err) {
        console.error('Auto-save error:', err)
        autoSaveStatusRef.current = 'idle'
        setAutoSaveStatus('idle')
      }
    },
    [activeSlot, effectiveUserId, effectiveRole, fetchSlotsList, getMyClientType, role, selectedWorkerId, userId]
  )

  // Load active slot content from cloud storage (with crash recovery for Auto-Save / Slot 2)
  const loadSlotContent = useCallback(
    async (targetId: string, targetRole: string, slotNum: number) => {
      if (!targetId) return
      setLoading(true)

      try {
        const res = await fetch(
          `/api/transcripts?role=${encodeURIComponent(targetRole)}&userId=${encodeURIComponent(
            targetId
          )}&slot=${slotNum}`
        )
        const data = await res.json()

        if (res.ok && data.content && data.content.trim()) {
          setEditorContent(data.content)
        } else {
          // Fallback to local draft if cloud slot is empty
          try {
            const emergencyDraft =
              localStorage.getItem(`transcript_autosave_slot2_${targetRole}_${targetId}`) ||
              localStorage.getItem(`transcript_draft_current_${targetRole}_${targetId}`) ||
              localStorage.getItem(`transcript_autosave_slot5_${targetRole}_${targetId}`)
            if (emergencyDraft && emergencyDraft.trim()) {
              setEditorContent(emergencyDraft)
              setStatusMessage({
                type: 'info',
                text: 'Recovered ongoing draft from local emergency backup.',
              })
            } else {
              setEditorContent('')
            }
          } catch {
            setEditorContent('')
          }
        }

        // After cloud/slot load, check if the per-keystroke local draft is newer.
        // transcript_draft_current is written on EVERY keystroke (no debounce), so it fills
        // the gap between the last keystroke and the 2-second auto-save timer firing before a crash.
        try {
          const currentDraft = localStorage.getItem(`transcript_draft_current_${targetRole}_${targetId}`)
          const currentDraftTime = parseInt(localStorage.getItem(`transcript_draft_time_${targetRole}_${targetId}`) || '0', 10)
          const savedAutoSaveTime = parseInt(localStorage.getItem(`transcript_autosave_time_slot2_${targetRole}_${targetId}`) || '0', 10)
          if (currentDraft && currentDraft.trim() && currentDraftTime > savedAutoSaveTime) {
            setEditorContent(currentDraft)
            setStatusMessage({
              type: 'info',
              text: 'Recovered the most recent draft including changes not yet cloud-saved at the time of your last exit.',
            })
          }
        } catch {}
      } catch (err) {
        console.error('Failed to load slot content', err)
        try {
          const currentDraft = localStorage.getItem(`transcript_draft_current_${targetRole}_${targetId}`)
          const emergencyDraft =
            localStorage.getItem(`transcript_autosave_slot2_${targetRole}_${targetId}`) ||
            localStorage.getItem(`transcript_autosave_slot5_${targetRole}_${targetId}`)
          const draft = currentDraft?.trim() ? currentDraft : emergencyDraft
          if (draft && draft.trim()) {
            setEditorContent(draft)
            setStatusMessage({
              type: 'info',
              text: 'Recovered ongoing draft from local emergency backup.',
            })
          } else {
            setEditorContent('')
          }
        } catch {
          setEditorContent('')
        }
      } finally {
        setLoading(false)
      }
    },
    [setEditorContent, setStatusMessage]
  )

  // Load when worker or slot changes
  useEffect(() => {
    if (effectiveUserId) {
      setValidationIssues([])
      setHasRunValidation(false)
      setValidationFormatMismatch(null)
      setSelectedValidationIssueId(null)
      clearValidationSpotlight()
      setValidationTimeMs(null)
      fetchSlotsList(effectiveUserId, effectiveRole)
      loadSlotContent(effectiveUserId, effectiveRole, activeSlot)
    }
  }, [effectiveUserId, effectiveRole, activeSlot, fetchSlotsList, loadSlotContent])

  // Fast zero-lag typing handler with immediate local draft persistence and Text Expander
  const localDraftTimerRef = useRef<NodeJS.Timeout | null>(null)
  const handleEditorInput = () => {
    if (activeIssueRangeRef.current) {
      clearValidationSpotlight()
    }
    if (autoSaveStatusRef.current !== 'unsaved') {
      autoSaveStatusRef.current = 'unsaved'
      setAutoSaveStatus('unsaved')
    }

    // Check text expansion as user types (supports immediate triggers like (a, s1:, ia:, etc.)
    if (!isExpandingRef.current) {
      checkTextExpansionRef.current?.()
    }

    // Save immediate local draft to localStorage so workers never lose even 1 second of typing
    if (effectiveUserId && editorRef.current) {
      try {
        const raw = editorRef.current.innerHTML
        localStorage.setItem(`transcript_draft_current_${effectiveRole}_${effectiveUserId}`, raw)
        localStorage.setItem(`transcript_draft_time_${effectiveRole}_${effectiveUserId}`, Date.now().toString())
      } catch {}
    }

    if (localDraftTimerRef.current) clearTimeout(localDraftTimerRef.current)
    localDraftTimerRef.current = setTimeout(() => {
      setLocalDraftSavedAt(new Date())
    }, 400)

    if (statsDebounceTimerRef.current) clearTimeout(statsDebounceTimerRef.current)
    statsDebounceTimerRef.current = setTimeout(() => {
      updateStats()
    }, 600)

    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    autoSaveTimerRef.current = setTimeout(() => {
      if (editorRef.current) {
        triggerAutoSave(editorRef.current.innerHTML)
      }
    }, 2000)

    // Broadcast activity: worker broadcasts to admin, or admin broadcasts to worker if live editing
    if (role === 'worker') {
      broadcastWorkerActivityRef.current()
    } else if (role === 'admin' && selectedWorkerId !== userId && isAdminLiveEditingRef.current) {
      broadcastAdminActivityRef.current()
    }
  }

  // Auto-save flush on tab hide / visibility change / unmount to ensure 0 lost keystrokes on quick exit
  useEffect(() => {
    const flushAutoSave = () => {
      if (editorRef.current && autoSaveStatusRef.current === 'unsaved') {
        const html = editorRef.current.innerHTML
        const text = editorRef.current.innerText?.trim() || ''
        if (html && text && effectiveUserId) {
          const nowStr = Date.now().toString()
          try {
            localStorage.setItem(`transcript_autosave_slot2_${effectiveRole}_${effectiveUserId}`, html)
            localStorage.setItem(`transcript_draft_current_${effectiveRole}_${effectiveUserId}`, html)
            localStorage.setItem(`transcript_draft_time_${effectiveRole}_${effectiveUserId}`, nowStr)
          } catch {}
          triggerAutoSave(html)
        }
      }
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushAutoSave()
      }
    }

    window.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('beforeunload', flushAutoSave)

    return () => {
      flushAutoSave()
      window.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('beforeunload', flushAutoSave)
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
    }
  }, [effectiveRole, effectiveUserId, triggerAutoSave])

  // ── GLOBAL HELP ALERTS LISTENER (For Admins) ──
  useEffect(() => {
    if (role !== 'admin') return

    const alertsChannel = supabase
      .channel('transcript_help_alerts', { config: { broadcast: { self: true } } })
      .on('broadcast', { event: 'help_alert' }, ({ payload }) => {
        if (!payload) return
        if (payload.requested) {
          setActiveHelpRequests((prev) => ({ ...prev, [payload.workerId]: payload }))
        } else {
          setActiveHelpRequests((prev) => {
            const next = { ...prev }
            delete next[payload.workerId]
            return next
          })
        }
      })
      .subscribe()

    return () => {
      alertsChannel.unsubscribe()
    }
  }, [role])

  // ── BIDIRECTIONAL REAL-TIME LIVE CHANNEL: Worker <-> Admin ──
  useEffect(() => {
    // ── WORKER SIDE: broadcast caret & text to admin, listen for live admin edits ──
    if (role === 'worker') {
      const CHANNEL_NAME = `transcript_live:${userId}` // always worker's own userId

      const broadcastActivity = () => {
        if (!editorRef.current || !userId) return
        if (liveWorkerBroadcastThrottleRef.current) return // throttle to 120ms max
        liveWorkerBroadcastThrottleRef.current = setTimeout(() => {
          liveWorkerBroadcastThrottleRef.current = null
        }, 120)

        try {
          const { caretOffset, activeWord, wordRange } = getCaretInfo(editorRef.current)
          const liveHtml = editorRef.current.innerHTML || ''
          supabase
            .channel(CHANNEL_NAME)
            .send({
              type: 'broadcast',
              event: 'cursor',
              payload: {
                caretOffset,
                activeWord,
                wordRange,
                liveHtml,
                wordCount: editorRef.current.innerText?.trim().split(/\s+/).filter(Boolean).length || 0,
                ts: Date.now(),
              },
            })
            .catch(() => {})
        } catch {}
      }

      broadcastWorkerActivityRef.current = broadcastActivity

      const channel = supabase
        .channel(CHANNEL_NAME, { config: { broadcast: { self: false } } })
        .on('broadcast', { event: 'admin_presence' }, ({ payload }) => {
          if (!payload) return
          setAdminLivePresence(payload.isLiveEditing ? payload : null)
        })
        .on('broadcast', { event: 'admin_edit' }, ({ payload }) => {
          if (!payload || !editorRef.current) return

          // Sync admin's edits into the worker's editor
          if (payload.html && editorRef.current.innerHTML !== payload.html) {
            const isEditorFocused = document.activeElement === editorRef.current
            const currentCaret = isEditorFocused ? getCaretInfo(editorRef.current).caretOffset : 0

            editorRef.current.innerHTML = payload.html
            try {
              localStorage.setItem(`transcript_draft_current_${effectiveRole}_${effectiveUserId}`, payload.html)
              localStorage.setItem(`transcript_draft_time_${effectiveRole}_${effectiveUserId}`, Date.now().toString())
            } catch {}
            updateStats()

            if (isEditorFocused) {
              restoreCaretOffset(editorRef.current, currentCaret)
            }
          }

          // Track admin caret / active word highlight
          if (payload.activeWord) {
            setLiveAdminCursor({
              activeWord: payload.activeWord,
              wordRange: payload.wordRange || [0, 0],
              caretOffset: payload.caretOffset || 0,
              adminName: payload.adminName || 'Admin',
              ts: Date.now(),
            })
          }
        })
        .on('broadcast', { event: 'help_status' }, ({ payload }) => {
          if (!payload) return
          setHelpRequested(!!payload.requested)
          if (payload.requested) {
            setHelpRequestData(payload)
          } else {
            setHelpRequestData(null)
          }
        })
        .subscribe()

      liveWorkerChannelRef.current = channel

      return () => {
        broadcastWorkerActivityRef.current = () => {}
        if (liveWorkerBroadcastThrottleRef.current) clearTimeout(liveWorkerBroadcastThrottleRef.current)
        channel.unsubscribe()
        liveWorkerChannelRef.current = null
      }
    }

    // ── ADMIN SIDE: listen to worker caret & broadcast live edits when live editing ──
    if (role === 'admin' && selectedWorkerId && selectedWorkerId !== userId) {
      const workerChannel = `transcript_live:${selectedWorkerId}`

      // Reset states when switching workers
      setLiveWorkerCursor(null)
      setIsAdminLiveEditing(false)
      isAdminLiveEditingRef.current = false

      const broadcastAdminActivity = () => {
        if (!editorRef.current || !selectedWorkerId) return
        if (liveAdminBroadcastThrottleRef.current) return // throttle to 100ms
        liveAdminBroadcastThrottleRef.current = setTimeout(() => {
          liveAdminBroadcastThrottleRef.current = null
        }, 100)

        try {
          const { caretOffset, activeWord, wordRange } = getCaretInfo(editorRef.current)
          const liveHtml = editorRef.current.innerHTML || ''

          liveWorkerChannelRef.current
            ?.send({
              type: 'broadcast',
              event: 'admin_edit',
              payload: {
                caretOffset,
                activeWord,
                wordRange,
                html: liveHtml,
                adminName: workerDisplayName || 'Admin',
                adminId: userId,
                ts: Date.now(),
              },
            })
            .catch(() => {})
        } catch {}
      }

      broadcastAdminActivityRef.current = broadcastAdminActivity

      const channel = supabase
        .channel(workerChannel, { config: { broadcast: { self: false } } })
        .on('broadcast', { event: 'cursor' }, ({ payload }) => {
          if (!payload) return
          setLiveWorkerCursor({
            activeWord: payload.activeWord || '',
            wordRange: payload.wordRange || [0, 0],
            caretOffset: payload.caretOffset || 0,
            liveHtml: payload.liveHtml || '',
            isTyping: true,
            ts: payload.ts || Date.now(),
          })

          // When admin is NOT live editing, automatically mirror worker's typing into admin's view
          if (!isAdminLiveEditingRef.current && payload.liveHtml && editorRef.current) {
            if (editorRef.current.innerHTML !== payload.liveHtml) {
              editorRef.current.innerHTML = payload.liveHtml
              updateStats()
            }
          }
        })
        .on('broadcast', { event: 'help_status' }, ({ payload }) => {
          if (!payload) return
          if (payload.workerId === selectedWorkerId) {
            setHelpRequested(!!payload.requested)
            if (payload.requested) {
              setHelpRequestData(payload)
            } else {
              setHelpRequestData(null)
            }
          }
        })
        .subscribe()

      liveWorkerChannelRef.current = channel

      return () => {
        broadcastAdminActivityRef.current = () => {}
        if (liveAdminBroadcastThrottleRef.current) clearTimeout(liveAdminBroadcastThrottleRef.current)
        setLiveWorkerCursor(null)
        channel.unsubscribe()
        liveWorkerChannelRef.current = null
      }
    }

    return () => {}
  }, [role, userId, selectedWorkerId, effectiveRole, effectiveUserId, updateStats, workerDisplayName])

  // Fade the live cursor highlight 2.5s after the last broadcast (worker stopped typing)
  useEffect(() => {
    if (!liveWorkerCursor?.isTyping) return
    const timer = setTimeout(() => {
      setLiveWorkerCursor((prev) => (prev ? { ...prev, isTyping: false } : null))
    }, 2500)
    return () => clearTimeout(timer)
  }, [liveWorkerCursor?.ts])

  // Fade the admin live cursor highlight on worker's screen 3s after last edit
  useEffect(() => {
    if (!liveAdminCursor) return
    const timer = setTimeout(() => {
      setLiveAdminCursor(null)
    }, 3000)
    return () => clearTimeout(timer)
  }, [liveAdminCursor?.ts])

  // Worker: Submit Help Request
  const handleSubmitHelpRequest = async (customNote?: string) => {
    if (!userId) return
    const noteToSend = customNote !== undefined ? customNote : helpNote
    const currentAudioPos = audioSrc ? formatTime(audioCurrentTime) : ''
    setSubmittingHelp(true)
    try {
      const res = await fetch('/api/transcripts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'help_request',
          role: 'worker',
          userId,
          workerName: workerDisplayName || 'Worker',
          requested: true,
          message: noteToSend,
          timestamp: currentAudioPos,
          slot: activeSlot,
        }),
      })
      const data = await res.json()
      if (res.ok) {
        setHelpRequested(true)
        const reqObj = {
          message: noteToSend,
          timestamp: currentAudioPos,
          slot: activeSlot,
          workerName: workerDisplayName || 'Worker',
          requestedAt: new Date().toISOString(),
        }
        setHelpRequestData(reqObj)
        liveWorkerChannelRef.current?.send({
          type: 'broadcast',
          event: 'help_status',
          payload: { ...reqObj, requested: true, workerId: userId },
        }).catch(() => {})
        setShowHelpModal(false)
        setHelpNote('')
        setStatusMessage({ type: 'success', text: 'Admin help request sent. An admin will be notified!' })
      }
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: 'Failed to submit help request' })
    } finally {
      setSubmittingHelp(false)
    }
  }

  // Worker or Admin: Cancel / Resolve Help Request
  const handleResolveHelpRequest = async (targetWorkerId: string = effectiveUserId) => {
    if (!targetWorkerId) return
    try {
      await fetch('/api/transcripts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'help_request',
          role: 'worker',
          userId: targetWorkerId,
          requested: false,
        }),
      })
      setHelpRequested(false)
      setHelpRequestData(null)
      setActiveHelpRequests((prev) => {
        const next = { ...prev }
        delete next[targetWorkerId]
        return next
      })
      liveWorkerChannelRef.current?.send({
        type: 'broadcast',
        event: 'help_status',
        payload: { requested: false, workerId: targetWorkerId },
      }).catch(() => {})
      setStatusMessage({ type: 'success', text: 'Help request marked as resolved.' })
    } catch (err: any) {
      console.error('Failed to resolve help request:', err)
    }
  }

  // Admin: Toggle Live Edit Mode
  const toggleAdminLiveEdit = () => {
    if (role !== 'admin' || selectedWorkerId === userId) return
    const nextState = !isAdminLiveEditing
    setIsAdminLiveEditing(nextState)
    isAdminLiveEditingRef.current = nextState

    // Broadcast presence update to the worker
    liveWorkerChannelRef.current?.send({
      type: 'broadcast',
      event: 'admin_presence',
      payload: {
        isLiveEditing: nextState,
        adminName: workerDisplayName || 'Admin',
        adminId: userId,
        ts: Date.now(),
      },
    }).catch(() => {})

    if (nextState) {
      setStatusMessage({
        type: 'info',
        text: '⚡ Real-time live edit enabled. You can now edit this transcript directly.',
      })
      setTimeout(() => {
        editorRef.current?.focus()
      }, 50)
    } else {
      setStatusMessage({
        type: 'success',
        text: 'Live edit mode finished. Edits are synced with worker.',
      })
      if (editorRef.current) {
        triggerAutoSave(editorRef.current.innerHTML)
      }
    }
  }

  // ── AUTO-REPLACE / TEXT EXPANDER ENGINE (MS Word Style & Immediate Shortcuts) ──
  const checkTextExpansion = () => {
    if (isExpandingRef.current) return
    const sel = window.getSelection()
    if (!sel || !sel.isCollapsed || !sel.anchorNode) return

    let node: Node = sel.anchorNode
    let offset = sel.anchorOffset

    // If anchorNode is an element rather than a text node, find the text node at caret
    if (node.nodeType !== Node.TEXT_NODE) {
      if (node.childNodes && offset > 0) {
        const prevChild = node.childNodes[offset - 1]
        if (prevChild && prevChild.nodeType === Node.TEXT_NODE) {
          node = prevChild
          offset = prevChild.textContent?.length || 0
        } else {
          return
        }
      } else {
        return
      }
    }

    const textBeforeCursor = node.textContent?.substring(0, offset) || ''
    if (!textBeforeCursor) return

    const currentShortcuts = shortcutsRef.current || shortcuts
    if (!currentShortcuts || currentShortcuts.length === 0) return

    // Sort shortcuts by trigger length descending so longest triggers match first
    const sortedShortcuts = [...currentShortcuts]
      .filter((s) => s.trigger && s.replacement)
      .sort((a, b) => b.trigger.length - a.trigger.length)

    for (const item of sortedShortcuts) {
      const trigger = item.trigger
      if (!trigger) continue

      let matchedLength = 0

      // Case 1: Trailing whitespace delimiter match (Space, \u00A0 &nbsp;, Tab, newline)
      const lastChar = textBeforeCursor[textBeforeCursor.length - 1]
      const isWhitespace = lastChar === ' ' || lastChar === '\u00A0' || lastChar === '\t' || lastChar === '\n'
      if (isWhitespace && textBeforeCursor.slice(0, -1).endsWith(trigger)) {
        matchedLength = trigger.length + 1
      }
      // Case 2: Immediate match as user types the trigger (e.g. "(a", "(a:", "s1:", "ia:", "[applause]", etc.)
      else if (textBeforeCursor.endsWith(trigger)) {
        // Expand immediately if trigger contains non-letter characters (e.g. "(a", "ia:", "s1:", "[app]", "/sig", "(a:")
        const hasNonLetter = /[^a-zA-Z]/.test(trigger)
        if (hasNonLetter) {
          matchedLength = trigger.length
        }
      }

      if (matchedLength > 0) {
        const startIndex = offset - matchedLength
        if (startIndex < 0) continue

        isExpandingRef.current = true
        try {
          const range = document.createRange()
          range.setStart(node, startIndex)
          range.setEnd(node, offset)

          sel.removeAllRanges()
          sel.addRange(range)

          // Replace range with expansion text cleanly
          // If the replacement is a speaker label (ends with ':') AND audio is loaded,
          // format it as "Speaker Name (HH:MM:SS)" — strip the trailing ':' and append the timestamp.
          if (audioSrcRef.current && item.replacement.trimEnd().endsWith(':')) {
            const speakerName = item.replacement.trimEnd().slice(0, -1).trimEnd() // strip trailing ':'
            const _h = Math.floor(audioCurrentTimeRef.current / 3600)
            const _m = Math.floor((audioCurrentTimeRef.current % 3600) / 60)
            const _s = Math.floor(audioCurrentTimeRef.current % 60)
            const autoTs = [
              _h.toString().padStart(2, '0'),
              _m.toString().padStart(2, '0'),
              _s.toString().padStart(2, '0'),
            ].join(':')
            document.execCommand('insertText', false, `${speakerName} (${autoTs}) `)
          } else {
            document.execCommand('insertText', false, item.replacement + ' ')
          }

          justExpandedRef.current = true
          if (justExpandedTimerRef.current) clearTimeout(justExpandedTimerRef.current)
          justExpandedTimerRef.current = setTimeout(() => {
            justExpandedRef.current = false
          }, 800)
        } finally {
          isExpandingRef.current = false
        }

        handleEditorInput()
        break
      }
    }
  }
  checkTextExpansionRef.current = checkTextExpansion


  // ── SPEAKER TIMESTAMP: detect manually-typed speaker labels on Space ──
  // Called when user presses Space after typing something ending with ':'.
  // Matches lines like "Speaker 1:", "Doctor:", "Interviewer:", "John Smith:", etc.
  // Only fires when audio is loaded so it never inserts garbage timestamps.
  const SPEAKER_LABEL_PATTERN = /(?:^|[\n\r])[ \t]*[A-Za-z][A-Za-z0-9 '\-.]{0,40}:\s*$/
  // Guard: if a timestamp bracket already follows the colon, skip (shortcut expansion already stamped it)
  const ALREADY_STAMPED_PATTERN = /(?:^|[\n\r])[ \t]*[A-Za-z][A-Za-z0-9 '\-.]{0,40}:\s*\[\d/
  const checkSpeakerTimestamp = () => {
    if (!audioSrcRef.current) return
    const sel = window.getSelection()
    if (!sel || !sel.isCollapsed || !sel.anchorNode) return
    if (sel.anchorNode.nodeType !== Node.TEXT_NODE) return

    const fullNodeText = sel.anchorNode.textContent || ''
    const textBeforeCursor = fullNodeText.substring(0, sel.anchorOffset)

    // Bail if a timestamp was already inserted by shortcut expansion
    if (ALREADY_STAMPED_PATTERN.test(textBeforeCursor)) return

    // Only stamp if cursor is right after a speaker label (colon + space) at start of line
    if (SPEAKER_LABEL_PATTERN.test(textBeforeCursor)) {
      const _h = Math.floor(audioCurrentTimeRef.current / 3600)
      const _m = Math.floor((audioCurrentTimeRef.current % 3600) / 60)
      const _s = Math.floor(audioCurrentTimeRef.current % 60)
      const autoTs = [
        _h.toString().padStart(2, '0'),
        _m.toString().padStart(2, '0'),
        _s.toString().padStart(2, '0'),
      ].join(':')
      document.execCommand('insertText', false, `[${autoTs}] `)
      handleEditorInput()
    }
  }


  // ── AUDIO PLAYER CONTROLS (Express Scribe Style) ──
  const formatTime = (secs: number) => {
    if (isNaN(secs) || secs < 0) return '00:00:00'
    const h = Math.floor(secs / 3600)
    const m = Math.floor((secs % 3600) / 60)
    const s = Math.floor(secs % 60)
    return [
      h.toString().padStart(2, '0'),
      m.toString().padStart(2, '0'),
      s.toString().padStart(2, '0'),
    ].join(':')
  }

  const handleAudioFileSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    // Revoke previous blob URL if needed
    if (audioSrcRef.current && audioSrcRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(audioSrcRef.current)
    }

    const url = URL.createObjectURL(file)
    audioSrcRef.current = url
    setAudioSrc(url)
    setAudioFileName(file.name)
    isPlayingRef.current = false
    setIsPlaying(false)
    audioCurrentTimeRef.current = 0
    setAudioCurrentTime(0)
    pendingSeekTimeRef.current = 0

    // Persist audio blob in IndexedDB and reset saved position
    if (userId) {
      await saveAudioToDB(userId, file, file.name)
      saveAudioPosition(userId, 0)
    }
    setStatusMessage({ type: 'success', text: `Loaded audio: ${file.name}` })
  }, [userId])

  const handleClearAudio = useCallback(async () => {
    if (audioSrcRef.current && audioSrcRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(audioSrcRef.current)
    }
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.currentTime = 0
    }
    audioSrcRef.current = null
    setAudioSrc(null)
    setAudioFileName('')
    isPlayingRef.current = false
    setIsPlaying(false)
    audioCurrentTimeRef.current = 0
    setAudioCurrentTime(0)
    setAudioDuration(0)
    pendingSeekTimeRef.current = null

    if (userId) {
      await deleteAudioFromDB(userId)
      clearAudioPosition(userId)
    }

    if (audioInputRef.current) {
      audioInputRef.current.value = ''
    }

    setStatusMessage({ type: 'info', text: 'Audio file removed and cleared from local storage.' })
  }, [userId])

  // Stable play and pause using refs — no stale closures, no listener re-registration
  const playAudio = useCallback(() => {
    if (!audioRef.current || !audioSrcRef.current) return
    if (!isPlayingRef.current) {
      // Comfort feature: auto-backstep 1.0s on resume (classic Express Scribe / FTW behavior)
      if (audioRef.current.currentTime > 1.0) {
        audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - 1.0)
        audioCurrentTimeRef.current = audioRef.current.currentTime
        setAudioCurrentTime(audioCurrentTimeRef.current)
      }
      // Ensure pitch is preserved when playing at speeds like 1.25x or 1.5x (no chipmunk effect)
      if ('preservesPitch' in audioRef.current) {
        audioRef.current.preservesPitch = true
      }
      audioRef.current.play().catch((err) => console.error('Audio play error:', err))
      isPlayingRef.current = true
      setIsPlaying(true)
    }
  }, [])

  const pauseAudio = useCallback(() => {
    if (!audioRef.current || !audioSrcRef.current) return
    if (isPlayingRef.current) {
      audioRef.current.pause()
      isPlayingRef.current = false
      setIsPlaying(false)
      if (userId) {
        saveAudioPosition(userId, audioRef.current.currentTime)
      }
    }
  }, [userId])

  const togglePlayPause = useCallback(() => {
    if (!audioRef.current || !audioSrcRef.current) return
    if (isPlayingRef.current) {
      pauseAudio()
    } else {
      playAudio()
    }
  }, [playAudio, pauseAudio])

  const stopAudio = useCallback(() => {
    if (!audioRef.current) return
    audioRef.current.pause()
    isPlayingRef.current = false
    setIsPlaying(false)
    if (userId) {
      saveAudioPosition(userId, audioRef.current.currentTime)
    }
  }, [userId])

  const rewindAudio = useCallback((seconds?: number) => {
    if (!audioRef.current) return
    const rewindSecs = seconds ?? hotkeysRef.current.rewindSeconds ?? 2
    audioRef.current.currentTime = Math.max(0, audioRef.current.currentTime - rewindSecs)
    const newTime = audioRef.current.currentTime
    audioCurrentTimeRef.current = newTime
    setAudioCurrentTime(newTime)
    if (userId) {
      saveAudioPosition(userId, newTime)
    }
  }, [userId])

  const toggleFastSpeed = useCallback(() => {
    if (!audioRef.current) return
    const newSpeed = playbackSpeedRef.current === 1.0 ? (hotkeysRef.current.fastSpeed || 1.5) : 1.0
    if ('preservesPitch' in audioRef.current) {
      audioRef.current.preservesPitch = true
    }
    audioRef.current.playbackRate = newSpeed
    playbackSpeedRef.current = newSpeed
    setPlaybackSpeed(newSpeed)
  }, [])

  const copyOrInsertTimestamp = useCallback((insertIntoEditor = true) => {
    const ts = `[${formatTime(audioCurrentTimeRef.current)}]`
    if (insertIntoEditor && editorRef.current) {
      editorRef.current.focus()
      document.execCommand('insertText', false, `${ts} `)
      // Trigger auto-save debounce without a full state re-render
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = setTimeout(() => {
        if (editorRef.current) {
          triggerAutoSave(editorRef.current.innerHTML)
        }
      }, 2000)
    } else {
      navigator.clipboard.writeText(ts)
      setStatusMessage({ type: 'info', text: `Copied timestamp ${ts} to clipboard.` })
    }
  }, [])

  // Helper: Find closest block element ancestor inside editor
  const getClosestBlock = (node: Node, root: HTMLElement): HTMLElement => {
    let cur = node.parentElement
    while (cur && cur !== root) {
      const tag = cur.tagName.toLowerCase()
      if (['div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote'].includes(tag)) {
        return cur
      }
      cur = cur.parentElement
    }
    return root
  }

  // Helper: Retrieve all paragraph start positions (first non-whitespace character of each paragraph/block)
  const getParagraphStarts = (root: HTMLElement): Array<{ node: Node; offset: number }> => {
    const starts: Array<{ node: Node; offset: number }> = []
    let lastBlock: HTMLElement | null = null
    let pendingParagraphStart = true

    const walker = document.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
      {
        acceptNode(node) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            const tag = (node as Element).tagName.toLowerCase()
            if (tag === 'br') return NodeFilter.FILTER_ACCEPT
            if (['div', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote'].includes(tag)) {
              return NodeFilter.FILTER_ACCEPT
            }
            return NodeFilter.FILTER_SKIP
          }
          return NodeFilter.FILTER_ACCEPT
        },
      }
    )

    let node: Node | null
    while ((node = walker.nextNode())) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node as Element).tagName.toLowerCase()
        if (tag === 'br') {
          pendingParagraphStart = true
        }
        continue
      }

      const block = getClosestBlock(node, root)
      if (block !== lastBlock) {
        lastBlock = block
        pendingParagraphStart = true
      }

      const text = node.textContent || ''
      if (!text) continue

      let checkFrom = 0
      if (pendingParagraphStart) {
        const m = text.match(/\S/)
        if (m && m.index !== undefined) {
          starts.push({
            node,
            offset: m.index,
          })
          checkFrom = m.index + 1
          pendingParagraphStart = false
        }
      }

      const newlineRegex = /[\r\n]+(\s*\S)/g
      newlineRegex.lastIndex = checkFrom
      let match: RegExpExecArray | null
      while ((match = newlineRegex.exec(text)) !== null) {
        const targetOffset = match.index + match[0].length - 1
        starts.push({
          node,
          offset: targetOffset,
        })
      }
    }

    return starts
  }

  // Helper: Compare two DOM points using Range.compareBoundaryPoints
  const compareDOMPoints = (nodeA: Node, offsetA: number, nodeB: Node, offsetB: number): number => {
    try {
      const rangeA = document.createRange()
      rangeA.setStart(nodeA, offsetA)
      rangeA.collapse(true)

      const rangeB = document.createRange()
      rangeB.setStart(nodeB, offsetB)
      rangeB.collapse(true)

      return rangeA.compareBoundaryPoints(Range.START_TO_START, rangeB)
    } catch {
      return 0
    }
  }

  // Helper: Move caret or extend selection to specified DOM point
  const moveCaretTo = (node: Node, offset: number, extendSelection: boolean) => {
    const sel = window.getSelection()
    if (!sel) return
    try {
      if (extendSelection) {
        sel.extend(node, offset)
      } else {
        const range = document.createRange()
        range.setStart(node, offset)
        range.collapse(true)
        sel.removeAllRanges()
        sel.addRange(range)
      }
      const parentEl = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement)
      parentEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      syncSelectionState()
    } catch {}
  }

  // Paragraph navigation handler for Ctrl+ArrowDown and Ctrl+ArrowUp
  const navigateParagraph = (direction: 'up' | 'down', extendSelection: boolean) => {
    if (!editorRef.current) return false
    const sel = window.getSelection()
    if (!sel || !sel.rangeCount) return false

    const starts = getParagraphStarts(editorRef.current)
    if (!starts.length) return false

    const focusNode = sel.focusNode || sel.anchorNode
    const focusOffset = sel.focusOffset || sel.anchorOffset
    if (!focusNode) return false

    if (direction === 'down') {
      // Find the first paragraph start strictly after current focus point
      for (let i = 0; i < starts.length; i++) {
        if (compareDOMPoints(focusNode, focusOffset, starts[i].node, starts[i].offset) < 0) {
          moveCaretTo(starts[i].node, starts[i].offset, extendSelection)
          return true
        }
      }
      // If already at or after the last paragraph start, jump to the end of editor
      const last = starts[starts.length - 1].node
      moveCaretTo(last, last.textContent?.length || 0, extendSelection)
      return true
    } else if (direction === 'up') {
      // Find the last paragraph start strictly before current focus point
      let targetIdx = -1
      for (let i = starts.length - 1; i >= 0; i--) {
        if (compareDOMPoints(focusNode, focusOffset, starts[i].node, starts[i].offset) > 0) {
          targetIdx = i
          break
        }
      }
      if (targetIdx !== -1) {
        moveCaretTo(starts[targetIdx].node, starts[targetIdx].offset, extendSelection)
        return true
      } else {
        // Move to the very first paragraph start
        moveCaretTo(starts[0].node, starts[0].offset, extendSelection)
        return true
      }
    }
    return false
  }

  // ── GLOBAL AUDIO & SHORTCUT HOTKEY DISPATCHER ──
  // Registered ONCE on mount with empty deps — reads all live values through refs, never stale
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // Intercept accidental tab close (Ctrl+W / Cmd+W)
      if ((e.ctrlKey || e.metaKey) && (e.key === 'w' || e.key === 'W')) {
        e.preventDefault()
        setStatusMessage({
          type: 'info',
          text: 'Accidental tab closure (Ctrl+W) was blocked to protect your workspace.',
        })
        return
      }

      if (showHotkeysModal) return

      const keyName = e.key.toUpperCase()
      const hk = hotkeysRef.current

      // Shift+F3: Change Case (MS Word Style: UPPERCASE -> lowercase -> Capitalize Each Word)
      if (e.shiftKey && (e.key === 'F3' || e.key === 'f3')) {
        e.preventDefault()
        e.stopPropagation()
        toggleCaseRef.current?.()
        return
      }

      // Audio Hotkeys: only fire when no Shift/Ctrl/Alt/Meta modifiers are pressed
      const isPlainHotkey = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey

      // 1. Separate Play Hotkey
      if (isPlainHotkey && keyName === hk.play.toUpperCase()) {
        e.preventDefault()
        playAudio()
        return
      }

      // 2. Separate Pause Hotkey
      if (isPlainHotkey && keyName === hk.pause.toUpperCase()) {
        e.preventDefault()
        pauseAudio()
        return
      }

      // 3. Rewind Hotkey
      if (isPlainHotkey && keyName === hk.rewind.toUpperCase()) {
        e.preventDefault()
        rewindAudio(hk.rewindSeconds || 2)
        return
      }

      // 4. Fast Forward / Speed Hotkey
      if (isPlainHotkey && keyName === hk.fastForward.toUpperCase()) {
        e.preventDefault()
        toggleFastSpeed()
        return
      }

      // 5. Timestamp Copy / Insert Hotkey
      if (isPlainHotkey && keyName === hk.copyTimestamp.toUpperCase()) {
        e.preventDefault()
        copyOrInsertTimestamp(true)
        return
      }

      // 6. Capture Ctrl+F / Cmd+F and Ctrl+H (Find & Replace) before the browser handles it
      if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault()
        e.stopPropagation()
        openFindBarRef.current('find')
        return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'h' || e.key === 'H')) {
        e.preventDefault()
        e.stopPropagation()
        openFindBarRef.current('replace')
        return
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown, true)
    return () => window.removeEventListener('keydown', handleGlobalKeyDown, true)
  }, [playAudio, pauseAudio, rewindAudio, toggleFastSpeed, copyOrInsertTimestamp, showHotkeysModal])

  // Handle hotkeys inside contenteditable (Ctrl+B, Ctrl+I, Ctrl+U, Ctrl+S, Ctrl+F, Ctrl+H, Ctrl+Z, Ctrl+Y, Shift+F3, Space for Text Expander)
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    // Shift+F3: Change Case (MS Word Style: UPPERCASE -> lowercase -> Capitalize Each Word)
    if (e.shiftKey && (e.key === 'F3' || e.key === 'f3')) {
      e.preventDefault()
      e.stopPropagation()
      toggleCaseRef.current?.()
      return
    }

    // If user just expanded a shortcut and immediately presses Space, swallow the duplicate space
    if (e.key === ' ' && justExpandedRef.current) {
      e.preventDefault()
      justExpandedRef.current = false
      return
    }
    if (e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt') {
      justExpandedRef.current = false
    }

    // Check text expansion trigger on Space, Enter, or Tab (MS Word AutoCorrect delimiter expansion)
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'Tab') {
      setTimeout(() => checkTextExpansion(), 0)
    }

    // Auto-timestamp on Space after a manually-typed speaker label (e.g. "Speaker 1: ")
    // Runs slightly after the expansion check (150ms) so shortcut expansions win priority.
    if (e.key === ' ') {
      setTimeout(() => checkSpeakerTimestamp(), 150)
    }


    // Handle CTRL+Arrow keys for precise paragraph & word navigation
    if (e.ctrlKey || e.metaKey) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        navigateParagraph('down', e.shiftKey)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        navigateParagraph('up', e.shiftKey)
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        // Let browser handle default word navigation natively
        return
      }
      if (e.key === 'Home') {
        // Navigate to beginning of document
        e.preventDefault()
        if (editorRef.current) {
          const starts = getParagraphStarts(editorRef.current)
          if (starts.length > 0) {
            moveCaretTo(starts[0].node, starts[0].offset, e.shiftKey)
          } else if (editorRef.current.firstChild) {
            moveCaretTo(editorRef.current.firstChild, 0, e.shiftKey)
          }
        }
        return
      }
      if (e.key === 'End') {
        // Navigate to end of document
        e.preventDefault()
        if (editorRef.current) {
          const walker = document.createTreeWalker(editorRef.current, NodeFilter.SHOW_TEXT)
          let lastTextNode: Node | null = null
          let n: Node | null
          while ((n = walker.nextNode())) {
            lastTextNode = n
          }
          if (lastTextNode) {
            moveCaretTo(lastTextNode, lastTextNode.textContent?.length || 0, e.shiftKey)
          } else if (editorRef.current.lastChild) {
            const last = editorRef.current.lastChild
            moveCaretTo(last, last.textContent?.length || 0, e.shiftKey)
          }
        }
        return
      }

      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault()
        applyBold()
      } else if (e.key === 'i' || e.key === 'I') {
        e.preventDefault()
        applyItalic()
      } else if (e.key === 'u' || e.key === 'U') {
        e.preventDefault()
        applyUnderline()
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault()
        handleManualSave()
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault()
        openFindBar('find')
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault()
        openFindBar('replace')
      } else if (e.key === 'z' || e.key === 'Z') {
        if (e.shiftKey) {
          e.preventDefault()
          applyRedo()
        } else {
          e.preventDefault()
          applyUndo()
        }
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault()
        setStatusMessage({
          type: 'info',
          text: 'Accidental tab closure (Ctrl+W) was blocked to protect your workspace.',
        })
      } else if (e.key === 'y' || e.key === 'Y') {
        e.preventDefault()
        applyRedo()
      }
    }
  }

  // ── SELECTION-SPECIFIC RICH FORMATTING HANDLERS ──
  const applyBold = () => {
    document.execCommand('bold', false)
    syncSelectionState()
    handleEditorInput()
  }

  const applyItalic = () => {
    document.execCommand('italic', false)
    syncSelectionState()
    handleEditorInput()
  }

  const applyUnderline = () => {
    document.execCommand('underline', false)
    syncSelectionState()
    handleEditorInput()
  }

  // ── CHANGE CASE / SHIFT+F3 (MS Word Style: UPPERCASE -> lowercase -> Capitalize Each Word) ──
  const toTitleCase = useCallback((str: string) => {
    return str
      .toLowerCase()
      .replace(/(^|[^a-zA-Z0-9'])([a-z])/g, (_, boundary, letter) => boundary + letter.toUpperCase())
  }, [])

  const getNextCase = useCallback((str: string) => {
    const hasLetters = /[a-zA-Z]/.test(str)
    if (!hasLetters) return str

    const isUpper = str === str.toUpperCase() && str !== str.toLowerCase()
    const isLower = str === str.toLowerCase() && str !== str.toUpperCase()
    const title = toTitleCase(str)
    const isTitle = str === title && str !== str.toUpperCase() && str !== str.toLowerCase()

    if (isUpper) {
      // UPPERCASE -> lowercase
      return str.toLowerCase()
    } else if (isLower) {
      // lowercase -> Capitalize Each Word (Title Case)
      return title
    } else if (isTitle) {
      // Title Case -> UPPERCASE
      return str.toUpperCase()
    } else {
      // Mixed case (sentence case, partial caps, etc.) -> UPPERCASE
      return str.toUpperCase()
    }
  }, [toTitleCase])

  const toggleCase = useCallback(() => {
    if (!editorRef.current) return
    const sel = window.getSelection()
    if (!sel || sel.rangeCount === 0) return

    // Ensure editor maintains focus
    editorRef.current.focus()

    // If caret is placed in/adjacent to a word without selection, automatically select that word (Word behavior)
    if (sel.isCollapsed && sel.anchorNode && sel.anchorNode.nodeType === Node.TEXT_NODE) {
      const text = sel.anchorNode.textContent || ''
      const offset = sel.anchorOffset
      let start = offset
      while (start > 0 && /[\w']/.test(text[start - 1])) start--
      let end = offset
      while (end < text.length && /[\w']/.test(text[end])) end++
      if (start < end) {
        const r = document.createRange()
        r.setStart(sel.anchorNode, start)
        r.setEnd(sel.anchorNode, end)
        sel.removeAllRanges()
        sel.addRange(r)
      }
    }

    const selectedText = sel.toString()
    if (!selectedText || !/[a-zA-Z]/.test(selectedText)) return

    const nextText = getNextCase(selectedText)
    document.execCommand('insertText', false, nextText)

    // Re-select the transformed text so consecutive Shift+F3 presses continue cycling
    const endNode = sel.focusNode
    const endOffset = sel.focusOffset
    if (endNode && endNode.nodeType === Node.TEXT_NODE) {
      const startOffset = Math.max(0, endOffset - nextText.length)
      const newRange = document.createRange()
      newRange.setStart(endNode, startOffset)
      newRange.setEnd(endNode, endOffset)
      sel.removeAllRanges()
      sel.addRange(newRange)
    }

    syncSelectionState()
    handleEditorInput()
  }, [getNextCase, syncSelectionState])

  useEffect(() => {
    toggleCaseRef.current = toggleCase
  }, [toggleCase])

  const applyUndo = () => {
    document.execCommand('undo', false)
    syncSelectionState()
    handleEditorInput()
  }

  const applyRedo = () => {
    document.execCommand('redo', false)
    syncSelectionState()
    handleEditorInput()
  }

  const applyColor = (selectedColor: string) => {
    setColor(selectedColor)
    document.execCommand('foreColor', false, selectedColor)
    handleEditorInput()
  }

  const applyHighlight = (highlightColor: string) => {
    document.execCommand('hiliteColor', false, highlightColor)
    setShowHighlightPalette(false)
    handleEditorInput()
  }

  const clearFormatting = () => {
    document.execCommand('removeFormat', false)
    syncSelectionState()
    handleEditorInput()
  }

  // Clean / fix all double or multiple consecutive spaces into a single space, and collapse extra blank lines
  const fixAllDoubleSpaces = useCallback(() => {
    if (!editorRef.current) return
    const currentHtml = editorRef.current.innerHTML
    if (!currentHtml) return

    // 1. Remove double-space-flag wrappers if any exist
    let cleaned = currentHtml.replace(/<span class="double-space-flag"[^>]*>[\s\S]*?<\/span>/gi, ' ')
    // 2. Collapse consecutive spaces, &nbsp;, and mixed spaces
    cleaned = cleaned
      .replace(/(?:&nbsp;| ){2,}/g, ' ')
      .replace(/(&nbsp; )|( &nbsp;)/g, ' ')
      .replace(/\u00A0{2,}/g, ' ')

    // 3. Collapse multiple consecutive empty divs/paragraphs (2+ blank lines -> 1 standalone space)
    cleaned = cleaned
      .replace(/(?:<div[^>]*>\s*<br\s*\/?>\s*<\/div>\s*){2,}/gi, '<div><br></div>')
      .replace(/(?:<p[^>]*>\s*<br\s*\/?>\s*<\/p>\s*){2,}/gi, '<p><br></p>')
      .replace(/(?:<br\s*\/?>\s*){3,}/gi, '<br><br>')

    editorRef.current.innerHTML = cleaned
    updateStats()
    triggerAutoSave(cleaned)
    setStatusMessage({
      type: 'success',
      text: 'All double spaces and extra blank lines have been cleaned! Standard 1-space format restored.',
    })
  }, [updateStats, triggerAutoSave])

  // Visually underline all double spaces with a distinct red wavy underline
  const highlightDoubleSpaces = useCallback(() => {
    if (!editorRef.current) return
    const editor = editorRef.current

    // Remove existing double-space flags first
    let html = editor.innerHTML.replace(/<span class="double-space-flag"[^>]*>([\s\S]*?)<\/span>/gi, '$1')

    const flagWrapper = '<span class="double-space-flag" style="border-bottom: 2px wavy #ef4444; background-color: #fee2e2; border-radius: 2px; padding: 0 2px; margin: 0 1px; color: #b91c1c; font-weight: bold;" title="Double space detected! Should be single space.">&nbsp;&nbsp;</span>'

    // Replace double spaces outside HTML tags
    const parts = html.split(/(<[^>]+>)/g)
    let countFound = 0
    const newParts = parts.map((part) => {
      if (part.startsWith('<')) return part
      const replaced = part.replace(/[ \u00A0]{2,}/g, () => {
        countFound++
        return flagWrapper
      })
      return replaced
    })

    const updatedHtml = newParts.join('')
    editor.innerHTML = updatedHtml
    updateStats()

    if (countFound > 0) {
      setStatusMessage({
        type: 'info',
        text: `Found ${countFound} double space${countFound > 1 ? 's' : ''} (marked with red underline). Click "Fix All" to clean them.`,
      })
      const firstFlag = editor.querySelector('.double-space-flag')
      firstFlag?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    } else {
      setStatusMessage({
        type: 'success',
        text: 'Great! No double spaces detected in this transcript.',
      })
    }
  }, [updateStats])

  // Open and focus the Find / Replace bar
  const openFindBar = (mode: 'find' | 'replace' = 'find') => {
    setFindMode(mode)
    setShowFindBar(true)
    setShowReplaceInput(mode === 'replace')
    setTimeout(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    }, 50)
  }
  // Keep ref in sync so global capture handler always calls the latest version
  openFindBarRef.current = openFindBar

  // Find Next / Previous occurrence (Word-style)
  const findNext = (backwards = false) => {
    if (!findText || !editorRef.current) return

    const editor = editorRef.current
    const sel = window.getSelection()

    if (!sel) return

    // Build text content mapping using TreeWalker
    const textNodes: { node: Text; offset: number; text: string }[] = []
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT, null)
    let totalOffset = 0
    let currentNode = walker.nextNode()

    while (currentNode) {
      const text = currentNode.textContent || ''
      textNodes.push({ node: currentNode as Text, offset: totalOffset, text })
      totalOffset += text.length
      currentNode = walker.nextNode()
    }

    // Build full text content
    const fullText = textNodes.map(n => n.text).join('')
    const searchText = findText.toLowerCase()
    const lowerContent = fullText.toLowerCase()

    // Get current selection position
    const currentRange = sel.rangeCount > 0 ? sel.getRangeAt(0) : null
    let currentOffset = 0
    if (currentRange && currentRange.startContainer) {
      // Find the text node and offset
      for (const tn of textNodes) {
        if (tn.node === currentRange.startContainer) {
          currentOffset = tn.offset + currentRange.startOffset
          break
        }
      }
    }

    // Find the text
    let nextIndex: number
    if (backwards) {
      // Search backwards from current position
      const beforeCurrent = lowerContent.substring(0, currentOffset)
      const lastMatch = beforeCurrent.lastIndexOf(searchText)
      nextIndex = lastMatch >= 0 ? lastMatch : lowerContent.lastIndexOf(searchText)
    } else {
      // Search forwards from current position
      const afterCurrent = lowerContent.substring(currentOffset + findText.length)
      const nextMatch = afterCurrent.indexOf(searchText)
      nextIndex = nextMatch >= 0 ? currentOffset + findText.length + nextMatch : lowerContent.indexOf(searchText)
    }

    if (nextIndex >= 0) {
      // Find the text nodes for the match
      const startIndex = nextIndex
      const endIndex = nextIndex + findText.length

      let startNode: Text | null = null
      let startNodeOffset = 0
      let endNode: Text | null = null
      let endNodeOffset = 0

      for (const tn of textNodes) {
        const nodeStart = tn.offset
        const nodeEnd = tn.offset + tn.text.length

        if (startNode === null && nodeEnd > startIndex) {
          startNode = tn.node
          startNodeOffset = startIndex - nodeStart
        }

        if (nodeEnd >= endIndex) {
          endNode = tn.node
          endNodeOffset = endIndex - tn.offset
          break
        }
      }

      if (startNode && endNode) {
        const range = document.createRange()
        range.setStart(startNode, startNodeOffset)
        range.setEnd(endNode, endNodeOffset)
        sel.removeAllRanges()
        sel.addRange(range)
        // Scroll into view
        const rect = range.getBoundingClientRect()
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          range.startContainer.parentElement?.scrollIntoView({ block: 'center' })
        }
      }
    } else {
      setStatusMessage({ type: 'info', text: `Reached end of document for "${findText}".` })
    }
  }

  // Replace current active selection
  const replaceCurrentMatch = () => {
    if (!findText) return
    const sel = window.getSelection()
    if (sel && sel.toString().toLowerCase() === findText.toLowerCase()) {
      document.execCommand('insertText', false, replaceText)
      handleEditorInput()
      findNext(false)
    } else {
      findNext(false)
    }
  }

  // Replace all occurrences throughout transcript
  const performFindReplaceAll = () => {
    if (!findText) {
      setStatusMessage({ type: 'error', text: 'Please enter text to find.' })
      return
    }
    if (!editorRef.current) return

    const currentHtml = editorRef.current.innerHTML
    const currentText = editorRef.current.innerText || ''

    if (!currentText.toLowerCase().includes(findText.toLowerCase())) {
      setStatusMessage({ type: 'info', text: `No occurrences of "${findText}" found.` })
      return
    }

    const escaped = findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const regex = new RegExp(escaped, 'gi')
    const matches = (currentHtml.match(regex) || []).length

    const updated = currentHtml.replace(regex, replaceText)
    editorRef.current.innerHTML = updated
    updateStats()
    handleEditorInput()
    setStatusMessage({
      type: 'success',
      text: `Replaced ${matches} occurrence${matches > 1 ? 's' : ''} of "${findText}".`,
    })
  }

  // Key navigation inside find input
  const handleFindInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      if (e.shiftKey) {
        findNext(true)
      } else {
        findNext(false)
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setShowFindBar(false)
      editorRef.current?.focus()
    }
  }

  // Manual save to active slot in Supabase
  const handleManualSave = async () => {
    if (!editorRef.current) return
    const htmlContent = editorRef.current.innerHTML
    const textContent = editorRef.current.innerText || ''

    if (!textContent.trim()) {
      setStatusMessage({ type: 'error', text: 'Transcript is empty. Nothing to save.' })
      return
    }
    if (!effectiveUserId) {
      setStatusMessage({ type: 'error', text: 'User ID not found.' })
      return
    }

    setSaving(true)
    setStatusMessage(null)

    try {
      const res = await fetch('/api/transcripts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: effectiveRole,
          userId: effectiveUserId,
          content: htmlContent,
          slot: activeSlot,
          clientType: getMyClientType(),
          actorRole: role,
          actorUserId: userId,
        }),
      })

      const data = await res.json()

      if (!res.ok || data.error) {
        setStatusMessage({ type: 'error', text: `Save failed: ${data.error || 'Unknown error'}` })
      } else {
        setLastSavedTime(new Date())
        setStatusMessage({
          type: 'success',
          text: activeSlot === 2 ? 'Auto-Save slot saved successfully!' : 'Save Slot saved successfully!',
        })
        fetchSlotsList(effectiveUserId, effectiveRole)
      }
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: `Unexpected error: ${err.message}` })
    } finally {
      setSaving(false)
    }
  }

  // Helper to get normalized plain text with strictly 1 standalone space (1 blank line) between paragraphs
  const getCleanPlainText = useCallback(() => {
    if (!editorRef.current) return ''
    const raw = editorRef.current.innerText || ''
    return raw
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }, [])

  // Manual export as clean plain-text .txt file
  const handleManualDownload = () => {
    if (!editorRef.current) return
    const plainText = getCleanPlainText()
    if (!plainText.trim()) return

    const blob = new Blob([plainText], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    const slotSuffix = activeSlot === 2 ? 'autosave' : 'saveslot'
    a.download = `transcript_${effectiveRole}_${effectiveUserId}_${slotSuffix}.txt`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  // Submit transcript to admin (mimics dashboard Upload button behaviour)
  const handleSubmitTranscript = async () => {
    const plainText = getCleanPlainText()
    if (!plainText.trim()) {
      setStatusMessage({ type: 'error', text: 'Transcript is empty. Nothing to submit.' })
      return
    }
    if (role !== 'admin' && workerAssignments.length > 0 && !selectedAssignmentId) {
      setStatusMessage({ type: 'error', text: 'Please select the assigned task that matches this transcript before submitting.' })
      return
    }
    if (!submitFileName.trim()) {
      setStatusMessage({ type: 'error', text: 'Please enter a file name before submitting.' })
      return
    }

    const cleanName = submitFileName.trim().replace(/\.txt$/i, '')
    const fileName = `${cleanName}.txt`

    const blob = new Blob([plainText], { type: 'text/plain;charset=utf-8' })
    // Deduct 2.1 KB to match dashboard upload behaviour (overhead / header size)
    const rawKb = blob.size / 1024
    const adjustedKb = Math.max(0, rawKb - 2.1)
    const byteSize = `${adjustedKb.toFixed(1)} KB`

    const workerIdToUse = effectiveUserId
    const workerNameToUse = workerDisplayName || workerIdToUse

    const formData = new FormData()
    formData.append('file', blob, fileName)
    formData.append('workerId', workerIdToUse)
    formData.append('workerName', workerNameToUse)
    formData.append('fileName', fileName)
    formData.append('byteSize', byteSize)
    if (selectedAssignmentId) {
      formData.append('assignmentId', selectedAssignmentId)
    }
    if (role === 'admin') {
      formData.append('isAdmin', 'true')
    }

    setSubmitting(true)
    setStatusMessage(null)
    try {
      const res = await fetch('/api/send-file', { method: 'POST', body: formData })
      const data = await res.json()
      if (!res.ok || data.error) {
        setStatusMessage({ type: 'error', text: data.error || 'Failed to submit transcript.' })
      } else {
        const shouldClear = clearAfterSubmit
        setShowSubmitModal(false)
        setSubmitFileName('')
        setSelectedAssignmentId('')
        setSubmitAutoSelectReason('none')
        setClearAfterSubmit(false)

        if (shouldClear) {
          if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
          if (editorRef.current) {
            editorRef.current.innerHTML = ''
          }
          setWordCount(0)
          setCharCount(0)
          setDoubleSpaceCount(0)
          setValidationIssues([])
          setHasRunValidation(false)
          setValidationFormatMismatch(null)
          setSelectedValidationIssueId(null)
          setValidationTimeMs(null)
          autoSaveStatusRef.current = 'idle'
          setAutoSaveStatus('idle')
          try {
            localStorage.removeItem(`transcript_autosave_slot2_${effectiveRole}_${effectiveUserId}`)
            localStorage.removeItem(`transcript_draft_current_${effectiveRole}_${effectiveUserId}`)
            localStorage.removeItem(`transcript_autosave_time_slot2_${effectiveRole}_${effectiveUserId}`)
            localStorage.removeItem(`transcript_draft_time_${effectiveRole}_${effectiveUserId}`)
            localStorage.removeItem(`transcript_autosave_slot5_${effectiveRole}_${effectiveUserId}`)
          } catch {}
          // Clear active cloud slot (and mirrored auto-save slot 2 if currently on slot 1)
          const slotsToClear = activeSlot === 1 ? [1, 2] : [activeSlot]
          await Promise.allSettled(
            slotsToClear.map((slotNum) =>
              fetch('/api/transcripts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  role: effectiveRole,
                  userId: effectiveUserId,
                  content: '',
                  slot: slotNum,
                  clientType: getMyClientType(),
                  actorRole: role,
                  actorUserId: userId,
                }),
              })
            )
          )
          fetchSlotsList(effectiveUserId, effectiveRole)
        }

        const base = data.isRevisionResubmission
          ? `✅ Revision resubmitted successfully as "${fileName}"!`
          : `✅ Transcript submitted successfully as "${fileName}"!`
        const clearedNote = shouldClear ? ' Editor cleared.' : ''
        const warning = data.emailWarning ? ` (Note: ${data.emailWarning})` : ''
        setStatusMessage({ type: 'success', text: base + clearedNote + warning })
      }
    } catch (err: any) {
      setStatusMessage({ type: 'error', text: `Unexpected error: ${err.message}` })
    } finally {
      setSubmitting(false)
    }
  }

  // Copy with rich HTML clipboard support (clean 1-space format for Word and plain text)
  const handleCopy = async () => {
    if (!editorRef.current) return
    const plainText = getCleanPlainText()
    const htmlContent = editorRef.current.innerHTML

    if (!plainText.trim()) return

    // Clean and normalize HTML for clipboard export (Word and rich editors)
    // 1. Remove double-space-flag wrappers if any exist
    // 2. Collapse multiple consecutive empty blocks (<div><br></div><div><br></div> -> <div><br></div>)
    let cleanHtml = htmlContent
      .replace(/<span class="double-space-flag"[^>]*>([\s\S]*?)<\/span>/gi, '$1')
      .replace(/(?:<div[^>]*>\s*<br\s*\/?>\s*<\/div>\s*){2,}/gi, '<div><br></div>')
      .replace(/(?:<p[^>]*>\s*<br\s*\/?>\s*<\/p>\s*){2,}/gi, '<p><br></p>')
      .replace(/(?:<br\s*\/?>\s*){3,}/gi, '<br><br>')

    // Wrap in standard Word-compatible HTML format with margin:0 to prevent Word's default 8-12pt paragraph margins doubling the blank line space
    const formattedHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>p, div { margin: 0; padding: 0; line-height: 1.15; }</style></head><body>${cleanHtml}</body></html>`

    try {
      const blobHtml = new Blob([formattedHtml], { type: 'text/html' })
      const blobText = new Blob([plainText], { type: 'text/plain' })
      const item = new ClipboardItem({
        'text/html': blobHtml,
        'text/plain': blobText,
      })
      await navigator.clipboard.write([item])
    } catch {
      await navigator.clipboard.writeText(plainText)
    }

    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // Clean paste interceptor (strips Word margin bloat and normalizes paragraph breaks to 1 standalone space)
  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    if (text) {
      const normalized = text
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
      document.execCommand('insertText', false, normalized)
      handleEditorInput()
    }
  }

  const getFontFamilyStyle = useCallback(() => {
    switch (font) {
      case 'Calibri':
        return 'Calibri, "Segoe UI", sans-serif'
      case 'Times New Roman':
        return '"Times New Roman", Times, Georgia, serif'
      case 'Bahnschrift':
        return 'Bahnschrift, "Segoe UI", sans-serif'
      case 'Cambria':
        return 'Cambria, Georgia, serif'
      default:
        return 'Calibri, "Segoe UI", sans-serif'
    }
  }, [font])

  const exactLineHeight = useMemo(() => Math.round(fontSize * 1.6), [fontSize])

  // Selected worker details for Admin
  const selectedWorkerObj = allWorkers.find((w) => w.id === selectedWorkerId)

  return (
    <div className="flex flex-col h-full min-h-0 space-y-2.5 relative overflow-hidden">
      {/* Hidden Audio Element for Background Playback */}
      <audio
        ref={audioRef}
        src={audioSrc || undefined}
        onTimeUpdate={() => {
          if (!audioRef.current) return
          // Always keep the ref up-to-date (zero cost, used by hotkey callbacks)
          audioCurrentTimeRef.current = audioRef.current.currentTime
          // Throttle React state updates & storage persistence to 4Hz (250ms)
          if (!audioDisplayThrottleRef.current) {
            audioDisplayThrottleRef.current = setTimeout(() => {
              audioDisplayThrottleRef.current = null
              setAudioCurrentTime(audioCurrentTimeRef.current)
              if (userId) {
                saveAudioPosition(userId, audioCurrentTimeRef.current)
              }
            }, 250)
          }
        }}
        onLoadedMetadata={() => {
          if (audioRef.current) {
            setAudioDuration(audioRef.current.duration)
            if (pendingSeekTimeRef.current !== null && pendingSeekTimeRef.current > 0) {
              const target = Math.min(pendingSeekTimeRef.current, audioRef.current.duration || pendingSeekTimeRef.current)
              audioRef.current.currentTime = target
              audioCurrentTimeRef.current = target
              setAudioCurrentTime(target)
              pendingSeekTimeRef.current = null
            }
          }
        }}
        onEnded={() => {
          isPlayingRef.current = false
          setIsPlaying(false)
        }}
      />

      <input
        ref={audioInputRef}
        type="file"
        accept="audio/*,video/*"
        onChange={handleAudioFileSelect}
        className="hidden"
      />


      {/* ── FOCUS / DISTRACTION-FREE HEADER BAR (When tools are hidden) ── */}

      {hideTools ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-slate-900 text-white rounded-2xl shadow-md border border-slate-800 flex-shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {/* Show Tools Toggle */}
            <button
              type="button"
              onClick={() => setHideTools(false)}
              className="flex items-center gap-1.5 h-8 px-3 text-xs font-bold bg-purple-600 hover:bg-purple-500 text-white rounded-xl transition-all shadow-xs cursor-pointer"
              title="Show all formatting tools, font controls, and find & replace"
            >
              <Eye className="w-3.5 h-3.5 text-purple-200" />
              <span>Show Tools</span>
            </button>

            <div className="h-4 w-px bg-slate-700 hidden sm:block" />

            {/* Quick Audio Controls in Focus Bar */}
            {audioSrc && (
              <div className="flex items-center gap-1.5 bg-slate-800/90 border border-slate-700 h-8 px-2.5 rounded-xl text-xs">
                <button
                  type="button"
                  onClick={playAudio}
                  className={`p-1 rounded-lg transition-colors ${
                    isPlaying ? 'text-emerald-400 bg-emerald-950/60 font-bold' : 'text-emerald-300 hover:text-white'
                  }`}
                  title={`Play Audio (${hotkeys.play})`}
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={pauseAudio}
                  className={`p-1 rounded-lg transition-colors ${
                    !isPlaying ? 'text-amber-400 bg-amber-950/60 font-bold' : 'text-amber-300 hover:text-white'
                  }`}
                  title={`Pause Audio (${hotkeys.pause})`}
                >
                  <Pause className="w-3.5 h-3.5 fill-current" />
                </button>
                <button
                  type="button"
                  onClick={() => rewindAudio()}
                  className="p-1 text-zinc-300 hover:text-white rounded-lg"
                  title={`Rewind ${hotkeys.rewindSeconds}s (${hotkeys.rewind})`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <span className="text-[10px] text-zinc-300 font-mono">
                  {formatTime(audioCurrentTime)}
                </span>
                <button
                  type="button"
                  onClick={() => copyOrInsertTimestamp(true)}
                  className="text-[10px] bg-purple-900/60 hover:bg-purple-800 text-purple-200 px-1.5 py-0.5 rounded-md font-mono"
                  title={`Insert Timestamp (${hotkeys.copyTimestamp})`}
                >
                  +Time
                </button>
                <button
                  type="button"
                  onClick={handleClearAudio}
                  className="p-1 text-zinc-400 hover:text-rose-300 transition-colors rounded-lg"
                  title="Remove audio file"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Quick Slot Selector */}
            <div className="flex items-center gap-1.5 bg-slate-800/90 border border-slate-700 h-8 px-2.5 rounded-xl text-xs">
              <Layers className="w-3.5 h-3.5 text-purple-400 shrink-0" />
              <span className="text-zinc-400 font-medium">Slot:</span>
              <select
                value={activeSlot}
                onChange={(e) => {
                  const newSlot = parseInt(e.target.value, 10)
                  setActiveSlot(newSlot)
                  onSlotChange?.(newSlot)
                }}
                className="bg-transparent font-bold text-purple-200 outline-none cursor-pointer text-xs"
              >
                {[1, 2].map((s) => {
                  const meta = slotsMeta.find((item) => item.slot === s)
                  const hasData = meta?.hasContent || (s === activeSlot && wordCount > 0)
                  return (
                    <option key={s} value={s} className="bg-slate-900 text-white">
                      {s === 2 ? 'Auto-Save' : 'Save Slot'} {hasData ? '●' : '(Empty)'}
                    </option>
                  )
                })}
              </select>
            </div>

            {/* Admin Worker Monitor & Switcher (if admin) */}
            {role === 'admin' && (
              <div className="flex items-center gap-1.5 bg-slate-800/90 border border-indigo-500/40 h-8 px-2.5 rounded-xl text-xs">
                <Users className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                <span className="text-zinc-400 text-[11px] font-medium hidden sm:inline">Worker:</span>
                <select
                  value={selectedWorkerId}
                  onChange={(e) => {
                    setSelectedWorkerId(e.target.value)
                    setActiveSlot(1)
                  }}
                  className="bg-transparent font-bold text-white outline-none cursor-pointer text-xs max-w-[140px] truncate"
                >
                  <option value={userId} className="bg-slate-900 text-white">
                    My Admin Transcripts
                  </option>
                  {allWorkers.map((w) => (
                    <option key={w.id} value={w.id} className="bg-slate-900 text-white">
                      {w.full_name || w.id}
                    </option>
                  ))}
                </select>
                {selectedWorkerObj?.last_seen && (() => {
                  const diffMins = (Date.now() - new Date(selectedWorkerObj.last_seen).getTime()) / 60000
                  const isOnline = diffMins < 5
                  return (
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-bold uppercase ${
                        isOnline ? 'bg-emerald-500/20 text-emerald-300' : 'bg-zinc-700 text-zinc-400'
                      }`}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-500'}`} />
                      <span className="hidden md:inline">{isOnline ? 'Online' : 'Offline'}</span>
                    </span>
                  )
                })()}
                {/* Live cursor pill – updates as the worker types */}
                {liveWorkerCursor?.isTyping && (
                  <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-bold bg-violet-600/30 text-violet-300 border border-violet-500/40 animate-pulse">
                    <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-ping" />
                    <span className="hidden md:inline">⌨ {liveWorkerCursor.activeWord || 'typing…'}</span>
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Right Focus Mode Quick Actions */}
          <div className="flex items-center gap-2">
            <span className="text-zinc-300 text-[11px] hidden sm:inline font-mono">
              Words: <strong className="text-white">{wordCount}</strong>
            </span>

            {/* Quick Double-Space Fix in Focus Bar */}
            {doubleSpaceCount > 0 && (
              <button
                type="button"
                onClick={fixAllDoubleSpaces}
                className="flex items-center gap-1 h-8 px-2.5 text-xs font-bold bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 rounded-xl transition-all cursor-pointer"
                title="Click to fix all double spaces into single spaces"
              >
                <span className="underline decoration-wavy decoration-red-400 font-mono">␣␣</span>
                <span>{doubleSpaceCount} Fix</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => openFindBar('find')}
              className="flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-zinc-300 hover:text-white border border-slate-700 transition-all cursor-pointer"
              title="Find in text (Ctrl+F)"
            >
              <Search className="w-3.5 h-3.5 text-purple-300" />
              <span className="hidden sm:inline">Find</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (showValidationDrawer) {
                  setShowValidationDrawer(false)
                } else {
                  runEditorValidation({ openDrawer: true })
                }
              }}
              disabled={isValidating}
              className={`flex items-center gap-1.5 h-8 px-2.5 text-xs font-bold rounded-xl border transition-all cursor-pointer ${
                showValidationDrawer
                  ? 'bg-purple-600 text-white border-purple-400'
                  : hasRunValidation && activeValidationIssues.length > 0
                  ? 'bg-amber-500/20 text-amber-200 border-amber-400/50 hover:bg-amber-500/30'
                  : hasRunValidation && activeValidationIssues.length === 0
                  ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50 hover:bg-emerald-500/30'
                  : 'bg-slate-800 hover:bg-slate-700 text-purple-200 border-purple-500/40'
              }`}
              title="Check transcript formatting & style rules automatically"
            >
              {isValidating ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">Transcript Validator</span>
              {hasRunValidation && !isValidating && (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
                    activeValidationIssues.length > 0
                      ? 'bg-amber-400 text-slate-900'
                      : 'bg-emerald-400 text-slate-900'
                  }`}
                >
                  {activeValidationIssues.length > 0 ? activeValidationIssues.length : '✓'}
                </span>
              )}
            </button>

            {/* Admin Live Edit in Focus Bar */}
            {role === 'admin' && selectedWorkerId !== userId && (
              <button
                type="button"
                onClick={toggleAdminLiveEdit}
                className={`flex items-center gap-1.5 h-8 px-2.5 text-xs font-bold rounded-xl transition-all cursor-pointer shadow-xs ${
                  isAdminLiveEditing
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-white shadow-emerald-500/30 ring-2 ring-emerald-300 animate-pulse'
                    : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-500/20'
                }`}
                title={isAdminLiveEditing ? 'Exit Live Edit Mode' : 'Enable Real-Time Edit'}
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span className="hidden md:inline">{isAdminLiveEditing ? 'Live Editing' : 'Live Edit'}</span>
              </button>
            )}

            {/* Worker Ask Admin Help in Focus Bar */}
            {role === 'worker' && (
              <button
                type="button"
                onClick={() => setShowHelpModal(true)}
                className={`flex items-center gap-1 h-8 px-2.5 text-xs font-bold rounded-xl transition-all shadow-xs cursor-pointer ${
                  helpRequested
                    ? 'bg-rose-500/30 hover:bg-rose-500/40 text-rose-200 border border-rose-400 animate-pulse'
                    : 'bg-slate-800 hover:bg-slate-700 text-amber-300 border border-amber-500/30'
                }`}
                title="Request real-time help from an admin"
              >
                <LifeBuoy className="w-3.5 h-3.5 text-rose-400" />
                <span className="hidden sm:inline">{helpRequested ? 'Help Active' : 'Ask Admin'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleCopy}
              disabled={wordCount === 0}
              className="hidden sm:flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-zinc-300 hover:text-white border border-slate-700 disabled:opacity-40 transition-all cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-green-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>

            <button
              type="button"
              onClick={handleManualSave}
              disabled={saving || wordCount === 0}
              className="flex items-center gap-1.5 h-8 px-3.5 text-xs font-bold rounded-xl bg-purple-600 hover:bg-purple-500 text-white shadow-sm shadow-purple-500/30 disabled:opacity-50 transition-all cursor-pointer"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>{activeSlot === 2 ? 'Save Auto-Save' : 'Save Slot'}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col rounded-2xl border border-slate-200/90 bg-white shadow-xs overflow-hidden divide-y divide-slate-100 flex-shrink-0">
          {/* ── ROW 1: ADMIN WORKER LIVE MONITOR (Admin only) ── */}
          {role === 'admin' && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white">
                <div className="flex items-center gap-2.5 flex-wrap">
                  <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-purple-500/20 border border-purple-400/40 text-purple-300">
                    <Users className="h-3.5 w-3.5" />
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold uppercase tracking-wider text-purple-300">
                      Live Monitor:
                    </span>
                    <strong className="text-xs text-white font-bold">
                      {selectedWorkerObj?.full_name || selectedWorkerId}
                    </strong>
                    {selectedWorkerObj?.last_seen && (() => {
                      const diffMins = (Date.now() - new Date(selectedWorkerObj.last_seen).getTime()) / 60000
                      const isOnline = diffMins < 5
                      return (
                        <span
                          className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-bold uppercase ${
                            isOnline
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : 'bg-zinc-700/50 text-zinc-400 border border-zinc-600/30'
                          }`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${isOnline ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-500'}`} />
                          {isOnline ? 'Online' : 'Offline'}
                        </span>
                      )
                    })()}
                    {/* Live cursor pill — shows the word the worker is currently on */}
                    {liveWorkerCursor?.isTyping && (
                      <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-bold bg-violet-600/30 text-violet-300 border border-violet-500/40 animate-pulse">
                        <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-ping" />
                        ⌨ {liveWorkerCursor.activeWord || 'typing…'}
                      </span>
                    )}
                  </div>

                  {/* Active Help Requests across workers badge */}
                  {Object.keys(activeHelpRequests).length > 0 && (
                    <div className="flex items-center gap-1.5 ml-1">
                      {Object.entries(activeHelpRequests).map(([wId, req]) => (
                        <button
                          key={wId}
                          type="button"
                          onClick={() => {
                            setSelectedWorkerId(wId)
                            setActiveSlot(req.slot || 1)
                          }}
                          className={`flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold transition-all animate-pulse cursor-pointer border ${
                            selectedWorkerId === wId
                              ? 'bg-rose-500 text-white border-rose-400 shadow-rose-500/30'
                              : 'bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border-rose-500/40'
                          }`}
                          title={`Worker ${req.workerName} requested help: "${req.message || 'Needs help'}" at [${req.timestamp || 'current audio'}]. Click to inspect!`}
                        >
                          <LifeBuoy className="w-3 h-3 text-rose-400 shrink-0" />
                          <span>{req.workerName || 'Worker'} Needs Help</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Right Admin Controls: Worker Selector & Live Edit Button */}
                <div className="flex items-center gap-2">
                  {selectedWorkerId !== userId && (
                    <button
                      type="button"
                      onClick={toggleAdminLiveEdit}
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer shadow-xs ${
                        isAdminLiveEditing
                          ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-500/30 ring-2 ring-emerald-400 animate-pulse'
                          : 'bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white shadow-purple-500/20'
                      }`}
                      title={isAdminLiveEditing ? 'Click to stop live editing' : 'Click to enable real-time editing on this worker’s transcript'}
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{isAdminLiveEditing ? 'Live Editing Active (Exit)' : '⚡ Enable Real-Time Edit'}</span>
                    </button>
                  )}

                  <span className="text-xs text-zinc-300 font-medium hidden sm:inline">Inspect:</span>
                  <select
                    value={selectedWorkerId}
                    onChange={(e) => {
                      if (isAdminLiveEditing) {
                        setIsAdminLiveEditing(false)
                        isAdminLiveEditingRef.current = false
                      }
                      setSelectedWorkerId(e.target.value)
                      setActiveSlot(1)
                    }}
                    className="rounded-xl border border-indigo-400/40 bg-slate-800 px-3 py-1 text-xs font-semibold text-white outline-none focus:ring-2 focus:ring-purple-400 cursor-pointer max-w-[170px] truncate"
                  >
                    <option value={userId}>My Admin Transcripts</option>
                    {allWorkers.map((w) => {
                      const hasHelp = !!activeHelpRequests[w.id]
                      return (
                        <option key={w.id} value={w.id}>
                          {hasHelp ? '🆘 ' : ''}{w.full_name || w.id} {w.department ? `(${w.department})` : ''} {hasHelp ? '[HELP]' : ''}
                        </option>
                      )
                    })}
                  </select>
                </div>
              </div>

              {/* Worker Help Request Details Banner (shown when inspecting worker who asked for help) */}
              {selectedWorkerId !== userId && (helpRequested || !!activeHelpRequests[selectedWorkerId]) && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-1.5 bg-rose-950/90 border-t border-rose-500/40 text-rose-200 text-xs">
                  <div className="flex items-center gap-2">
                    <LifeBuoy className="w-3.5 h-3.5 text-rose-400 shrink-0 animate-spin" />
                    <span>
                      <strong className="text-white">Help Requested</strong>
                      {(helpRequestData?.timestamp || activeHelpRequests[selectedWorkerId]?.timestamp)
                        ? ` at timestamp [${helpRequestData?.timestamp || activeHelpRequests[selectedWorkerId]?.timestamp}]`
                        : ''}
                      {(helpRequestData?.message || activeHelpRequests[selectedWorkerId]?.message)
                        ? `: "${helpRequestData?.message || activeHelpRequests[selectedWorkerId]?.message}"`
                        : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {!isAdminLiveEditing && (
                      <button
                        type="button"
                        onClick={toggleAdminLiveEdit}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition-all shadow-xs cursor-pointer flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Start Live Edit</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleResolveHelpRequest(selectedWorkerId)}
                      className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-bold transition-all shadow-xs cursor-pointer"
                      title="Mark this help request as resolved"
                    >
                      Mark Resolved ✓
                    </button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ── ROW 2: INTEGRATED EXPRESS SCRIBE AUDIO PLAYER BAR ── */}
          {showAudioPlayer && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2 bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 text-white">
              {/* Left Playback Controls */}
              <div className="flex items-center gap-1.5 flex-wrap">
                {/* Audio File Loader Button */}
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="flex items-center gap-1.5 h-8 px-3 text-xs font-bold bg-purple-600 hover:bg-purple-500 text-white rounded-xl shadow-xs transition-all cursor-pointer"
                  title="Open local audio/video file for transcription (MP3, WAV, M4A, AAC, MP4)"
                >
                  <Music className="w-3.5 h-3.5 text-purple-200" />
                  <span className="max-w-[130px] truncate">
                    {audioFileName ? audioFileName : 'Load Audio File'}
                  </span>
                </button>

                {audioSrc && (
                  <>
                    {/* Play Button */}
                    <button
                      type="button"
                      onClick={playAudio}
                      className={`flex items-center justify-center h-8 px-3 gap-1.5 rounded-xl text-white shadow-xs transition-all cursor-pointer ${
                        isPlaying
                          ? 'bg-emerald-600 ring-2 ring-emerald-400 font-bold shadow-emerald-500/20'
                          : 'bg-emerald-700 hover:bg-emerald-600'
                      }`}
                      title={`Play Audio (${hotkeys.play})`}
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      <span className="text-[10px] font-mono font-bold uppercase">{hotkeys.play}</span>
                    </button>

                    {/* Pause Button */}
                    <button
                      type="button"
                      onClick={pauseAudio}
                      className={`flex items-center justify-center h-8 px-3 gap-1.5 rounded-xl text-white shadow-xs transition-all cursor-pointer ${
                        !isPlaying
                          ? 'bg-amber-600 ring-2 ring-amber-400 font-bold shadow-amber-500/20'
                          : 'bg-amber-700 hover:bg-amber-600'
                      }`}
                      title={`Pause Audio (${hotkeys.pause})`}
                    >
                      <Pause className="w-3.5 h-3.5 fill-current" />
                      <span className="text-[10px] font-mono font-bold uppercase">{hotkeys.pause}</span>
                    </button>

                    {/* Stop Button */}
                    <button
                      type="button"
                      onClick={stopAudio}
                      className="flex items-center justify-center h-8 w-8 text-zinc-300 hover:text-white bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl transition-all cursor-pointer"
                      title="Stop Audio"
                    >
                      <div className="w-3 h-3 bg-current rounded-xs" />
                    </button>

                    {/* Rewind */}
                    <button
                      type="button"
                      onClick={() => rewindAudio()}
                      className="flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-zinc-200 border border-slate-700 transition-all cursor-pointer"
                      title={`Rewind ${hotkeys.rewindSeconds}s (${hotkeys.rewind})`}
                    >
                      <RotateCcw className="w-3.5 h-3.5 text-purple-400" />
                      <span>{hotkeys.rewindSeconds}s</span>
                    </button>

                    {/* Fast Speed Toggle */}
                    <button
                      type="button"
                      onClick={toggleFastSpeed}
                      className={`flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl border transition-all cursor-pointer ${
                        playbackSpeed > 1.0
                          ? 'bg-purple-600 text-white border-purple-400 shadow-xs'
                          : 'bg-slate-800 text-zinc-200 border-slate-700 hover:bg-slate-700'
                      }`}
                      title={`Fast Forward Speed ${hotkeys.fastSpeed}x (${hotkeys.fastForward})`}
                    >
                      <FastForward className="w-3.5 h-3.5 text-purple-300" />
                      <span>{playbackSpeed}x</span>
                    </button>

                    {/* Clear / Eject Audio */}
                    <button
                      type="button"
                      onClick={handleClearAudio}
                      className="flex items-center justify-center h-8 w-8 rounded-xl bg-slate-800 hover:bg-rose-950/50 text-zinc-400 hover:text-rose-300 border border-slate-700 hover:border-rose-800/60 transition-all cursor-pointer"
                      title="Remove / Eject audio file from editor"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>

              {/* Center Timeline Scrubber */}
              {audioSrc ? (
                <div className="flex items-center gap-2 flex-1 min-w-[200px] max-w-md mx-2">
                  <span className="text-[11px] font-mono text-purple-300 font-bold shrink-0">
                    {formatTime(audioCurrentTime)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={audioDuration || 100}
                    value={audioCurrentTime}
                    onChange={(e) => {
                      const val = parseFloat(e.target.value)
                      if (audioRef.current) {
                        audioRef.current.currentTime = val
                        audioCurrentTimeRef.current = val
                        setAudioCurrentTime(val)
                        if (userId) {
                          saveAudioPosition(userId, val)
                        }
                      }
                    }}
                    className="w-full h-1.5 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-purple-500"
                  />
                  <span className="text-[11px] font-mono text-zinc-400 shrink-0">
                    {formatTime(audioDuration)}
                  </span>
                </div>
              ) : (
                <div className="text-[11px] text-zinc-400 italic hidden md:block">
                  Load an audio file to transcribe with Express Scribe hotkeys ({hotkeys.play}=Play, {hotkeys.pause}=Pause, {hotkeys.rewind}=Rewind, {hotkeys.copyTimestamp}=Timestamp)
                </div>
              )}

              {/* Right Tools & Config Buttons */}
              <div className="flex items-center gap-1.5">
                {audioSrc && (
                  <button
                    type="button"
                    onClick={() => copyOrInsertTimestamp(true)}
                    className="flex items-center gap-1 h-8 px-2.5 text-xs font-bold rounded-xl bg-purple-600/80 hover:bg-purple-600 text-white border border-purple-400/40 transition-all cursor-pointer shadow-xs"
                    title={`Insert current audio timestamp at cursor in transcript (${hotkeys.copyTimestamp})`}
                  >
                    <Clock className="w-3.5 h-3.5 text-purple-200" />
                    <span>+Time ({hotkeys.copyTimestamp})</span>
                  </button>
                )}

                {/* Hotkeys Configuration Button */}
                <button
                  type="button"
                  onClick={() => setShowHotkeysModal(true)}
                  className="flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-zinc-300 hover:text-white border border-slate-700 transition-all cursor-pointer"
                  title="Configure Audio Player Hotkeys and Rewind Seconds"
                >
                  <Settings className="w-3.5 h-3.5 text-purple-400" />
                  <span className="hidden sm:inline">Hotkeys</span>
                </button>

                {/* Text Expander / Shortcuts Manager Button */}
                <button
                  type="button"
                  onClick={() => setShowShortcutsModal(true)}
                  className="flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl bg-slate-800 hover:bg-slate-700 text-zinc-300 hover:text-white border border-slate-700 transition-all cursor-pointer"
                  title="Configure Auto-Replace text shortcuts (e.g. s1: -> Speaker 1:)"
                >
                  <Zap className="w-3.5 h-3.5 text-amber-400" />
                  <span className="hidden sm:inline">Shortcuts</span>
                </button>
              </div>
            </div>
          )}

          {/* ── ROW 3: SYNCHRONIZED FORMATTING, PROOFING & ACTIONS RIBBON ── */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-2 bg-slate-50/70">
            {/* Left Controls & Formatting Groups */}
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Group 1: Draft Slot Selector */}
              <div className="flex items-center gap-1.5 bg-white border border-purple-200/90 h-8 px-2.5 rounded-xl shadow-xs">
                <Layers className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                <span className="text-xs font-bold text-zinc-700 whitespace-nowrap">Slot:</span>
                <select
                  value={activeSlot}
                  onChange={(e) => {
                    const nextSlot = parseInt(e.target.value, 10)
                    if (nextSlot !== activeSlot) {
                      if (
                        autoSaveStatus === 'unsaved' &&
                        !window.confirm(
                          'You have unsaved changes. Auto-Save will back them up shortly, but switching now may lose the last few seconds of typing.\n\nSwitch slot anyway?'
                        )
                      ) {
                        e.target.value = String(activeSlot) // revert dropdown
                        return
                      }
                      // Cancel any pending auto-save timer before switching
                      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current)
                      setActiveSlot(nextSlot)
                      onSlotChange?.(nextSlot)
                    }
                  }}
                  className="text-xs font-bold text-purple-950 bg-transparent outline-none cursor-pointer pr-1"
                >
                  {[1, 2].map((slotNum) => {
                    const meta = slotsMeta.find((s) => s.slot === slotNum)
                    const hasData = meta?.hasContent || (slotNum === activeSlot && wordCount > 0)
                    const words = slotNum === activeSlot ? wordCount : meta?.wordCount || 0
                    return (
                      <option key={slotNum} value={slotNum} className="text-zinc-900">
                        {slotNum === 2
                          ? `Auto-Save ${hasData ? `(${words}w)` : '(Empty)'}`
                          : `Save Slot ${hasData ? `(${words}w)` : '(Empty)'}`}
                      </option>
                    )
                  })}
                </select>
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    slotsMeta.find((s) => s.slot === activeSlot)?.hasContent || wordCount > 0
                      ? 'bg-emerald-500 ring-2 ring-emerald-100'
                      : 'bg-zinc-300'
                  }`}
                />
              </div>

              <div className="h-4 w-px bg-slate-200 hidden sm:block" />

              {/* Group 2: Undo / Redo */}
              <div className="flex items-center h-8 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
                <button
                  type="button"
                  onClick={applyUndo}
                  className="h-full px-2 text-zinc-700 hover:bg-purple-50 hover:text-purple-700 transition-colors cursor-pointer"
                  title="Undo (Ctrl+Z)"
                >
                  <Undo className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={applyRedo}
                  className="h-full px-2 text-zinc-700 hover:bg-purple-50 hover:text-purple-700 transition-colors border-l border-slate-200 cursor-pointer"
                  title="Redo (Ctrl+Y)"
                >
                  <Redo className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="h-4 w-px bg-slate-200 hidden sm:block" />

              {/* Group 3: Font Family */}
              <div className="flex items-center gap-1 bg-white border border-slate-200 h-8 px-2.5 rounded-xl shadow-xs">
                <Type className="w-3.5 h-3.5 text-zinc-500" />
                <select
                  value={font}
                  onChange={(e) => setFont(e.target.value)}
                  className="text-xs font-semibold text-zinc-800 bg-transparent outline-none cursor-pointer"
                >
                  <option value="Calibri">Calibri</option>
                  <option value="Times New Roman">Times New Roman</option>
                  <option value="Bahnschrift">Bahnschrift</option>
                  <option value="Cambria">Cambria</option>
                </select>
              </div>

              {/* Font Size */}
              <div className="flex items-center gap-1 bg-white border border-slate-200 h-8 px-2 rounded-xl shadow-xs">
                <span className="text-xs text-zinc-500 font-medium">Size</span>
                <input
                  type="number"
                  min={10}
                  max={36}
                  value={fontSize}
                  onChange={(e) => setFontSize(Math.max(10, Math.min(36, parseInt(e.target.value) || 14)))}
                  className="w-8 text-xs font-bold text-zinc-800 text-center bg-transparent outline-none"
                />
              </div>

              {/* Font Color */}
              <div
                className="flex items-center justify-center bg-white border border-slate-200 h-8 w-8 rounded-xl shadow-xs"
                title="Change font color of selected text"
              >
                <input
                  type="color"
                  value={color}
                  onChange={(e) => applyColor(e.target.value)}
                  className="w-4 h-4 rounded cursor-pointer border-0 bg-transparent p-0"
                  title="Apply Color to Selected Text"
                />
              </div>

              {/* Text Highlighter Marker Tool */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowHighlightPalette(!showHighlightPalette)}
                  className={`flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white transition-all shadow-xs cursor-pointer ${
                    showHighlightPalette ? 'bg-amber-100 border-amber-300 text-amber-900 font-bold' : 'text-zinc-700 hover:bg-amber-50'
                  }`}
                  title="Highlight selected text"
                >
                  <Highlighter className="w-3.5 h-3.5 text-amber-600" />
                  <span className="hidden md:inline">Highlight</span>
                </button>

                {showHighlightPalette && (
                  <div className="absolute top-full left-0 mt-1 z-30 flex items-center gap-1.5 p-2 bg-white border border-slate-200 rounded-xl shadow-lg animate-fade-in">
                    <button
                      type="button"
                      onClick={() => applyHighlight('#fef08a')}
                      className="w-5 h-5 rounded-full bg-yellow-200 hover:scale-110 border border-yellow-400 shadow-xs transition-transform cursor-pointer"
                      title="Yellow Highlight"
                    />
                    <button
                      type="button"
                      onClick={() => applyHighlight('#bbf7d0')}
                      className="w-5 h-5 rounded-full bg-green-200 hover:scale-110 border border-green-400 shadow-xs transition-transform cursor-pointer"
                      title="Green Highlight"
                    />
                    <button
                      type="button"
                      onClick={() => applyHighlight('#a5f3fc')}
                      className="w-5 h-5 rounded-full bg-cyan-200 hover:scale-110 border border-cyan-400 shadow-xs transition-transform cursor-pointer"
                      title="Cyan Highlight"
                    />
                    <button
                      type="button"
                      onClick={() => applyHighlight('#fbcfe8')}
                      className="w-5 h-5 rounded-full bg-pink-200 hover:scale-110 border border-pink-400 shadow-xs transition-transform cursor-pointer"
                      title="Pink Highlight"
                    />
                    <button
                      type="button"
                      onClick={() => applyHighlight('#fed7aa')}
                      className="w-5 h-5 rounded-full bg-orange-200 hover:scale-110 border border-orange-400 shadow-xs transition-transform cursor-pointer"
                      title="Orange Highlight"
                    />
                    <button
                      type="button"
                      onClick={() => applyHighlight('transparent')}
                      className="text-[10px] text-zinc-500 hover:text-red-600 px-1.5 py-0.5 border border-zinc-200 rounded-md ml-1"
                      title="Clear Highlight"
                    >
                      Clear
                    </button>
                  </div>
                )}
              </div>

              <div className="h-4 w-px bg-slate-200 hidden sm:block" />

              {/* Group 4: Rich Text Formatting (Bold, Italic, Underline, Clear) */}
              <div className="flex items-center h-8 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    applyBold()
                  }}
                  className={`h-full px-2.5 text-xs font-bold transition-colors cursor-pointer ${
                    isSelectionBold ? 'bg-purple-600 text-white' : 'text-zinc-700 hover:bg-purple-50'
                  }`}
                  title="Bold Highlighted Text (Ctrl+B)"
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    applyItalic()
                  }}
                  className={`h-full px-2.5 text-xs italic transition-colors border-l border-slate-200 cursor-pointer ${
                    isSelectionItalic ? 'bg-purple-600 text-white' : 'text-zinc-700 hover:bg-purple-50'
                  }`}
                  title="Italicize Highlighted Text (Ctrl+I)"
                >
                  <Italic className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    applyUnderline()
                  }}
                  className={`h-full px-2.5 text-xs transition-colors border-l border-slate-200 cursor-pointer ${
                    isSelectionUnderline ? 'bg-purple-600 text-white' : 'text-zinc-700 hover:bg-purple-50'
                  }`}
                  title="Underline Highlighted Text (Ctrl+U)"
                >
                  <Underline className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    toggleCase()
                  }}
                  className="h-full px-2 text-xs font-extrabold tracking-tight text-zinc-700 hover:bg-purple-50 hover:text-purple-700 transition-colors border-l border-slate-200 cursor-pointer flex items-center justify-center font-sans"
                  title="Change Case (Shift+F3) - Cycle UPPERCASE, lowercase, Capitalize Each Word"
                >
                  Aa
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault()
                    clearFormatting()
                  }}
                  className="h-full px-2.5 text-xs text-zinc-600 hover:text-red-600 hover:bg-red-50 transition-colors border-l border-slate-200 cursor-pointer"
                  title="Clear formatting on selection"
                >
                  <RemoveFormatting className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="h-4 w-px bg-slate-200 hidden sm:block" />

              {/* Group 5: Proofreading (Find & Double Space Fixer) */}
              <button
                type="button"
                onClick={() => {
                  if (showFindBar) {
                    setShowFindBar(false)
                    editorRef.current?.focus()
                  } else {
                    openFindBar('find')
                  }
                }}
                className={`flex items-center gap-1.5 h-8 px-2.5 text-xs font-bold rounded-xl transition-all shadow-xs cursor-pointer ${
                  showFindBar
                    ? 'bg-purple-600 text-white shadow-xs'
                    : 'bg-white border border-slate-200 text-zinc-700 hover:bg-purple-50 hover:text-purple-700'
                }`}
                title="Find & Replace text in transcript (Ctrl+F)"
              >
                <Search className="w-3.5 h-3.5" />
                <span>Find</span>
                <span className="text-[10px] opacity-70 hidden xl:inline font-mono">Ctrl+F</span>
              </button>

              {/* Double Space Detector, Highlight & Fixer */}
              {doubleSpaceCount > 0 ? (
                <div className="flex items-center gap-1 bg-amber-50 border border-amber-300 h-8 px-2 rounded-xl shadow-xs animate-fade-in">
                  <button
                    type="button"
                    onClick={highlightDoubleSpaces}
                    className="flex items-center gap-1 text-xs font-bold text-amber-900 hover:text-red-700 transition-colors cursor-pointer"
                    title="Highlight all double spaces in editor with red underline"
                  >
                    <span className="font-mono text-red-600 font-extrabold underline decoration-wavy decoration-red-500">␣␣</span>
                    <span>{doubleSpaceCount} Spaces</span>
                  </button>
                  <button
                    type="button"
                    onClick={fixAllDoubleSpaces}
                    className="h-6 px-2 text-[11px] font-bold bg-amber-600 hover:bg-amber-500 text-white rounded-lg transition-all shadow-xs cursor-pointer"
                    title="Click to fix all double spaces into single spaces automatically"
                  >
                    Fix All
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={highlightDoubleSpaces}
                  className="hidden xl:flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl bg-white border border-slate-200 text-zinc-600 hover:bg-purple-50 hover:text-purple-700 transition-all shadow-xs cursor-pointer"
                  title="Check and highlight double spaces in transcript"
                >
                  <span className="font-mono text-purple-600 font-bold underline decoration-wavy decoration-purple-400">␣␣</span>
                  <span>Check Spaces</span>
                </button>
              )}
            </div>

            {/* Right Actions & Save Group */}
            <div className="flex items-center gap-1.5">
              {/* Focus Mode Button */}
              <button
                type="button"
                onClick={() => setHideTools(true)}
                className="flex items-center gap-1 h-8 px-2.5 text-xs font-bold rounded-xl border border-purple-200/90 bg-purple-50 hover:bg-purple-100 text-purple-800 transition-all shadow-xs cursor-pointer"
                title="Hide all toolbars for a distraction-free maximized typing area"
              >
                <EyeOff className="w-3.5 h-3.5 text-purple-600" />
                <span className="hidden sm:inline">Focus</span>
              </button>

              {/* Shortcuts Legend HUD */}
              <button
                type="button"
                onClick={() => setShowShortcutsHUD(true)}
                className="flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-zinc-700 transition-all shadow-xs cursor-pointer"
                title="Keyboard Shortcuts Cheat Sheet (Shift + ?)"
              >
                <HelpCircle className="w-3.5 h-3.5 text-purple-600" />
                <span className="hidden md:inline">Shortcuts</span>
              </button>

              {/* Copy */}
              <button
                type="button"
                onClick={handleCopy}
                disabled={wordCount === 0}
                className="flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-zinc-700 disabled:opacity-40 transition-all shadow-xs cursor-pointer"
                title="Copy transcript"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-green-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy'}</span>
              </button>

              {/* Built-in Transcript Validator Button */}
              <button
                type="button"
                onClick={() => {
                  if (showValidationDrawer && !isValidating) {
                    setShowValidationDrawer(false)
                  } else {
                    runEditorValidation({ openDrawer: true })
                  }
                }}
                disabled={wordCount === 0 && !showValidationDrawer}
                className={`flex items-center gap-1.5 h-8 px-2.5 text-xs font-bold rounded-xl border transition-all shadow-xs cursor-pointer disabled:opacity-40 ${
                  showValidationDrawer
                    ? 'bg-purple-600 text-white border-purple-600 shadow-purple-500/20'
                    : hasRunValidation && activeValidationIssues.length > 0
                    ? 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                    : hasRunValidation && activeValidationIssues.length === 0
                    ? 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-300'
                    : 'bg-purple-50 hover:bg-purple-100 text-purple-800 border-purple-200'
                }`}
                title="Check transcript against style guides & formatting rules (auto-detects assignment type)"
              >
                {isValidating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ShieldCheck className="w-3.5 h-3.5" />
                )}
                <span>Transcript Validator</span>
                {hasRunValidation && !isValidating && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
                      showValidationDrawer
                        ? 'bg-white/20 text-white'
                        : activeValidationIssues.length > 0
                        ? 'bg-amber-500 text-white'
                        : 'bg-emerald-600 text-white'
                    }`}
                  >
                    {activeValidationIssues.length > 0 ? activeValidationIssues.length : '✓'}
                  </span>
                )}
              </button>

              {/* Submit / Upload */}
              <button
                type="button"
                onClick={() => {
                  setSubmitFileName('')
                  setSelectedAssignmentId('')
                  setSubmitAutoSelectReason('none')
                  setClearAfterSubmit(false)
                  setShowSubmitModal(true)
                  fetchWorkerAssignmentsForSubmit()
                }}
                disabled={wordCount === 0}
                className="flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 disabled:opacity-40 transition-all shadow-xs cursor-pointer"
                title="Submit transcript to admin"
              >
                <Upload className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Submit</span>
              </button>

              {/* Ask Admin Help Button (Worker) */}
              {role === 'worker' && (
                <button
                  type="button"
                  onClick={() => setShowHelpModal(true)}
                  className={`flex items-center gap-1.5 h-8 px-2.5 text-xs font-bold rounded-xl transition-all shadow-xs cursor-pointer ${
                    helpRequested
                      ? 'border border-rose-400 bg-rose-50 text-rose-700 animate-pulse ring-2 ring-rose-200'
                      : 'border border-amber-300 bg-gradient-to-r from-amber-50 to-orange-50 hover:from-amber-100 hover:to-orange-100 text-amber-900'
                  }`}
                  title="Request real-time assistance from an admin for this transcript"
                >
                  <LifeBuoy className="w-3.5 h-3.5 text-rose-500" />
                  <span className="hidden sm:inline">{helpRequested ? 'Help Active' : 'Ask Admin'}</span>
                  <span className="sm:hidden">{helpRequested ? 'Help' : 'Ask'}</span>
                </button>
              )}

              {/* Admin Live Edit Mode Button in Ribbon (When Admin is inspecting worker) */}
              {role === 'admin' && selectedWorkerId !== userId && (
                <button
                  type="button"
                  onClick={toggleAdminLiveEdit}
                  className={`flex items-center gap-1.5 h-8 px-3 text-xs font-bold rounded-xl transition-all shadow-xs cursor-pointer ${
                    isAdminLiveEditing
                      ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-500/30 ring-2 ring-emerald-300 animate-pulse'
                      : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-500/20'
                  }`}
                  title={isAdminLiveEditing ? 'Exit Live Edit Mode' : 'Take control and edit this transcript in real-time'}
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{isAdminLiveEditing ? 'Live Editing Active' : '⚡ Live Edit'}</span>
                  <span className="sm:hidden">{isAdminLiveEditing ? 'Editing' : 'Live'}</span>
                </button>
              )}

              {/* Save */}
              <button
                type="button"
                onClick={handleManualSave}
                disabled={saving || wordCount === 0}
                className="flex items-center gap-1.5 h-8 px-3.5 text-xs font-bold rounded-xl bg-gradient-to-br from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 text-white shadow-md shadow-purple-500/20 disabled:opacity-50 transition-all cursor-pointer"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>{activeSlot === 2 ? 'Save Auto-Save' : 'Save Slot'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── WORD-STYLE COMPACT FIND & REPLACE FLOATING/DOCKED TOOLBAR (Ctrl+F) ── */}
      {showFindBar && (
        <div className="flex flex-col gap-2 p-2.5 bg-white border border-slate-200 rounded-2xl shadow-xs">
          {/* Main Search Row */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Search Input Box */}
            <div className="relative flex-1 min-w-[200px] flex items-center">
              <Search className="w-3.5 h-3.5 absolute left-3 text-purple-500 pointer-events-none" />
              <input
                ref={findInputRef}
                type="text"
                placeholder="Find in transcript…"
                value={findText}
                onChange={(e) => setFindText(e.target.value)}
                onKeyDown={handleFindInputKeyDown}
                className="w-full pl-8 pr-24 py-1.5 text-xs rounded-xl border border-slate-200 bg-slate-50 text-zinc-900 placeholder-zinc-400 outline-none focus:ring-2 focus:ring-purple-400/40 focus:border-purple-300 shadow-xs font-medium"
              />
              {findText && (
                <span className="absolute right-2 text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-purple-100 text-purple-700 select-none pointer-events-none">
                  {findMatchesCount} {findMatchesCount === 1 ? 'match' : 'matches'}
                </span>
              )}
            </div>

            {/* Previous & Next Navigation Buttons */}
            <div className="flex items-center h-8 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
              <button
                type="button"
                onClick={() => findNext(true)}
                disabled={!findText}
                className="h-full px-2 text-zinc-600 hover:bg-purple-50 hover:text-purple-700 disabled:opacity-30 transition-colors cursor-pointer"
                title="Previous Match (Shift + Enter)"
              >
                <ChevronUp className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => findNext(false)}
                disabled={!findText}
                className="h-full px-2 text-zinc-600 hover:bg-purple-50 hover:text-purple-700 disabled:opacity-30 transition-colors border-l border-slate-200 cursor-pointer"
                title="Next Match (Enter)"
              >
                <ChevronDown className="w-4 h-4" />
              </button>
            </div>

            {/* Toggle Replace Expansion */}
            <button
              type="button"
              onClick={() => setShowReplaceInput(!showReplaceInput)}
              className={`flex items-center gap-1 h-8 px-2.5 text-xs font-semibold rounded-xl transition-all cursor-pointer ${
                showReplaceInput
                  ? 'bg-purple-100 text-purple-800 border border-purple-300 shadow-xs'
                  : 'bg-white border border-slate-200 text-zinc-700 hover:bg-purple-50 shadow-xs'
              }`}
              title="Toggle Replace with..."
            >
              <ArrowRightLeft className="w-3.5 h-3.5 text-purple-600" />
              <span>Replace</span>
            </button>

            {/* Close Button */}
            <button
              type="button"
              onClick={() => {
                setShowFindBar(false)
                editorRef.current?.focus()
              }}
              className="flex items-center justify-center h-8 w-8 text-zinc-400 hover:text-zinc-700 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer ml-auto"
              title="Close search (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Optional Replace Row */}
          {showReplaceInput && (
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
              <div className="relative flex-1 min-w-[200px]">
                <Replace className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-purple-400 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Replace with..."
                  value={replaceText}
                  onChange={(e) => setReplaceText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      replaceCurrentMatch()
                    }
                  }}
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 bg-slate-50 text-zinc-900 placeholder-zinc-400 outline-none focus:ring-2 focus:ring-purple-400/40 focus:border-purple-300 shadow-xs font-medium"
                />
              </div>

              <button
                type="button"
                onClick={replaceCurrentMatch}
                disabled={!findText}
                className="h-8 px-3 text-xs font-bold rounded-xl bg-purple-100 hover:bg-purple-200 text-purple-900 transition-all disabled:opacity-40 cursor-pointer shadow-xs"
                title="Replace currently selected match"
              >
                Replace
              </button>

              <button
                type="button"
                onClick={performFindReplaceAll}
                disabled={!findText}
                className="flex items-center gap-1.5 h-8 px-3 text-xs font-bold rounded-xl bg-purple-600 hover:bg-purple-700 text-white transition-all disabled:opacity-40 cursor-pointer shadow-xs"
                title="Replace all matching occurrences in transcript"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Replace All</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Status Messages */}
      {statusMessage && (
        <div
          className={`text-xs px-3 py-1.5 rounded-xl border flex items-center justify-between flex-shrink-0 ${
            statusMessage.type === 'success'
              ? 'bg-green-50 border-green-200 text-green-800'
              : statusMessage.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-blue-50 border-blue-200 text-blue-800'
          }`}
        >
          <span>{statusMessage.text}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-xs opacity-70 hover:opacity-100 font-bold ml-2 cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* ── MAIN WORKSPACE: WYSIWYG EDITOR + DOCKED VALIDATION PANEL ── */}
      <div className="flex-1 min-h-0 flex gap-2.5 overflow-hidden">
      {/* ── HIGH-PERFORMANCE WYSIWYG RICH TEXT EDITOR ── */}
      <div className="relative flex-1 min-w-0 min-h-0 flex flex-col rounded-2xl border border-zinc-200 bg-white shadow-inner focus-within:border-purple-500 focus-within:ring-2 focus-within:ring-purple-500/20 transition-all overflow-visible">
        {loading && (
          <div className="absolute inset-0 bg-white/70 backdrop-blur-xs flex items-center justify-center z-20">
            <Loader2 className="w-6 h-6 animate-spin text-purple-600" />
          </div>
        )}

        {/* ── FLOATING SELECTION MINI-TOOLBAR ── */}
        {floatToolbar && (
          <div
            ref={floatToolbarRef}
            className="absolute z-50 flex items-center gap-0.5 p-1 bg-slate-900 text-white rounded-xl shadow-xl border border-slate-700 animate-fade-in pointer-events-auto select-none"
            style={{
              left: floatToolbar.x,
              top: floatToolbar.y,
              transform: 'translate(-50%, -100%)',
              marginTop: '-6px',
            }}
            onMouseDown={(e) => e.preventDefault()} // keep selection alive on click
          >
            {/* Bold */}
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); applyBold() }}
              className={`flex items-center justify-center h-7 w-7 rounded-lg text-xs font-bold transition-colors cursor-pointer ${isSelectionBold ? 'bg-purple-600 text-white' : 'text-zinc-300 hover:bg-slate-700 hover:text-white'}`}
              title="Bold (Ctrl+B)"
            >
              <Bold className="w-3.5 h-3.5" />
            </button>

            {/* Italic */}
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); applyItalic() }}
              className={`flex items-center justify-center h-7 w-7 rounded-lg text-xs italic transition-colors cursor-pointer ${isSelectionItalic ? 'bg-purple-600 text-white' : 'text-zinc-300 hover:bg-slate-700 hover:text-white'}`}
              title="Italic (Ctrl+I)"
            >
              <Italic className="w-3.5 h-3.5" />
            </button>

            {/* Underline */}
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); applyUnderline() }}
              className={`flex items-center justify-center h-7 w-7 rounded-lg text-xs transition-colors cursor-pointer ${isSelectionUnderline ? 'bg-purple-600 text-white' : 'text-zinc-300 hover:bg-slate-700 hover:text-white'}`}
              title="Underline (Ctrl+U)"
            >
              <Underline className="w-3.5 h-3.5" />
            </button>

            {/* Change Case (Shift+F3) */}
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); toggleCase() }}
              className="flex items-center justify-center h-7 px-1.5 rounded-lg text-xs font-extrabold tracking-tight text-zinc-300 hover:bg-slate-700 hover:text-white transition-colors cursor-pointer font-sans"
              title="Change Case (Shift+F3) - Cycle UPPERCASE, lowercase, Capitalize Each Word"
            >
              Aa
            </button>

            <div className="w-px h-4 bg-slate-600 mx-0.5" />

            {/* Highlight Palette Toggle */}
            <div className="relative">
              <button
                type="button"
                onMouseDown={(e) => { e.preventDefault(); setShowFloatHighlightPalette(v => !v) }}
                className={`flex items-center justify-center h-7 w-7 rounded-lg text-xs transition-colors cursor-pointer ${showFloatHighlightPalette ? 'bg-amber-500 text-white' : 'text-amber-300 hover:bg-slate-700 hover:text-amber-200'}`}
                title="Highlight text"
              >
                <Highlighter className="w-3.5 h-3.5" />
              </button>
              {showFloatHighlightPalette && (
                <div
                  className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 flex items-center gap-1 p-1.5 bg-white border border-slate-200 rounded-xl shadow-xl z-50"
                  onMouseDown={(e) => e.preventDefault()}
                >
                  {[
                    { color: '#fef08a', cls: 'bg-yellow-200 border-yellow-400', label: 'Yellow' },
                    { color: '#bbf7d0', cls: 'bg-green-200 border-green-400', label: 'Green' },
                    { color: '#a5f3fc', cls: 'bg-cyan-200 border-cyan-400', label: 'Cyan' },
                    { color: '#fbcfe8', cls: 'bg-pink-200 border-pink-400', label: 'Pink' },
                    { color: '#fed7aa', cls: 'bg-orange-200 border-orange-400', label: 'Orange' },
                  ].map(({ color: hc, cls, label }) => (
                    <button
                      key={hc}
                      type="button"
                      onMouseDown={(e) => { e.preventDefault(); applyHighlight(hc); setShowFloatHighlightPalette(false) }}
                      className={`w-5 h-5 rounded-full ${cls} border hover:scale-110 shadow-xs transition-transform cursor-pointer`}
                      title={`${label} Highlight`}
                    />
                  ))}
                  <button
                    type="button"
                    onMouseDown={(e) => { e.preventDefault(); applyHighlight('transparent'); setShowFloatHighlightPalette(false) }}
                    className="text-[10px] text-zinc-500 hover:text-red-600 px-1.5 py-0.5 border border-zinc-200 rounded-md cursor-pointer"
                    title="Remove Highlight"
                  >
                    ✕
                  </button>
                </div>
              )}
            </div>

            <div className="w-px h-4 bg-slate-600 mx-0.5" />

            {/* Clear Formatting */}
            <button
              type="button"
              onMouseDown={(e) => { e.preventDefault(); clearFormatting() }}
              className="flex items-center justify-center h-7 w-7 rounded-lg text-xs text-zinc-400 hover:bg-red-900/40 hover:text-red-300 transition-colors cursor-pointer"
              title="Clear formatting"
            >
              <RemoveFormatting className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Worker Active Help Request Banner */}
        {role === 'worker' && helpRequested && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-gradient-to-r from-rose-50 to-amber-50 border-b border-rose-200 text-xs text-rose-900 shrink-0">
            <div className="flex items-center gap-2">
              <LifeBuoy className="w-3.5 h-3.5 text-rose-500 animate-spin" />
              <span>
                <strong>Admin Help Requested</strong>
                {helpRequestData?.timestamp ? ` at audio [${helpRequestData.timestamp}]` : ''}
                {helpRequestData?.message ? `: "${helpRequestData.message}"` : ': Waiting for an admin to join...'}
              </span>
              {adminLivePresence?.isLiveEditing && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold border border-emerald-300 animate-pulse">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  👑 {adminLivePresence.adminName || 'Admin'} is live editing now!
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => handleResolveHelpRequest(userId)}
              className="px-2 py-0.5 text-[11px] font-semibold text-rose-700 bg-white border border-rose-300 rounded-lg hover:bg-rose-50 cursor-pointer shadow-xs"
            >
              Cancel Request
            </button>
          </div>
        )}

        {/* Worker Notification when Admin joins without prior help request */}
        {role === 'worker' && !helpRequested && adminLivePresence?.isLiveEditing && (
          <div className="flex items-center gap-2 px-3 py-1.5 bg-purple-50 border-b border-purple-200 text-xs text-purple-900 shrink-0">
            <span className="w-2 h-2 rounded-full bg-purple-600 animate-ping" />
            <span>👑 <strong>{adminLivePresence.adminName || 'Admin'}</strong> joined and is editing your transcript in real-time.</span>
          </div>
        )}

        {/* Admin Live Editing Header Notification */}
        {role === 'admin' && selectedWorkerId !== userId && isAdminLiveEditing && (
          <div className="flex items-center justify-between px-3 py-1.5 bg-gradient-to-r from-emerald-600 to-teal-700 text-white text-xs font-medium shrink-0 shadow-xs">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-white animate-ping" />
              <span>
                <strong>Live Editing Active</strong>: Changes are broadcasting in real-time to {selectedWorkerObj?.full_name || 'Worker'}’s editor.
              </span>
            </div>
            <button
              type="button"
              onClick={toggleAdminLiveEdit}
              className="px-2.5 py-0.5 text-[11px] font-bold bg-white text-emerald-900 rounded-lg hover:bg-emerald-50 cursor-pointer shadow-xs"
            >
              Exit Live Edit
            </button>
          </div>
        )}

        <div
          ref={editorRef}
          contentEditable={role !== 'admin' || selectedWorkerId === userId || isAdminLiveEditing}
          suppressContentEditableWarning
          onInput={handleEditorInput}
          onPaste={handlePaste}
          onKeyDown={handleKeyDown}
          onKeyUp={syncSelectionState}
          onMouseUp={syncSelectionState}
          onSelect={syncSelectionState}
          onScroll={updateValidationSpotlightRects}
          style={{
            fontFamily: getFontFamilyStyle(),
            fontSize: `${fontSize}px`,
            lineHeight: `${exactLineHeight}px`,
            padding: '16px',
            minHeight: '100%',
            outline: 'none',
            color: '#1e293b',
            boxSizing: 'border-box',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            overflowWrap: 'break-word',
          }}
          className={`transcript-rich-editor w-full flex-1 bg-transparent overflow-y-auto overflow-x-hidden relative z-10 ${
            role === 'admin' && selectedWorkerId !== userId && !isAdminLiveEditing ? 'cursor-default select-text' : ''
          }`}
        />

        {/* ── VALIDATION ISSUE SPOTLIGHT OVERLAY (non-destructive highlight on click) ── */}
        {validationSpotlightRects.length > 0 &&
          validationSpotlightRects.map((rect, idx) => {
            const spotlightStyle =
              validationSpotlightCategory === 'formatting'
                ? 'bg-purple-400/35 ring-2 ring-purple-600'
                : validationSpotlightCategory === 'spelling'
                ? 'bg-blue-400/35 ring-2 ring-blue-600'
                : 'bg-amber-300/45 ring-2 ring-amber-500'
            return (
              <div
                key={`val-spot-${selectedValidationIssueId}-${idx}`}
                className={`pointer-events-none absolute z-20 rounded-[3px] transition-all duration-150 ${spotlightStyle}`}
                style={{
                  top: rect.top - 1,
                  left: rect.left - 2,
                  width: rect.width + 4,
                  height: rect.height + 2,
                  boxShadow: '0 0 0 3px rgba(147, 51, 234, 0.12)',
                }}
              />
            )
          })}

        {/* ── ADMIN LIVE WORD HIGHLIGHT OVERLAY (Visible to worker when Admin is editing) ── */}
        {role === 'worker' && liveAdminCursor && liveAdminCursor.activeWord && (() => {
          if (!editorRef.current) return null
          const rect = getRangeRectAtOffset(editorRef.current, liveAdminCursor.wordRange[0], liveAdminCursor.wordRange[1])
          if (!rect) return null
          return (
            <div
              key={liveAdminCursor.ts}
              className="pointer-events-none absolute z-20"
              style={{
                top: rect.top + 16,
                left: rect.left + 16,
                width: rect.width,
                height: rect.height,
              }}
            >
              <div className="absolute inset-0 rounded-sm ring-2 ring-purple-500 bg-purple-500/20 animate-pulse" />
              <div className="absolute -top-5 left-0 px-1.5 py-0.5 rounded text-[9px] font-bold bg-purple-600 text-white shadow-xs whitespace-nowrap pointer-events-none flex items-center gap-1">
                <span>👑</span>
                <span>{liveAdminCursor.adminName} (Editing)</span>
              </div>
            </div>
          )
        })()}

        {/* ── ADMIN LIVE WORD HIGHLIGHT OVERLAY ── */}
        {/* Silently shows which word the worker is currently at — invisible to the worker */}
        {role === 'admin' && selectedWorkerId !== userId && liveWorkerCursor && liveWorkerCursor.activeWord && (() => {
          if (!editorRef.current) return null
          const rect = getRangeRectAtOffset(editorRef.current, liveWorkerCursor.wordRange[0], liveWorkerCursor.wordRange[1])
          if (!rect) return null
          return (
            <div
              key={liveWorkerCursor.ts}
              className="pointer-events-none absolute z-20"
              style={{
                top: rect.top + 16,  // +16px for padding
                left: rect.left + 16,
                width: rect.width,
                height: rect.height,
              }}
            >
              {/* Pulsing violet underline highlight over the active word */}
              <div
                className={`absolute inset-0 rounded-sm transition-opacity duration-500 ${
                  liveWorkerCursor.isTyping ? 'opacity-100' : 'opacity-0'
                }`}
                style={{
                  background: 'rgba(139, 92, 246, 0.18)',
                  borderBottom: '2px solid rgba(139, 92, 246, 0.8)',
                }}
              />
              {/* Floating label above the word */}
              {liveWorkerCursor.isTyping && rect.width > 0 && (
                <div
                  className="absolute -top-5 left-0 flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[9px] font-bold text-white whitespace-nowrap shadow-lg animate-pulse"
                  style={{ background: 'rgba(109, 40, 217, 0.9)' }}
                >
                  <span className="w-1.5 h-1.5 rounded-full bg-violet-300 animate-ping" />
                  ⌨ {liveWorkerCursor.activeWord}
                </div>
              )}
            </div>
          )
        })()}
      </div>

      {/* ── DOCKED TRANSCRIPT VALIDATION SIDE PANEL ── */}
      {showValidationDrawer && (
        <aside className="w-80 xl:w-96 flex-shrink-0 flex flex-col rounded-2xl border border-purple-200 bg-gradient-to-b from-purple-50/60 via-white to-white shadow-md overflow-hidden min-h-0">
          {/* Panel Header */}
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-gradient-to-r from-purple-700 to-indigo-700 text-white flex-shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <ShieldCheck className="w-4 h-4 text-purple-200 shrink-0" />
              <div className="min-w-0">
                <h3 className="text-xs font-bold leading-tight truncate">Transcript Validator</h3>
                <p className="text-[10px] text-purple-200 leading-tight truncate">
                  {isValidating
                    ? 'Checking rules...'
                    : hasRunValidation
                    ? `${activeValidationIssues.length} issue${activeValidationIssues.length === 1 ? '' : 's'} found${validationTimeMs !== null ? ` • ${validationTimeMs}ms` : ''}`
                    : 'Ready to check'}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => runEditorValidation({ openDrawer: true })}
                disabled={isValidating}
                className="flex items-center gap-1 px-2 py-1 text-[10px] font-bold rounded-lg bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer disabled:opacity-50"
                title="Re-run validation on current transcript"
              >
                <RefreshCw className={`w-3 h-3 ${isValidating ? 'animate-spin' : ''}`} />
                <span>Re-check</span>
              </button>
              <button
                type="button"
                onClick={() => setShowValidationDrawer(false)}
                className="p-1 rounded-lg hover:bg-white/15 text-purple-100 hover:text-white transition-colors cursor-pointer"
                title="Close validator panel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Detected Assignment & Transcript Type Controls */}
          <div className="px-3 py-2.5 border-b border-purple-100 bg-white space-y-2 flex-shrink-0">
            {/* Linked Assignment (auto-detected or manually picked) */}
            {activeQueueAssignments.length > 0 && (
              <div>
                <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider block mb-1">
                  Assignment
                </label>
                <select
                  value={validationAssignmentId}
                  onChange={(e) => {
                    const id = e.target.value
                    setValidationAssignmentId(id)
                    setValidationAssignmentOverride(true)
                    setValidationDepartmentOverride(false)
                    runEditorValidation({ openDrawer: true, assignmentIdOverride: id })
                  }}
                  className="w-full text-[11px] px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-zinc-800 outline-none focus:border-purple-400 focus:ring-2 focus:ring-purple-400/20 font-medium cursor-pointer"
                >
                  <option value="">No assignment linked (auto-detect)</option>
                  {activeQueueAssignments.map((a) => {
                    const assignedFmt = extractTranscriptFormatFromDescription(a.description)
                    const fmtSuffix = assignedFmt ? ` [${getTranscriptFormatLabel(assignedFmt)}]` : ''
                    return (
                      <option key={a.id} value={String(a.id)}>
                        {a.filename}{fmtSuffix}
                      </option>
                    )
                  })}
                </select>
              </div>
            )}

            {/* Transcript Type / Ruleset */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider">
                  Transcript Type
                </label>
                <span
                  className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                    validationFormatSource === 'assignment'
                      ? 'bg-emerald-100 text-emerald-700'
                      : validationFormatSource === 'content'
                      ? 'bg-sky-100 text-sky-700'
                      : 'bg-zinc-100 text-zinc-600'
                  }`}
                >
                  {validationFormatSource === 'assignment'
                    ? 'From Assignment'
                    : validationFormatSource === 'content'
                    ? 'Auto-Detected'
                    : 'Manual'}
                </span>
              </div>
              <select
                value={validationDepartment}
                onChange={(e) => {
                  const dept = e.target.value as TranscriptFormatType
                  setValidationDepartment(dept)
                  setValidationDepartmentOverride(true)
                  setValidationFormatSource('manual')
                  runEditorValidation({ openDrawer: true, departmentOverride: dept })
                }}
                className="w-full text-[11px] px-2.5 py-1.5 rounded-lg border border-purple-200 bg-purple-50/40 text-zinc-900 outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-400/20 font-semibold cursor-pointer"
              >
                {TRANSCRIPT_FORMAT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Quick Double Space Row */}
            {doubleSpaceCount > 0 && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px]">
                <span className="text-amber-900 font-semibold">
                  {doubleSpaceCount} double space{doubleSpaceCount > 1 ? 's' : ''} found
                </span>
                <button
                  type="button"
                  onClick={fixAllDoubleSpaces}
                  className="px-2 py-0.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white text-[10px] font-bold transition-colors cursor-pointer"
                >
                  Fix All
                </button>
              </div>
            )}
          </div>

          {/* Format Mismatch Warning */}
          {validationFormatMismatch && !isValidating && (
            <div className="mx-3 mt-2.5 p-3 rounded-xl bg-red-50 border border-red-200 text-xs space-y-2 flex-shrink-0">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold text-red-800 text-[11px]">Format Mismatch Detected</p>
                  <p className="text-[11px] text-red-700 mt-0.5 leading-snug">
                    This transcript looks like <strong>{getTranscriptFormatLabel(validationFormatMismatch) || validationFormatMismatch}</strong>, not <strong>{getTranscriptFormatLabel(validationDepartment)}</strong>.
                  </p>
                </div>
              </div>
              {normalizeTranscriptFormat(validationFormatMismatch) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = normalizeTranscriptFormat(validationFormatMismatch)!
                    setValidationDepartment(target)
                    setValidationDepartmentOverride(true)
                    setValidationFormatSource('manual')
                    runEditorValidation({ openDrawer: true, departmentOverride: target })
                  }}
                  className="w-full py-1.5 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-bold transition-colors cursor-pointer"
                >
                  Switch to {getTranscriptFormatLabel(validationFormatMismatch)} &amp; Re-check
                </button>
              )}
            </div>
          )}

          {/* Summary Counts & Search */}
          {!isValidating && hasRunValidation && !validationFormatMismatch && activeValidationIssues.length > 0 && (
            <div className="px-3 pt-2.5 pb-1.5 space-y-2 flex-shrink-0">
              <div className="grid grid-cols-3 gap-1.5 text-center">
                <div className="rounded-lg bg-yellow-50 border border-yellow-200 py-1">
                  <div className="text-[9px] font-bold text-yellow-700 uppercase">Style</div>
                  <div className="text-xs font-black text-yellow-800">
                    {activeValidationIssues.filter((i) => i.category === 'style').length}
                  </div>
                </div>
                <div className="rounded-lg bg-purple-50 border border-purple-200 py-1">
                  <div className="text-[9px] font-bold text-purple-700 uppercase">Format</div>
                  <div className="text-xs font-black text-purple-800">
                    {activeValidationIssues.filter((i) => i.category === 'formatting').length}
                  </div>
                </div>
                <div className="rounded-lg bg-blue-50 border border-blue-200 py-1">
                  <div className="text-[9px] font-bold text-blue-700 uppercase">Spelling</div>
                  <div className="text-xs font-black text-blue-800">
                    {activeValidationIssues.filter((i) => i.category === 'spelling').length}
                  </div>
                </div>
              </div>
              <div className="relative">
                <Search className="w-3 h-3 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input
                  type="text"
                  value={validationSearchQuery}
                  onChange={(e) => setValidationSearchQuery(e.target.value)}
                  placeholder="Filter issues..."
                  className="w-full pl-7 pr-2.5 py-1 text-[11px] rounded-lg border border-slate-200 bg-white outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-400/30"
                />
              </div>
            </div>
          )}

          {/* Issues List */}
          <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-2">
            {isValidating ? (
              <div className="flex flex-col items-center justify-center py-12 text-center space-y-2">
                <Loader2 className="w-6 h-6 animate-spin text-purple-600" />
                <p className="text-xs font-semibold text-purple-900">Scanning transcript...</p>
                <p className="text-[10px] text-zinc-500">Applying style rules, formatting, &amp; dictionary</p>
              </div>
            ) : !hasRunValidation ? (
              <div className="flex flex-col items-center justify-center py-10 text-center space-y-2.5">
                <ShieldCheck className="w-8 h-8 text-purple-400" />
                <p className="text-xs font-semibold text-zinc-700">Click Re-check to scan this transcript</p>
              </div>
            ) : activeValidationIssues.length === 0 && !validationFormatMismatch ? (
              <div className="flex flex-col items-center justify-center py-10 text-center space-y-2">
                <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center">
                  <Check className="w-5 h-5" />
                </div>
                <p className="text-xs font-bold text-emerald-800">No Issues Found!</p>
                <p className="text-[11px] text-zinc-500">
                  Checked against <strong>{getTranscriptFormatLabel(validationDepartment)}</strong> rules.
                </p>
              </div>
            ) : filteredValidationIssues.length === 0 && !validationFormatMismatch ? (
              <p className="text-[11px] text-zinc-500 text-center py-6">No issues match &ldquo;{validationSearchQuery}&rdquo;.</p>
            ) : (
              !validationFormatMismatch &&
              filteredValidationIssues.map((issue) => {
                const isSelected = selectedValidationIssueId === issue.id
                const badgeClass =
                  issue.category === 'formatting'
                    ? 'bg-purple-100 text-purple-700 border-purple-200'
                    : issue.category === 'spelling'
                    ? 'bg-blue-100 text-blue-700 border-blue-200'
                    : 'bg-yellow-100 text-yellow-800 border-yellow-200'
                const canAutoReplace = canAutoReplaceValidationIssue(issue)
                const canRemove = canRemoveValidationIssue(issue)
                const canIgnore = canIgnoreValidationIssue(issue)
                const displayedSuggestion = getDisplaySuggestedCorrection(issue)

                return (
                  <div
                    key={issue.id}
                    onClick={() => handleSelectValidationIssue(issue)}
                    className={`rounded-xl border p-2.5 text-[11px] space-y-1.5 transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-purple-50 border-purple-400 ring-1 ring-purple-300 shadow-xs'
                        : 'bg-white border-slate-200 hover:border-purple-300 hover:bg-purple-50/30'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className={`px-1.5 py-0.5 rounded-md border text-[9px] font-bold uppercase ${badgeClass}`}>
                        {issue.ruleName || issue.category}
                      </span>
                      <span className="text-[9px] font-mono text-zinc-400">
                        L{issue.line}:C{issue.column}
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-zinc-500 font-medium">Found:</span>
                        <span className="font-mono text-[10px] bg-red-50 text-red-700 border border-red-200 rounded px-1.5 py-0.5 break-all">
                          {issue.foundText}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-zinc-500 font-medium">Suggested:</span>
                        <span className="font-mono text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 rounded px-1.5 py-0.5 break-all">
                          {displayedSuggestion}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 pt-1">
                      {canAutoReplace && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleReplaceValidationIssue(issue)
                          }}
                          className="px-2 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-[10px] font-bold transition-colors cursor-pointer"
                        >
                          Replace
                        </button>
                      )}
                      {canRemove && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleRemoveValidationIssue(issue)
                          }}
                          className="px-2 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-bold transition-colors cursor-pointer"
                        >
                          Remove
                        </button>
                      )}
                      {canIgnore && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            handleIgnoreValidationIssue(issue.id)
                          }}
                          className="px-2 py-1 rounded-md bg-zinc-100 hover:bg-zinc-200 text-zinc-700 text-[10px] font-semibold transition-colors cursor-pointer"
                        >
                          Ignore
                        </button>
                      )}
                      <span className="ml-auto text-[9px] text-zinc-400">Click to locate</span>
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </aside>
      )}
      </div>

      {/* ── CSS for Instant Paragraph Spacing Normalization & Double Space Highlighting ── */}
      <style jsx global>{`
        .transcript-rich-editor p,
        .transcript-rich-editor div {
          margin: 0 !important;
          padding: 0 !important;
          line-height: inherit !important;
        }
        .transcript-rich-editor p {
          margin-bottom: 0.5em !important;
        }
        .transcript-rich-editor:empty:before {
          content: 'Paste raw transcript or start typing...';
          color: #9ca3af;
          pointer-events: none;
        }
        .transcript-rich-editor .double-space-flag {
          border-bottom: 2px wavy #ef4444 !important;
          background-color: #fee2e2 !important;
          color: #b91c1c !important;
          border-radius: 2px !important;
          padding: 0 2px !important;
          margin: 0 1px !important;
          font-weight: bold !important;
        }
      `}</style>

      {/* Bottom Counter Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 px-2">
        <div className="flex flex-wrap items-center gap-4">
          <span>
            Active: <strong className="text-purple-700">{activeSlot === 2 ? 'Auto-Save' : 'Save Slot'}</strong>
          </span>
          <span>
            Words: <strong className="text-zinc-700">{wordCount}</strong>
          </span>
          <span>
            Characters: <strong className="text-zinc-700">{charCount}</strong>
          </span>
          <div className="flex items-center gap-1">
            <span>Spaces:</span>
            {doubleSpaceCount > 0 ? (
              <button
                type="button"
                onClick={fixAllDoubleSpaces}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded-md font-bold text-amber-800 bg-amber-100 hover:bg-amber-200 border border-amber-300 underline decoration-wavy decoration-red-500 transition-colors cursor-pointer"
                title="Click to fix all double spaces into standard 1 space"
              >
                <span>{doubleSpaceCount} double space{doubleSpaceCount > 1 ? 's' : ''} (Click to Fix All)</span>
              </button>
            ) : (
              <span className="font-semibold text-emerald-600 flex items-center gap-0.5">
                <Check className="w-3 h-3 text-emerald-600" /> 1-space clean
              </span>
            )}
          </div>
          {autoSaveStatus === 'saving' ? (
            <span className="flex items-center gap-1 text-purple-600 font-semibold animate-pulse" title="Auto-saving to cloud and local storage...">
              <Loader2 className="w-3 h-3 animate-spin text-purple-600" />
              Auto-saving…
            </span>
          ) : autoSaveTime ? (
            <span className="flex items-center gap-1 text-emerald-600 font-medium" title="Auto-saved to cloud and local emergency backup">
              <Check className="w-3 h-3 text-emerald-600" />
              Auto-saved ({autoSaveTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
            </span>
          ) : autoSaveStatus === 'unsaved' ? (
            <span className="flex items-center gap-1 text-amber-600 font-medium" title="Unsaved changes (will auto-save shortly)">
              <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
              Unsaved changes
            </span>
          ) : null}

          {lastSavedTime && (
            <span className="flex items-center gap-0.5 text-purple-700 font-medium" title="Manual save to slot completed">
              <Check className="w-3 h-3 text-purple-600" />
              Manual Saved ({lastSavedTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
            </span>
          )}
        </div>
        <div className="text-[10px] text-zinc-400">
          User: <span className="font-semibold text-zinc-600">{effectiveUserId}</span> • Role:{' '}
          <span className="font-semibold uppercase text-zinc-600">{effectiveRole}</span>
        </div>
      </div>

      {/* ── TRANSCRIBER HELP REQUEST MODAL ── */}
      {showHelpModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-3xl border border-zinc-200 shadow-2xl p-6 max-w-md w-full flex flex-col space-y-4">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-rose-100 text-rose-600">
                  <LifeBuoy className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-zinc-900">Request Admin Assistance</h2>
                  <p className="text-[11px] text-zinc-500">
                    Ask an admin to join and edit this part with you in real-time
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowHelpModal(false)}
                className="p-1.5 rounded-xl hover:bg-zinc-100 text-zinc-400 hover:text-zinc-600 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Current Position Info */}
            <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-3 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-zinc-500 font-medium">Audio Timestamp</span>
                <span className="font-mono font-bold text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded-lg">
                  {audioSrc ? formatTime(audioCurrentTime) : 'N/A (No audio loaded)'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-zinc-500 font-medium">Active Slot</span>
                <span className="font-semibold text-zinc-800">
                  {activeSlot === 2 ? 'Slot 2 (Auto-Save)' : 'Slot 1 (Save Slot)'}
                </span>
              </div>
            </div>

            {/* Quick Reason Chips */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-zinc-700">Quick Reason:</label>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'Crosstalk / Multiple speakers',
                  'Inaudible phrase / mumbling',
                  'Difficult terminology / spelling',
                  'Heavy background noise',
                  'Unclear accent / pronunciation',
                ].map((reason) => (
                  <button
                    key={reason}
                    type="button"
                    onClick={() => {
                      const prefix = audioSrc ? `[${formatTime(audioCurrentTime)}] ` : ''
                      setHelpNote(prefix + reason)
                    }}
                    className="text-[11px] px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 border border-slate-200 text-zinc-700 transition-colors cursor-pointer"
                  >
                    {reason}
                  </button>
                ))}
              </div>
            </div>

            {/* Note input */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-zinc-700">
                Details or Question for Admin <span className="text-zinc-400 font-normal">(optional)</span>
              </label>
              <textarea
                value={helpNote}
                onChange={(e) => setHelpNote(e.target.value)}
                placeholder="e.g. Can you listen to 03:45 and verify the doctor's name mentioned after speaker 1?"
                rows={3}
                className="w-full text-xs p-3 rounded-2xl border border-slate-200 bg-slate-50 text-zinc-900 placeholder-zinc-400 outline-none focus:ring-2 focus:ring-rose-400/40 focus:border-rose-300 resize-none font-sans"
              />
            </div>

            {/* Footer Buttons */}
            <div className="flex items-center justify-between pt-2 border-t border-zinc-100">
              {helpRequested ? (
                <button
                  type="button"
                  onClick={() => {
                    handleResolveHelpRequest(userId)
                    setShowHelpModal(false)
                  }}
                  className="px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 border border-rose-200 rounded-xl transition-colors cursor-pointer"
                >
                  Cancel Help Request
                </button>
              ) : (
                <div />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowHelpModal(false)}
                  className="px-3.5 py-2 text-xs font-semibold text-zinc-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => handleSubmitHelpRequest()}
                  disabled={submittingHelp}
                  className="flex items-center gap-1.5 px-4 py-2 text-xs font-bold text-white bg-gradient-to-r from-rose-500 to-amber-600 hover:from-rose-600 hover:to-amber-700 rounded-xl shadow-md shadow-rose-500/20 transition-all cursor-pointer disabled:opacity-50"
                >
                  {submittingHelp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>{helpRequested ? 'Update Request' : 'Send Help Request'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── SUBMIT / UPLOAD TRANSCRIPT MODAL ── */}
      {showSubmitModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-3xl border border-zinc-200 shadow-2xl p-6 max-w-md w-full flex flex-col space-y-4">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-emerald-100 text-emerald-700">
                  <Upload className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-zinc-800">Submit Transcript</h2>
                  <p className="text-[11px] text-zinc-500">This will send the transcript to admin</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSubmitModal(false)}
                className="p-1.5 rounded-xl hover:bg-zinc-100 text-zinc-400 hover:text-zinc-600 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Worker info */}
            <div className="bg-slate-50 rounded-2xl px-4 py-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-zinc-500">Worker</span>
                <span className="font-semibold text-zinc-800">{workerDisplayName || effectiveUserId}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-500">Words</span>
                <span className="font-semibold text-zinc-800">{wordCount.toLocaleString()}</span>
              </div>
            </div>

            {/* Assignment Selector Dropdown */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-zinc-700">
                  Select Assigned Task {role !== 'admin' && workerAssignments.length > 0 && <span className="text-rose-500">*</span>}
                </label>
                {loadingAssignments && (
                  <span className="text-[10px] text-zinc-400 flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" /> Loading tasks...
                  </span>
                )}
              </div>
              {workerAssignments.length > 0 ? (
                <>
                  <select
                    value={selectedAssignmentId}
                    onChange={(e) => {
                      const id = e.target.value
                      setSelectedAssignmentId(id)
                      setSubmitAutoSelectReason('manual')
                      const found = workerAssignments.find((a) => String(a.id) === id)
                      if (found) {
                        const extractedName = extractFilenameFromDescription(found.description)
                        setSubmitFileName(extractedName || found.filename || '')
                      } else {
                        setSubmitFileName('')
                      }
                    }}
                    className={`w-full text-xs px-3 py-2 rounded-xl border bg-slate-50 text-zinc-900 outline-none focus:ring-2 font-medium ${
                      role !== 'admin' && !selectedAssignmentId
                        ? 'border-amber-300 focus:ring-amber-400/40 focus:border-amber-400'
                        : 'border-slate-200 focus:ring-emerald-400/40 focus:border-emerald-300'
                    }`}
                  >
                    <option value="">-- Choose the exact task for this transcript --</option>
                    {workerAssignments.map((a) => {
                      const altName = extractFilenameFromDescription(a.description)
                      const displayLabel = altName && altName !== a.filename
                        ? `${a.filename} (Filename: ${altName})`
                        : a.filename
                      const dueLabel = a.due_time ? ` • Due: ${a.due_time}` : ''
                      const statusLabel = a.status === 'needs_revision' ? ' [Revision]' : ''
                      return (
                        <option key={a.id} value={String(a.id)}>
                          {displayLabel}{statusLabel}{dueLabel}
                        </option>
                      )
                    })}
                  </select>

                  {workerAssignments.length > 1 && !selectedAssignmentId && (
                    <div className="text-[11px] px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                      <span>
                        You have <strong>{workerAssignments.length} active assignments</strong>. Please manually select the exact task that matches the transcript in your editor.
                      </span>
                    </div>
                  )}

                  {submitAutoSelectReason === 'audio' && selectedAssignmentId && (
                    <div className="text-[11px] px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-600" />
                      <span>Matched automatically to your loaded audio file. Please double-check before submitting.</span>
                    </div>
                  )}

                  {submitAutoSelectReason === 'single' && selectedAssignmentId && (
                    <div className="text-[11px] px-3 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-800">
                      ℹ️ Pre-selected your only active assignment. Please verify it matches this transcript.
                    </div>
                  )}
                </>
              ) : (
                <div className="text-[11px] px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-800">
                  {role === 'admin'
                    ? 'ℹ️ Logged in as Admin. You can submit without a pre-assigned task.'
                    : 'ℹ️ No active assignments found in queue. You may enter a filename manually below.'}
                </div>
              )}
            </div>

            {/* File name input */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-zinc-700">
                File name <span className="text-zinc-400 font-normal">(verify this matches your transcript)</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={submitFileName}
                  onChange={(e) => setSubmitFileName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !submitting) handleSubmitTranscript() }}
                  placeholder="Select an assigned task above"
                  className="flex-1 text-xs px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-zinc-900 placeholder-zinc-400 outline-none focus:ring-2 focus:ring-emerald-400/40 focus:border-emerald-300"
                  autoFocus
                />
                <span className="text-xs text-zinc-400 font-medium shrink-0">.txt</span>
              </div>
              {audioFileName && selectedAssignmentId && (() => {
                const selectedTask = workerAssignments.find((a) => String(a.id) === selectedAssignmentId)
                const audioMatchesSelected = selectedTask ? assignmentMatchesAudio(selectedTask, audioFileName) : false
                if (!audioMatchesSelected) {
                  return (
                    <div className="text-[11px] px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 flex items-start gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" />
                      <span>
                        Loaded audio (<strong>{audioFileName}</strong>) does not match this task&apos;s filename. Double-check that you picked the right assignment.
                      </span>
                    </div>
                  )
                }
                return null
              })()}
            </div>

            {/* Transcript Preview for Confirmation */}
            {(() => {
              const previewText = getCleanPlainText().slice(0, 180).trim()
              if (!previewText) return null
              return (
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-1">
                  <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider block">
                    Transcript Preview (Verify Content Matches File Name):
                  </span>
                  <p className="text-[11px] text-zinc-700 leading-relaxed line-clamp-3 break-words font-mono bg-white border border-slate-200/80 rounded-xl px-2.5 py-1.5">
                    {previewText}{getCleanPlainText().length > 180 ? '…' : ''}
                  </p>
                </div>
              )
            })()}

            {/* Pre-flight Quality Checklist */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 space-y-2 text-xs">
              <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider block">
                Pre-Flight Submission Checklist:
              </span>
              <div className="space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-600 flex items-center gap-1.5">
                    {wordCount > 50 ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                    )}
                    Transcript Length
                  </span>
                  <span className={`font-semibold ${wordCount > 50 ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {wordCount} words
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-zinc-600 flex items-center gap-1.5">
                    {doubleSpaceCount === 0 ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                    )}
                    Double Space Cleanup
                  </span>
                  <span className={`font-semibold ${doubleSpaceCount === 0 ? 'text-emerald-700' : 'text-amber-700'}`}>
                    {doubleSpaceCount === 0 ? 'Clean (0 detected)' : `${doubleSpaceCount} uncleaned`}
                  </span>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-zinc-600 flex items-center gap-1.5">
                    {hasRunValidation && activeValidationIssues.length === 0 && !validationFormatMismatch ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : hasRunValidation ? (
                      <AlertCircle className="w-3.5 h-3.5 text-amber-500" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5 text-purple-500" />
                    )}
                    Format &amp; Style Check
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`font-semibold ${
                        hasRunValidation && activeValidationIssues.length === 0 && !validationFormatMismatch
                          ? 'text-emerald-700'
                          : hasRunValidation
                          ? 'text-amber-700'
                          : 'text-zinc-500'
                      }`}
                    >
                      {!hasRunValidation
                        ? 'Not checked'
                        : validationFormatMismatch
                        ? 'Format mismatch'
                        : activeValidationIssues.length === 0
                        ? 'Clean (0 issues)'
                        : `${activeValidationIssues.length} issue${activeValidationIssues.length === 1 ? '' : 's'}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowSubmitModal(false)
                        runEditorValidation({ openDrawer: true })
                      }}
                      className="text-[10px] font-bold text-purple-700 hover:underline cursor-pointer"
                    >
                      {hasRunValidation ? 'Review' : 'Check Now'}
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-zinc-600 flex items-center gap-1.5">
                    {submitFileName.trim() && (role === 'admin' || workerAssignments.length === 0 || !!selectedAssignmentId) ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-500" />
                    )}
                    Task &amp; File Name
                  </span>
                  <span className={`font-semibold ${submitFileName.trim() && (role === 'admin' || workerAssignments.length === 0 || !!selectedAssignmentId) ? 'text-emerald-700' : 'text-rose-600'}`}>
                    {role !== 'admin' && workerAssignments.length > 0 && !selectedAssignmentId
                      ? 'Select task'
                      : submitFileName.trim()
                        ? 'Ready'
                        : 'Missing'}
                  </span>
                </div>
              </div>
            </div>

            {/* Optional: Clear editor & draft after submit */}
            <label className="flex items-center gap-2 text-[11px] text-zinc-600 cursor-pointer select-none px-1">
              <input
                type="checkbox"
                checked={clearAfterSubmit}
                onChange={(e) => setClearAfterSubmit(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-400"
              />
              <span>Clear editor &amp; saved draft after successful submission</span>
            </label>

            {/* Actions */}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowSubmitModal(false)}
                disabled={submitting}
                className="flex-1 h-9 text-xs font-semibold rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-zinc-600 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSubmitTranscript}
                disabled={
                  submitting ||
                  !submitFileName.trim() ||
                  (role !== 'admin' && workerAssignments.length > 0 && !selectedAssignmentId)
                }
                className="flex-1 h-9 text-xs font-bold rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 hover:from-emerald-600 hover:to-teal-700 text-white shadow-md shadow-emerald-500/20 disabled:opacity-50 transition-all cursor-pointer flex items-center justify-center gap-1.5"
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                {submitting ? 'Submitting…' : 'Submit to Admin'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── HOTKEYS CONFIGURATION MODAL (Express Scribe Style) ── */}
      {showHotkeysModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-3xl border border-zinc-200 shadow-2xl p-6 max-w-md w-full flex flex-col space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-purple-100 text-purple-700">
                  <Settings className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-zinc-900">Audio Player Hotkeys</h3>
                  <p className="text-[11px] text-zinc-500">Configure Express Scribe style playback controls</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  savePreferences(hotkeys, shortcuts)
                  setShowHotkeysModal(false)
                  setIsCapturingKey(null)
                }}
                className="p-1 text-zinc-400 hover:text-zinc-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              {/* Play Audio Key */}
              <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                <div>
                  <span className="font-semibold text-zinc-700">Play Key:</span>
                  <p className="text-[10px] text-zinc-400">Starts audio playback</p>
                </div>
                <input
                  type="text"
                  value={hotkeys.play}
                  onKeyDown={(e) => {
                    e.preventDefault()
                    setHotkeys({ ...hotkeys, play: e.key.toUpperCase() })
                  }}
                  className="w-20 text-center font-bold text-emerald-700 bg-white border border-emerald-300 rounded-lg py-1 uppercase outline-none focus:ring-2 focus:ring-emerald-400"
                />
              </div>

              {/* Pause Audio Key */}
              <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                <div>
                  <span className="font-semibold text-zinc-700">Pause Key:</span>
                  <p className="text-[10px] text-zinc-400">Pauses audio at current spot</p>
                </div>
                <input
                  type="text"
                  value={hotkeys.pause}
                  onKeyDown={(e) => {
                    e.preventDefault()
                    setHotkeys({ ...hotkeys, pause: e.key.toUpperCase() })
                  }}
                  className="w-20 text-center font-bold text-amber-700 bg-white border border-amber-300 rounded-lg py-1 uppercase outline-none focus:ring-2 focus:ring-amber-400"
                />
              </div>

              {/* Rewind */}
              <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                <span className="font-semibold text-zinc-700">Rewind Key:</span>
                <input
                  type="text"
                  value={hotkeys.rewind}
                  onKeyDown={(e) => {
                    e.preventDefault()
                    setHotkeys({ ...hotkeys, rewind: e.key.toUpperCase() })
                  }}
                  className="w-20 text-center font-bold text-purple-700 bg-white border border-purple-200 rounded-lg py-1 uppercase outline-none focus:ring-2 focus:ring-purple-400"
                />
              </div>

              {/* Rewind Seconds */}
              <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                <div>
                  <span className="font-semibold text-zinc-700">Rewind Duration:</span>
                  <p className="text-[10px] text-zinc-400">Choose 1 to 5 seconds</p>
                </div>
                <select
                  value={hotkeys.rewindSeconds}
                  onChange={(e) => setHotkeys({ ...hotkeys, rewindSeconds: parseInt(e.target.value, 10) })}
                  className="px-3 py-1 font-bold text-purple-700 bg-white border border-purple-200 rounded-lg outline-none cursor-pointer"
                >
                  <option value={1}>1 Second</option>
                  <option value={2}>2 Seconds (Default)</option>
                  <option value={3}>3 Seconds</option>
                  <option value={4}>4 Seconds</option>
                  <option value={5}>5 Seconds</option>
                </select>
              </div>

              {/* Fast Forward / Speed Key */}
              <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                <span className="font-semibold text-zinc-700">Play Fast Key:</span>
                <input
                  type="text"
                  value={hotkeys.fastForward}
                  onKeyDown={(e) => {
                    e.preventDefault()
                    setHotkeys({ ...hotkeys, fastForward: e.key.toUpperCase() })
                  }}
                  className="w-20 text-center font-bold text-purple-700 bg-white border border-purple-200 rounded-lg py-1 uppercase outline-none focus:ring-2 focus:ring-purple-400"
                />
              </div>

              {/* Fast Speed Multiplier */}
              <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                <span className="font-semibold text-zinc-700">Fast Speed Rate:</span>
                <select
                  value={hotkeys.fastSpeed}
                  onChange={(e) => setHotkeys({ ...hotkeys, fastSpeed: parseFloat(e.target.value) })}
                  className="px-3 py-1 font-bold text-purple-700 bg-white border border-purple-200 rounded-lg outline-none cursor-pointer"
                >
                  <option value={1.25}>1.25x</option>
                  <option value={1.5}>1.5x (Default)</option>
                  <option value={1.75}>1.75x</option>
                  <option value={2.0}>2.0x</option>
                </select>
              </div>

              {/* Copy / Insert Timestamp Key */}
              <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                <div>
                  <span className="font-semibold text-zinc-700">Timestamp Key:</span>
                  <p className="text-[10px] text-zinc-400">Inserts [00:00:00] into transcript</p>
                </div>
                <input
                  type="text"
                  value={hotkeys.copyTimestamp}
                  onKeyDown={(e) => {
                    e.preventDefault()
                    setHotkeys({ ...hotkeys, copyTimestamp: e.key.toUpperCase() })
                  }}
                  className="w-20 text-center font-bold text-purple-700 bg-white border border-purple-200 rounded-lg py-1 uppercase outline-none focus:ring-2 focus:ring-purple-400"
                />
              </div>

              {/* Formatting & Word Editing Shortcuts Reference */}
              <div className="p-2.5 rounded-xl bg-purple-50/70 border border-purple-200/80 text-xs">
                <div className="font-bold text-purple-900 mb-1.5 flex items-center justify-between">
                  <span>Text & Word Formatting Shortcuts</span>
                  <span className="text-[10px] text-purple-600 font-semibold uppercase tracking-wider">MS Word Standard</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-zinc-700">
                  <div className="flex items-center justify-between p-1 rounded bg-white border border-purple-100">
                    <span className="font-medium">Change Case:</span>
                    <kbd className="px-1.5 py-0.5 rounded bg-purple-100 font-mono font-bold text-purple-700 text-[10px]">Shift+F3</kbd>
                  </div>
                  <div className="flex items-center justify-between p-1 rounded bg-white border border-purple-100">
                    <span className="font-medium">Bold / Italic / Underline:</span>
                    <span className="font-mono font-bold text-purple-700 text-[10px]">Ctrl+B / I / U</span>
                  </div>
                  <div className="flex items-center justify-between p-1 rounded bg-white border border-purple-100">
                    <span className="font-medium">Find & Replace:</span>
                    <span className="font-mono font-bold text-purple-700 text-[10px]">Ctrl+F / Ctrl+H</span>
                  </div>
                  <div className="flex items-center justify-between p-1 rounded bg-white border border-purple-100">
                    <span className="font-medium">Paragraph Jump:</span>
                    <span className="font-mono font-bold text-purple-700 text-[10px]">Ctrl+↑ / Ctrl+↓</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-100">
              <button
                type="button"
                onClick={() => setHotkeys(DEFAULT_HOTKEYS)}
                className="px-3 py-1.5 text-xs text-zinc-600 hover:text-zinc-900 transition-colors"
              >
                Reset Defaults
              </button>
              <button
                type="button"
                onClick={() => {
                  savePreferences(hotkeys, shortcuts)
                  setShowHotkeysModal(false)
                  setStatusMessage({ type: 'success', text: 'Audio hotkeys saved to your cloud profile.' })
                }}
                className="px-4 py-1.5 text-xs font-bold rounded-xl bg-purple-600 hover:bg-purple-700 text-white shadow-md transition-all"
              >
                Save Settings
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── TEXT EXPANDER / SHORTCUTS MANAGER MODAL (MS Word AutoCorrect Style) ── */}
      {showShortcutsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-3xl border border-zinc-200 shadow-2xl p-6 max-w-lg w-full flex flex-col space-y-4 max-h-[85vh] overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-amber-100 text-amber-700">
                  <Zap className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-zinc-900">Auto-Replace Text Shortcuts</h3>
                  <p className="text-[11px] text-zinc-500">Expands shortcuts automatically as you type (e.g. (a → (APPLAUSE), s1: → Speaker 1:)</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  savePreferences(hotkeys, shortcuts)
                  setShowShortcutsModal(false)
                }}
                className="p-1 text-zinc-400 hover:text-zinc-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Add New Shortcut Form */}
            <div className="flex flex-wrap items-center gap-2 p-3 bg-amber-50/70 border border-amber-200 rounded-2xl flex-shrink-0">
              <div className="flex-1 min-w-[100px]">
                <label className="text-[10px] font-bold text-amber-900 block mb-0.5">When you type:</label>
                <input
                  type="text"
                  placeholder="e.g. (a or s1: or ct:"
                  value={newShortcutTrigger}
                  onChange={(e) => setNewShortcutTrigger(e.target.value)}
                  className="w-full px-2.5 py-1 text-xs rounded-lg border border-amber-300 bg-white font-medium outline-none focus:ring-2 focus:ring-amber-400"
                />
              </div>
              <div className="flex-[2] min-w-[150px]">
                <label className="text-[10px] font-bold text-amber-900 block mb-0.5">Replace with:</label>
                <input
                  type="text"
                  placeholder="e.g. (APPLAUSE) or Speaker 1: or [crosstalk]"
                  value={newShortcutReplacement}
                  onChange={(e) => setNewShortcutReplacement(e.target.value)}
                  className="w-full px-2.5 py-1 text-xs rounded-lg border border-amber-300 bg-white font-medium outline-none focus:ring-2 focus:ring-amber-400"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  if (!newShortcutTrigger.trim() || !newShortcutReplacement.trim()) return
                  const updated = [
                    ...shortcuts.filter((s) => s.trigger !== newShortcutTrigger.trim()),
                    { trigger: newShortcutTrigger.trim(), replacement: newShortcutReplacement.trim() },
                  ]
                  shortcutsRef.current = updated
                  setShortcuts(updated)
                  setNewShortcutTrigger('')
                  setNewShortcutReplacement('')
                }}
                className="mt-3.5 flex items-center gap-1 px-3 py-1.5 text-xs font-bold bg-amber-600 hover:bg-amber-700 text-white rounded-xl shadow-xs transition-all cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add</span>
              </button>
            </div>

            {/* List of Active Shortcuts */}
            <div className="flex-1 overflow-y-auto space-y-2 pr-1 max-h-[300px]">
              <span className="text-[11px] font-bold text-zinc-500 uppercase tracking-wider block mb-1">
                Active Shortcuts ({shortcuts.length}):
              </span>
              {shortcuts.map((item, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between p-2.5 rounded-xl bg-zinc-50 border border-zinc-200 text-xs"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono font-bold text-purple-700 bg-purple-50 px-2 py-0.5 rounded-md border border-purple-200">
                      {item.trigger}
                    </span>
                    <span className="text-zinc-400">→</span>
                    <span className="font-semibold text-zinc-800">{item.replacement}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const updated = shortcuts.filter((_, i) => i !== idx)
                      shortcutsRef.current = updated
                      setShortcuts(updated)
                    }}
                    className="text-zinc-400 hover:text-red-600 p-1 transition-colors"
                    title="Delete shortcut"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {/* Footer Buttons */}
            <div className="flex items-center justify-between pt-3 border-t border-zinc-100 flex-shrink-0">
              <button
                type="button"
                onClick={() => {
                  shortcutsRef.current = DEFAULT_SHORTCUTS
                  setShortcuts(DEFAULT_SHORTCUTS)
                }}
                className="text-xs text-zinc-500 hover:text-zinc-800 transition-colors"
              >
                Reset Default Shortcuts
              </button>
              <button
                type="button"
                onClick={() => {
                  savePreferences(hotkeys, shortcuts)
                  setShowShortcutsModal(false)
                  setStatusMessage({ type: 'success', text: 'Text shortcuts saved to your cloud profile.' })
                }}
                className="px-4 py-1.5 text-xs font-bold rounded-xl bg-purple-600 hover:bg-purple-700 text-white shadow-md transition-all"
              >
                Save All Shortcuts
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── KEYBOARD SHORTCUTS & AUDIO HOTKEYS HUD MODAL ── */}
      {showShortcutsHUD && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-fade-in">
          <div className="bg-white rounded-3xl border border-zinc-200 shadow-2xl p-6 max-w-lg w-full flex flex-col space-y-4 max-h-[85vh] overflow-hidden">
            <div className="flex items-center justify-between border-b border-zinc-100 pb-3 flex-shrink-0">
              <div className="flex items-center gap-2">
                <div className="p-2 rounded-xl bg-purple-100 text-purple-700">
                  <HelpCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-zinc-900">Keyboard Shortcuts & Hotkeys Guide</h3>
                  <p className="text-[11px] text-zinc-500">Fast keyboard operations for transcription & editing</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowShortcutsHUD(false)}
                className="p-1 text-zinc-400 hover:text-zinc-700 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
              {/* Audio Controls */}
              <div>
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-purple-700 mb-2">Audio Playback Controls</h4>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex items-center justify-between p-2 rounded-xl bg-purple-50/60 border border-purple-100">
                    <span className="text-zinc-700 font-medium">Play Audio:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-purple-200 font-mono font-bold text-purple-700">{hotkeys.play}</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-purple-50/60 border border-purple-100">
                    <span className="text-zinc-700 font-medium">Pause Audio:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-purple-200 font-mono font-bold text-amber-700">{hotkeys.pause}</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-purple-50/60 border border-purple-100">
                    <span className="text-zinc-700 font-medium">Rewind ({hotkeys.rewindSeconds}s):</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-purple-200 font-mono font-bold text-purple-700">{hotkeys.rewind}</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-purple-50/60 border border-purple-100">
                    <span className="text-zinc-700 font-medium">Fast Speed ({hotkeys.fastSpeed}x):</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-purple-200 font-mono font-bold text-purple-700">{hotkeys.fastForward}</kbd>
                  </div>
                  <div className="col-span-2 flex items-center justify-between p-2 rounded-xl bg-purple-50/60 border border-purple-100">
                    <span className="text-zinc-700 font-medium">Insert Current Audio Timestamp:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-purple-200 font-mono font-bold text-purple-700">{hotkeys.copyTimestamp}</kbd>
                  </div>
                </div>
              </div>

              {/* Text & Formatting */}
              <div>
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-zinc-600 mb-2">Editor & Formatting Shortcuts</h4>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                    <span className="text-zinc-700">Change Case (Cycle):</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-zinc-300 font-mono font-bold text-zinc-800">Shift+F3</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                    <span className="text-zinc-700">Find & Replace:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-zinc-300 font-mono font-bold text-zinc-800">Ctrl+F</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                    <span className="text-zinc-700">Bold Text:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-zinc-300 font-mono font-bold text-zinc-800">Ctrl+B</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                    <span className="text-zinc-700">Italic Text:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-zinc-300 font-mono font-bold text-zinc-800">Ctrl+I</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                    <span className="text-zinc-700">Underline Text:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-zinc-300 font-mono font-bold text-zinc-800">Ctrl+U</kbd>
                  </div>
                  <div className="flex items-center justify-between p-2 rounded-xl bg-zinc-50 border border-zinc-200">
                    <span className="text-zinc-700">Save to Slot:</span>
                    <kbd className="px-2 py-0.5 rounded-md bg-white border border-zinc-300 font-mono font-bold text-zinc-800">Ctrl+S</kbd>
                  </div>
                </div>
              </div>

              {/* Text Expanders */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h4 className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Active Auto-Replace Triggers</h4>
                  <button
                    type="button"
                    onClick={() => { setShowShortcutsHUD(false); setShowShortcutsModal(true); }}
                    className="text-[10px] text-amber-700 font-bold hover:underline"
                  >
                    Edit Shortcuts →
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {shortcuts.slice(0, 6).map((sc, i) => (
                    <div key={i} className="flex items-center justify-between p-1.5 rounded-lg bg-amber-50/60 border border-amber-200/60 text-[11px]">
                      <code className="font-bold text-amber-900 bg-white px-1.5 py-0.5 rounded border border-amber-200">{sc.trigger}</code>
                      <span className="text-zinc-600 truncate ml-1">{sc.replacement}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end pt-3 border-t border-zinc-100 flex-shrink-0">
              <button
                type="button"
                onClick={() => setShowShortcutsHUD(false)}
                className="px-4 py-1.5 text-xs font-bold rounded-xl bg-purple-600 hover:bg-purple-700 text-white shadow-xs transition-all"
              >
                Got It
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
