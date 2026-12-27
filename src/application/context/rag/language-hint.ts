import {
  isMostlyNonLatin,
  understandsQuery
} from "@/lib/embeddings/rank-fusion"
import { logger } from "@/lib/logger"
import { readSetting, writeSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"
import { detectLanguage, TELLING_WORDS } from "@/lib/text-language"

const SAMPLE_CHARS = 4000
/** Hindi in Latin letters is not here: a multilingual model did not help it. */
const LATIN_LANGUAGES = /^(de|es|fr|it|pt)$/

const base = (language: string) => language.split("-")[0].toLowerCase()

/**
 * Whether the text is written with the question's letters. The browser takes
 * some Hindi questions for Marathi, which is no gap; Hindi and Chinese are one.
 */
const sharesLetters = (query: string, text: string): boolean => {
  const letters = [...new Set(query.match(/\p{L}/gu))]
  const known = letters.filter((letter) => text.includes(letter))
  return known.length * 2 >= letters.length
}

/**
 * The question's language, when the text it is asked about is in another one.
 *
 * Then the two share few words, and an English-only model cannot connect them:
 * it sent the right passage of an English page for 30% of Hindi questions, a
 * multilingual one for 98%. In one language, wording alone reaches 95%.
 */
const languageApart = async (
  query: string,
  passages: string[]
): Promise<string | undefined> => {
  const latin = !isMostlyNonLatin(query)
  const text = passages.join("\n").slice(0, SAMPLE_CHARS)
  if (!latin && sharesLetters(query, text)) return undefined
  if (latin && query.trim().split(/\s+/).length < TELLING_WORDS)
    return undefined
  const asked = base((await detectLanguage(query)).language)
  if (!asked || (latin && !LATIN_LANGUAGES.test(asked))) return undefined
  const { language, sure } = await detectLanguage(text)
  return sure && base(language) !== asked ? asked : undefined
}

/**
 * Leaves word for the panel, once ever, that a multilingual model would find
 * more. Best effort, and never waited for: the answer does not depend on it.
 */
export const noteLanguageApart = async (
  query: string,
  passages: string[],
  embeddingModel: string
): Promise<void> => {
  if (understandsQuery(query, embeddingModel)) return
  try {
    if (await readSetting(SETTINGS.SEARCH_LANGUAGE_HINT)) return
    const language = await languageApart(query, passages)
    /** Another search may have offered it meanwhile, and been answered. */
    if (language && !(await readSetting(SETTINGS.SEARCH_LANGUAGE_HINT)))
      await writeSetting(SETTINGS.SEARCH_LANGUAGE_HINT, { language })
  } catch (error) {
    logger.warn("Could not offer a multilingual model", "LanguageHint", {
      error
    })
  }
}
