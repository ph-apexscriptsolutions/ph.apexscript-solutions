import { levenshteinDistance, type ValidationRuleAction } from './transcript-validation'

export type LearnedRuleTarget = 'format_rule' | 'dictionary'

export interface ExtractedTranscriptChange {
  id: string
  ruleName: string
  originalText: string
  editedText: string
  changeKind: 'replacement' | 'removal' | 'spelling_case'
  suggestedTarget: LearnedRuleTarget
  actions: ValidationRuleAction[]
  occurrences: number
  selected: boolean
  category: string
}

const MAX_TOKENS_PER_LINE_LCS = 220

/**
 * Computes Longest Common Subsequence index pairs between two arrays.
 */
function computeLCSPairs<T>(a: T[], b: T[], equals: (x: T, y: T) => boolean): Array<[number, number]> {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (equals(a[i], b[j])) {
        dp[i][j] = 1 + dp[i + 1][j + 1]
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1]
      }
    }
  }

  const pairs: Array<[number, number]> = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (equals(a[i], b[j])) {
      pairs.push([i, j])
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++
    } else {
      j++
    }
  }
  return pairs
}

function tokenizeLine(line: string): string[] {
  return line
    .trim()
    .split(/\s+/)
    .filter(Boolean)
}

function stripOuterPunctuation(token: string): string {
  return token.replace(/^[("'“‘]+|[)"'”’.,;!?]+$/g, '')
}

function isSingleWordSpellingOrCase(orig: string, edited: string): boolean {
  if (orig.includes(' ') || edited.includes(' ')) return false
  const cleanOrig = stripOuterPunctuation(orig)
  const cleanEdit = stripOuterPunctuation(edited)
  if (!cleanOrig || !cleanEdit) return false
  if (!/^[a-zA-Z0-9-]+$/.test(cleanOrig) || !/^[a-zA-Z0-9-]+$/.test(cleanEdit)) return false
  if (cleanOrig.toLowerCase() === cleanEdit.toLowerCase()) {
    // Pure casing change (e.g. opex -> OpEx, ebitda -> EBITDA)
    return cleanOrig !== cleanEdit
  }
  const dist = levenshteinDistance(cleanOrig.toLowerCase(), cleanEdit.toLowerCase())
  const maxLen = Math.max(cleanOrig.length, cleanEdit.length)
  return maxLen >= 3 && dist <= 2 && 1 - dist / maxLen >= 0.55
}

function buildRuleName(kind: ExtractedTranscriptChange['changeKind'], orig: string, edited: string): string {
  if (kind === 'removal') {
    return `Remove "${orig.slice(0, 28)}${orig.length > 28 ? '…' : ''}"`
  }
  if (kind === 'spelling_case') {
    return `Term: ${stripOuterPunctuation(edited)}`
  }
  return `Format: ${orig.slice(0, 20)}${orig.length > 20 ? '…' : ''} → ${edited.slice(0, 20)}${edited.length > 20 ? '…' : ''}`
}

/**
 * Compares a worker's original transcript against an edited/corrected transcript
 * and extracts candidate Format Rules and Technical Dictionary terms.
 */
export function extractRulesFromTranscriptDiff(
  originalTranscript: string,
  editedTranscript: string
): ExtractedTranscriptChange[] {
  const origLines = originalTranscript
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  const editLines = editedTranscript
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0)

  if (origLines.length === 0 || editLines.length === 0) return []

  // Align identical lines first so we only diff changed line regions
  const linePairs = computeLCSPairs(origLines, editLines, (a, b) => a === b)
  const anchors: Array<[number, number]> = [...linePairs, [origLines.length, editLines.length]]

  const aggregated = new Map<string, ExtractedTranscriptChange>()

  const recordChange = (origSpan: string, editSpan: string) => {
    const cleanOrig = origSpan.trim()
    const cleanEdit = editSpan.trim()
    if (!cleanOrig) return // Pure insertion has no pattern to match
    if (cleanOrig === cleanEdit) return
    if (cleanOrig.length > 80 || cleanEdit.length > 80) return // Skip large paragraph rewrites

    const origWords = cleanOrig.split(/\s+/)
    const editWords = cleanEdit ? cleanEdit.split(/\s+/) : []
    if (origWords.length > 7 || editWords.length > 7) return

    let changeKind: ExtractedTranscriptChange['changeKind'] = 'replacement'
    let suggestedTarget: LearnedRuleTarget = 'format_rule'
    let actions: ValidationRuleAction[] = ['replace', 'ignore']
    let finalOrig = cleanOrig
    let finalEdit = cleanEdit

    if (!cleanEdit) {
      changeKind = 'removal'
      suggestedTarget = 'format_rule'
      actions = ['remove', 'ignore']
    } else if (isSingleWordSpellingOrCase(cleanOrig, cleanEdit)) {
      changeKind = 'spelling_case'
      finalOrig = stripOuterPunctuation(cleanOrig)
      finalEdit = stripOuterPunctuation(cleanEdit)
      // Mixed-case or acronym terms (e.g. OpEx, EBITDA) fit Technical Dictionary well
      const hasUpper = /[A-Z]/.test(finalEdit)
      suggestedTarget = hasUpper ? 'dictionary' : 'format_rule'
      actions = ['replace', 'ignore']
    }

    const key = `${changeKind}::${finalOrig}::${finalEdit}`
    const existing = aggregated.get(key)
    if (existing) {
      existing.occurrences += 1
      return
    }

    aggregated.set(key, {
      id: `diff-${aggregated.size + 1}-${key.slice(0, 24)}`,
      ruleName: buildRuleName(changeKind, finalOrig, finalEdit),
      originalText: finalOrig,
      editedText: finalEdit,
      changeKind,
      suggestedTarget,
      actions,
      occurrences: 1,
      selected: true,
      category: suggestedTarget === 'dictionary' ? 'general' : 'formatting',
    })
  }

  let prevOrig = 0
  let prevEdit = 0

  for (const [anchorOrig, anchorEdit] of anchors) {
    const origSlice = origLines.slice(prevOrig, anchorOrig)
    const editSlice = editLines.slice(prevEdit, anchorEdit)

    if (origSlice.length > 0 && editSlice.length > 0) {
      const origTokens = tokenizeLine(origSlice.join(' '))
      const editTokens = tokenizeLine(editSlice.join(' '))

      if (origTokens.length <= MAX_TOKENS_PER_LINE_LCS && editTokens.length <= MAX_TOKENS_PER_LINE_LCS) {
        const tokenPairs = computeLCSPairs(origTokens, editTokens, (a, b) => a === b)
        const tokenAnchors: Array<[number, number]> = [
          ...tokenPairs,
          [origTokens.length, editTokens.length],
        ]

        let pO = 0
        let pE = 0
        for (const [aO, aE] of tokenAnchors) {
          if (aO > pO || aE > pE) {
            recordChange(origTokens.slice(pO, aO).join(' '), editTokens.slice(pE, aE).join(' '))
          }
          pO = aO + 1
          pE = aE + 1
        }
      }
    }

    prevOrig = anchorOrig + 1
    prevEdit = anchorEdit + 1
  }

  return Array.from(aggregated.values()).sort((a, b) => b.occurrences - a.occurrences)
}

export interface WordDiffSegment {
  type: 'equal' | 'removed' | 'added'
  text: string
}

export interface WordDiffLine {
  lineNumber: number
  hasChanges: boolean
  paragraphKind?: 'normal' | 'added_paragraph' | 'removed_paragraph'
  /** Inline combined segments: equal + removed (red) + added (green) */
  inlineSegments: WordDiffSegment[]
  /** Original line segments: equal + removed (red) */
  originalSegments: WordDiffSegment[]
  /** Edited line segments: equal + added (green) */
  editedSegments: WordDiffSegment[]
}

export interface WordDiffResult {
  lines: WordDiffLine[]
  stats: {
    errorCount: number
    correctionCount: number
    changedLines: number
    totalLines: number
  }
}

function coalesceSegments(segments: WordDiffSegment[]): WordDiffSegment[] {
  const merged: WordDiffSegment[] = []
  for (const seg of segments) {
    if (!seg.text) continue
    const prev = merged[merged.length - 1]
    if (prev && prev.type === seg.type) {
      prev.text += seg.text
    } else {
      merged.push({ ...seg })
    }
  }
  return merged
}

function getWordSet(line: string): Set<string> {
  const words = line
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  return new Set(words)
}

function computeLineSimilarity(a: string, b: string): number {
  const ta = a.trim()
  const tb = b.trim()
  if (!ta && !tb) return 1
  if (!ta || !tb) return 0
  if (ta === tb) return 1

  const setA = getWordSet(ta)
  const setB = getWordSet(tb)
  if (setA.size === 0 && setB.size === 0) return 1
  if (setA.size === 0 || setB.size === 0) return 0

  let intersection = 0
  for (const w of setA) {
    if (setB.has(w)) intersection++
  }
  const union = setA.size + setB.size - intersection
  return union === 0 ? 0 : intersection / union
}

/**
 * Aligns lines between original and edited text using similarity-aware DP
 * so inserted, deleted, or moved paragraphs do not shift and interleave unrelated paragraphs.
 */
function alignLinesBySimilarity(
  origLines: string[],
  editLines: string[]
): Array<{ origIdx: number | null; editIdx: number | null }> {
  const m = origLines.length
  const n = editLines.length

  // If huge number of lines, fall back to exact LCS first
  if (m * n > 250000) {
    const pairs = computeLCSPairs(origLines, editLines, (a, b) => a.trim() === b.trim())
    const anchors: Array<[number, number]> = [...pairs, [m, n]]
    const out: Array<{ origIdx: number | null; editIdx: number | null }> = []
    let pO = 0
    let pE = 0
    for (const [aO, aE] of anchors) {
      while (pO < aO) out.push({ origIdx: pO++, editIdx: null })
      while (pE < aE) out.push({ origIdx: null, editIdx: pE++ })
      if (aO < m && aE < n) {
        out.push({ origIdx: aO, editIdx: aE })
      }
      pO = aO + 1
      pE = aE + 1
    }
    return out
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      let best = Math.max(dp[i + 1][j], dp[i][j + 1])
      const sim = computeLineSimilarity(origLines[i], editLines[j])
      if (sim >= 0.35) {
        const matchScore = (origLines[i].trim() === editLines[j].trim() ? 2.5 : 1 + sim) + dp[i + 1][j + 1]
        if (matchScore > best) best = matchScore
      }
      dp[i][j] = best
    }
  }

  const aligned: Array<{ origIdx: number | null; editIdx: number | null }> = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    const sim = computeLineSimilarity(origLines[i], editLines[j])
    const matchScore = sim >= 0.35 ? (origLines[i].trim() === editLines[j].trim() ? 2.5 : 1 + sim) + dp[i + 1][j + 1] : -1
    if (sim >= 0.35 && matchScore >= dp[i + 1][j] && matchScore >= dp[i][j + 1]) {
      aligned.push({ origIdx: i, editIdx: j })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      aligned.push({ origIdx: i, editIdx: null })
      i++
    } else {
      aligned.push({ origIdx: null, editIdx: j })
      j++
    }
  }
  while (i < m) aligned.push({ origIdx: i++, editIdx: null })
  while (j < n) aligned.push({ origIdx: null, editIdx: j++ })

  return aligned
}

