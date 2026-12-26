export const normalizeWhitespace = (text: string): string => {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim()
}

/**
 * Enhanced whitespace normalization specifically for LLM context.
 * More aggressive cleaning for better token efficiency.
 */
export const normalizeWhitespaceForLLM = (text: string): string => {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n /g, "\n")
    .replace(/ \n/g, "\n")
    .replace(/\n+$/g, "")
    .replace(/^\n+/g, "")
    .trim()
}

/** Length in Latin letters: other scripts say more with each character. */
export const textWeight = (text: string): number =>
  text.length +
  (text.match(/[\u0370-\u2fff]/g)?.length ?? 0) +
  3 * (text.match(/[\u3000-\u9fff\uac00-\ud7af]/g)?.length ?? 0)

export const markdownToSpeechText = (markdown: string): string => {
  return markdown
    .replace(/\[(.*?)\]\((.*?)\)/g, "$1")
    .replace(/`{1,3}[^`]*`{1,3}/g, "")
    .replace(/[*_~#>[\]()`]/g, "")
    .replace(/\\+/g, "")
    .replace(/\s+/g, " ")
    .trim()
}
