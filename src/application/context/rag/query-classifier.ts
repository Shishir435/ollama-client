/**
 * Query Classification for Adaptive RAG Retrieval
 *
 * Classifies user queries to determine appropriate retrieval strategy
 * Uses heuristic pattern matching (no LLM required)
 */

export type QueryIntent =
  | "factual" // "What is X?" - Precise answers
  | "exploratory" // "Tell me about X" - Broader context
  | "procedural" // "How do I X?" - Step-by-step
  | "comparison" // "X vs Y" - Multi-document
  | "summarization" // "Summarize X" - Full context
  | "conversational" // Follow-ups, casual

export interface ClassifiedQuery {
  intent: QueryIntent
  confidence: number // 0-1
  entities: string[]
  shouldUseRAG: boolean
  suggestedTopK: number
  /**
   * Prompt space those passages may take. Files indexed before passages got
   * shorter would otherwise fill the prompt with the higher count.
   */
  suggestedMaxTokens: number
  suggestedMode: "similarity" | "full"
}

const NARROW = { suggestedTopK: 5, suggestedMaxTokens: 1600 }
const NORMAL = { suggestedTopK: 8, suggestedMaxTokens: 2600 }
const BROAD = { suggestedTopK: 10, suggestedMaxTokens: 5200 }

/**
 * Extract potential entities (nouns, technical terms) from query
 */
function extractEntities(query: string): string[] {
  // Simple entity extraction: capitalize words, technical terms
  const words = query.split(/\s+/)
  const entities: string[] = []

  for (const word of words) {
    // Capitalized words (likely proper nouns)
    if (/^[A-Z][a-z]+/.test(word)) {
      entities.push(word)
    }
    // Technical patterns (camelCase, PascalCase, snake_case)
    if (/[a-z][A-Z]|_/.test(word)) {
      entities.push(word)
    }
    // Acronyms (2+ uppercase letters)
    if (/^[A-Z]{2,}$/.test(word)) {
      entities.push(word)
    }
  }

  return [...new Set(entities)] // Deduplicate
}

/**
 * Phrases that carry no question. "Yes" and "no" are left out: they answer
 * something the assistant asked, often about the page.
 */
const CASUAL_PHRASES = [
  "good (?:morning|night|evening|afternoon)",
  "thank you",
  "thanks?",
  "hi+|hey+|yo+|hello|hiya|sup|bye",
  "ok(?:ay)?",
  "cool|nice|great|awesome|perfect|good|wow",
  "lol|haha+|um+|hm+|huh",
  "nothing much|not much|just (?:chatting|chat)|let['’]?s (?:just )?chat|chat with me|chilling|(?:i['’]?m (?:so )?)?bored",
  "how are you|what['’]?s up",
  "got it|sounds good|no problem|never ?mind"
]
/** Words that only pad a greeting. */
const CASUAL_FILLER =
  "there|again|everyone|all|buddy|friend|man|bro|so|very|much|really|a lot|i|i['’]?m|am|just|and|then|now|well|today|right|for (?:that|this|the help|your help)|you|too"
const CASUAL_MESSAGE = new RegExp(
  `^(?:(?:${CASUAL_PHRASES.join("|")})(?:[\\s\\p{P}\\p{S}]+(?:(?:${CASUAL_FILLER})(?:[\\s\\p{P}\\p{S}]+|$))*|$))+$`,
  "u"
)

/**
 * Whether a message is small talk from its first word to its last. A greeting
 * or an "ok" in front of a question once made the whole message small talk,
 * and it was answered without the page and files it asked about.
 */
const isCasual = (lower: string): boolean => CASUAL_MESSAGE.test(lower)

/**
 * Classify query intent based on heuristic patterns
 *
 * @param query - User query text
 * @param chatHistory - Recent chat messages for context (optional)
 * @returns Classification with intent, confidence, and retrieval params
 */
export function classifyQuery(
  query: string,
  chatHistory?: Array<{ role: string; content: string }>
): ClassifiedQuery {
  const lower = query.toLowerCase().trim()
  const entities = extractEntities(query)

  const isShortCasual = query.length < 80 && isCasual(lower)

  if (isShortCasual) {
    return {
      intent: "conversational",
      confidence: 0.85,
      entities,
      shouldUseRAG: false,
      suggestedTopK: 0,
      suggestedMaxTokens: 0,
      suggestedMode: "similarity"
    }
  }

  // Pattern-based classification
  const patterns = {
    factual: /^(what|who|when|where|which|define|explain)\s/i,
    procedural: /^(how|can\s+i|steps?\s+to|guide|tutorial)\s/i,
    comparison: /\s+(vs\.?|versus|compared?\s+to|difference\s+between)\s+/i,
    summarization: /^(summarize|summary|overview|tl;?dr)\s/i
  }

  // Check each pattern
  for (const [intent, pattern] of Object.entries(patterns) as Array<
    [QueryIntent, RegExp]
  >) {
    if (pattern.test(lower)) {
      const scope =
        intent === "comparison" ? BROAD : intent === "factual" ? NARROW : NORMAL

      return {
        intent,
        confidence: 0.8,
        entities,
        shouldUseRAG: true,
        ...scope,
        suggestedMode: intent === "summarization" ? "full" : "similarity"
      }
    }
  }

  // Conversational detection
  const isConversational =
    query.length < 30 &&
    !query.includes("?") &&
    /\b(it|this|that|they|them)\b/i.test(lower)

  if (isConversational) {
    // Check if there's recent context
    const hasRecentContext = Boolean(chatHistory && chatHistory.length > 0)

    return {
      intent: "conversational",
      confidence: 0.6,
      entities,
      shouldUseRAG: hasRecentContext, // Only use RAG if there's context
      ...NARROW,
      suggestedMode: "similarity"
    }
  }

  // Default: exploratory
  return {
    intent: "exploratory",
    confidence: 0.5,
    entities,
    shouldUseRAG: true,
    ...NORMAL,
    suggestedMode: "similarity"
  }
}