function diffSingleLineWords(origLine: string, editLine: string): {
  inlineSegments: WordDiffSegment[]
  originalSegments: WordDiffSegment[]
  editedSegments: WordDiffSegment[]
  errorCount: number
  correctionCount: number
} {
  if (origLine === editLine) {
    const seg: WordDiffSegment = { type: 'equal', text: origLine }
    return {
      inlineSegments: [seg],
      originalSegments: [seg],
      editedSegments: [seg],
      errorCount: 0,
      correctionCount: 0,
    }
  }

  // Split into word and whitespace tokens so spacing is preserved
  const origTokens = origLine.split(/(\s+)/).filter((t) => t.length > 0)
  const editTokens = editLine.split(/(\s+)/).filter((t) => t.length > 0)

  // If very long paragraph (> 600 tokens), split by sentence boundaries first so word diff stays fast & accurate
  if (origTokens.length > 600 || editTokens.length > 600) {
    const origSentences = origLine.split(/(?<=[.!?])\s+/)
    const editSentences = editLine.split(/(?<=[.!?])\s+/)
    const alignedSentences = alignLinesBySimilarity(origSentences, editSentences)

    const inline: WordDiffSegment[] = []
    const origOnly: WordDiffSegment[] = []
    const editOnly: WordDiffSegment[] = []
    let errorCount = 0
    let correctionCount = 0

    for (let sIdx = 0; sIdx < alignedSentences.length; sIdx++) {
      const pair = alignedSentences[sIdx]
      const oS = pair.origIdx !== null ? origSentences[pair.origIdx] : ''
      const eS = pair.editIdx !== null ? editSentences[pair.editIdx] : ''
      if (oS && eS) {
        const sub = diffSingleLineWords(oS, eS)
        inline.push(...sub.inlineSegments)
        origOnly.push(...sub.originalSegments)
        editOnly.push(...sub.editedSegments)
        errorCount += sub.errorCount
        correctionCount += sub.correctionCount
      } else if (oS) {
        errorCount += oS.trim().split(/\s+/).length
        inline.push({ type: 'removed', text: oS })
        origOnly.push({ type: 'removed', text: oS })
      } else if (eS) {
        correctionCount += eS.trim().split(/\s+/).length
        inline.push({ type: 'added', text: eS })
        editOnly.push({ type: 'added', text: eS })
      }
      if (sIdx < alignedSentences.length - 1) {
        inline.push({ type: 'equal', text: ' ' })
        if (oS) origOnly.push({ type: 'equal', text: ' ' })
        if (eS) editOnly.push({ type: 'equal', text: ' ' })
      }
    }

    return {
      inlineSegments: coalesceSegments(inline),
      originalSegments: coalesceSegments(origOnly),
      editedSegments: coalesceSegments(editOnly),
      errorCount,
      correctionCount,
    }
  }

  const pairs = computeLCSPairs(origTokens, editTokens, (a, b) => a === b)
  const anchors: Array<[number, number]> = [...pairs, [origTokens.length, editTokens.length]]

  const inline: WordDiffSegment[] = []
  const origOnly: WordDiffSegment[] = []
  const editOnly: WordDiffSegment[] = []
  let errorCount = 0
  let correctionCount = 0

  let pO = 0
  let pE = 0

  for (const [aO, aE] of anchors) {
    const removedChunk = origTokens.slice(pO, aO).join('')
    const addedChunk = editTokens.slice(pE, aE).join('')

    if (removedChunk.trim().length > 0) {
      errorCount += removedChunk.trim().split(/\s+/).length
      inline.push({ type: 'removed', text: removedChunk })
      origOnly.push({ type: 'removed', text: removedChunk })
    } else if (removedChunk.length > 0) {
      origOnly.push({ type: 'equal', text: removedChunk })
    }

    if (removedChunk.trim().length > 0 && addedChunk.trim().length > 0) {
      inline.push({ type: 'equal', text: ' ' })
    }

    if (addedChunk.trim().length > 0) {
      correctionCount += addedChunk.trim().split(/\s+/).length
      inline.push({ type: 'added', text: addedChunk })
      editOnly.push({ type: 'added', text: addedChunk })
    } else if (addedChunk.length > 0) {
      editOnly.push({ type: 'equal', text: addedChunk })
    }

    if (aO < origTokens.length && aE < editTokens.length) {
      const common = origTokens[aO]
      inline.push({ type: 'equal', text: common })
      origOnly.push({ type: 'equal', text: common })
      editOnly.push({ type: 'equal', text: common })
    }

    pO = aO + 1
    pE = aE + 1
  }

  return {
    inlineSegments: coalesceSegments(inline),
    originalSegments: coalesceSegments(origOnly),
    editedSegments: coalesceSegments(editOnly),
    errorCount,
    correctionCount,
  }
}

