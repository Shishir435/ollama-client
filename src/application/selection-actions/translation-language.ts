export interface TranslationTarget {
  /** Base language code, e.g. `ja`. */
  code: string
  /** English name used in the model prompt, e.g. `Japanese`. */
  name: string
}

const DEFAULT_CODE = "en"

const baseCode = (language: string | null | undefined): string | undefined => {
  const base = language?.trim().toLowerCase().split(/[-_]/)[0]
  if (!base || base === "auto" || base === "system") return undefined
  return base
}

/** Name `code` in `inLanguage`, falling back to the code itself when unknown. */
export const languageDisplayName = (
  code: string,
  inLanguage: string = "en"
): string => {
  try {
    return (
      new Intl.DisplayNames([inLanguage], { type: "language" }).of(code) ?? code
    )
  } catch {
    return code
  }
}

/**
 * Pick the language "Translate" writes. The user's chosen interface language
 * wins; "auto", "system" or nothing stored follows the browser's own UI
 * language, and English is the last resort.
 */
export const resolveTranslationTarget = (
  storedLanguage: string | null | undefined,
  browserLanguage: string | null | undefined
): TranslationTarget => {
  const code =
    baseCode(storedLanguage) ?? baseCode(browserLanguage) ?? DEFAULT_CODE
  return { code, name: languageDisplayName(code) }
}
