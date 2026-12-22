interface ContextSummaryInput {
  /** The page staged by "Summarize this page"; sent whatever tab access says. */
  pageStaged: boolean
  /** Passages the user selected on a page. */
  selectionCount: number
  tabAccess: boolean
  selectedTabCount: number
  /** Ready documents attached to the next message. */
  fileCount: number
  /** Attached images and screenshots, which reach the model as they are. */
  imageCount: number
}

/**
 * What is attached to the next message, in the order it reaches the prompt:
 * tabs, then selected text, then files, then images.
 *
 * Switches are not attachments. Page and tab context, searching uploaded
 * files and web search show their state on their own rows in the sheet; they
 * used to be named here too, which made "Page" and "Knowledge" read as
 * attached with nothing behind them. Selected tabs count only while tab
 * access is on, because that is when they are sent.
 */
const contextParts = <T>(
  {
    pageStaged,
    selectionCount,
    tabAccess,
    selectedTabCount,
    fileCount,
    imageCount
  }: ContextSummaryInput,
  label: {
    tabs: (count: number) => T
    selections: (count: number) => T
    files: (count: number) => T
    images: (count: number) => T
  }
): T[] => {
  const tabCount = (tabAccess ? selectedTabCount : 0) + (pageStaged ? 1 : 0)
  return [
    tabCount > 0 ? label.tabs(tabCount) : null,
    selectionCount > 0 ? label.selections(selectionCount) : null,
    fileCount > 0 ? label.files(fileCount) : null,
    imageCount > 0 ? label.images(imageCount) : null
  ].filter((part): part is T => part !== null)
}

export const buildContextSummary = (
  input: ContextSummaryInput,
  t: (key: string, options?: Record<string, unknown>) => string
): string => {
  const parts = contextParts<string>(input, {
    tabs: (count) => t("chat.context.tabs", { count }),
    selections: (count) => t("chat.context.selections", { count }),
    files: (count) => t("chat.context.files", { count }),
    images: (count) => t("chat.context.images", { count })
  })

  return parts.length > 0 ? parts.join(" · ") : t("chat.context.none")
}

/**
 * How many items the next message will carry, for the badge on the context
 * control: each page, passage, ready file and image is one. The parts are the
 * ones the summary names, so the badge and the sentence inside the sheet never
 * disagree.
 */
export const countContextSources = (input: ContextSummaryInput): number =>
  contextParts<number>(input, {
    tabs: (count) => count,
    selections: (count) => count,
    files: (count) => count,
    images: (count) => count
  }).reduce((total, items) => total + items, 0)
