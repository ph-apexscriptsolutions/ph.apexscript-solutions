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
