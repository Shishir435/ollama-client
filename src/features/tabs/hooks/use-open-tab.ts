import { useCallback, useEffect } from "react"
import type { Tabs } from "webextension-polyfill"
import { create } from "zustand"
import { MESSAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { sendRuntimeMessage } from "@/lib/retained-runtime-messages"

/** The picker, extractor and chat context must use the same refreshed tab list. */
const emptyTabs: Tabs.Tab[] = []
const useTabList = create(() => ({ tabs: emptyTabs }))
let subscribers = 0
let lastRequest = 0

const refreshTabList = async () => {
  const request = ++lastRequest
  try {
    const response = await sendRuntimeMessage(MESSAGE_KEYS.BROWSER.OPEN_TAB)
    if (request !== lastRequest) return null
    if (!Array.isArray(response?.tabs)) return null
    useTabList.setState({ tabs: response.tabs })
    return response.tabs
  } catch (error) {
    logger.error("Failed to fetch tabs", "useOpenTab", { error })
    return null
  }
}

export const useOpenTabs = (enabled: boolean) => {
  const tabs = useTabList((state) => (enabled ? state.tabs : emptyTabs))
  const refreshTabs = useCallback(
    async () => (enabled ? refreshTabList() : null),
    [enabled]
  )

  useEffect(() => {
    if (!enabled) return
    if (++subscribers === 1) void refreshTabList()
    return () => {
      if (--subscribers === 0) {
        ++lastRequest
        useTabList.setState({ tabs: emptyTabs })
      }
    }
  }, [enabled])

  return { tabs, refreshTabs }
}
