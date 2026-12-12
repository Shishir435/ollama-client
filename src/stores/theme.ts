import { create } from "zustand"
import { persist, type StorageValue } from "zustand/middleware"
import { STORAGE_KEYS } from "@/lib/constants"
import { logger } from "@/lib/logger"
import { plasmoSyncStorage } from "@/lib/plasmo-global-storage"
import type { ThemeState } from "@/types"
import { ThemeSchema } from "@/types/ui-state.schemas"

export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      theme: "system",
      setTheme: (theme) => set({ theme })
    }),
    {
      name: STORAGE_KEYS.THEME.PREFERENCE,
      storage: {
        /**
         * Plasmo's Storage already JSON-parses on read, so the value comes
         * back as the `{ state, version }` object persist wrote. Running
         * JSON.parse on it again threw, and every reload fell back to System.
         */
        getItem: async (name) =>
          (await plasmoSyncStorage.get<StorageValue<ThemeState>>(name)) ?? null,
        setItem: async (name, value) => {
          await plasmoSyncStorage.set(name, value)
        },
        removeItem: async (name) => {
          await plasmoSyncStorage.remove(name)
        }
      }
    }
  )
)

/** Listen for changes from other contexts (e.g. sidebar changing theme should update options page) */
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "sync" && changes[STORAGE_KEYS.THEME.PREFERENCE]) {
    const newValue = changes[STORAGE_KEYS.THEME.PREFERENCE].newValue
    if (newValue) {
      try {
        // Zustand persists as a stringified JSON object
        // We need to parse it to get the state
        const parsed =
          typeof newValue === "string" ? JSON.parse(newValue) : newValue

        const themeResult = ThemeSchema.safeParse(parsed?.state?.theme)
        if (themeResult.success) {
          /*
           * Only when it actually differs. Persist writes on every state
           * change, so applying a value this store already holds writes it
           * straight back — and Firefox fires storage.onChanged for a write
           * whether or not the value changed, which brings that write back
           * here. One theme change then feeds itself in a loop, and the
           * symptom is a UI that goes sluggish and stays that way.
           */
          if (themeResult.data === useThemeStore.getState().theme) return
          useThemeStore.setState({ theme: themeResult.data })
        } else {
          // Fallback to rehydrate if structure doesn't match
          useThemeStore.persist.rehydrate()
        }
      } catch (e) {
        logger.error("Failed to sync theme", "themeStore", { error: e })
        useThemeStore.persist.rehydrate()
      }
    }
  }
})
