import { levenshteinDistance, type ValidationRuleAction } from './transcript-validation'

export type LearnedRuleTarget = 'format_rule' | 'dictionary'

export interface ExtractedTranscriptChange {
  id: string
  ruleName: string
  originalText: string
  editedText: string
  changeKind: 'replacement' | 'removal' | 'spelling_case' | 'sentence_pattern'
  suggestedTarget: LearnedRuleTarget
  actions: ValidationRuleAction[]
  occurrences: number
  selected: boolean
  category: string
  isRegex?: boolean
  regexCaseSensitive?: boolean
  exampleFrom?: string
  exampleTo?: string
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

function escapeRegexLiteral(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface DetectedSentencePattern {
  ruleName: string
  pattern: string
  replacement: string
  regexCaseSensitive: boolean
  exampleFrom: string
  exampleTo: string
}

const SHORT_AFFIRMATIVE_REPLY_BLOCKLIST =
  'yes|no|yeah|yep|nope|okay|ok|right|sure|well|actually|maybe|please|thanks|thank\\s+you'

const JOINABLE_CONJUNCTIONS = new Set([
  'and', 'but', 'so', 'or', 'because', 'yet', 'which', 'where', 'when', 'while', 'though', 'although'
])

/**
 * Attempts to generalize a token-level edit into a reusable sentence-structure / punctuation pattern
 * while guarding against false positives (e.g. "Speaker 2: Right.", "Am I right?", "So, yes.").
 */
function detectSentenceStructurePattern(
  origSpan: string,
  editSpan: string,
  prevToken?: string,
  nextOrigTokens: string[] = []
): DetectedSentencePattern | null {
  const cleanOrig = origSpan.trim()
  const cleanEdit = editSpan.trim()
  if (!cleanOrig || !cleanEdit) return null

  // 1. Tag-question join: "<word>. <Tag>?" -> "<word>, <tag>?"
  // Example: "yours. Right?" -> "yours, right?"
  // Excludes standalone "Speaker 2: Right." and separate clauses like "Am I right?"
  const tagOrigMatch = cleanOrig.match(/^([a-z][a-z0-9'-]*)\.\s+([A-Z][a-z]{1,18})\?$/)
  const tagEditMatch = cleanEdit.match(/^([a-z][a-z0-9'-]*),\s+([a-z]{2,19})\?$/)
  if (
    tagOrigMatch &&
    tagEditMatch &&
    tagOrigMatch[1].toLowerCase() === tagEditMatch[1].toLowerCase() &&
    tagOrigMatch[2].toLowerCase() === tagEditMatch[2].toLowerCase()
  ) {
    const tagCap = tagOrigMatch[2]
    const tagLower = tagEditMatch[2]
    return {
      ruleName: `Sentence: ". ${tagCap}?" → ", ${tagLower}?"`,
      pattern: `(\\b[a-z][a-z0-9'-]*)\\.\\s+(${escapeRegexLiteral(tagCap)})\\?`,
      replacement: `$1, ${tagLower}?`,
      regexCaseSensitive: true,
      exampleFrom: cleanOrig,
      exampleTo: cleanEdit,
    }
  }

  // 2. Period-to-comma conjunction join: "<word>. And" -> "<word>, and"
  const conjOrigMatch = cleanOrig.match(/^([a-z][a-z0-9'-]*)\.\s+([A-Z][a-z]{1,15})$/)
  const conjEditMatch = cleanEdit.match(/^([a-z][a-z0-9'-]*),\s+([a-z]{2,16})$/)
  if (
    conjOrigMatch &&
    conjEditMatch &&
    conjOrigMatch[1].toLowerCase() === conjEditMatch[1].toLowerCase() &&
    conjOrigMatch[2].toLowerCase() === conjEditMatch[2].toLowerCase() &&
    JOINABLE_CONJUNCTIONS.has(conjEditMatch[2])
  ) {
    const conjCap = conjOrigMatch[2]
    const conjLower = conjEditMatch[2]
    return {
      ruleName: `Sentence: ". ${conjCap}" → ", ${conjLower}"`,
      pattern: `(\\b[a-z][a-z0-9'-]*)\\.\\s+(${escapeRegexLiteral(conjCap)})\\s+([a-z])`,
      replacement: `$1, ${conjLower} $3`,
      regexCaseSensitive: true,
      exampleFrom: cleanOrig,
      exampleTo: cleanEdit,
    }
  }

  // Check if this span is at the start of a sentence/turn (either first token, after [.!?], or after "Speaker X:")
  const isAtSentenceStart =
    !prevToken ||
    /[.!?]$/.test(prevToken) ||
    /:$/.test(prevToken)

  // 3. Sentence-initial discourse comma removal: "So," -> "So" (when followed by a clause, NOT "So, yes.")
  // Example: "So, is this the right thing to do?" -> "So is this the right thing to do?"
  const commaRemOrig = cleanOrig.match(/^([A-Z][a-z]{1,15}),$/)
  const commaRemEdit = cleanEdit.match(/^([A-Z][a-z]{1,15})$/)
  if (
    isAtSentenceStart &&
    commaRemOrig &&
    commaRemEdit &&
    commaRemOrig[1] === commaRemEdit[1]
  ) {
    const word = commaRemOrig[1]
    // Ensure the following tokens in this example aren't just a 1-word reply like "yes."
    const firstNext = (nextOrigTokens[0] || '').toLowerCase().replace(/[.,!?]+$/, '')
    const isShortReplyExample =
      nextOrigTokens.length <= 1 &&
      new RegExp(`^(?:${SHORT_AFFIRMATIVE_REPLY_BLOCKLIST})$`, 'i').test(firstNext)

    if (!isShortReplyExample && nextOrigTokens.length >= 2) {
      return {
        ruleName: `Sentence: "${word}, ..." → "${word} ..." (except "${word}, yes.")`,
        pattern: `(^|[.!?]\\s+|:\\s+)(${escapeRegexLiteral(word)}),\\s+(?!(?:${SHORT_AFFIRMATIVE_REPLY_BLOCKLIST})\\b(?:\\s*[.,!?]|$))([a-zA-Z])`,
        replacement: `$1$2 $3`,
        regexCaseSensitive: true,
        exampleFrom: `${cleanOrig} ${nextOrigTokens.slice(0, 3).join(' ')}`.trim(),
        exampleTo: `${cleanEdit} ${nextOrigTokens.slice(0, 3).join(' ')}`.trim(),
      }
    }
  }

  // 4. Sentence-initial introductory comma addition: "However" -> "However,"
  const commaAddOrig = cleanOrig.match(/^([A-Z][a-z]{1,15})$/)
  const commaAddEdit = cleanEdit.match(/^([A-Z][a-z]{1,15}),$/)
  if (
    isAtSentenceStart &&
    commaAddOrig &&
    commaAddEdit &&
    commaAddOrig[1] === commaAddEdit[1] &&
    nextOrigTokens.length >= 2
  ) {
    const word = commaAddOrig[1]
    return {
      ruleName: `Sentence: "${word} ..." → "${word}, ..."`,
      pattern: `(^|[.!?]\\s+|:\\s+)(${escapeRegexLiteral(word)})\\s+([a-zA-Z])`,
      replacement: `$1$2, $3`,
      regexCaseSensitive: true,
      exampleFrom: `${cleanOrig} ${nextOrigTokens.slice(0, 3).join(' ')}`.trim(),
      exampleTo: `${cleanEdit} ${nextOrigTokens.slice(0, 3).join(' ')}`.trim(),
    }
  }

  return null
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

  const recordChange = (
    origSpan: string,
    editSpan: string,
    prevToken?: string,
    nextOrigTokens: string[] = []
  ) => {
    const cleanOrig = origSpan.trim()
    const cleanEdit = editSpan.trim()
    if (!cleanOrig) return // Pure insertion has no pattern to match
    if (cleanOrig === cleanEdit) return
    if (cleanOrig.length > 80 || cleanEdit.length > 80) return // Skip large paragraph rewrites

    const origWords = cleanOrig.split(/\s+/)
    const editWords = cleanEdit ? cleanEdit.split(/\s+/) : []
    if (origWords.length > 7 || editWords.length > 7) return

    // First check if this change generalizes into a reusable sentence-structure pattern
    const sentencePattern = detectSentenceStructurePattern(cleanOrig, cleanEdit, prevToken, nextOrigTokens)
    if (sentencePattern) {
      const key = `sentence_pattern::${sentencePattern.pattern}::${sentencePattern.replacement}`
      const existing = aggregated.get(key)
      if (existing) {
        existing.occurrences += 1
        return
      }
      aggregated.set(key, {
        id: `diff-${aggregated.size + 1}-pattern`,
        ruleName: sentencePattern.ruleName,
        originalText: sentencePattern.pattern,
        editedText: sentencePattern.replacement,
        changeKind: 'sentence_pattern',
        suggestedTarget: 'format_rule',
        actions: ['replace', 'ignore'],
        occurrences: 1,
        selected: true,
        category: 'formatting',
        isRegex: true,
        regexCaseSensitive: sentencePattern.regexCaseSensitive,
        exampleFrom: sentencePattern.exampleFrom,
        exampleTo: sentencePattern.exampleTo,
      })
      return
    }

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
            recordChange(
              origTokens.slice(pO, aO).join(' '),
              editTokens.slice(pE, aE).join(' '),
              pO > 0 ? origTokens[pO - 1] : undefined,
              origTokens.slice(aO, aO + 4)
            )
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
  paragraphKind?: 'normal' | 'added_paragraph' | 'removed_paragraph' | 'moved_paragraph'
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

  // Second pass: detect moved/repositioned paragraphs that appeared out-of-order
  // (an added_paragraph matching a removed_paragraph elsewhere in the transcript)
  const removedIndices = resultLines
    .map((l, idx) => (l.paragraphKind === 'removed_paragraph' ? idx : -1))
    .filter((idx) => idx !== -1)
  const addedIndices = resultLines
    .map((l, idx) => (l.paragraphKind === 'added_paragraph' ? idx : -1))
    .filter((idx) => idx !== -1)

  const usedRemoved = new Set<number>()
  for (const aIdx of addedIndices) {
    const aText = resultLines[aIdx].editedSegments.map((s) => s.text).join('')
    let bestRIdx = -1
    let bestSim = 0.45

    for (const rIdx of removedIndices) {
      if (usedRemoved.has(rIdx)) continue
      const rText = resultLines[rIdx].originalSegments.map((s) => s.text).join('')
      const sim = computeLineSimilarity(rText, aText)
      if (sim >= bestSim) {
        bestSim = sim
        bestRIdx = rIdx
      }
    }

    if (bestRIdx !== -1) {
      usedRemoved.add(bestRIdx)
      const rText = resultLines[bestRIdx].originalSegments.map((s) => s.text).join('')
      const movedDiff = diffSingleLineWords(rText, aText)

      // Update added line to moved_paragraph with only actual word diffs highlighted
      resultLines[aIdx] = {
        ...resultLines[aIdx],
        paragraphKind: 'moved_paragraph',
        inlineSegments: movedDiff.inlineSegments,
        originalSegments: movedDiff.originalSegments,
        editedSegments: movedDiff.editedSegments,
      }
      // Remove the duplicate removed_paragraph count & mark it as moved_source (hidden or unhighlighted)
      resultLines[bestRIdx] = {
        ...resultLines[bestRIdx],
        hasChanges: false,
        paragraphKind: 'normal',
        inlineSegments: [{ type: 'equal', text: rText }],
        originalSegments: [{ type: 'equal', text: rText }],
        editedSegments: [{ type: 'equal', text: '' }],
      }
      errorCount = Math.max(0, errorCount - 1 + movedDiff.errorCount)
      correctionCount = Math.max(0, correctionCount - 1 + movedDiff.correctionCount)
      changedLines = Math.max(0, changedLines - 1)
    }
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

export interface TranscriptGradeCategory {
  count: number
  deduction: number
}

export interface TranscriptGrade {
  score: number
  letter: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F'
  totalDeduction: number
  breakdown: {
    speakerTermsNames: TranscriptGradeCategory
    wordSpelling: TranscriptGradeCategory
    capitalization: TranscriptGradeCategory
    punctuation: TranscriptGradeCategory
    paragraphPosition: TranscriptGradeCategory
  }
}

const SPEAKER_LABEL_PREFIX_REGEX = /^(?:\[[^\]]+\]|(?:Speaker\s*\d+|Host|Guest|Moderator|Interviewer|Interviewee|Operator|Q|A|[A-Z][a-zA-Z0-9.'-]{1,24}(?:\s+[A-Z][a-zA-Z0-9.'-]{1,20}){0,2})):/

function stripPunctuationOnly(text: string): string {
  return text.replace(/[^\p{L}\p{N}\s]/gu, '').trim()
}

function isSpeakerLabelSegment(text: string, isAtLineStart: boolean): boolean {
  if (!isAtLineStart) return false
  const trimmed = text.trim()
  return SPEAKER_LABEL_PREFIX_REGEX.test(trimmed) || /^[A-Za-z0-9[\].\s'-]{1,28}:$/.test(trimmed)
}

function isTermOrNameWord(word: string): boolean {
  const clean = stripOuterPunctuation(word)
  if (!clean) return false
  // Acronyms / mixed-case terms (EBITDA, OpEx, AI, US) or capitalized proper nouns
  return /^[A-Z][A-Z0-9-]{1,}$/.test(clean) || /[a-z][A-Z]/.test(clean) || /^[A-Z][a-zA-Z0-9'-]{2,}$/.test(clean)
}

/**
 * Computes a weighted 100-point quality grade from an original vs. edited transcript.
 * Weights:
 * - Speaker labels, technical terms & proper names: 4.0 pts (highest)
 * - General words & spelling: 2.0 pts
 * - Punctuation & capitalization-after-punctuation: 0.75 pts (less)
 * - Paragraph position / reordering: 0.25 pts (very low)
 */
export function computeTranscriptGrade(
  originalText: string,
  editedText: string,
  precomputedDiff?: WordDiffResult
): TranscriptGrade {
  const diff = precomputedDiff ?? computeWordDiffLines(originalText, editedText)

  let speakerTermsCount = 0
  let wordSpellingCount = 0
  let capitalizationCount = 0
  let punctuationCount = 0
  let paragraphPosCount = 0

  for (const line of diff.lines) {
    if (!line.hasChanges) continue

    if (line.paragraphKind === 'moved_paragraph') {
      paragraphPosCount += 1
      // Fall through so any actual word/punctuation edits inside the moved paragraph are still counted
    } else if (line.paragraphKind === 'removed_paragraph') {
      paragraphPosCount += 1
      continue
    } else if (line.paragraphKind === 'added_paragraph') {
      // Untranscribed paragraph (not moved from elsewhere): count its missing words
      const addedText = line.editedSegments.map((s) => s.text).join(' ').trim()
      const missingWords = addedText ? addedText.split(/\s+/).length : 1
      wordSpellingCount += missingWords
      continue
    }

    // Walk inlineSegments to pair adjacent removed + added chunks
    const segs = line.inlineSegments
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]
      if (seg.type !== 'removed' && seg.type !== 'added') continue

      const isAtLineStart = i === 0 || (i === 1 && !segs[0].text.trim())

      // Pair removed -> (optional whitespace equal) -> added
      let removedText = ''
      let addedText = ''
      if (seg.type === 'removed') {
        removedText = seg.text.trim()
        const next1 = segs[i + 1]
        const next2 = segs[i + 2]
        if (next1 && next1.type === 'added') {
          addedText = next1.text.trim()
          i += 1
        } else if (next1 && next1.type === 'equal' && !next1.text.trim() && next2 && next2.type === 'added') {
          addedText = next2.text.trim()
          i += 2
        }
      } else {
        addedText = seg.text.trim()
      }

      if (!removedText && !addedText) continue

      // 1. Check speaker label change
      if (
        (removedText && isSpeakerLabelSegment(removedText, isAtLineStart)) ||
        (addedText && isSpeakerLabelSegment(addedText, isAtLineStart))
      ) {
        speakerTermsCount += 1
        continue
      }

      // 2. Check punctuation-only vs. capitalization change
      const remNoPunct = stripPunctuationOnly(removedText)
      const addNoPunct = stripPunctuationOnly(addedText)
      if (remNoPunct.toLowerCase() === addNoPunct.toLowerCase()) {
        if (remNoPunct !== addNoPunct) {
          capitalizationCount += 1
        } else {
          punctuationCount += 1
        }
        continue
      }

      // 3. Check if any changed word is a proper name or technical term
      const remWords = removedText ? removedText.split(/\s+/) : []
      const addWords = addedText ? addedText.split(/\s+/) : []
      const hasTermOrName =
        remWords.some((w) => isTermOrNameWord(w)) || addWords.some((w) => isTermOrNameWord(w))

      if (hasTermOrName) {
        speakerTermsCount += Math.max(1, Math.min(remWords.length || 1, addWords.length || 1))
      } else {
        wordSpellingCount += Math.max(remWords.length, addWords.length, 1)
      }
    }
  }

  const totalWords = editedText.trim() ? editedText.trim().split(/\s+/).length : 0
  const wordBaseline = Math.max(totalWords, 120)

  const speakerTermsDeduction = Math.round(((speakerTermsCount * 4.0) / wordBaseline) * 100 * 10) / 10
  const wordSpellingDeduction = Math.round(((wordSpellingCount * 4.0) / wordBaseline) * 100 * 10) / 10
  const capitalizationDeduction = Math.round(((capitalizationCount * 1.5) / wordBaseline) * 100 * 10) / 10
  const punctuationDeduction = Math.round(((punctuationCount * 0.6) / wordBaseline) * 100 * 10) / 10
  const paragraphPosDeduction = Math.round(((paragraphPosCount * 0.2) / wordBaseline) * 100 * 10) / 10

  const totalDeduction = Math.round(
    (speakerTermsDeduction +
      wordSpellingDeduction +
      capitalizationDeduction +
      punctuationDeduction +
      paragraphPosDeduction) *
      10
  ) / 10

  const rawScore = Math.max(0, Math.min(100, 100 - totalDeduction))
  const score = Math.round(rawScore)

  const letter: TranscriptGrade['letter'] =
    score >= 98 ? 'A+' : score >= 93 ? 'A' : score >= 85 ? 'B' : score >= 75 ? 'C' : score >= 65 ? 'D' : 'F'

  return {
    score,
    letter,
    totalDeduction,
    breakdown: {
      speakerTermsNames: { count: speakerTermsCount, deduction: speakerTermsDeduction },
      wordSpelling: { count: wordSpellingCount, deduction: wordSpellingDeduction },
      capitalization: { count: capitalizationCount, deduction: capitalizationDeduction },
      punctuation: { count: punctuationCount, deduction: punctuationDeduction },
      paragraphPosition: { count: paragraphPosCount, deduction: paragraphPosDeduction },
    },
  }
}
