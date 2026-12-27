import { openOptionsInTab, runtime } from "@/lib/browser-api"
import { readSetting } from "@/lib/storage/setting-access"
import { SETTINGS } from "@/lib/storage/settings"

/** Page text counts against both limits, so the smaller one cuts it. */
export const pageCharLimit = (maxTabChars: number, maxRagChars: number) =>
  Math.min(maxTabChars, maxRagChars)

/** Open the settings at the limit that cuts a long page. */
export const openPageLimitSettings = async (): Promise<void> => {
  const [tab, rag] = await Promise.all([
    readSetting(SETTINGS.MAX_TAB_CONTEXT_CHARS),
    readSetting(SETTINGS.MAX_RAG_CONTEXT_CHARS)
  ])
  const focus = rag < tab ? "max-rag-context-chars" : "max-tab-context-chars"
  await openOptionsInTab(
    runtime.getURL(`options.html?tab=knowledge&focus=${focus}`)
  )
}
