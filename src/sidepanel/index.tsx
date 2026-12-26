import "../extension-fonts.css"
import "../globals.css"
import "@/i18n/config"
import { QueryClientProvider } from "@tanstack/react-query"
import { lazy, Suspense, useEffect, useState } from "react"
import { browser } from "wxt/browser"
import { DevThemePane } from "@/components/dev-theme-pane"
import { ErrorBoundary } from "@/components/ui/error-boundary"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Chat } from "@/features/chat/components/chat"
import { useClearAnswerBadge } from "@/features/chat/hooks/use-clear-answer-badge"
import { useEmbeddingMigration } from "@/features/chat/hooks/use-embedding-migration"
import { useInterruptedTurnRecovery } from "@/features/chat/hooks/use-interrupted-turn-recovery"
import { NativeEmbeddingAnnouncementDialog } from "@/features/model/components/native-embedding-announcement-dialog"
import { useAppearance } from "@/hooks/use-appearance"
import { useLanguageSync } from "@/hooks/use-language-sync"
import { useProviderStorageMigration } from "@/hooks/use-provider-storage-migration"
import { useThemeWatcher } from "@/hooks/use-theme-watcher"
import {
  getOnboardingState,
  watchOnboardingState
} from "@/lib/onboarding/state"
import { queryClient } from "@/lib/query-client"
import { createSidepanelRuntimeMessageListener } from "@/sidepanel/runtime-message-listener"

const FirstRunPermissionsDialog = lazy(async () => ({
  default: (await import("./components/first-run-permissions-dialog"))
    .FirstRunPermissionsDialog
}))

/** Returning users only need the setup bundle if they reopen the guide.
 * Once loaded, the dialog owns its own resume and retry listeners. */
function SetupGuide() {
  const [needed, setNeeded] = useState(false)
  useEffect(() => {
    if (needed) return
    let active = true
    const check = async () => {
      try {
        const state = await getOnboardingState()
        if (active && state.stage !== "complete") setNeeded(true)
      } catch {
        // A failed read says nothing about onboarding; the watcher retries.
      }
    }
    const unwatch = watchOnboardingState(() => void check())
    void check()
    return () => {
      active = false
      unwatch()
    }
  }, [needed])
  return needed ? (
    <Suspense fallback={null}>
      <FirstRunPermissionsDialog />
    </Suspense>
  ) : null
}

const IndexSidePanel = () => {
  useThemeWatcher()
  useAppearance()
  useLanguageSync()
  useEmbeddingMigration()
  useProviderStorageMigration()
  useInterruptedTurnRecovery()
  useClearAnswerBadge()

  useEffect(() => {
    const listener = createSidepanelRuntimeMessageListener()
    browser.runtime.onMessage.addListener(listener)
    return () => browser.runtime.onMessage.removeListener(listener)
  }, [])

  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <TooltipProvider>
          <Chat />
          <SetupGuide />
          <NativeEmbeddingAnnouncementDialog />
          <DevThemePane />
          <Toaster position={"top-center"} closeButton={true} />
        </TooltipProvider>
      </ErrorBoundary>
    </QueryClientProvider>
  )
}

export default IndexSidePanel
