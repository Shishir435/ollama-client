import { create } from "zustand"
import { STORAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import type { ThemeState } from "@/types"
import { parseStoredTheme } from "@/types/ui-state"

const key = STORAGE_KEYS.THEME.PREFERENCE

/** Only a user action writes. A change from another window never echoes back. */
export const useThemeStore = create<ThemeState>((set) => ({
  theme: "system",
  setTheme: (theme) => {
    set({ theme })
    void plasmoSyncStorage
      .set(key, { state: { theme }, version: 0 })
      .catch((error) =>
        logger.error("Failed to save theme", "themeStore", { error })
      )
  }
}))

const applyTheme = (value: unknown) => {
  const theme = parseStoredTheme(value)
  if (theme !== useThemeStore.getState().theme)
    useThemeStore.setState({ theme })
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "sync" && changes[key]) applyTheme(changes[key].newValue)
})

/** A choice made while storage was loading wins over the initial read. */
void plasmoSyncStorage
  .get<unknown>(key)
  .then((value) => {
    if (useThemeStore.getState() === useThemeStore.getInitialState())
      applyTheme(value)
  })
  .catch((error) =>
    logger.error("Failed to load theme", "themeStore", { error })
  )
