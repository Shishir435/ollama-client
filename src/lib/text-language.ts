import { browser } from "@/lib/browser-api"

/**
 * The browser takes English searches of two or three words for almost any
 * language. From four words on it never took one for a major language.
 */
export const TELLING_WORDS = 4

/** The browser's own guess, made on the device. Empty when it has none. */
export const detectLanguage = async (
  text: string
): Promise<{ language: string; sure: boolean }> => {
  try {
    const { isReliable, languages } = await browser.i18n.detectLanguage(text)
    return { language: languages[0]?.language ?? "", sure: isReliable }
  } catch {
    return { language: "", sure: false }
  }
}
