import { QueryClientProvider } from "@tanstack/react-query"
import { useEffect } from "react"
import { browser } from "wxt/browser"
import { DevThemePane } from "@/components/dev-theme-pane"
import { ErrorBoundary } from "@/components/ui/error-boundary"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useSessionMetricsPreference } from "@/features/chat/hooks/use-session-metrics-preference"
import { AppearanceContext, useAppearance } from "@/hooks/use-appearance"
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts"
import { useLanguageSync } from "@/hooks/use-language-sync"
import "../extension-fonts.css"
import "../globals.css"
import "./settings.css"
import "@/i18n/config"
import { useProviderStorageMigration } from "@/hooks/use-provider-storage-migration"
import { useSetting } from "@/hooks/use-setting"
import { useThemeWatcher } from "@/hooks/use-theme-watcher"
import { MESSAGE_KEYS } from "@/lib/constants"
import { queryClient } from "@/lib/query-client"
import { SETTINGS } from "@/lib/storage/settings"
import { SettingsPage } from "@/options/components/settings-page"
import { useThemeStore } from "@/stores/theme"

export const OptionsIndex = () => {
  useThemeWatcher()
  const appearance = useAppearance()
  useLanguageSync()
  useProviderStorageMigration()

  useEffect(() => {
    const listener = (message: { type?: string }) => {
      if (message.type === MESSAGE_KEYS.APP.RELOAD) {
        window.location.reload()
      }
    }
    browser.runtime.onMessage.addListener(listener)
    return () => browser.runtime.onMessage.removeListener(listener)
  }, [])

  const [showSessionMetrics, setShowSessionMetrics] =
    useSessionMetricsPreference()

  const [useRAG, setUseRAG] = useSetting(SETTINGS.USE_RAG)

  const [tabAccess, setTabAccess] = useSetting(SETTINGS.TABS_ACCESS)

  useKeyboardShortcuts({
    toggleTheme: (e) => {
      e.preventDefault()
      const { theme, setTheme } = useThemeStore.getState()
      const nextTheme = theme === "dark" ? "light" : "dark"
      setTheme(nextTheme)
    },
    toggleSessionMetrics: (e) => {
      e.preventDefault()
      setShowSessionMetrics(!showSessionMetrics)
    },
    toggleRAG: (e) => {
      e.preventDefault()
      setUseRAG(!useRAG)
    },
    toggleTabs: (e) => {
      e.preventDefault()
      setTabAccess(!tabAccess)
    },
    toggleSpeech: (e) => {
      e.preventDefault()
      if (window.speechSynthesis.speaking) {
        window.speechSynthesis.cancel()
      }
    }
  })

  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <TooltipProvider>
          <AppearanceContext.Provider value={appearance}>
            <SettingsPage />
          </AppearanceContext.Provider>
          <DevThemePane />
          <Toaster position={"top-center"} closeButton={true} />
        </TooltipProvider>
      </ErrorBoundary>
    </QueryClientProvider>
  )
}

export default OptionsIndex