/**
 * Computes similarity-aligned, word-level diff between a worker's original transcript
 * and the admin/QA edited transcript for red (error) / green (correction) highlighting.
 */
export function computeWordDiffLines(originalText: string, editedText: string): WordDiffResult {
  const origLines = originalText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')
  const editLines = editedText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n')

  const aligned = alignLinesBySimilarity(origLines, editLines)

  const resultLines: WordDiffLine[] = []
  let errorCount = 0
  let correctionCount = 0
  let changedLines = 0
  let lineNum = 1

  for (const pair of aligned) {
    const oLine = pair.origIdx !== null ? origLines[pair.origIdx] : ''
    const eLine = pair.editIdx !== null ? editLines[pair.editIdx] : ''

    // Skip blank-only unmatched lines
    if (!oLine.trim() && !eLine.trim()) {
      resultLines.push({
        lineNumber: lineNum++,
        hasChanges: false,
        paragraphKind: 'normal',
        inlineSegments: [{ type: 'equal', text: '' }],
        originalSegments: [{ type: 'equal', text: '' }],
        editedSegments: [{ type: 'equal', text: '' }],
      })
      continue
    }

    // Whole added / reordered paragraph (no matching original paragraph)
    if (pair.origIdx === null && eLine.trim()) {
      correctionCount += 1
      changedLines += 1
      resultLines.push({
        lineNumber: lineNum++,
        hasChanges: true,
        paragraphKind: 'added_paragraph',
        inlineSegments: [{ type: 'equal', text: eLine }],
        originalSegments: [],
        editedSegments: [{ type: 'equal', text: eLine }],
      })
      continue
    }

    // Whole removed / replaced paragraph (no matching edited paragraph)
    if (pair.editIdx === null && oLine.trim()) {
      errorCount += 1
      changedLines += 1
      resultLines.push({
        lineNumber: lineNum++,
        hasChanges: true,
        paragraphKind: 'removed_paragraph',
        inlineSegments: [{ type: 'equal', text: oLine }],
        originalSegments: [{ type: 'equal', text: oLine }],
        editedSegments: [],
      })
      continue
    }

    const diff = diffSingleLineWords(oLine, eLine)
    const hasChanges = diff.errorCount > 0 || diff.correctionCount > 0
    if (hasChanges) changedLines += 1
    errorCount += diff.errorCount
    correctionCount += diff.correctionCount

    resultLines.push({
      lineNumber: lineNum++,
      hasChanges,
      paragraphKind: 'normal',
      inlineSegments: diff.inlineSegments,
      originalSegments: diff.originalSegments,
      editedSegments: diff.editedSegments,
    })
  }

  return {
    lines: resultLines,
    stats: {
      errorCount,
      correctionCount,
      changedLines,
      totalLines: resultLines.length,
    },
  }
}
