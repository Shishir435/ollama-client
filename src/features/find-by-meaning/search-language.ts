import { browser } from "@/lib/browser-api"
import { BUNDLED_MODEL } from "@/lib/embeddings/native/constants"
import { understandsQuery } from "@/lib/embeddings/rank-fusion"

/**
 * Why only the search's own words count: the model behind meaning knows
 * English alone, or it could not run.
 */
export type WordsOnly = "language" | "model"

const SAMPLE_CHARS = 4000
/**
 * The browser takes English searches of two or three words for almost any
 * language. From four words on it never took one for a language listed here.
 */
const TELLING_WORDS = 4
const OTHER_LANGUAGES = /^(de|es|fr|hi|it|ja|pt|ru|zh)\b/

const detect = async (
  text: string
): Promise<{ language: string; sure: boolean }> => {
  try {
    const { isReliable, languages } = await browser.i18n.detectLanguage(text)
    return { language: languages[0]?.language ?? "", sure: isReliable }
  } catch {
    return { language: "", sure: false }
  }
}

const isEnglish = (language: string) => /^en\b/i.test(language)

/**
 * On pages and searches in other languages the model found fewer right
 * passages than the words did, and it showed wrong ones with confidence.
 */
export const wordsOnlyReason = async (
  query: string,
  pageLanguage: string | undefined,
  pageText: () => string
): Promise<WordsOnly | undefined> => {
  if (/[^\p{Script=Latin}\P{L}]/u.test(query)) return "language"
  /** Many pages forget to change `lang="en"`, so clear text has the last word. */
  const { language, sure } = await detect(pageText().slice(0, SAMPLE_CHARS))
  if (!isEnglish(sure ? language : pageLanguage || language)) return "language"
  if (understandsQuery(query, BUNDLED_MODEL)) return undefined
  return query.trim().split(/\s+/).length >= TELLING_WORDS &&
    OTHER_LANGUAGES.test((await detect(query)).language)
    ? "language"
    : undefined
}
