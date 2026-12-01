interface ContextSummaryInput {
  tabAccess: boolean
  selectedTabCount: number
  /** Ready documents attached to the next message. */
  fileCount: number
  /** Attached images and screenshots, which reach the model as they are. */
  imageCount: number
}

/**
 * What is attached to the next message, in the order it reaches the prompt:
 * tabs, then files, then images.
 *
 * Switches are not attachments. Page and tab context, searching uploaded
 * files and web search show their state on their own rows in the sheet; they
 * used to be named here too, which made "Page" and "Knowledge" read as
 * attached with nothing behind them. Selected tabs count only while tab
 * access is on, because that is when they are sent.
 */
const contextParts = <T>(
  { tabAccess, selectedTabCount, fileCount, imageCount }: ContextSummaryInput,
  label: {
    tabs: (count: number) => T
    files: (count: number) => T
    images: (count: number) => T
  }
): T[] =>
  [
    tabAccess && selectedTabCount > 0 ? label.tabs(selectedTabCount) : null,
    fileCount > 0 ? label.files(fileCount) : null,
    imageCount > 0 ? label.images(imageCount) : null
  ].filter((part): part is T => part !== null)

export const buildContextSummary = (
  input: ContextSummaryInput,
  t: (key: string, options?: Record<string, unknown>) => string
): string => {
  const parts = contextParts<string>(input, {
    tabs: (count) => t("chat.context.tabs", { count }),
    files: (count) => t("chat.context.files", { count }),
    images: (count) => t("chat.context.images", { count })
  })

  return parts.length > 0 ? parts.join(" · ") : t("chat.context.none")
}

/**
 * How many items the next message will carry, for the badge on the context
 * control: each selected tab, ready file and image is one. The parts are the
 * ones the summary names, so the badge and the sentence inside the sheet never
 * disagree. Zero is a real answer and is shown as one.
 */
export const countContextSources = (input: ContextSummaryInput): number =>
  contextParts<number>(input, {
    tabs: (count) => count,
    files: (count) => count,
    images: (count) => count
  }).reduce((total, items) => total + items, 0)
